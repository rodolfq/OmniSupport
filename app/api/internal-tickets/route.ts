import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { query, pool } from '@/lib/db';
import { verifyJWT } from '@/lib/jwt';
import { computeInternalTicketSla } from '@/lib/sla';
import { persistAttachments, externalizeInlineImages, ATTACHMENT_URL_PREFIX } from '@/lib/services/attachment-storage';
import { getActorEffectivePermissions } from '@/lib/server-auth';
import { getTicketConfig } from '@/lib/services/ticket-points-service';
import { Permission, Attachment } from '@/lib/types';
import { logAudit } from '@/lib/audit-log';
import { ticketPriorityToStars, cascadePriorityFromInternalTicket, reconcilePriorityOnLink } from '@/lib/services/priority-sync-service';
import { queueInternalTicketChangeEmail } from '@/lib/services/internal-ticket-notifications';
import { registerMentions, extractMentionIds } from '@/lib/services/internal-ticket-mentions';
import { formatChangeMessage, FieldChange } from '@/lib/ticket-diff';
import { loadQueueStatusRule, statusErrorForRule, initialStatusForRule } from '@/lib/services/internal-queue-status-rules';
import { changedCategories, CHANGE_COMPARE_COLUMNS } from '@/lib/services/email-notification-prefs-service';
import { unaccentCol, likeTerm } from '@/lib/sql-unaccent';
import { parseGutInput, gutScore, gutBreakdown, GutScores, weekdayMidnightsBetween } from '@/lib/gut';
import { getRankingForRows, sortRowsByRanking, getRankingForTicket, getGutHistory, isInDevelopmentNow, gutFromRow } from '@/lib/services/internal-ticket-ranking';

// Rota dos tickets internos — criada para tirar o InternalTicketService do
// shim de compatibilidade Supabase (ver lib/services/ticket-service.ts).
//
// Antes, esse serviço montava a operação no client e mandava pro tradutor
// genérico /api/compat/supabase, que virava SQL. Aqui cada operação tem
// escopo fechado: o client não escolhe mais tabela nem coluna.
//
// Sessão é garantida pelo middleware.ts, como nas demais rotas do portal.

// Papéis que trabalham ticket interno. Editar/apagar nota do histórico não tem
// permissão própria (decisão do usuário, 2026-11-12: "permissões gerais") —
// vale pra quem já escreve nota, ou seja, internal:edit (exigido no início do
// POST, pra toda action) + papel de equipe.
const INTERNAL_TEAM_ROLES = ['Administrador', 'Equipe', 'Time Interno'];

function formatId(number: number | null, uuid: string): string {
  return `int-${number ? String(number).padStart(4, '0') : uuid}`;
}

function toInternalTicket(row: any, parentTicketId?: string) {
  return {
    uuid: row.id,
    id: formatId(row.internal_ticket_number, row.id),
    internalTicketNumber: row.internal_ticket_number,
    ...(parentTicketId ? { parentTicketIds: [parentTicketId] } : {}),
    title: row.title,
    teamId: row.team_id,
    internalTeamId: row.internal_team_id,
    internalQueueId: row.internal_queue_id ?? null,
    assigneeId: row.assignee_id,
    priority: row.priority,
    tags: row.tags || [],
    creatorId: row.creator_id,
    description: row.description,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    slaLimit: row.sla_limit,
    expectedPublishDate: row.expected_publish_date,
    hotfixId: row.hotfix_id,
    effortId: row.effort_id,
    outcomeId: row.outcome_id,
    subStatus: row.sub_status ?? null,
    gut: gutFromRow(row),
    resolvedAt: row.resolved_at ?? null,
    qaRejected: !!row.qa_rejected,
    environmentRejected: !!row.environment_rejected,
    notABug: !!row.not_a_bug,
    lateDelivery: !!row.late_delivery
  };
}

// Colunas das LISTAGENS (action=list e action=board) — 2026-11-11, análise de
// performance. Antes era `SELECT *`, que mandava a descrição inteira de cada
// ticket (HTML do editor, incluindo imagem colada em base64 — no banco de dev,
// 45 tickets davam 1,8 MB de JSON, com descrição de até 1,2 MB) e o
// `search_vector` (tsvector) que ninguém lê no navegador. Listagem só mostra
// uma prévia de texto, então `description` aqui é essa prévia: sem `data:`
// URI, sem tag HTML, até 300 caracteres. Mesmo nome de campo de propósito —
// as telas que consomem (lista, dashboard, meus chamados, modal de vincular)
// já tratavam o campo como texto de prévia. A descrição completa continua
// vindo só pela action=detail, que é onde se edita.
const LIST_COLUMNS = `
  id, internal_ticket_number, title, team_id, internal_team_id, internal_queue_id, assignee_id,
  priority, tags, creator_id, status, created_at, updated_at, sla_limit,
  expected_publish_date, hotfix_id, effort_id, outcome_id, sub_status,
  resolved_at, qa_rejected, late_delivery, environment_rejected, release_item_id,
  gut_g, gut_u, gut_t,
  left(btrim(regexp_replace(regexp_replace(regexp_replace(
    coalesce(description, ''),
    'data:[^"'' >]+', '', 'g'),
    '<[^>]*>', ' ', 'g'),
    '(&nbsp;|\\s)+', ' ', 'g')), 300) AS description`;

function toMessage(row: any) {
  return {
    id: row.id,
    ticketId: row.internal_ticket_id,
    senderId: row.author_id,
    text: row.content,
    timestamp: row.created_at,
    // Ticket interno nunca é visível ao cliente — o campo existe só porque a
    // interface Message é compartilhada com as mensagens de chamado.
    isVisibleToCustomer: false,
    type: row.type,
    attachments: row.attachments_data || []
  };
}

// Usuário da sessão, para os recortes "meus" e "das minhas equipes" serem
// decididos no servidor. O client mandava esses ids na query pelo shim; passar
// a derivá-los do cookie evita que trocar o parâmetro liste o que não é seu.
async function getSessionUser(request: NextRequest) {
  const token = request.cookies.get('token')?.value;
  if (!token) return null;
  const decoded = await verifyJWT(token);
  if (!decoded?.id) return null;
  const res = await query(
    'SELECT id, name, role, internal_team_ids FROM public.profiles WHERE id = $1',
    [decoded.id]
  );
  return res.rows[0] || null;
}

/**
 * VISIBILIDADE: ticket interno é aberto a toda a equipe interna.
 *
 * Já existiu aqui um recorte que escondia o ticket de quem não pertencia à
 * equipe dele. Foi REVERTIDO por decisão de produto: o time trabalha
 * atravessado (dev abre para infra, QA acompanha o que produto pediu), e
 * esconder por equipe transformava colaboração normal em pedido de acesso.
 *
 * O que substituiu o recorte é FILTRO, não permissão: a tela deixa escolher
 * quais equipes exibir (parâmetro `teamIds` na action `board`), e a escolha
 * fica salva no navegador. Filtro é do usuário e reversível; recorte de
 * visibilidade não era nenhum dos dois.
 *
 * Quem entra continua precisando de sessão válida — `middleware.ts` barra
 * qualquer requisição sem cookie antes de chegar aqui. O que caiu foi o
 * recorte POR EQUIPE, não a autenticação.
 */

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  // Leitura só para a equipe (auditoria de permissões, 2026-12-11). Antes a
  // leitura exigia apenas sessão válida: um Cliente/Funcionário logado listava
  // o backlog interno inteiro (títulos com nome de cliente, notas, filas)
  // chamando a rota direto — a escrita já exigia internal:edit, a leitura
  // não. A visibilidade "toda a equipe vê tudo" (comentário VISIBILIDADE
  // acima) continua igual. `by-parent` é chamado também pelo detalhe do
  // chamado aberto por um cliente: devolve lista vazia, sem erro na tela dele.
  const sessionUser = await getSessionUser(request);
  if (!sessionUser) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  if (!INTERNAL_TEAM_ROLES.includes(sessionUser.role)) {
    if (action === 'by-parent') return NextResponse.json([]);
    return NextResponse.json({ error: 'Tickets internos são só para a equipe.' }, { status: 403 });
  }

  try {
    if (action === 'list') {
      // scope: 'all' (padrão) | 'mine' | 'my-teams'
      const scope = searchParams.get('scope') || 'all';
      const search = (searchParams.get('search') || '').trim();
      const teamId = searchParams.get('teamId');
      const limit = Math.min(Number(searchParams.get('limit')) || 200, 500);

      const conditions: string[] = [];
      const params: any[] = [];

      if (scope === 'mine' || scope === 'my-teams') {
        const user = await getSessionUser(request);
        if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });

        if (scope === 'mine') {
          // Só os tickets em que a pessoa é a RESPONSÁVEL (2026-11-30, pedido
          // do usuário). Antes entravam também os que ela abriu para outra
          // pessoa atender, e a lista de "Meus Chamados" misturava os dois.
          params.push(user.id);
          conditions.push(`assignee_id = $${params.length}`);
        } else {
          const teams: string[] = user.internal_team_ids || [];
          // Sem equipe nenhuma, não há o que listar — devolver tudo aqui seria
          // justamente o vazamento que este recorte existe para evitar.
          if (teams.length === 0) return NextResponse.json([]);
          params.push(teams);
          conditions.push(`internal_team_id = ANY($${params.length})`);
        }
      }

      if (teamId) {
        params.push(teamId);
        conditions.push(`internal_team_id = $${params.length}`);
      }
      // Fila escolhida na seleção de filas do Dashboard (2026-11-16):
      // id da fila, ou "none" = tickets antigos, sem fila.
      const queueIdParam = searchParams.get('queueId');
      if (queueIdParam === 'none') {
        conditions.push('internal_queue_id IS NULL');
      } else if (queueIdParam && /^[0-9a-f-]{36}$/i.test(queueIdParam)) {
        params.push(queueIdParam);
        conditions.push(`internal_queue_id = $${params.length}::uuid`);
      }
      const hotfixId = searchParams.get('hotfixId');
      if (hotfixId) {
        // Usado pelo histórico de Hotfix/Publicação (Configurações), pra
        // expandir um item publicado e ver quais tickets internos ele afetou.
        params.push(hotfixId);
        conditions.push(`hotfix_id = $${params.length}`);
      }
      if (search) {
        // Busca por título OU pelo número do ticket (2026-10-08, pedido do
        // usuário) — aceita "23", "0023" ou "int-0023" (o formato que a tela
        // mostra); o número puro bate contra internal_ticket_number::text.
        const numeroBuscado = search.replace(/^int-/i, '').replace(/^0+(?=\d)/, '');
        params.push(likeTerm(search));
        if (numeroBuscado && /^\d+$/.test(numeroBuscado)) {
          params.push(numeroBuscado);
          conditions.push(`(${unaccentCol('title')} ILIKE $${params.length - 1} OR internal_ticket_number::text = $${params.length})`);
        } else {
          conditions.push(`${unaccentCol('title')} ILIKE $${params.length}`);
        }
      }

      // `openOnly=1` (achado do usuário, 2026-11-19): esta action nunca
      // filtrou por status — serve de propósito pra quem quer TUDO (Meus
      // Chamados, que filtra "mostrar concluídos" no próprio client; o
      // histórico de um Hotfix em Configurações; a busca do vínculo de
      // Release Item). O painel de Tickets Internos do Dashboard é o único
      // que quer só o trabalho ABERTO — sem este filtro, um ticket recém
      // concluído (updated_at muda ao fechar) subia pro topo da lista
      // "ORDER BY updated_at DESC", como se ainda estivesse pendente.
      // Mesma fonte de "fechado" que action=board já usa (config_statuses.
      // is_closed, nunca um rótulo fixo — status é configurável).
      if (searchParams.get('openOnly') === '1') {
        const fechadosRes = await query(
          `SELECT label FROM public.config_statuses WHERE scope = 'internal_ticket' AND is_closed = true`
        );
        const fechados = fechadosRes.rows.map((r: any) => r.label);
        if (fechados.length > 0) {
          params.push(fechados);
          conditions.push(`COALESCE(status, 'Novo') <> ALL($${params.length})`);
        }
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await query(
        `SELECT ${LIST_COLUMNS} FROM public.internal_tickets ${where} ORDER BY updated_at DESC LIMIT ${limit}`,
        params
      );
      // Ranking GUT (2026-12-04): substitui a antiga "Prioridade máxima na
      // fila". Os tickets da fila do desenvolvimento vêm na ordem do ranking
      // e cada linha leva `gut_ranking` (posição e pontuação explicada).
      const listRanking = await getRankingForRows(res.rows);
      const listRows = sortRowsByRanking(res.rows, listRanking).map((r: any) => ({ ...r, gut_ranking: listRanking.get(r.id) ?? null }));
      // Linha crua (snake_case) de propósito, diferente das outras actions:
      // as telas que consomem esta listagem (dashboard, meus chamados, modal
      // de vincular) já fazem o próprio mapeamento, incluindo campos derivados
      // como displayId e tempo restante de SLA. Devolver camelCase aqui
      // obrigaria a reescrever os três mapeamentos junto — e esta etapa é
      // troca de transporte, não de formato.
      return NextResponse.json(listRows);
    }

    if (action === 'queue-overview') {
      // Números de cada fila para os cards da seleção de filas (2026-11-16,
      // padrão "equipes" do Odoo): só tickets ABERTOS (status não fechado).
      // queue_id NULL = tickets antigos, sem fila. Contagem por fila inteira
      // — quem pode ver qual fila a tela decide (ver internal-queue-picker).
      const user = await getSessionUser(request);
      if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
      const res = await query(
        `SELECT it.internal_queue_id AS queue_id,
                count(*)::int AS open,
                count(*) FILTER (WHERE it.assignee_id IS NULL)::int AS unassigned,
                count(*) FILTER (WHERE it.sla_limit IS NOT NULL AND it.sla_limit < now())::int AS overdue,
                count(*) FILTER (WHERE COALESCE(it.priority, 1) >= 3)::int AS high,
                count(*) FILTER (WHERE it.assignee_id = $1::uuid)::int AS mine
           FROM public.internal_tickets it
          WHERE COALESCE(it.status, 'Novo') NOT IN (
                  SELECT label FROM public.config_statuses WHERE scope = 'internal_ticket' AND is_closed = true)
          GROUP BY it.internal_queue_id`,
        [user.id]
      );
      return NextResponse.json(res.rows);
    }

    if (action === 'board') {
      // Listagem paginada da tela de Tickets Internos. Resolve numa ida o que
      // eram CINCO consultas saindo do navegador: a página, a contagem total,
      // os responsáveis, os vínculos com chamado e o número de comentários.
      const page = Math.max(1, Number(searchParams.get('page')) || 1);
      // Teto de 5000 (era 100): a tela de Tickets Internos carrega o recorte
      // inteiro de uma vez, sem "Carregar mais" (pedido do usuário, 2026-11-11).
      const pageSize = Math.min(Number(searchParams.get('pageSize')) || 20, 5000);
      const offset = (page - 1) * pageSize;

      const conditions: string[] = [];
      const params: any[] = [];
      const addCondition = (sql: string, value: any) => {
        params.push(value);
        conditions.push(sql.replace('$?', `$${params.length}`));
      };
      // Índice do parâmetro com o número exato buscado (ver `search` abaixo).
      let exactNumberParam: number | null = null;

      const search = (searchParams.get('search') || '').trim();
      if (search) {
        // Título OU número do ticket (2026-11-11, achado do usuário: buscar
        // "0037" na tela não achava o int-0037 — só a action=list aceitava
        // número). Mesma regra de lá: "37", "0037" ou "int-0037" batem
        // contra internal_ticket_number.
        //
        // O número EXATO entra como OR por fora de todos os outros filtros
        // (ver `where` abaixo): quem digita o número quer aquele ticket, mesmo
        // que ele esteja encerrado com "Mostrar encerrados" desmarcado ou seja
        // de outra equipe — antes ele simplesmente "não existia". Quem só bate
        // pelo TÍTULO continua respeitando os filtros de visão/equipe/etc.
        // (abertos e encerrados vêm juntos em qualquer busca — ver
        // `closedOnly` abaixo).
        const numeroBuscado = search.replace(/^int-/i, '').replace(/^0+(?=\d)/, '');
        addCondition(`${unaccentCol('title')} ILIKE $?`, likeTerm(search));
        if (/^\d+$/.test(numeroBuscado)) {
          params.push(Number(numeroBuscado));
          exactNumberParam = params.length;
        }
      }
      // team_id é a coluna de TEXTO (nome da equipe), diferente de
      // internal_team_id, que é a FK — a tela filtra pela primeira.
      const teamId = searchParams.get('teamId');
      if (teamId) addCondition('team_id = $?', teamId);
      // Várias equipes de uma vez. `teamId` (uma só) continua aceito porque
      // outras telas ainda o mandam; quando os dois vêm, valem os dois — o
      // AND resolve, e mandar os dois é erro de quem chama, não caso de uso.
      const teamIds = (searchParams.get('teamIds') || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (teamIds.length > 0) addCondition('team_id = ANY($?)', teamIds);
      // Filtro por FILA (2026-11-13) — substitui o de equipe na tela. O valor
      // especial "none" pega os tickets sem fila (os antigos).
      const queueIds = (searchParams.get('queueIds') || '').split(',').map(x => x.trim()).filter(Boolean);
      if (queueIds.length > 0) {
        const realIds = queueIds.filter(x => x !== 'none');
        const parts: string[] = [];
        if (realIds.length > 0) { params.push(realIds); parts.push(`internal_queue_id = ANY($${params.length}::uuid[])`); }
        if (queueIds.includes('none')) parts.push('internal_queue_id IS NULL');
        conditions.push(`(${parts.join(' OR ')})`);
      }
      const assigneeId = searchParams.get('assigneeId');
      if (assigneeId) addCondition('assignee_id = $?', assigneeId);
      // Filtro por quem abriu o ticket (2026-11-30). A tela só oferece pessoas
      // da equipe, mas aqui não precisa restringir: o ticket interno só é
      // criado por papel de equipe, e filtrar por um id qualquer só esvazia a lista.
      const creatorId = searchParams.get('creatorId');
      if (creatorId) addCondition('creator_id = $?', creatorId);

      // Recorte de visão da tela (2026-11-11, pedido do usuário): "Minha
      // equipe" é a visão PADRÃO, "Atribuído a mim" é a outra opção, e sem
      // `scope` continua "Todos". É FILTRO, não permissão (ver o comentário
      // de VISIBILIDADE acima) — quem escolhe "Todos" vê tudo. Fica no
      // servidor porque a lista é paginada: filtrar no client recortaria só
      // a página carregada, e a paginação/total mentiriam.
      // O usuário vem do cookie, não da query — trocar o parâmetro não deve
      // listar como se fosse de outra pessoa.
      const scope = searchParams.get('scope');
      if (scope === 'team' || scope === 'assigned') {
        const user = await getSessionUser(request);
        if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
        if (scope === 'assigned') {
          addCondition('assignee_id = $?', user.id);
        } else {
          // "Minhas filas" (2026-11-13, era "Minha equipe"): tickets das
          // filas de que a pessoa é membro + os tickets ANTIGOS (sem fila) da
          // equipe dela — esses continuam ligados só à equipe.
          const teamUuids: string[] = user.internal_team_ids || [];
          params.push(user.id);
          const pu = params.length;
          params.push(teamUuids);
          const pt = params.length;
          conditions.push(
            `(internal_queue_id IN (SELECT id FROM public.internal_ticket_queues WHERE $${pu}::uuid = ANY(member_ids))`
            + ` OR (internal_queue_id IS NULL AND (internal_team_id = ANY($${pt}::uuid[]) OR team_id IN (SELECT name FROM public.internal_teams WHERE id = ANY($${pt}::uuid[])))))`
          );
        }
      }

      // "Sem GUT" (2026-12-04): para o suporte classificar o acúmulo antigo.
      if (searchParams.get('noGut') === '1') conditions.push('gut_g IS NULL');

      const status = searchParams.get('status');
      if (status) addCondition('status = $?', status);
      const priority = searchParams.get('priority');
      if (priority) addCondition('priority = $?', Number(priority));
      const dateFrom = searchParams.get('dateFrom');
      if (dateFrom) addCondition('created_at >= $?', `${dateFrom}T00:00:00`);
      const dateTo = searchParams.get('dateTo');
      if (dateTo) addCondition('created_at <= $?', `${dateTo}T23:59:59`);

      // Concluídos ficam FORA por padrão — mesmo comportamento da lista de
      // chamados. Sem isso a tela abre carregando todo o histórico encerrado,
      // que é justamente o que ninguém procura ao abrir "Todos".
      //
      // Duas exceções, ambas intencionais:
      //   - filtro de status explícito (o usuário escolheu "Concluído"): esse
      //     manda, senão escolher o status não traria nada;
      //   - includeClosed=1, para relatórios e para um "mostrar encerrados".
      //
      // A lista de status fechados sai de config_statuses (is_closed), não de
      // um rótulo fixo: status é configurável, e amarrar em 'Concluído'
      // quebraria assim que alguém criasse outro status final.
      const includeClosed = searchParams.get('includeClosed') === '1';
      // closedOnly=1 (2026-11-11, pedido do usuário): a tela de Tickets
      // Internos, com "Mostrar encerrados" marcado, mostra SÓ os encerrados —
      // no Kanban só a(s) coluna(s) fechada(s) aparecem, e o que está aberto
      // não precisa vir junto. É o lado mais volumoso da tabela, então trazer
      // só ele evita pesar o dobro.
      const closedOnly = searchParams.get('closedOnly') === '1';
      // Com BUSCA por texto (título ou número), abertos e encerrados vêm
      // juntos, ignorando "Mostrar encerrados" (pedido do usuário,
      // 2026-11-11): a busca já é um filtro específico, e quem procura algo
      // pelo nome quase sempre quer achar também o que já foi concluído.
      if (!status && !search && (closedOnly || !includeClosed)) {
        const fechadosRes = await query(
          `SELECT label FROM public.config_statuses WHERE scope = 'internal_ticket' AND is_closed = true`
        );
        const fechados = fechadosRes.rows.map((r: any) => r.label);
        if (closedOnly) {
          // Sem nenhum status fechado cadastrado, "só encerrados" é vazio.
          if (fechados.length === 0) conditions.push('false');
          else { params.push(fechados); conditions.push(`status = ANY($${params.length})`); }
        } else if (fechados.length > 0) {
          params.push(fechados);
          conditions.push(`status <> ALL($${params.length})`);
        }
      }

      const filtros = conditions.length ? conditions.join(' AND ') : 'true';
      const where = exactNumberParam
        ? `WHERE (internal_ticket_number = $${exactNumberParam} OR (${filtros}))`
        : (conditions.length ? `WHERE ${filtros}` : '');
      const [rowsRes, countRes] = await Promise.all([
        query(
          `SELECT ${LIST_COLUMNS} FROM public.internal_tickets ${where}
            ORDER BY created_at DESC LIMIT ${pageSize} OFFSET ${offset}`,
          params
        ),
        query(`SELECT COUNT(*)::int AS total FROM public.internal_tickets ${where}`, params)
      ]);

      // Ranking GUT: os tickets da fila do desenvolvimento vêm na ordem da
      // fila (estrelas, prioridade, chegada, número). A tela carrega o recorte
      // inteiro de uma vez (pageSize alto), então a ordem vale para a lista toda.
      const boardRanking = await getRankingForRows(rowsRes.rows);
      const rows = sortRowsByRanking(rowsRes.rows, boardRanking).map((r: any) => ({ ...r, gut_ranking: boardRanking.get(r.id) ?? null }));
      const pageIds = rows.map((r: any) => r.id);
      // Responsáveis E criadores (coluna "Criador" da tabela, 2026-12-07) — o
      // mapa `assignees` da resposta é só nome/miniatura por id de pessoa.
      const assigneeIds = [...new Set(rows.flatMap((r: any) => [r.assignee_id, r.creator_id]).filter(Boolean))];

      const [assigneesRes, linksRes, commentsRes] = await Promise.all([
        assigneeIds.length
          ? query('SELECT id, name, avatar_thumb_url FROM public.profiles WHERE id = ANY($1)', [assigneeIds])
          : Promise.resolve({ rows: [] as any[] }),
        // Só os vínculos dos tickets DESTA resposta, e só os números dos
        // chamados que aparecem neles — antes vinham a tabela de vínculos
        // inteira e a de chamados inteira (no dev, 5.949 linhas / 427 KB a
        // cada carga da lista, pra exibir meia dúzia de "#1234").
        pageIds.length
          ? query(
              `SELECT l.ticket_id, l.internal_ticket_id, t.public_ticket_number
                 FROM public.ticket_internal_links l
                 LEFT JOIN public.tickets t ON t.id = l.ticket_id
                WHERE l.internal_ticket_id = ANY($1)`,
              [pageIds]
            )
          : Promise.resolve({ rows: [] as any[] }),
        pageIds.length
          ? query(
              `SELECT internal_ticket_id, COUNT(*)::int AS total
                 FROM public.internal_ticket_messages
                WHERE internal_ticket_id = ANY($1)
                GROUP BY internal_ticket_id`,
              [pageIds]
            )
          : Promise.resolve({ rows: [] as any[] })
      ]);

      const assignees: Record<string, { name: string; avatarThumbUrl: string | null }> = {};
      for (const a of assigneesRes.rows) {
        assignees[a.id] = { name: a.name, avatarThumbUrl: a.avatar_thumb_url };
      }
      const ticketLabels: Record<string, string> = {};
      for (const l of linksRes.rows) {
        // Chamado apagado (LEFT JOIN sem par) fica de fora: a tela já mostra
        // "Ticket removido" quando não acha o rótulo.
        if (l.public_ticket_number != null) ticketLabels[l.ticket_id] = `#${l.public_ticket_number}`;
      }
      // A contagem agora vem agrupada no SQL — antes o navegador recebia uma
      // linha por mensagem só para contá-las em memória.
      const commentCounts: Record<string, number> = {};
      for (const c of commentsRes.rows) commentCounts[c.internal_ticket_id] = c.total;

      return NextResponse.json({
        tickets: rows,
        total: countRes.rows[0]?.total || 0,
        assignees,
        links: linksRes.rows.map((l: any) => ({ ticket_id: l.ticket_id, internal_ticket_id: l.internal_ticket_id })),
        ticketLabels,
        commentCounts
      });
    }

    if (action === 'detail') {
      // Aceita o id interno, o número formatado (int-0001) OU o número puro
      // (40) — este último é o padrão simples do link externo (mesma ideia
      // de /tickets/4940 pro chamado de cliente, ver app/(portal)/tickets/[id]/page.tsx
      // — pedido do usuário, 2026-10-21). Devolve numa ida o ticket, os
      // chamados vinculados e os nomes de responsável/criador — antes eram
      // quatro consultas soltas saindo do navegador.
      const ref = (searchParams.get('ref') || '').trim();
      if (!ref) return NextResponse.json({ error: 'ref é obrigatório.' }, { status: 400 });

      const isFormatted = ref.startsWith('int-');
      const isBareNumber = /^\d+$/.test(ref);
      const ticketRes = (isFormatted || isBareNumber)
        ? await query('SELECT * FROM public.internal_tickets WHERE internal_ticket_number = $1', [
            parseInt(isFormatted ? ref.replace('int-', '') : ref, 10)
          ])
        : await query('SELECT * FROM public.internal_tickets WHERE id = $1', [ref]);

      if (ticketRes.rowCount === 0) return NextResponse.json({ error: 'Ticket interno não encontrado.' }, { status: 404 });
      const row = ticketRes.rows[0];

      // Prazo do Desenvolvimento: N dias úteis desde a criação, com a regra do ticket interno
      // (Configurações > Pontuação do Ranking > Ticket interno). Vale a partir de N estrelas.
      const { config: ticketConfig } = await getTicketConfig();
      const regraDev = ticketConfig.interno;
      const prazoRes = await query('SELECT ticket_business_deadline($1::timestamptz, $2::int) AS prazo', [row.created_at, regraDev.diasUteis]);
      const devDeadline = {
        at: prazoRes.rows[0]?.prazo ? new Date(prazoRes.rows[0].prazo).toISOString() : null,
        days: regraDev.diasUteis,
        minStars: regraDev.estrelasMinimas,
        applies: Number(row.priority ?? 1) >= regraDev.estrelasMinimas
      };

      const [linkedRes, profilesRes] = await Promise.all([
        query(
          `SELECT t.id, t.title, t.public_ticket_number
             FROM public.ticket_internal_links l
             JOIN public.tickets t ON t.id = l.ticket_id
            WHERE l.internal_ticket_id = $1`,
          [row.id]
        ),
        query('SELECT id, name FROM public.profiles WHERE id = ANY($1)', [
          [row.assignee_id, row.creator_id].filter(Boolean)
        ])
      ]);

      const names = new Map(profilesRes.rows.map((p: any) => [p.id, p.name]));

      // Mão dupla do ciclo de publicação (reestruturado em 2026-10-19: Ciclo
      // é o intervalo com timeline compartilhada; Hotfix/Publicação são
      // ITENS dentro dele) — se este ticket está vinculado a um ITEM, mostra
      // o item e, se ele já tem posição na timeline, a etapa também — ver
      // components/hotfixes-content.tsx / release-timeline.tsx.
      let hotfixStageSummary: { itemId: string; itemName: string; itemType: string; cycleId: string; cycleName: string; stageName: string | null; stageOrder: number | null; totalStages: number } | null = null;
      if (row.release_item_id) {
        const itemRes = await query(
          `SELECT ri.id, ri.name, ri.item_type, rc.id AS cycle_id, rc.name AS cycle_name,
                  rcs.name AS stage_name, rcs.stage_order,
                  (SELECT COUNT(*) FROM public.release_cycle_stages WHERE cycle_id = rc.id) AS total_stages
             FROM public.release_items ri
             JOIN public.release_cycles rc ON rc.id = ri.cycle_id
             LEFT JOIN public.release_cycle_stages rcs ON rcs.id = ri.current_stage_id
            WHERE ri.id = $1`,
          [row.release_item_id]
        );
        if ((itemRes.rowCount ?? 0) > 0) {
          const it = itemRes.rows[0];
          hotfixStageSummary = {
            itemId: it.id, itemName: it.name, itemType: it.item_type,
            cycleId: it.cycle_id, cycleName: it.cycle_name,
            stageName: it.stage_name ?? null, stageOrder: it.stage_order ?? null, totalStages: Number(it.total_stages)
          };
        }
      }

      const [gutRanking, gutHistory] = await Promise.all([getRankingForTicket(row), getGutHistory(row.id)]);

      return NextResponse.json({
        ticket: row,
        devDeadline,
        gutRanking: gutRanking.info,
        gutAvailable: gutRanking.available,
        gutHistory,
        linkedTickets: linkedRes.rows.map((t: any) => ({
          id: t.id,
          title: t.title,
          ticketNumber: t.public_ticket_number
        })),
        assigneeName: row.assignee_id ? names.get(row.assignee_id) || null : null,
        creatorName: row.creator_id ? names.get(row.creator_id) || null : null,
        hotfixStageSummary
      });
    }

    if (action === 'by-parent') {
      const ticketId = searchParams.get('ticketId');
      if (!ticketId) return NextResponse.json({ error: 'ticketId é obrigatório.' }, { status: 400 });

      // Um JOIN só, em vez das duas idas que o caminho antigo fazia (buscar
      // os vínculos, depois buscar os tickets pelos ids).
      const res = await query(
        `SELECT it.*
         FROM public.ticket_internal_links l
         JOIN public.internal_tickets it ON it.id = l.internal_ticket_id
         WHERE l.ticket_id = $1
         ORDER BY it.internal_ticket_number ASC`,
        [ticketId]
      );
      return NextResponse.json(res.rows.map(r => toInternalTicket(r, ticketId)));
    }

    if (action === 'status-time') {
      // Tempo por status/sub-status (2026-11-23, migrations/internal_ticket_status_periods.sql).
      // Um item por trecho, com tempo corrido (segundos) e útil (minutos, 08h–18h seg a sex);
      // o trecho atual conta até agora.
      const internalTicketId = searchParams.get('internalTicketId');
      if (!internalTicketId) return NextResponse.json({ error: 'internalTicketId é obrigatório.' }, { status: 400 });
      try {
        const res = await query(
          `SELECT p.status, p.sub_status, p.started_at, p.ended_at, p.since_deploy,
                  q.name AS queue_name,
                  EXTRACT(EPOCH FROM (COALESCE(p.ended_at, now()) - p.started_at)) AS seconds,
                  COALESCE(p.ended_at, now()) AS effective_end,
                  public.ticket_business_minutes(p.started_at, COALESCE(p.ended_at, now())) AS business_minutes
             FROM public.internal_ticket_status_periods p
             LEFT JOIN public.internal_ticket_queues q ON q.id = p.queue_id
            WHERE p.internal_ticket_id = $1
            ORDER BY p.started_at, p.ended_at NULLS LAST`,
          [internalTicketId]
        );
        return NextResponse.json({
          available: true,
          periods: res.rows.map((r: any) => ({
            status: r.status,
            subStatus: r.sub_status ?? null,
            queueName: r.queue_name ?? null,
            startedAt: new Date(r.started_at).toISOString(),
            endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
            sinceDeploy: !!r.since_deploy,
            seconds: Math.max(0, Math.round(Number(r.seconds) || 0)),
            businessMinutes: Math.max(0, Math.round(Number(r.business_minutes) || 0)),
            // Dias úteis pela virada de dia (00h de Brasília), a mesma regra do GUT (2026-12-08).
            businessDays: weekdayMidnightsBetween(new Date(r.started_at), new Date(r.effective_end)),
          })),
        });
      } catch (err: any) {
        // Banco sem a migration ainda: a tela mostra "indisponível" em vez de erro.
        if (err?.code === '42P01' || err?.code === '42883') return NextResponse.json({ available: false, periods: [] });
        throw err;
      }
    }

    if (action === 'messages') {
      const internalTicketId = searchParams.get('internalTicketId');
      if (!internalTicketId) return NextResponse.json({ error: 'internalTicketId é obrigatório.' }, { status: 400 });

      const res = await query(
        `SELECT * FROM public.internal_ticket_messages
         WHERE internal_ticket_id = $1
         ORDER BY created_at DESC`,
        [internalTicketId]
      );
      return NextResponse.json(res.rows.map(toMessage));
    }

    return NextResponse.json({ error: `Action não suportada: ${action}` }, { status: 400 });
  } catch (error: any) {
    console.error('[internal-tickets GET]', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { action } = body;

    // Achado em 2026-09-23 (varredura de permissões): save/update/link/message
    // não checavam NADA além de sessão válida — internal:edit só era exigido
    // no botão "Novo Ticket" do cliente, editar um ticket já existente
    // (qualquer equipe, qualquer id) era só ter uma sessão válida.
    const user = await getSessionUser(request);
    if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
    if (user.role !== 'Administrador') {
      const permissions = await getActorEffectivePermissions(user.id);
      if (!permissions.includes('internal:edit')) {
        return NextResponse.json({ error: 'Você não tem permissão para editar tickets internos.' }, { status: 403 });
      }
    }

    // Matriz GUT (2026-12-04): só quem tem internal:gut_manage (perfis Suporte
    // e Supervisão da equipe Suporte) define, altera ou remove. Checado aqui,
    // no servidor, em TODA escrita de GUT — esconder o controle na tela não é
    // autorização. Administrador passa, como em toda permissão.
    let gutPermission: boolean | null = null;
    const canManageGut = async (): Promise<boolean> => {
      if (gutPermission === null) {
        gutPermission = user.role === 'Administrador'
          || (await getActorEffectivePermissions(user.id)).includes(Permission.INTERNAL_GUT_MANAGE);
      }
      return gutPermission;
    };
    const GUT_FORBIDDEN = 'Só o suporte pode definir, alterar ou remover o GUT.';

    // Fila obrigatória (2026-11-16, pedido do usuário): todo ticket interno
    // novo nasce numa fila ATIVA, e quem já está numa fila não pode voltar a
    // "Sem fila" — assim o card "Sem fila" da seleção de filas some sozinho
    // depois que os tickets antigos forem passados para as filas deles.
    // As telas já exigiam a fila; isto fecha a rota para quem chamar direto.
    const queueError = async (queueId: unknown): Promise<string | null> => {
      if (typeof queueId !== 'string' || !/^[0-9a-f-]{36}$/i.test(queueId)) return 'Escolha a fila do ticket interno.';
      const q = await query('SELECT is_active FROM public.internal_ticket_queues WHERE id = $1::uuid', [queueId]);
      if ((q.rowCount ?? 0) === 0) return 'Fila não encontrada. Atualize a página (F5) e escolha outra.';
      if (!q.rows[0].is_active) return 'Esta fila está desativada. Escolha outra fila.';
      return null;
    };

    if (action === 'save') {
      const { ticket, parentTicketId } = body;
      if (!ticket?.title) return NextResponse.json({ error: 'O título é obrigatório.' }, { status: 400 });
      if (!ticket?.creatorId) return NextResponse.json({ error: 'creatorId é obrigatório.' }, { status: 400 });
      // Imagem colada na descrição (base64 dentro do HTML) vai pro disco —
      // ver externalizeInlineImages em lib/services/attachment-storage.ts.
      ticket.description = await externalizeInlineImages(ticket.description);

      const priorityRes = await query('SELECT label, sla_hours FROM public.config_priorities');
      const priority = ticket.priority || 1;

      if (ticket.uuid) {
        if (ticket.internalQueueId) {
          const err = await queueError(ticket.internalQueueId);
          if (err) return NextResponse.json({ error: err }, { status: 400 });
          // Trocar de fila exige que o status atual exista na fila nova
          // (status por fila, 2026-11-24) — esta ação não mexe em status.
          const atual = (await query('SELECT status, sub_status, internal_queue_id FROM public.internal_tickets WHERE id = $1', [ticket.uuid])).rows[0];
          if (atual && atual.internal_queue_id !== ticket.internalQueueId) {
            const statusErr = statusErrorForRule(await loadQueueStatusRule(ticket.internalQueueId), atual.status, atual.sub_status);
            if (statusErr) return NextResponse.json({ error: statusErr }, { status: 400 });
          }
        }
        // O prazo é recalculado a cada gravação, ancorado na CRIAÇÃO do
        // ticket (não em "agora"): sem isso, mudar a prioridade deixaria o
        // prazo congelado no valor calculado quando ele nasceu. Mesma regra do
        // handleUpdateTicket em app/(portal)/internal-tickets/[id]/page.tsx.
        const slaLimit = computeInternalTicketSla(
          priority,
          ticket.createdAt || new Date().toISOString(),
          priorityRes.rows
        );
        const res = await query(
          `UPDATE public.internal_tickets
              SET title = $1, team_id = $2, internal_team_id = $3, assignee_id = $4,
                  priority = $5, tags = $6, creator_id = $7, description = $8,
                  sla_limit = $9, updated_at = NOW(),
                  internal_queue_id = CASE WHEN $11::boolean AND $12::uuid IS NOT NULL THEN $12::uuid ELSE internal_queue_id END
            WHERE id = $10
        RETURNING id, internal_ticket_number`,
          [
            ticket.title,
            ticket.teamId || null,
            ticket.internalTeamId || null,
            ticket.assigneeId || null,
            priority,
            ticket.tags || [],
            ticket.creatorId,
            ticket.description || '',
            slaLimit,
            ticket.uuid,
            'internalQueueId' in ticket,
            ticket.internalQueueId || null
          ]
        );
        if (res.rowCount === 0) return NextResponse.json({ error: 'Ticket interno não encontrado.' }, { status: 404 });
        const row = res.rows[0];
        // Chamados e tickets internos vinculados devem ter a mesma
        // quantidade de estrelas (pedido do usuário, 2026-10-20) — reflete
        // pra todo chamado já vinculado sempre que a prioridade daqui muda.
        cascadePriorityFromInternalTicket(ticket.uuid, priority, { id: user.id, name: user.name }).catch(err =>
          console.error('[priority-sync] Falha ao sincronizar prioridade do ticket interno pros chamados vinculados:', err)
        );
        return NextResponse.json({ uuid: row.id, id: formatId(row.internal_ticket_number, row.id) });
      }

      const createQueueError = await queueError(ticket.internalQueueId);
      if (createQueueError) return NextResponse.json({ error: createQueueError }, { status: 400 });

      // Ticket interno NOVO, aberto a partir de um chamado existente
      // (parentTicketId): herda a prioridade (estrelas) do chamado — "As
      // estrelas de prioridade no chamado deve refletir no ticket interno
      // que será aberto" — sem conflito possível, é criação, não existia
      // divergência pra resolver.
      let effectivePriority = priority;
      if (parentTicketId) {
        const parentRes = await query('SELECT priority FROM public.tickets WHERE id = $1', [parentTicketId]);
        if ((parentRes.rowCount ?? 0) > 0) {
          effectivePriority = ticketPriorityToStars(parentRes.rows[0].priority);
        }
      }
      const slaLimit = computeInternalTicketSla(effectivePriority, new Date().toISOString(), priorityRes.rows);

      // GUT na criação (2026-12-04): quem tem a permissão do GUT precisa
      // preenchê-lo ao classificar com 1 estrela ou mais (nível 2+); com 0
      // estrelas é opcional. Quem não tem a permissão cria sem GUT, e o ticket
      // aparece no filtro "sem GUT" para o suporte classificar (decisão do usuário).
      const gutParsed = parseGutInput(ticket.gut);
      if (!gutParsed.ok) return NextResponse.json({ error: gutParsed.error }, { status: 400 });
      const createGut: GutScores | null = gutParsed.value;
      if (createGut && !(await canManageGut())) {
        return NextResponse.json({ error: GUT_FORBIDDEN, code: 'gut_forbidden' }, { status: 403 });
      }
      if (!createGut && effectivePriority >= 2 && (await canManageGut())) {
        return NextResponse.json({ error: 'Preencha o GUT (Gravidade, Urgência e Tendência): é obrigatório para ticket com 1 estrela ou mais.', code: 'gut_required' }, { status: 400 });
      }

      // O número sai de MAX+1 calculado DENTRO do INSERT. O caminho antigo
      // lia o maior número numa consulta e escrevia em outra: duas criações
      // simultâneas pegavam o mesmo número e a segunda batia no UNIQUE.
      //
      // Não se usa o DEFAULT nextval('internal_ticket_seq') da coluna de
      // propósito: a sequência ficou para trás dos números já gravados (há
      // registros como 111 e 11111 vindos de criação manual), então confiar
      // nela hoje geraria colisão.
      //
      // Duplo clique/retry na criação (achado pelo usuário, 2026-11-16):
      // `creationRequestId` é um UUID gerado pelo CLIENT, um por tentativa de
      // criação (reaproveitado em todo clique duplo/retry dessa mesma
      // tentativa — ver lib/services/ticket-service.ts). O ON CONFLICT DO
      // NOTHING torna o INSERT idempotente de verdade (não só "o botão ficou
      // desabilitado" — cobre também duas requisições batendo quase ao mesmo
      // tempo, antes do client reagir): quem perde a corrida não cria um
      // segundo ticket, simplesmente devolve o que a outra requisição já
      // criou. `creationRequestId` ausente (chamador antigo/script) nunca
      // colide — ver o índice parcial em migrations/internal_ticket_creation_request_id.sql.
      const creationRequestId = typeof ticket.creationRequestId === 'string' && ticket.creationRequestId.trim()
        ? ticket.creationRequestId.trim()
        : null;
      // Fila que não usa "Novo" faz o ticket nascer no 1º status aberto dela.
      const initialStatus = initialStatusForRule(await loadQueueStatusRule(ticket.internalQueueId));
      const insertInternalTicketSql = `INSERT INTO public.internal_tickets
           (title, team_id, internal_team_id, assignee_id, priority, tags, creator_id, description,
            sla_limit, internal_queue_id, internal_ticket_number, creation_request_id, status,
            gut_g, gut_u, gut_t)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 (SELECT COALESCE(MAX(internal_ticket_number), 0) + 1 FROM public.internal_tickets), $11, $12,
                 $13, $14, $15)
         ON CONFLICT (creation_request_id) WHERE creation_request_id IS NOT NULL DO NOTHING
         RETURNING id, internal_ticket_number`;
      const insertInternalTicketParams = [
        ticket.title,
        ticket.teamId || null,
        ticket.internalTeamId || null,
        ticket.assigneeId || null,
        effectivePriority,
        ticket.tags || [],
        ticket.creatorId,
        ticket.description || '',
        slaLimit,
        ticket.internalQueueId || null,
        creationRequestId,
        initialStatus,
        createGut?.g ?? null,
        createGut?.u ?? null,
        createGut?.t ?? null
      ];

      let res;
      try {
        res = await query(insertInternalTicketSql, insertInternalTicketParams);
      } catch (insertError: any) {
        // Duas requisições com o MESMO creationRequestId podem chegar ao
        // Postgres tão perto uma da outra que nenhuma commitou ainda quando
        // a outra calcula o próprio internal_ticket_number (MAX+1) — nesse
        // caso elas colidem ali ANTES do ON CONFLICT (que só cobre
        // creation_request_id) entrar em ação, e o erro sai como 23505 em
        // vez de "0 linhas". Testado contra o banco de dev com duas
        // inserções de verdade em paralelo (Promise.all) — é o único jeito
        // de reproduzir. Reagir igual ao "perdeu a corrida" de baixo: devolve
        // o ticket que a outra request já criou.
        if (insertError?.code === '23505' && creationRequestId) {
          const existing = await query(
            'SELECT id, internal_ticket_number FROM public.internal_tickets WHERE creation_request_id = $1',
            [creationRequestId]
          );
          if ((existing.rowCount ?? 0) > 0) {
            const row = existing.rows[0];
            return NextResponse.json({ uuid: row.id, id: formatId(row.internal_ticket_number, row.id) });
          }
        }
        throw insertError;
      }

      if (res.rowCount === 0) {
        // Perdeu a corrida: outra requisição com o MESMO creationRequestId já
        // criou o ticket (clique duplo que passou da trava do client, ou
        // retry de rede). Devolve o que já existe — nunca cria um segundo, e
        // nunca repete vínculo/e-mail/log abaixo, que já aconteceram na
        // primeira.
        if (!creationRequestId) {
          return NextResponse.json({ error: 'Erro ao criar ticket interno.' }, { status: 500 });
        }
        const existing = await query(
          'SELECT id, internal_ticket_number FROM public.internal_tickets WHERE creation_request_id = $1',
          [creationRequestId]
        );
        const row = existing.rows[0];
        return NextResponse.json({ uuid: row.id, id: formatId(row.internal_ticket_number, row.id) });
      }

      const row = res.rows[0];

      if (createGut) {
        await query(
          `INSERT INTO public.internal_ticket_gut_history
             (internal_ticket_id, actor_id, actor_name, new_g, new_u, new_t, reason)
           VALUES ($1, $2, $3, $4, $5, $6, NULL)`,
          [row.id, user.id, user.name, createGut.g, createGut.u, createGut.t]
        );
        logAudit({
          actorId: user.id, actorName: user.name, action: 'create', entityType: 'internal_ticket', entityId: row.id,
          entityLabel: formatId(row.internal_ticket_number, row.id),
          changes: { field: 'gut', from: null, to: { ...createGut, score: gutScore(createGut) } }
        });
      }

      if (parentTicketId) {
        if (effectivePriority !== priority) {
          logAudit({
            actorId: user.id, actorName: user.name, action: 'create', entityType: 'internal_ticket', entityId: row.id,
            entityLabel: formatId(row.internal_ticket_number, row.id),
            changes: { field: 'priority', to: effectivePriority, reason: 'inherited_from_ticket', sourceTicketId: parentTicketId }
          });
        }
        // ON CONFLICT DO NOTHING no lugar do "ignora se a mensagem contém
        // 'duplicate'" que o caminho antigo fazia — o vínculo já existir é
        // resultado esperado, não erro a ser interpretado por texto.
        await query(
          `INSERT INTO public.ticket_internal_links (ticket_id, internal_ticket_id)
           VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [parentTicketId, row.id]
        );
      }

      if (ticket.assigneeId && ticket.assigneeId !== user.id) {
        queueInternalTicketChangeEmail({ internalTicketId: row.id, actorId: user.id, actorName: user.name, kind: 'created' });
      }

      return NextResponse.json({ uuid: row.id, id: formatId(row.internal_ticket_number, row.id) });
    }

    if (action === 'update') {
      // Edição pela tela de detalhe (um id) OU edição em massa (array de ids,
      // 2026-09-30 — mesmos 4 campos que "Todos os Chamados" já deixava
      // alterar em lote: Status/Responsável/Equipe/Prioridade). SET dinâmico
      // pelas chaves enviadas: ausente não toca a coluna, null limpa — mesma
      // semântica do PUT de chamado. `save` não serve aqui porque não cobre
      // status, prazo, hotfix nem a classificação.
      const { id, ids, fields, logEntries, returnMessages } = body;
      const targetIds: string[] = Array.isArray(ids) && ids.length > 0 ? ids : (id ? [id] : []);
      if (targetIds.length === 0 || !fields) return NextResponse.json({ error: 'id(s) e fields são obrigatórios.' }, { status: 400 });
      if (typeof fields.description === 'string') {
        fields.description = await externalizeInlineImages(fields.description);
      }
      if (fields.internalQueueId) {
        const err = await queueError(fields.internalQueueId);
        if (err) return NextResponse.json({ error: err }, { status: 400 });
      } else if (fields.internalQueueId !== undefined) {
        // A tela de detalhe reenvia a fila em toda gravação: num ticket antigo
        // (ainda sem fila) o vazio é só "não mexi" e segue editável. Tirar a
        // fila de quem já tem uma é que não pode.
        const comFila = await query(
          'SELECT 1 FROM public.internal_tickets WHERE id = ANY($1::text[]) AND internal_queue_id IS NOT NULL LIMIT 1',
          [targetIds]
        );
        if ((comFila.rowCount ?? 0) > 0) {
          return NextResponse.json({ error: 'Ticket interno não pode ficar sem fila.' }, { status: 400 });
        }
        delete fields.internalQueueId;
      }

      // Status por fila (2026-11-24): a combinação fila + status + sub-status
      // precisa valer para a fila do ticket. Só confere quando algum dos três
      // MUDA de verdade — a tela reenvia o formulário inteiro, e um ticket cujo
      // status saiu da fila depois continua editável no resto.
      if (fields.internalQueueId !== undefined || fields.status !== undefined || fields.subStatus !== undefined) {
        const atuais = (await query(
          'SELECT id, internal_ticket_number, status, sub_status, internal_queue_id FROM public.internal_tickets WHERE id = ANY($1::text[])',
          [targetIds]
        )).rows;
        const regras = new Map<string, Awaited<ReturnType<typeof loadQueueStatusRule>>>();
        for (const a of atuais) {
          const fila = fields.internalQueueId || a.internal_queue_id;
          const status = fields.status !== undefined ? (fields.status || 'Novo') : (a.status || 'Novo');
          const statusMudou = fields.status !== undefined && status !== (a.status || 'Novo');
          // Status trocado sem sub-status informado: o sub antigo não conta.
          const sub = fields.subStatus !== undefined ? (fields.subStatus || null) : (statusMudou ? null : a.sub_status);
          const mudou = (fields.internalQueueId && fields.internalQueueId !== a.internal_queue_id)
            || statusMudou
            || (fields.subStatus !== undefined && (fields.subStatus || null) !== (a.sub_status || null));
          if (!mudou || !fila) continue;
          if (!regras.has(fila)) regras.set(fila, await loadQueueStatusRule(fila));
          const err = statusErrorForRule(regras.get(fila)!, status, sub);
          if (err) {
            const prefixo = targetIds.length > 1 ? `${formatId(a.internal_ticket_number, a.id)}: ` : '';
            return NextResponse.json({ error: prefixo + err, code: 'status_not_in_queue' }, { status: 400 });
          }
        }
      }

      // Edição em MASSA (lista de Tickets Internos) não gravava registro de
      // alteração nenhum — e sem registro ninguém era avisado. Guarda o
      // "antes" dos 4 campos que ela altera pra registrar depois do UPDATE.
      const isBulk = Array.isArray(ids) && ids.length > 0;
      // Retrato do ticket ANTES de gravar, para o e-mail saber o que mudou de
      // verdade (preferências de e-mail por tipo de mudança, 2026-11-25).
      // Falhar aqui só faz o aviso cair em "outras alterações".
      const changeBefore = new Map<string, any>();
      try {
        (await query(`SELECT id, ${CHANGE_COMPARE_COLUMNS} FROM public.internal_tickets WHERE id = ANY($1::text[])`, [targetIds])).rows
          .forEach((r: any) => changeBefore.set(r.id, r));
      } catch (err) {
        console.error('[internal-tickets update] Não foi possível ler o estado anterior para o e-mail:', (err as any)?.message || err);
      }
      const categoriesFor = (tid: string) => changedCategories(changeBefore.get(tid), fields);
      const bulkBefore = isBulk
        ? (await query(`SELECT id, status, assignee_id, team_id, internal_queue_id, priority FROM public.internal_tickets WHERE id = ANY($1::text[])`, [targetIds])).rows
        : [];
      // Esta gravação FECHA o ticket? Quem foi marcado com @ (seguidor) ainda
      // recebe o e-mail desta mudança, e depois para (2026-11-16).
      let closedLabels: string[] = [];
      const statusBefore = new Map<string, string | null>();
      if (fields.status !== undefined) {
        closedLabels = (await query(`SELECT label FROM public.config_statuses WHERE scope = 'internal_ticket' AND is_closed = true`)).rows.map((r: any) => r.label);
        (await query(`SELECT id, status FROM public.internal_tickets WHERE id = ANY($1::text[])`, [targetIds])).rows
          .forEach((r: any) => statusBefore.set(r.id, r.status));
      }
      const closingNowFor = (tid: string) =>
        fields.status !== undefined && closedLabels.includes(fields.status) && !closedLabels.includes(statusBefore.get(tid) || '');

      // Desmarcar "Reprovação de QA"/"Ambiente reprovado" (true → false) exige
      // internal:qa_override além de internal:edit — qualquer um com acesso ao
      // ticket marca, só quem tem a permissão extra desfaz (pedido do usuário,
      // 2026-10-08). Só barra a transição de VERDADE: reenviar o formulário
      // inteiro sem mexer no checkbox (fields.qaRejected ainda true) não cai aqui.
      const wantsToUncheckQa = fields.qaRejected === false;
      const wantsToUncheckEnv = fields.environmentRejected === false;
      if (wantsToUncheckQa || wantsToUncheckEnv) {
        const current = await query(
          `SELECT qa_rejected, environment_rejected FROM public.internal_tickets WHERE id = ANY($1::text[])`,
          [targetIds]
        );
        const isRealUncheck = current.rows.some(r =>
          (wantsToUncheckQa && r.qa_rejected) || (wantsToUncheckEnv && r.environment_rejected)
        );
        if (isRealUncheck && user.role !== 'Administrador') {
          const permissions = await getActorEffectivePermissions(user.id);
          if (!permissions.includes(Permission.INTERNAL_QA_OVERRIDE)) {
            return NextResponse.json({ error: 'Só quem tem a permissão de desmarcar Reprovação de QA/Ambiente pode desfazer essa marcação.' }, { status: 403 });
          }
        }
      }

      // "Prioridade máxima na fila" saiu em 2026-12-04: a matriz GUT ordena a
      // fila (decisão do usuário). A coluna ficou no banco, sem uso; o campo é
      // ignorado se algum cliente antigo ainda o mandar. O GUT também NÃO passa
      // por aqui: só pela action=set-gut, que confere a permissão e registra o histórico.
      delete fields.queueTopPriority;

      const COLUMNS: Record<string, string> = {
        title: 'title',
        description: 'description',
        teamId: 'team_id',
        internalTeamId: 'internal_team_id',
        internalQueueId: 'internal_queue_id',
        assigneeId: 'assignee_id',
        status: 'status',
        priority: 'priority',
        tags: 'tags',
        slaLimit: 'sla_limit',
        expectedPublishDate: 'expected_publish_date',
        hotfixId: 'hotfix_id',
        effortId: 'effort_id',
        outcomeId: 'outcome_id',
        subStatus: 'sub_status',
        qaRejected: 'qa_rejected',
        environmentRejected: 'environment_rejected',
        // A tela só manda quando muda (banco sem a migration continua salvando o resto).
        notABug: 'not_a_bug'
      };
      const ARRAY_FIELDS = new Set(['tags']);

      const sets: string[] = [];
      const params: any[] = [];
      for (const [key, column] of Object.entries(COLUMNS)) {
        if (!(key in fields) || fields[key] === undefined) continue;
        const raw = fields[key];
        // Descrição é NOT NULL no banco: vazia continua '' (2026-11-16, int-11163
        // — ticket criado sem descrição dava 500 em QUALQUER edição, porque o ''
        // virava NULL aqui). Os demais campos seguem com '' = NULL (sem valor).
        params.push(
          ARRAY_FIELDS.has(key) ? (raw ?? [])
            : key === 'description' ? (raw ?? '')
            : (raw === '' ? null : (raw ?? null))
        );
        sets.push(`${column} = $${params.length}`);
      }
      if (sets.length === 0) return NextResponse.json({ error: 'Nenhum campo informado.' }, { status: 400 });

      // Sub-status só vale dentro do status escolhido (ex.: Resolvido > Aguardando Publicação).
      if (fields.subStatus && fields.status) {
        const pertence = await query(
          `SELECT 1 FROM public.config_statuses c JOIN public.config_statuses p ON p.id = c.parent_status_id
            WHERE c.label = $1 AND c.scope = 'internal_ticket' AND p.label = $2 AND p.scope = 'internal_ticket'`,
          [fields.subStatus, fields.status]
        );
        if (pertence.rowCount === 0) {
          return NextResponse.json({ error: 'Sub-status não pertence a este status.' }, { status: 400 });
        }
      }

      // Entrega Real: gravada na 1ª vez que o ticket vira Resolvido e fica fixa depois.
      if (fields.status === 'Resolvido') {
        sets.push('resolved_at = COALESCE(resolved_at, NOW())');
      }

      sets.push('updated_at = NOW()');
      params.push(targetIds);
      const res = await query(
        `UPDATE public.internal_tickets SET ${sets.join(', ')} WHERE id = ANY($${params.length}::text[]) RETURNING id`,
        params
      );
      if (res.rowCount === 0) return NextResponse.json({ error: 'Ticket interno não encontrado.' }, { status: 404 });

      // Atraso na entrega = resolvido depois do prazo de desenvolvimento, só para tickets dentro da regra
      // (prioridade a partir de N estrelas). Fica fixo depois de resolvido, a não ser que a prioridade mude.
      if (fields.status === 'Resolvido' || fields.priority !== undefined) {
        const { config: ticketConfig } = await getTicketConfig();
        await query(
          `UPDATE public.internal_tickets
              SET late_delivery = (COALESCE(priority, 1) >= $2 AND resolved_at > ticket_business_deadline(created_at, $3::int))
            WHERE id = ANY($1::text[]) AND resolved_at IS NOT NULL`,
          [targetIds, ticketConfig.interno.estrelasMinimas, ticketConfig.interno.diasUteis]
        );
      }

      // Prioridade mudou (edição individual OU em massa) — reflete em todo
      // chamado já vinculado a cada um desses tickets internos.
      if (fields.priority !== undefined) {
        Promise.all(targetIds.map(tid => cascadePriorityFromInternalTicket(tid, fields.priority, { id: user.id, name: user.name })))
          .catch(err => console.error('[priority-sync] Falha ao sincronizar prioridade em massa pros chamados vinculados:', err));
      }

      // Registros de alteração e notas atualizadas NA MESMA chamada (2026-11-12,
      // performance): a tela de detalhe fazia gravar → registrar alteração →
      // registrar descrição → recarregar notas, quatro idas em fila a cada
      // gravação. Só pra edição de UM ticket (a em massa não manda nada disso).
      // Opcional e compatível: sem esses campos, a resposta é a de sempre.
      const singleId = targetIds.length === 1 && !isBulk ? targetIds[0] : null;

      if (isBulk && bulkBefore.length > 0) {
        const nomes = new Map<string, string>();
        const idsPessoas = [...new Set([...bulkBefore.map((r: any) => r.assignee_id), fields.assigneeId].filter(Boolean))];
        if (idsPessoas.length > 0) {
          (await query('SELECT id, name FROM public.profiles WHERE id = ANY($1)', [idsPessoas])).rows
            .forEach((pp: any) => nomes.set(pp.id, pp.name));
        }
        const nomeDe = (pid: string | null) => (pid ? nomes.get(pid) || 'alguém' : 'Não atribuído');
        const filas = new Map<string, string>();
        if (fields.internalQueueId !== undefined) {
          (await query('SELECT id, name FROM public.internal_ticket_queues')).rows.forEach((q: any) => filas.set(q.id, q.name));
        }
        const nomeFila = (qid: string | null) => (qid ? filas.get(qid) || 'Fila removida' : 'Sem fila');
        for (const antes of bulkBefore as any[]) {
          const changes: FieldChange[] = [];
          if (fields.status !== undefined && fields.status !== antes.status) changes.push({ label: 'Estágio', from: antes.status || 'Novo', to: fields.status });
          if (fields.assigneeId !== undefined && (fields.assigneeId || null) !== (antes.assignee_id || null)) changes.push({ label: 'Responsável', from: nomeDe(antes.assignee_id), to: nomeDe(fields.assigneeId || null) });
          if (fields.teamId !== undefined && fields.teamId !== antes.team_id) changes.push({ label: 'Equipe', from: antes.team_id || 'Sem equipe', to: fields.teamId || 'Sem equipe' });
          if (fields.internalQueueId !== undefined && (fields.internalQueueId || null) !== (antes.internal_queue_id || null)) changes.push({ label: 'Fila', from: nomeFila(antes.internal_queue_id), to: nomeFila(fields.internalQueueId || null) });
          if (fields.priority !== undefined && Number(fields.priority) !== Number(antes.priority)) changes.push({ label: 'Prioridade', from: String(antes.priority ?? '—'), to: String(fields.priority) });
          if (changes.length === 0) continue;
          const text = formatChangeMessage(changes);
          await query(
            `INSERT INTO public.internal_ticket_messages (internal_ticket_id, author_id, content, type, attachments_data)
             VALUES ($1, $2, $3, 'system', '[]')`,
            [antes.id, user.id, text]
          ).catch(err => console.error('[internal-tickets update] Falha ao registrar alteração em massa:', err));
          queueInternalTicketChangeEmail({ internalTicketId: antes.id, actorId: user.id, actorName: user.name, kind: 'change', text, closingNow: closingNowFor(antes.id), categories: categoriesFor(antes.id) });
        }
      }

      if (singleId && Array.isArray(logEntries)) {
        for (const entry of logEntries.slice(0, 5)) {
          const text = typeof entry?.text === 'string' ? entry.text.slice(0, 5000) : '';
          const type = entry?.type === 'system_log' ? 'system_log' : 'system';
          if (!text) continue;
          // Falha no registro não desfaz a gravação do ticket (mesma regra do
          // InternalTicketService.logEvent, que era quem fazia isto).
          await query(
            `INSERT INTO public.internal_ticket_messages (internal_ticket_id, author_id, content, type, attachments_data)
             VALUES ($1, $2, $3, $4, '[]')`,
            [singleId, user.id, text, type]
          ).catch(err => console.error('[internal-tickets update] Falha ao registrar alteração:', err));
        }
        const textoAviso = logEntries
          .map((e: any) => (typeof e?.text === 'string' ? e.text : ''))
          .filter(Boolean)
          .join('\n');
        // A prioridade máxima já mandou o próprio aviso acima: aqui ela não
        // entra de novo na decisão de quem recebe.
        const cats = categoriesFor(singleId).filter(c => c !== 'top_priority');
        if (textoAviso) queueInternalTicketChangeEmail({ internalTicketId: singleId, actorId: user.id, actorName: user.name, kind: 'change', text: textoAviso, closingNow: closingNowFor(singleId), categories: cats.length ? cats : undefined });
      }
      let messages: any[] | undefined;
      if (singleId && returnMessages) {
        const msgRes = await query(
          `SELECT * FROM public.internal_ticket_messages WHERE internal_ticket_id = $1 ORDER BY created_at DESC`,
          [singleId]
        );
        messages = msgRes.rows.map(toMessage);
      }

      return NextResponse.json({ success: true, updated: res.rowCount, ...(messages ? { messages } : {}) });
    }

    if (action === 'set-gut') {
      // Define, altera ou remove o GUT de um ticket interno (2026-12-04).
      // A permissão vem antes de tudo: quem não é do suporte recebe 403 mesmo
      // chamando a rota direto, sem a tela.
      if (!(await canManageGut())) {
        return NextResponse.json({ error: GUT_FORBIDDEN, code: 'gut_forbidden' }, { status: 403 });
      }
      const { id, gut, reason } = body;
      if (!id || typeof id !== 'string') return NextResponse.json({ error: 'id é obrigatório.' }, { status: 400 });
      const parsed = parseGutInput(gut);
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
      const next = parsed.value;

      const curRes = await query(
        `SELECT id, internal_ticket_number, gut_g, gut_u, gut_t, internal_queue_id, status, sub_status
           FROM public.internal_tickets WHERE id = $1`,
        [id]
      );
      if ((curRes.rowCount ?? 0) === 0) return NextResponse.json({ error: 'Ticket interno não encontrado.' }, { status: 404 });
      const cur = curRes.rows[0];
      const before = gutFromRow(cur);
      const same = (a: GutScores | null, b: GutScores | null) =>
        (a === null && b === null) || (!!a && !!b && a.g === b.g && a.u === b.u && a.t === b.t);
      if (same(before, next)) return NextResponse.json({ success: true, unchanged: true, gut: before });

      // Motivo: opcional ao subir; obrigatório ao baixar (ou remover) o GUT de
      // um ticket que já está na fila do desenvolvimento.
      const motivo = typeof reason === 'string' ? reason.trim().slice(0, 1000) : '';
      const lowering = !!before && (next === null || gutScore(next) < gutScore(before));
      if (lowering && !motivo && (await isInDevelopmentNow(cur))) {
        return NextResponse.json({
          error: 'Informe o motivo: baixar ou remover o GUT de um ticket que já está numa fila do GUT exige justificativa.',
          code: 'gut_reason_required'
        }, { status: 400 });
      }

      // Notas e histórico na MESMA transação: nunca uma sem a outra.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE public.internal_tickets SET gut_g = $1, gut_u = $2, gut_t = $3, updated_at = NOW() WHERE id = $4`,
          [next?.g ?? null, next?.u ?? null, next?.t ?? null, id]
        );
        await client.query(
          `INSERT INTO public.internal_ticket_gut_history
             (internal_ticket_id, actor_id, actor_name, old_g, old_u, old_t, new_g, new_u, new_t, reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [id, user.id, user.name, before?.g ?? null, before?.u ?? null, before?.t ?? null,
           next?.g ?? null, next?.u ?? null, next?.t ?? null, motivo || null]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      const describe = (g: GutScores | null) => (g ? `GUT ${gutScore(g)} (${gutBreakdown(g)})` : 'sem GUT');
      logAudit({
        actorId: user.id, actorName: user.name, action: 'update', entityType: 'internal_ticket', entityId: id,
        entityLabel: formatId(cur.internal_ticket_number, id),
        changes: {
          field: 'gut',
          from: before ? { ...before, score: gutScore(before) } : null,
          to: next ? { ...next, score: gutScore(next) } : null,
          summary: `${describe(before)} → ${describe(next)}`,
          reason: motivo || null
        }
      });
      // Sem e-mail nem aviso no sininho de propósito (decisão do usuário,
      // 2026-12-08): troca de GUT não notifica ninguém; fica só no histórico do GUT.
      return NextResponse.json({ success: true, gut: next });
    }

    if (action === 'link') {
      const { ticketId, internalTicketId } = body;
      if (!ticketId || !internalTicketId) {
        return NextResponse.json({ error: 'ticketId e internalTicketId são obrigatórios.' }, { status: 400 });
      }
      await query(
        `INSERT INTO public.ticket_internal_links (ticket_id, internal_ticket_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [ticketId, internalTicketId]
      );
      // Chamado e ticket interno já existiam os dois — se a prioridade
      // divergir, sincroniza a favor de quem foi aberto PRIMEIRO e avisa o
      // client (pedido do usuário, 2026-10-20).
      const prioritySync = await reconcilePriorityOnLink(ticketId, internalTicketId, { id: user.id, name: user.name });
      return NextResponse.json({ success: true, prioritySync });
    }

    if (action === 'message') {
      const { internalTicketId, message } = body;
      if (!internalTicketId || !message) {
        return NextResponse.json({ error: 'internalTicketId e message são obrigatórios.' }, { status: 400 });
      }

      // Anexo chega como data: URL e vai pro volume aqui — o caminho antigo
      // ganhava isso de graça pelo tradutor. Sem esta linha, o base64 voltaria
      // a inflar o banco (ver lib/services/attachment-storage.ts).
      const attachments = await persistAttachments(message.attachments || []);
      // Imagem colada no texto da nota (base64 dentro do HTML) vai pro disco.
      // Foi exatamente uma nota destas (448 mil caracteres) que travou a
      // produção em 2026-11-11 — ver externalizeInlineImages.
      message.text = await externalizeInlineImages(message.text);

      const res = await query(
        `INSERT INTO public.internal_ticket_messages
           (internal_ticket_id, author_id, content, type, attachments_data)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          internalTicketId,
          // Nota (não registro automático) é sempre de quem está logado
          // (2026-11-30): antes o autor vinha do navegador, e dava para gravar
          // nota em nome de outra pessoa — o que furaria a regra de que só o
          // autor edita a própria nota.
          (message.type === 'system' || message.type === 'system_log') ? (message.senderId || null) : user.id,
          message.text,
          message.type || 'text',
          JSON.stringify(attachments)
        ]
      );
      const tipo = message.type || 'text';
      // Marcados com @ viram seguidores do ticket e recebem aviso próprio.
      const mentionedIds = tipo === 'system' || tipo === 'system_log' ? [] : await registerMentions(internalTicketId, message.text);
      queueInternalTicketChangeEmail({
        mentionedIds,
        internalTicketId,
        actorId: message.senderId || user.id,
        actorName: user.name,
        kind: tipo === 'system' || tipo === 'system_log' ? 'change' : 'note',
        text: message.text,
        attachmentNames: attachments.map((a: any) => a?.name).filter(Boolean)
      });
      return NextResponse.json(toMessage(res.rows[0]));
    }

    if (action === 'edit-message') {
      // Editar nota do histórico (2026-11-12, pedido do usuário). Desde
      // 2026-11-30 só o próprio autor da nota (ver checagem abaixo).
      // Registro automático ('system'/'system_log') não se edita: é o sistema
      // contando o que mudou, reescrevê-lo faria o histórico mentir.
      const { messageId, text } = body;
      if (!messageId) return NextResponse.json({ error: 'messageId é obrigatório.' }, { status: 400 });
      const user = await getSessionUser(request);
      if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
      if (!INTERNAL_TEAM_ROLES.includes(user.role)) {
        return NextResponse.json({ error: 'Apenas a equipe pode editar mensagens de ticket interno.' }, { status: 403 });
      }

      const msgRes = await query(
        `SELECT m.id, m.internal_ticket_id, m.author_id, m.content, m.type, m.attachments_data, it.internal_ticket_number
           FROM public.internal_ticket_messages m
           JOIN public.internal_tickets it ON it.id = m.internal_ticket_id
          WHERE m.id::text = $1`,
        [String(messageId)]
      );
      const msg = msgRes.rows[0];
      if (!msg) return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });
      if (msg.type === 'system' || msg.type === 'system_log') {
        return NextResponse.json({ error: 'Registros automáticos de alteração não podem ser editados.' }, { status: 400 });
      }
      // Só quem escreveu a nota edita (2026-11-30, pedido do usuário) — antes
      // qualquer um com internal:edit reescrevia a nota de outra pessoa. Nota
      // sem autor (autor excluído) não tem dono e fica sem edição.
      if (!msg.author_id || String(msg.author_id) !== String(user.id)) {
        return NextResponse.json({ error: 'Só quem escreveu a nota pode editá-la.' }, { status: 403 });
      }

      // Imagem colada vai pro disco, como em toda gravação de texto rico.
      const newText: string = await externalizeInlineImages(typeof text === 'string' ? text : '');
      const plain = newText.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
      const hasImage = /<img\b/i.test(newText);

      // Anexos (2026-12-08, pedido do usuário): `attachments` é opcional —
      // ausente mantém os anexos como estão. Anexo que já era da nota fica como
      // estava gravado (o navegador não reescreve nome/URL); anexo novo precisa
      // ter vindo do upload do sistema (URL em /api/files/, ou data: URL, que
      // vai pro disco aqui). Link externo qualquer é recusado. O arquivo
      // removido continua no volume (não há índice de arquivos; ver
      // attachment-storage.ts), só deixa de aparecer na nota.
      const oldAttachments: Attachment[] = Array.isArray(msg.attachments_data) ? msg.attachments_data : [];
      let newAttachments: Attachment[] = oldAttachments;
      if (Array.isArray(body.attachments)) {
        const oldById = new Map(oldAttachments.map(a => [String(a.id), a]));
        const kept: Attachment[] = [];
        for (const raw of body.attachments.slice(0, 50)) {
          if (!raw || typeof raw !== 'object') continue;
          const existing = oldById.get(String(raw.id));
          if (existing) { kept.push(existing); continue; }
          const url = typeof raw.url === 'string' ? raw.url : '';
          if (!url.startsWith(ATTACHMENT_URL_PREFIX) && !url.startsWith('data:')) {
            return NextResponse.json({ error: 'Anexo inválido: envie o arquivo pelo botão de anexar.' }, { status: 400 });
          }
          kept.push({
            id: String(raw.id || randomUUID()),
            name: String(raw.name || 'arquivo').slice(0, 255),
            type: String(raw.type || 'application/octet-stream').slice(0, 255),
            url,
            size: Number(raw.size) || 0,
            ...(typeof raw.playbackUrl === 'string' && raw.playbackUrl.startsWith(ATTACHMENT_URL_PREFIX) ? { playbackUrl: raw.playbackUrl } : {}),
          });
        }
        newAttachments = await persistAttachments(kept);
      }
      const attachmentsChanged = JSON.stringify(newAttachments.map(a => String(a.id))) !== JSON.stringify(oldAttachments.map(a => String(a.id)));

      if (!plain && !hasImage && newAttachments.length === 0) {
        return NextResponse.json({ error: 'A nota não pode ficar vazia — para remover, apague a mensagem.' }, { status: 400 });
      }
      if (newText === msg.content && !attachmentsChanged) {
        return NextResponse.json({ success: true, text: newText, attachments: oldAttachments, unchanged: true });
      }

      await query(
        'UPDATE public.internal_ticket_messages SET content = $1, attachments_data = $2::jsonb WHERE id = $3',
        [newText, JSON.stringify(newAttachments), msg.id]
      );
      // Quem passou a ser marcado nesta edição vira seguidor e é avisado; quem
      // já estava marcado antes não recebe o aviso de novo.
      const jaMarcados = new Set(extractMentionIds(msg.content));
      const novos = (await registerMentions(msg.internal_ticket_id, newText)).filter(id => !jaMarcados.has(id));
      if (novos.length > 0) {
        queueInternalTicketChangeEmail({
          internalTicketId: msg.internal_ticket_id, actorId: user.id, actorName: user.name,
          kind: 'note', text: newText, mentionedIds: novos, onlyMentioned: true
        });
      }

      logAudit({
        actorId: user.id,
        actorName: user.name,
        action: 'update',
        entityType: 'internal_ticket',
        entityId: msg.internal_ticket_id,
        entityLabel: formatId(msg.internal_ticket_number, msg.internal_ticket_id),
        changes: {
          mensagemEditada: msg.id,
          antes: String(msg.content || '').slice(0, 20000),
          depois: newText.slice(0, 20000),
          ...(attachmentsChanged ? {
            anexosAntes: oldAttachments.map(a => a.name),
            anexosDepois: newAttachments.map(a => a.name),
          } : {})
        }
      });
      return NextResponse.json({ success: true, text: newText, attachments: newAttachments });
    }

    if (action === 'delete-message') {
      // Apagar mensagem do histórico (2026-11-12, pedido do usuário). Sem
      // permissão própria — decisão do usuário: "podem ser permissões gerais".
      // Vale pra quem escreve nota (internal:edit, checado no início do POST).
      // Qualquer mensagem (nota ou registro automático). Conteúdo vai pro audit_log.
      const { messageId } = body;
      if (!messageId) return NextResponse.json({ error: 'messageId é obrigatório.' }, { status: 400 });
      const user = await getSessionUser(request);
      if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });

      // id::text: id malformado vira "não encontrada", não erro 500 de uuid.
      const msgRes = await query(
        `SELECT m.id, m.internal_ticket_id, m.author_id, m.content, m.type, m.created_at, it.internal_ticket_number
           FROM public.internal_ticket_messages m
           JOIN public.internal_tickets it ON it.id = m.internal_ticket_id
          WHERE m.id::text = $1`,
        [String(messageId)]
      );
      const msg = msgRes.rows[0];
      if (!msg) return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });

      if (!INTERNAL_TEAM_ROLES.includes(user.role)) {
        return NextResponse.json({ error: 'Apenas a equipe pode apagar mensagens de ticket interno.' }, { status: 403 });
      }

      await query('DELETE FROM public.internal_ticket_messages WHERE id = $1', [msg.id]);

      // O conteúdo apagado fica guardado no Log de Alterações — some do
      // ticket, mas não some sem rastro.
      logAudit({
        actorId: user.id,
        actorName: user.name,
        action: 'delete',
        entityType: 'internal_ticket',
        entityId: msg.internal_ticket_id,
        entityLabel: formatId(msg.internal_ticket_number, msg.internal_ticket_id),
        changes: {
          mensagemApagada: msg.id,
          tipo: msg.type,
          autor: msg.author_id,
          criadaEm: msg.created_at,
          conteudo: String(msg.content || '').slice(0, 20000)
        }
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: `Action não suportada: ${action}` }, { status: 400 });
  } catch (error: any) {
    console.error('[internal-tickets POST]', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const ticketId = searchParams.get('ticketId');
  const internalTicketId = searchParams.get('internalTicketId');

  if (!ticketId || !internalTicketId) {
    return NextResponse.json({ error: 'ticketId e internalTicketId são obrigatórios.' }, { status: 400 });
  }

  // Mesmo achado do POST acima — desvincular também não checava nada.
  const user = await getSessionUser(request);
  if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  if (user.role !== 'Administrador') {
    const permissions = await getActorEffectivePermissions(user.id);
    if (!permissions.includes('internal:edit')) {
      return NextResponse.json({ error: 'Você não tem permissão para editar tickets internos.' }, { status: 403 });
    }
  }

  try {
    // Desfaz só o vínculo — o ticket interno continua existindo, porque ele
    // pode estar ligado a outros chamados (N:N).
    await query(
      'DELETE FROM public.ticket_internal_links WHERE ticket_id = $1 AND internal_ticket_id = $2',
      [ticketId, internalTicketId]
    );
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('[internal-tickets DELETE]', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
