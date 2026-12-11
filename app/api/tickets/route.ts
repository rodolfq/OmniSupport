import { NextRequest, NextResponse } from 'next/server';
import { query, withCreationContext, requestMeta } from '@/lib/db';
import { CLOSED_TICKET_STATUSES } from '@/lib/ticket-status';
import { verifyJWT } from '@/lib/jwt';
import { handleTicketCreated, handleTicketUpdated, handleTicketMessageCreated } from '@/lib/services/automation-service';
import { notifyUser } from '@/lib/services/push-service';
import { getTeamUserIds, getTicketRecipients, pushToTicketRecipients, ticketLabel } from '@/lib/services/notification-recipients';
import { persistAttachments, externalizeInlineImages } from '@/lib/services/attachment-storage';
import { getCurrentActionUser } from '@/lib/server-auth';
import { logAudit } from '@/lib/audit-log';
import { TicketStatus } from '@/lib/types';
import { cascadePriorityFromTicket } from '@/lib/services/priority-sync-service';
import { unaccentCol, likeTerm } from '@/lib/sql-unaccent';
import { ticketHeadline } from '@/lib/utils';

async function getTicketActor(request: NextRequest) {
  const token = request.cookies.get('token')?.value;
  if (!token) return null;

  const decoded = await verifyJWT(token);
  if (!decoded?.id) return null;

  const result = await query(
    `SELECT p.id, p.name, p.role, p.company_id, p.view_all_company_tickets,
            COALESCE(rp.permissions, '{}'::text[]) AS permissions
     FROM public.profiles p
     LEFT JOIN public.role_permissions rp ON rp.id = p.access_profile_id
     WHERE p.id = $1`,
    [decoded.id]
  );

  return result.rows[0] || null;
}

/** Cliente/Funcionário com acesso ao chamado: dono, colaborador (employeeIds) ou
 *  "ver todos os chamados da empresa" (profiles.view_all_company_tickets). */
function hasCompanyAccessToTicket(actor: any, ticket: { customer_id: string | null; employee_ids: string[] | null; company_id: string | null }) {
  if (ticket.customer_id === actor.id) return true;
  if ((ticket.employee_ids || []).includes(actor.id)) return true;
  if (actor.view_all_company_tickets && ticket.company_id === actor.company_id) return true;
  return false;
}

/**
 * Cliente/Funcionário são usuário de empresa-cliente — só podem enxergar
 * chamado da PRÓPRIA empresa (`company_id`). Administrador/Equipe/Time
 * Interno continuam vendo tudo (é o time de suporte; a fila/atribuição já
 * estreita a visão deles do lado do client, em my-tickets/page.tsx, sem ser
 * fronteira de segurança entre empresas).
 *
 * Achado ao montar tests/api/tickets-api.spec.ts (06/09/2026): GET
 * /api/tickets (lista, chamado único e mensagens) não filtrava por empresa
 * nenhuma — qualquer sessão autenticada lia chamado de qualquer empresa.
 */
function isCompanyScopedActor(actor: any) {
  return actor?.role === 'Cliente' || actor?.role === 'Funcionário';
}

/**
 * Editar chamado existente (PUT e PATCH em lote).
 *
 * `tickets:write` era declarada, aparecia na tela de Perfis de Acesso e nunca
 * era conferida no servidor: qualquer sessão autenticada podia alterar status,
 * responsável e conteúdo de qualquer chamado chamando a rota direto. A tela
 * escondia os controles, o que não é barreira.
 *
 * Não vale para a CRIAÇÃO (POST action=create): Cliente e Funcionário abrem os
 * próprios chamados pelo portal e não têm — nem devem ter — `tickets:write`,
 * que é a permissão de atuar sobre chamado alheio. Exigi-la ali trancaria os
 * cinco usuários do perfil "Funcionário" fora do próprio portal.
 */
function canWriteTickets(actor: any) {
  return actor?.role === 'Administrador' || (actor?.permissions || []).includes('tickets:write');
}

// Quem tem tickets:write já pode alterar status (não muda) — esta função
// também libera quem tem SÓ tickets:status_change, sem os demais campos do
// chamado (ver uso em PUT/PATCH abaixo, que checam campo a campo).
function canChangeTicketStatus(actor: any) {
  return canWriteTickets(actor) || (actor?.permissions || []).includes('tickets:status_change');
}

// Trocar o responsável (auditoria de permissões, 2026-12-11): a tela já
// escondia o seletor sem `tickets:assign`, mas o servidor aceitava a troca de
// quem tivesse só `tickets:write`. Na data todo perfil com tickets:write
// também tinha tickets:assign — a checagem não tirou acesso de ninguém.
function canAssignTickets(actor: any) {
  return actor?.role === 'Administrador' || (actor?.permissions || []).includes('tickets:assign');
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const action = searchParams.get('action');
  const includeClosed = searchParams.get('includeClosed') === 'true';
  // mine=1 (Meus Chamados da equipe, 2026-12-08 — lentidão em produção): só os
  // chamados atribuídos a quem pede. Antes a tela baixava a tabela INTEIRA
  // (11 MB por abertura) e filtrava no navegador; montar esse JSON travava o
  // processo por segundos e atrasava todas as outras requisições.
  const onlyMine = searchParams.get('mine') === '1';

  // middleware.ts já garante um JWT válido pra chegar até aqui, mas não
  // resolve QUEM é — sem isso a rota servia dado de qualquer chamado pra
  // qualquer sessão autenticada, sem saber a empresa de quem pediu.
  const actor = await getTicketActor(request);
  if (!actor) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });

  try {
    if (action === 'lookup') {
      // Busca enxuta para seletores (ex.: vincular chamado a um ticket
      // interno): só id, título e número, com teto de resultados.
      // Só a equipe usa (auditoria 2026-12-11: Cliente logado listava títulos
      // de chamados de todas as empresas por aqui).
      if (isCompanyScopedActor(actor)) return NextResponse.json([]);
      const search = (searchParams.get('search') || '').trim();
      const limit = Math.min(Number(searchParams.get('limit')) || 20, 50);
      // Número do chamado também (2026-11-16, achado do usuário: só achava pelo
      // título). Aceita "6779", "#6779" ou "06779"; o número exato vem primeiro.
      const numero = search.replace(/^#/, '').replace(/^0+(?=\d)/, '');
      const isNumero = /^\d+$/.test(numero);
      const res = search
        ? await query(
            `SELECT id, title, public_ticket_number FROM public.tickets
              WHERE ${unaccentCol('title')} ILIKE $1 ${isNumero ? 'OR public_ticket_number::text = $2' : ''}
              ORDER BY ${isNumero ? '(public_ticket_number::text = $2) DESC,' : ''} created_at DESC LIMIT ${limit}`,
            isNumero ? [likeTerm(search), numero] : [likeTerm(search)]
          )
        : await query(
            `SELECT id, title, public_ticket_number FROM public.tickets
              ORDER BY created_at DESC LIMIT ${limit}`
          );
      return NextResponse.json(res.rows.map(t => ({
        id: t.id,
        title: t.title,
        ticketNumber: t.public_ticket_number
      })));
    }

    if (action === 'resolve-id') {
      // A URL /tickets/<ref> aceita o número público (0052) ou o id interno.
      // Resolver aqui evita a tela ter que saber por qual coluna procurar.
      const ref = (searchParams.get('ref') || '').trim();
      if (!ref) return NextResponse.json({ error: 'ref é obrigatório' }, { status: 400 });

      const isNumeric = /^\d+$/.test(ref);
      const res = isNumeric
        ? await query('SELECT id FROM public.tickets WHERE public_ticket_number = $1', [Number(ref)])
        : await query('SELECT id FROM public.tickets WHERE id = $1', [ref]);

      return NextResponse.json(res.rows[0] || null);
    }

    if (action === 'messages') {
      const ticketId = searchParams.get('ticketId');
      if (!ticketId) return NextResponse.json({ error: 'ticketId é obrigatório' }, { status: 400 });

      if (isCompanyScopedActor(actor)) {
        const ticketCompanyRes = await query('SELECT company_id FROM public.tickets WHERE id = $1', [ticketId]);
        if (ticketCompanyRes.rowCount === 0) {
          return NextResponse.json({ error: 'Chamado não encontrado' }, { status: 404 });
        }
        if (ticketCompanyRes.rows[0].company_id !== actor.company_id) {
          return NextResponse.json({ error: 'Você não tem permissão para ver este chamado.' }, { status: 403 });
        }
      }

      // Nome/foto do autor via JOIN, não mais resolvidos no client contra
      // /api/users?type=all — aquela rota é restrita a papel de equipe
      // (Cliente/Funcionário recebem 403), então o próprio autor de uma
      // mensagem (inclusive a de quem está vendo) nunca resolvia pra eles:
      // avatar caía no fallback genérico "U" e o nome ficava em branco.
      // sender_role junto só pro botão "Ciente" (2026-11-04) saber se a
      // mensagem é do cliente/funcionário — resposta da própria equipe não
      // tem o que "dar ciência".
      const res = await query(
        `SELECT m.*, p.name AS sender_name, p.avatar_thumb_url AS sender_avatar_thumb_url, p.role AS sender_role,
                ack.name AS acknowledged_by_name
           FROM public.ticket_messages m
           LEFT JOIN public.profiles p ON p.id = m.author_id
           LEFT JOIN public.profiles ack ON ack.id = m.acknowledged_by
          WHERE m.ticket_id = $1
          ORDER BY m.created_at DESC`,
        [ticketId]
      );
      return NextResponse.json(res.rows.map(m => ({
        id: m.id,
        ticketId: m.ticket_id,
        senderId: m.author_id,
        senderName: m.sender_name,
        senderAvatarThumbUrl: m.sender_avatar_thumb_url,
        senderRole: m.sender_role,
        text: m.content,
        timestamp: m.created_at,
        isVisibleToCustomer: m.is_visible_to_customer,
        type: m.type,
        attachments: m.attachments_data || [],
        // "Check azul" — cliente leu via WhatsApp/"Prosseguir" (2026-10-21).
        // `m.*` tolera a coluna ainda não existir (moratória de banco): vem
        // undefined → null, nunca quebra a rota.
        readByCustomerAt: m.read_by_customer_at || null,
        acknowledgedAt: m.acknowledged_at || null,
        acknowledgedByName: m.acknowledged_by_name || null
      })));
    }

    // Avaliação do chamado pelo cliente (Bom/Ruim + comentário) — distinta da
    // pesquisa de satisfação da conversa de chat (chat_histories.rating).
    // Qualquer um que já enxerga o chamado também vê a avaliação, se houver.
    if (action === 'evaluation') {
      const ticketId = searchParams.get('ticketId');
      if (!ticketId) return NextResponse.json({ error: 'ticketId é obrigatório' }, { status: 400 });

      if (isCompanyScopedActor(actor)) {
        const ticketRes = await query(
          'SELECT customer_id, employee_ids, company_id FROM public.tickets WHERE id = $1',
          [ticketId]
        );
        if (ticketRes.rowCount === 0) return NextResponse.json({ error: 'Chamado não encontrado' }, { status: 404 });
        if (!hasCompanyAccessToTicket(actor, ticketRes.rows[0])) {
          return NextResponse.json({ error: 'Você não tem permissão para ver este chamado.' }, { status: 403 });
        }
      }

      const res = await query(
        `SELECT e.id, e.ticket_id, e.rating, e.comment, e.created_at, p.name AS customer_name
           FROM public.ticket_evaluations e
           LEFT JOIN public.profiles p ON p.id = e.customer_id
          WHERE e.ticket_id = $1`,
        [ticketId]
      );
      const row = res.rows[0];
      return NextResponse.json({
        evaluation: row ? {
          id: row.id,
          ticketId: row.ticket_id,
          rating: row.rating,
          comment: row.comment,
          createdAt: row.created_at,
          customerName: row.customer_name
        } : null
      });
    }

    // Chamados do próprio Cliente/Funcionário (dono, colaborador ou empresa
    // inteira — mesma regra de hasCompanyAccessToTicket) já Concluídos e ainda
    // sem avaliação — alimenta o aviso em "Meus Chamados" (pedido do usuário,
    // 2026-10-07). Não existe pra papel interno: a avaliação é só do lado do
    // cliente, a equipe apenas lê (ver action=evaluation acima).
    if (action === 'pending-evaluations') {
      if (!isCompanyScopedActor(actor)) {
        return NextResponse.json({ error: 'Só disponível para Cliente/Funcionário.' }, { status: 403 });
      }
      const res = await query(
        `SELECT t.id, t.public_ticket_number, t.title, t.updated_at
           FROM public.tickets t
           LEFT JOIN public.ticket_evaluations e ON e.ticket_id = t.id
          WHERE t.status = $1
            AND e.id IS NULL
            AND (t.customer_id = $2 OR $2 = ANY(COALESCE(t.employee_ids, '{}')) OR ($3 AND t.company_id = $4))
          ORDER BY t.updated_at DESC
          LIMIT 50`,
        [TicketStatus.CLOSED, actor.id, !!actor.view_all_company_tickets, actor.company_id]
      );
      return NextResponse.json(res.rows.map(t => ({
        id: t.id,
        ticketNumber: t.public_ticket_number,
        title: t.title,
        updatedAt: t.updated_at
      })));
    }

    if (action === 'awaiting-response') {
      // Card "Chamados sem resposta" do Dashboard (pedido do usuário,
      // 2026-10-08): chamado ATIVO cuja ÚLTIMA mensagem é do cliente/
      // funcionário e ninguém da equipe respondeu depois ainda. Só equipe
      // enxerga (é lista de trabalho, não faz sentido pro lado cliente).
      if (isCompanyScopedActor(actor)) {
        return NextResponse.json({ error: 'Só disponível para a equipe.' }, { status: 403 });
      }
      const res = await query(
        `WITH closed_set AS (
           SELECT label FROM public.config_statuses WHERE scope = 'ticket' AND is_closed AND parent_status_id IS NULL
         ),
         last_msg AS (
           SELECT DISTINCT ON (m.ticket_id) m.ticket_id, p.role AS author_role, m.acknowledged_at
             FROM public.ticket_messages m
             LEFT JOIN public.profiles p ON p.id = m.author_id
            WHERE m.type = 'text'
            ORDER BY m.ticket_id, m.created_at DESC
         )
         SELECT t.id, t.public_ticket_number, t.title, t.updated_at
           FROM public.tickets t
           JOIN last_msg lm ON lm.ticket_id = t.id
          WHERE t.status NOT IN (SELECT label FROM closed_set)
            AND t.merged_into_id IS NULL
            AND lm.author_role = ANY($1::text[])
            -- Botão "Ciente" (2026-11-04): equipe marca a última mensagem do
            -- cliente como vista sem precisar responder (ex.: cliente só
            -- agradeceu) — tira o chamado desta lista.
            AND lm.acknowledged_at IS NULL
          ORDER BY t.updated_at ASC
          LIMIT 100`,
        [['Cliente', 'Funcionário']]
      );
      return NextResponse.json(res.rows.map(t => ({
        id: t.id,
        ticketNumber: t.public_ticket_number,
        title: t.title,
        updatedAt: t.updated_at
      })));
    }

    if (action === 'recent-by-company') {
      // Lista curta e só informativa dos outros chamados recentes da mesma
      // empresa — aba "Chamados Recentes" em ticket-detail-modal.tsx, e base
      // de busca do modal "Vincular Chamado" em chat-widget.tsx (que usa o
      // parâmetro opcional `search`, por número ou título).
      const companyId = searchParams.get('companyId');
      const excludeId = searchParams.get('excludeId');
      const search = searchParams.get('search')?.trim() || null;
      const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '5', 10) || 5, 1), 20);
      if (!companyId) return NextResponse.json({ error: 'companyId é obrigatório' }, { status: 400 });

      const params: any[] = [companyId, excludeId || ''];
      let whereClause = 'company_id = $1 AND id != $2';
      if (search) {
        params.push(likeTerm(search));
        whereClause += ` AND (${unaccentCol('title')} ILIKE $${params.length} OR CAST(public_ticket_number AS TEXT) ILIKE $${params.length})`;
      }
      params.push(limit);

      const res = await query(
        `SELECT id, public_ticket_number, title, status, priority, created_at, chat_session_id
         FROM public.tickets
         WHERE ${whereClause}
         ORDER BY created_at DESC
         LIMIT $${params.length}`,
        params
      );
      return NextResponse.json(res.rows.map(t => ({
        id: t.id,
        ticketNumber: t.public_ticket_number,
        title: t.title,
        status: t.status,
        priority: t.priority,
        createdAt: t.created_at,
        chatSessionId: t.chat_session_id
      })));
    }

    if (action === 'by-company') {
      // Lista completa (paginada) de chamados de uma empresa — tela dedicada
      // /customers/[id] (item 13 do roadmap). Diferente de 'recent-by-company'
      // (lista curta, sem paginação, usada em contextos de picker/aba lateral):
      // aqui precisamos de OFFSET real e total pra "carregar mais".
      const companyId = searchParams.get('companyId');
      if (!companyId) return NextResponse.json({ error: 'companyId é obrigatório' }, { status: 400 });
      const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '15', 10) || 15, 1), 50);
      const offset = Math.max(parseInt(searchParams.get('offset') || '0', 10) || 0, 0);

      // Fechados sempre por último: mesma lista de status fechado que
      // 'open-count-by-company' usa (config_statuses.is_closed + os rótulos
      // fixos de lib/ticket-status.ts, "Mesclado" incluso) — sem isso, um
      // chamado fechado antigo intercala com abertos recentes na paginação e
      // não dá pra saber, só de bater o olho, com quantos em aberto a
      // empresa está de fato.
      const fechadosRes = await query(
        `SELECT label FROM public.config_statuses WHERE scope = 'ticket' AND is_closed = true`
      );
      const fechados = [
        ...new Set([...CLOSED_TICKET_STATUSES, ...fechadosRes.rows.map((r: any) => r.label)])
      ];

      const [countRes, res] = await Promise.all([
        query(`SELECT COUNT(*)::int AS count FROM public.tickets WHERE company_id = $1`, [companyId]),
        query(
          `SELECT id, public_ticket_number, title, status, priority, created_at, assignee_id
           FROM public.tickets
           WHERE company_id = $1
           ORDER BY (status = ANY($2)) ASC, created_at DESC
           LIMIT $3 OFFSET $4`,
          [companyId, fechados, limit, offset]
        )
      ]);

      return NextResponse.json({
        total: countRes.rows[0]?.count || 0,
        tickets: res.rows.map(t => ({
          id: t.id,
          ticketNumber: t.public_ticket_number,
          title: t.title,
          status: t.status,
          priority: t.priority,
          createdAt: t.created_at,
          assigneeId: t.assignee_id
        }))
      });
    }

    if (action === 'open-count-by-company') {
      // Quantos chamados a empresa tem em aberto — mostrado ao lado do nome da
      // empresa no cabeçalho do chat, para o atendente saber com o que já
      // estão lidando antes de responder.
      const companyId = searchParams.get('companyId');
      if (!companyId) return NextResponse.json({ error: 'companyId é obrigatório' }, { status: 400 });

      // "Em aberto" = tudo que não é status de encerramento. A lista sai de
      // config_statuses (is_closed), porque status é configurável, MAIS os
      // rótulos fixos de lib/ticket-status.ts — "Mesclado" é o caso que
      // importa: chamado absorvido por outro não está em aberto, e não é um
      // status cadastrado na tela de configuração.
      const fechadosRes = await query(
        `SELECT label FROM public.config_statuses WHERE scope = 'ticket' AND is_closed = true`
      );
      const fechados = [
        ...new Set([...CLOSED_TICKET_STATUSES, ...fechadosRes.rows.map((r: any) => r.label)])
      ];

      const res = await query(
        `SELECT COUNT(*)::int AS count
           FROM public.tickets
          WHERE company_id = $1 AND (status IS NULL OR status <> ALL($2))`,
        [companyId, fechados]
      );
      return NextResponse.json({ count: res.rows[0]?.count || 0 });
    }

    if (action === 'internal-links') {
      const res = await query(
        `SELECT til.ticket_id, til.internal_ticket_id, it.status, it.internal_ticket_number
         FROM public.ticket_internal_links til
         JOIN public.internal_tickets it ON it.id = til.internal_ticket_id`
      );
      return NextResponse.json(res.rows);
    }
    
    if (action === 'teams') {
      // internal_teams não tem coluna member_ids — a relação é invertida,
      // vive em profiles.internal_team_ids (array, com índice GIN). Deriva
      // aqui pra manter o mesmo contrato {id, name, member_ids} que o
      // seletor "Atribuir por equipe" (tickets-view.tsx) já consome.
      const res = await query(
        `SELECT it.id, it.name,
                COALESCE(array_agg(p.id) FILTER (WHERE p.id IS NOT NULL), '{}') AS member_ids
         FROM public.internal_teams it
         LEFT JOIN public.profiles p ON it.id = ANY(p.internal_team_ids)
         GROUP BY it.id, it.name`
      );
      return NextResponse.json(res.rows.map(t => ({
        id: t.id,
        name: t.name,
        member_ids: t.member_ids || []
      })));
    }

    if (id) {
      // customer_name/assignee_name vêm no JOIN porque o consumidor
      // (TicketService.getById) os exibe direto — antes esse método passava
      // pelo shim, que fazia o mesmo join em `profiles`.
      const res = await query(
        `SELECT t.*,
                cust.name AS customer_name,
                asg.name AS assignee_name,
                (SELECT cs.id FROM public.chat_sessions cs WHERE cs.ticket_id = t.id ORDER BY cs.created_at DESC LIMIT 1) AS chat_session_id
         FROM public.tickets t
         LEFT JOIN public.profiles cust ON cust.id = t.customer_id
         LEFT JOIN public.profiles asg ON asg.id = t.assignee_id
         WHERE t.id = $1`,
        [id]
      );
      if (res.rowCount === 0) {
        return NextResponse.json({ error: 'Chamado não encontrado' }, { status: 404 });
      }
      const data = res.rows[0];
      if (isCompanyScopedActor(actor) && data.company_id !== actor.company_id) {
        return NextResponse.json({ error: 'Você não tem permissão para ver este chamado.' }, { status: 403 });
      }
      // search_vector (índice de busca, texto inteiro do chamado) não serve à tela.
      delete data.search_vector;
      return NextResponse.json({
        ...data,
        ticketId: data.number,
        ticketNumber: data.public_ticket_number,
        companyId: data.company_id,
        customerId: data.customer_id,
        createdBy: data.created_by || undefined,
        customerName: data.customer_name || undefined,
        assigneeName: data.assignee_name || undefined,
        // O spread acima só entrega snake_case (assignee_id/sub_status); a
        // interface Ticket lê camelCase. Sem estes dois apelidos o valor existe
        // no banco mas chega como `undefined` na tela — o responsável some da
        // tela de detalhe ("Não atribuído") logo depois de ser salvo, e cada
        // gravação seguinte registra de novo "Não atribuído -> Fulano" no
        // histórico, dando a impressão de que o save não funciona.
        assigneeId: data.assignee_id || undefined,
        subStatus: data.sub_status ?? null,
        employeeIds: data.employee_ids || [],
        attachments: data.attachments_data || [],
        chatSessionId: data.chat_session_id,
        queueId: data.queue_id,
        categoryId: data.category_id,
        requestTypeId: data.request_type_id,
        productId: data.product_id,
        mergedIntoId: data.merged_into_id,
        tags: data.tags || [],
        createdAt: data.created_at,
        updatedAt: data.updated_at
      });
    } else {
      // Obter todos os tickets que não estão concluídos/fechados. O
      // chat_session_id vinculado (ver saveTicketFromChatSession em
      // app/actions.ts) usa o índice idx_chat_sessions_ticket_id — permite à
      // tela de detalhe mostrar o histórico do chat ao vivo em vez de duplicar
      // o conteúdo em tickets.description.
      const chatSessionSelect = `(SELECT cs.id FROM public.chat_sessions cs WHERE cs.ticket_id = t.id ORDER BY cs.created_at DESC LIMIT 1) AS chat_session_id`;

      // Cliente/Funcionário: só chamado da própria empresa. Sem isto, chamado
      // de outra empresa não aparecia no filtro do client
      // (my-tickets/page.tsx), mas o servidor já tinha mandado a lista
      // inteira — bastava chamar a rota direto pra ver tudo.
      const params: any[] = [];
      const whereParts: string[] = [];
      if (!includeClosed) {
        params.push(...CLOSED_TICKET_STATUSES);
        whereParts.push(`t.status NOT IN (${CLOSED_TICKET_STATUSES.map((_, i) => `$${i + 1}`).join(',')})`);
      }
      if (isCompanyScopedActor(actor)) {
        params.push(actor.company_id);
        whereParts.push(`t.company_id = $${params.length}`);
      } else if (onlyMine) {
        params.push(actor.id);
        whereParts.push(`t.assignee_id = $${params.length}`);
      }
      const whereClause = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
      const ticketsRes = await query(
        `SELECT t.*, ${chatSessionSelect} FROM public.tickets t ${whereClause} ORDER BY t.created_at DESC`,
        params
      );

      const customerIds = [...new Set(ticketsRes.rows.map(t => t.customer_id).filter(Boolean))];
      const customerMap = new Map<string, string>();

      if (customerIds.length > 0) {
        const placeHolders = customerIds.map((_, i) => `$${i + 1}`).join(',');
        const customersRes = await query(
          `SELECT id, name FROM public.profiles WHERE id IN (${placeHolders})`,
          customerIds
        );
        customersRes.rows.forEach(c => customerMap.set(c.id, c.name));
      }

      // search_vector (índice de busca com o texto inteiro) quase dobrava o
      // tamanho da lista e nenhuma tela usa.
      for (const row of ticketsRes.rows) delete row.search_vector;
      const tickets = ticketsRes.rows.map(t => ({
        ...t,
        ticketId: t.number,
        ticketNumber: t.public_ticket_number,
        companyId: t.company_id,
        customerId: t.customer_id,
        createdBy: t.created_by || undefined,
        customerName: customerMap.get(t.customer_id),
        // Mesmo apelido do branch de chamado único acima — a lista alimenta o
        // modal de detalhe, então sem isto o modal abre já sem responsável.
        assigneeId: t.assignee_id || undefined,
        subStatus: t.sub_status ?? null,
        employeeIds: t.employee_ids || [],
        attachments: t.attachments_data || [],
        chatSessionId: t.chat_session_id,
        queueId: t.queue_id,
        categoryId: t.category_id,
        requestTypeId: t.request_type_id,
        productId: t.product_id,
        mergedIntoId: t.merged_into_id,
        tags: t.tags || [],
        createdAt: t.created_at,
        updatedAt: t.updated_at
      }));

      return NextResponse.json(tickets);
    }
  } catch (error: any) {
    console.error('Error in tickets GET:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action } = body;

    // Avaliação do chamado pelo cliente (Bom/Ruim + comentário obrigatório
    // "rating", comentário opcional) — pedido do usuário, 2026-10-07. Distinta
    // da pesquisa de satisfação da CONVERSA (chat_histories.rating): essa é
    // sobre o CHAMADO em si, só depois de Concluído, uma por chamado,
    // somente-inserção (migrations/ticket_evaluations.sql barra UPDATE/DELETE
    // no próprio banco — aqui só confere elegibilidade antes de tentar gravar).
    if (action === 'submit-evaluation') {
      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Sessão expirada. Faça login novamente.' }, { status: 401 });
      if (actor.role !== 'Cliente' && actor.role !== 'Funcionário') {
        return NextResponse.json({ error: 'Só o cliente pode avaliar o chamado.' }, { status: 403 });
      }

      const { ticketId, rating, comment } = body;
      if (!ticketId) return NextResponse.json({ error: 'ticketId é obrigatório.' }, { status: 400 });
      if (rating !== 'good' && rating !== 'bad') {
        return NextResponse.json({ error: 'Avaliação inválida — escolha Bom ou Ruim.' }, { status: 400 });
      }
      const trimmedComment = typeof comment === 'string' ? comment.trim().slice(0, 2000) : '';

      const ticketRes = await query(
        'SELECT status, customer_id, employee_ids, company_id FROM public.tickets WHERE id = $1',
        [ticketId]
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) return NextResponse.json({ error: 'Chamado não encontrado.' }, { status: 404 });

      // view_all_company_tickets não vem de getCurrentActionUser (ele serve a
      // rota inteira, a maioria das ações não precisa desse campo) — busca à
      // parte, só quando necessário.
      const flagRes = await query('SELECT view_all_company_tickets FROM public.profiles WHERE id = $1', [actor.id]);
      const viewAllCompanyTickets = !!flagRes.rows[0]?.view_all_company_tickets;
      const hasAccess = ticket.customer_id === actor.id
        || (ticket.employee_ids || []).includes(actor.id)
        || (viewAllCompanyTickets && ticket.company_id === actor.company_id);
      if (!hasAccess) {
        return NextResponse.json({ error: 'Você não tem permissão para avaliar este chamado.' }, { status: 403 });
      }
      if (ticket.status !== TicketStatus.CLOSED) {
        return NextResponse.json({ error: 'Só é possível avaliar um chamado Concluído.' }, { status: 422 });
      }

      try {
        const insertRes = await query(
          `INSERT INTO public.ticket_evaluations (ticket_id, customer_id, rating, comment)
           VALUES ($1, $2, $3, $4)
           RETURNING id, created_at`,
          [ticketId, actor.id, rating, trimmedComment || null]
        );
        logAudit({
          actorId: actor.id,
          actorName: actor.name || 'Cliente',
          action: 'create',
          entityType: 'ticket_evaluation',
          entityId: ticketId,
          entityLabel: `Chamado #${ticketId}`,
          changes: { rating, comment: trimmedComment || null }
        }).catch(() => {});
        return NextResponse.json({
          evaluation: {
            id: insertRes.rows[0].id,
            ticketId,
            rating,
            comment: trimmedComment || null,
            createdAt: insertRes.rows[0].created_at,
            customerName: actor.name
          }
        });
      } catch (err: any) {
        if (err?.code === '23505') {
          return NextResponse.json({ error: 'Este chamado já foi avaliado.' }, { status: 409 });
        }
        throw err;
      }
    }

    if (action === 'create') {
      const { ticket, userId } = body;

      if (!userId) {
        return NextResponse.json({ error: 'Sessão expirada. Faça login novamente.' }, { status: 401 });
      }

      // Certificar que o perfil existe no Postgres próprio
      const profileCheck = await query('SELECT role, company_id FROM public.profiles WHERE id = $1', [userId]);
      let userRole = 'Cliente';
      let companyId = ticket.companyId || '11111111-1111-4111-8111-111111111111';
      if (profileCheck.rowCount === 0) {
        // Caminho legado que cria um perfil na hora — registrado com o login da
        // sessão (user_creation_log), como todo caminho de criação de usuário.
        const creatorSession = await getCurrentActionUser();
        await withCreationContext(
          { actorId: creatorSession?.id || null, source: 'chamado-perfil-automatico', ...requestMeta(request) },
          (client) => client.query(
            `INSERT INTO public.profiles (id, email, name, role, company_id, password)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              userId,
              'auto-created@ticket.com',
              'Usuário Auto-criado',
              'Cliente',
              companyId,
              'auto-created-default-123'
            ]
          )
        );
      } else {
        userRole = profileCheck.rows[0].role;
        // Cliente/Funcionário: a empresa do chamado é SEMPRE a própria
        // empresa do perfil, nunca o `ticket.companyId` que vem do corpo da
        // requisição — sem isso, um Cliente podia registrar o próprio
        // chamado em nome de outra empresa (ou, faltando o campo, ele caía
        // sempre na empresa padrão do seed, mesmo pra quem é de outra
        // empresa). Administrador/Equipe continuam escolhendo a empresa
        // (tela mostra um seletor pra eles, ver new-ticket-modal.tsx).
        if (isCompanyScopedActor({ role: userRole })) {
          companyId = profileCheck.rows[0].company_id;
        }
      }

      // Mesma trava de colaboradores da edição (PUT, abaixo) — o client
      // (new-ticket-modal.tsx) já escopa por empresa, mas isso é só o
      // client; sem checar aqui, chamar a rota direto ainda vazaria o
      // chamado pra funcionário de outra empresa (employee_ids concede
      // visibilidade, ver app/api/search/route.ts).
      if (Array.isArray(ticket.employeeIds) && ticket.employeeIds.length > 0) {
        // role IN ('Funcionário', 'Cliente'): empresa que só tem a conta
        // "Cliente" (dono), sem nenhum sub-usuário Funcionário cadastrado,
        // não tinha NINGUÉM pra adicionar como colaborador — achado
        // 2026-11-05, chamado #6412 (DELTRACK RASTREADORES, só tem o
        // "Cliente" Luan, zero Funcionário). Colaborador é "contato da
        // empresa", e o Cliente é um contato tão válido quanto o Funcionário.
        const validRes = await query(
          `SELECT id FROM public.profiles WHERE id = ANY($1::uuid[]) AND role IN ('Funcionário', 'Cliente') AND company_id = $2`,
          [ticket.employeeIds, companyId]
        );
        const validIds = new Set(validRes.rows.map((r: any) => r.id));
        if (ticket.employeeIds.some((eid: string) => !validIds.has(eid))) {
          return NextResponse.json({ error: 'Um ou mais colaboradores não pertencem à empresa deste chamado.' }, { status: 400 });
        }
      }

      // Fila/Tipo de Solicitação/Produto obrigatórios na abertura (pedido do
      // usuário, 2026-10-20) — só pra quem abre pelo lado interno (Equipe/
      // Administrador/Time Interno): Cliente/Funcionário nem vê esses 3
      // campos no formulário (components/new-ticket-modal.tsx), de
      // propósito, pra não precisar entender a operação interna.
      const isStaffCreator = userRole !== 'Cliente' && userRole !== 'Funcionário';
      if (isStaffCreator && (!ticket.queueId || !ticket.requestTypeId || !ticket.productId)) {
        return NextResponse.json({ error: 'Fila, Tipo de Solicitação e Produto são obrigatórios para abrir o chamado.' }, { status: 400 });
      }

      // Anexo chega do client como data: URL e é gravado em disco aqui (ver
      // lib/services/attachment-storage.ts) — no banco fica só a URL curta.
      const ticketAttachments = await persistAttachments(ticket.attachments || []);
      // Imagem colada na descrição (base64 dentro do HTML) também vai pro
      // disco — ver externalizeInlineImages. Reaproveitado pelo ticket interno
      // automático do "Time Interno", mais abaixo.
      ticket.description = await externalizeInlineImages(ticket.description);

      const res = await query(
        `INSERT INTO public.tickets (title, description, status, priority, queue_id, category_id, request_type_id, product_id, tags, company_id, customer_id, created_by, attachments_data, employee_ids, assignee_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [
          ticket.title,
          ticket.description,
          ticket.status || 'Novo',
          ticket.priority || 'Baixa',
          ticket.queueId || null,
          ticket.categoryId || null,
          ticket.requestTypeId || null,
          ticket.productId || null,
          ticket.tags || [],
          companyId,
          ticket.customerId || userId,
          userId,
          JSON.stringify(ticketAttachments),
          ticket.employeeIds || [],
          // Quem abre o chamado já fica responsável por ele — pedido do usuário,
          // 2026-11-05: "hoje ele fica sem responsável". Só quando é a EQUIPE
          // quem abre (isStaffCreator) e ninguém escolheu outro responsável no
          // formulário; Cliente/Funcionário abrindo o próprio chamado nunca
          // vira responsável automaticamente (não são staff, não faz sentido).
          // Mesmo princípio já usado em app/api/chat-sessions/route.ts
          // (action=create-ticket, `session.assignee_id || actor.id`).
          ticket.assigneeId || (isStaffCreator ? userId : null)
        ]
      );

      const newTicket = res.rows[0];
      handleTicketCreated(newTicket);

      // "Novo chamado" só avisa a equipe quando o PRÓPRIO cliente abre o
      // chamado, pelo acesso de cliente (decisão do usuário, 2026-09-24) —
      // chamado aberto por analista/integração/conversa não notifica ninguém.
      // Quem é o cliente vem da sessão, não do `userId` do corpo: esse campo
      // é escolhido pelo client e serviria pra disparar o aviso em nome de
      // qualquer perfil. Mesma regra no polling do sino
      // (app/api/notifications/check/route.ts).
      const sessionActor = await getCurrentActionUser();
      if (isCompanyScopedActor(sessionActor)) {
        getTeamUserIds().then(teamIds => Promise.all(teamIds.filter(id => id !== userId).map(teamId => notifyUser(teamId, {
          // Nome do chamado no título, número no fim (2026-12-07).
          title: `Novo chamado: ${ticketHeadline(newTicket.title, ticketLabel(newTicket.public_ticket_number, newTicket.id))}`,
          body: `Chamado ${ticketLabel(newTicket.public_ticket_number, newTicket.id)}`,
          url: `/tickets?ticket=${newTicket.id}`,
          tag: `ticket_new:${newTicket.id}`
        })))).catch(err => console.error('[push] Falha ao notificar novo chamado:', err));
      }

      // REMOVIDO (2026-11-12, pedido do usuário): quando quem abria o chamado
      // era "Time Interno", nascia junto um ticket interno automático
      // (equipe "Desenvolvimento", vinculado ao chamado). Abrir chamado agora
      // é só abrir chamado — ticket interno é aberto de propósito, pelo
      // botão de Novo Ticket ou pela aba de tickets internos do chamado.
      // A herança de estrelas na abertura via chamado (parentTicketId) continua
      // em app/api/internal-tickets/route.ts.

      return NextResponse.json({ success: true, ticket: newTicket });
    }

    if (action === 'create-message') {
      const { message } = body;

      // Anexo chega do client como data: URL e é gravado em disco aqui (ver
      // lib/services/attachment-storage.ts) — no banco fica só a URL curta.
      const messageAttachments = await persistAttachments(message.attachments || []);
      message.text = await externalizeInlineImages(message.text);

      const res = await query(
        `INSERT INTO public.ticket_messages (id, ticket_id, author_id, content, created_at, is_visible_to_customer, type, attachments_data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          message.id || crypto.randomUUID(),
          message.ticketId,
          message.senderId || null,
          message.text,
          message.timestamp || new Date().toISOString(),
          message.isVisibleToCustomer !== false,
          message.type || 'text',
          JSON.stringify(messageAttachments)
        ]
      );
      
      await query(
        'UPDATE public.tickets SET updated_at = NOW() WHERE id = $1',
        [message.ticketId]
      );

      const newMessage = res.rows[0];
      if (newMessage.is_visible_to_customer && newMessage.type !== 'internal') {
        query('SELECT * FROM public.tickets WHERE id = $1', [message.ticketId])
          .then(ticketRes => {
            const relatedTicket = ticketRes.rows[0];
            handleTicketMessageCreated(newMessage, relatedTicket);
            if (relatedTicket) {
              const recipients = getTicketRecipients({
                assigneeId: relatedTicket.assignee_id,
                createdBy: relatedTicket.created_by,
                customerId: relatedTicket.customer_id,
                employeeIds: relatedTicket.employee_ids
              }, newMessage.author_id);
              pushToTicketRecipients(recipients, {
                title: `Atualização no chamado ${ticketLabel(relatedTicket.public_ticket_number, relatedTicket.id)}`,
                body: newMessage.content || relatedTicket.title,
                ticketId: relatedTicket.id,
                tag: `ticket_message:${newMessage.id}`
              });
            }
          })
          .catch(err => console.error('[automation] Falha ao buscar chamado para create-message:', err));
      }

      return NextResponse.json(res.rows[0]);
    }

    // Botão "Ciente" (pedido do usuário, 2026-11-04): a equipe marca a
    // mensagem do cliente/funcionário como vista sem precisar responder de
    // fato — serve pro caso do cliente só agradecer e o chamado ficar presa
    // no card "Chamados sem Resposta" do Dashboard à toa. Só equipe pode
    // marcar; toggle (marcar de novo desmarca). Só faz sentido em mensagem do
    // CLIENTE/FUNCIONÁRIO — mensagem da própria equipe não tem o que "dar
    // ciência" nela.
    if (action === 'acknowledge-message') {
      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Sessão expirada. Faça login novamente.' }, { status: 401 });
      if (actor.role === 'Cliente' || actor.role === 'Funcionário') {
        return NextResponse.json({ error: 'Só disponível para a equipe.' }, { status: 403 });
      }

      const { messageId } = body;
      if (!messageId) return NextResponse.json({ error: 'messageId é obrigatório' }, { status: 400 });

      const msgRes = await query(
        `SELECT m.id, m.acknowledged_at, p.role AS sender_role
           FROM public.ticket_messages m
           LEFT JOIN public.profiles p ON p.id = m.author_id
          WHERE m.id = $1`,
        [messageId]
      );
      if (msgRes.rowCount === 0) return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });
      const msg = msgRes.rows[0];
      if (msg.sender_role !== 'Cliente' && msg.sender_role !== 'Funcionário') {
        return NextResponse.json({ error: 'Só mensagens do cliente podem ser marcadas como "Ciente".' }, { status: 400 });
      }

      const toggledOn = !msg.acknowledged_at;
      const res = await query(
        `UPDATE public.ticket_messages
            SET acknowledged_at = $1, acknowledged_by = $2
          WHERE id = $3
          RETURNING acknowledged_at`,
        [toggledOn ? new Date().toISOString() : null, toggledOn ? actor.id : null, messageId]
      );
      return NextResponse.json({
        acknowledgedAt: res.rows[0].acknowledged_at,
        acknowledgedByName: toggledOn ? actor.name : null
      });
    }

    return NextResponse.json({ error: 'Action não suportada.' }, { status: 400 });
  } catch (error: any) {
    console.error('Error in tickets POST:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// NextRequest (e não Request) porque getTicketActor lê o cookie de sessão por
// request.cookies, que só existe no tipo do Next.
export async function PUT(request: NextRequest) {
  const actor = await getTicketActor(request);
  if (!actor) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  // canChangeTicketStatus() já inclui canWriteTickets() — quem só tem
  // tickets:status_change entra aqui, mas o laço abaixo barra qualquer
  // campo que não seja status/subStatus.
  if (!canChangeTicketStatus(actor)) {
    return NextResponse.json({ error: 'Você não tem permissão para editar chamados.' }, { status: 403 });
  }
  const hasFullWrite = canWriteTickets(actor);

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ error: 'ID do chamado é obrigatório' }, { status: 400 });
  }

  try {
    const ticket = await request.json();

    const oldRes = await query('SELECT * FROM public.tickets WHERE id = $1', [id]);
    const oldTicket = oldRes.rows[0];

    // Só barra quando o responsável MUDA de verdade: a tela reenvia o chamado
    // inteiro, com o responsável atual, em toda gravação.
    if ('assigneeId' in ticket && ticket.assigneeId !== undefined && oldTicket
        && (ticket.assigneeId || null) !== (oldTicket.assignee_id || null) && !canAssignTickets(actor)) {
      return NextResponse.json({ error: 'Você não tem permissão para trocar o responsável do chamado.' }, { status: 403 });
    }

    // Status/sub-status contra o cadastro ATUAL de config_statuses — achado
    // em 2026-09-30: esta rota nunca validou o valor (tickets.status é TEXT
    // livre, sem CHECK/FK), diferente da API de integração externa
    // (app/api/integrations/v1/tickets/route.ts), que já faz essa checagem.
    // Depois de remover o status "Fechado" do cadastro (merge_fechado_into_concluido.sql,
    // 2026-09-29), chamados continuaram nascendo com status='Fechado' em
    // produção — rastreado a uma aba com o dropdown carregado ANTES da
    // remoção (a lista fica em memória no React, não é revalidada sozinha):
    // sem essa trava, o servidor aceitava o valor obsoleto de bom grado.
    if ('status' in ticket && ticket.status) {
      const statusCatalogRes = await query(
        `SELECT id, label, parent_status_id FROM public.config_statuses WHERE scope = 'ticket'`
      );
      const statusCatalog = statusCatalogRes.rows;
      const statusRow = statusCatalog.find((s: any) => s.label === ticket.status && !s.parent_status_id);
      if (!statusRow) {
        return NextResponse.json(
          { error: `O status "${ticket.status}" não existe mais em Configurações. Atualize a página (F5) e tente de novo.` },
          { status: 400 }
        );
      }
      if ('subStatus' in ticket && ticket.subStatus) {
        const subRow = statusCatalog.find((s: any) => s.label === ticket.subStatus && s.parent_status_id === statusRow.id);
        if (!subRow) {
          return NextResponse.json(
            { error: `O sub-status "${ticket.subStatus}" não existe mais em Configurações (ou não pertence a "${ticket.status}"). Atualize a página (F5) e tente de novo.` },
            { status: 400 }
          );
        }
      }
    }

    // SET dinâmico a partir das chaves REALMENTE enviadas. É o que reproduz a
    // semântica que o shim tinha e que a tela de detalhe depende:
    //   chave ausente  -> coluna não é tocada
    //   valor null/''  -> coluna é LIMPA
    // A versão anterior usava COALESCE em tudo, o que tornava impossível
    // desmarcar categoria, fila, produto ou sub-status — o valor antigo
    // voltava sozinho.
    //
    // Quem chama é TicketService.update, sempre com o objeto INTEIRO do
    // chamado (spread `...ticket`) — nunca só o campo editado. Ou seja: toda
    // gravação passa por aqui com title/description/status/priority juntos,
    // mesmo quando o usuário só trocou o responsável ou escreveu uma nota.
    // Qualquer regra nova neste laço tem que aguentar esse cenário.
    // Imagem colada na descrição (base64 dentro do HTML) vai pro disco antes de
    // gravar — ver externalizeInlineImages. Como toda gravação manda o chamado
    // inteiro (comentário acima), uma descrição ANTIGA que ainda tenha base64
    // também é convertida no primeiro salvamento depois desta mudança.
    if (typeof ticket.description === 'string') {
      ticket.description = await externalizeInlineImages(ticket.description);
    }

    const FIELDS: Record<string, string> = {
      title: 'title',
      description: 'description',
      status: 'status',
      subStatus: 'sub_status',
      priority: 'priority',
      companyId: 'company_id',
      customerId: 'customer_id',
      assigneeId: 'assignee_id',
      queueId: 'queue_id',
      categoryId: 'category_id',
      requestTypeId: 'request_type_id',
      productId: 'product_id',
      tags: 'tags',
      employeeIds: 'employee_ids'
    };
    // tags e employeeIds são arrays: [] é lista vazia legítima, nunca NULL.
    const ARRAY_FIELDS = new Set(['tags', 'employeeIds']);
    // Colunas NOT NULL no banco (conferido em information_schema): string vazia
    // é valor VÁLIDO e precisa ser gravada como '' — 21 dos 38 chamados em
    // produção têm description = ''. Traduzir '' para NULL aqui derrubava o
    // save inteiro com "null value in column violates not-null constraint",
    // quebrando trocar responsável e responder no chamado (o campo ia junto no
    // spread do objeto, mesmo sem ninguém ter editado a descrição).
    const NOT_NULL_FIELDS = new Set(['title', 'description', 'status', 'priority']);

    // Colaboradores (employeeIds) só podem ser Funcionário da MESMA empresa
    // do chamado — achado 2026-09-30: o seletor no client (ticket-detail-modal.tsx)
    // listava funcionário de qualquer empresa-cliente, e como employee_ids
    // concede visibilidade do chamado (ver app/api/search/route.ts, `$1 = ANY
    // (employee_ids)`), isso não era só cosmético — vazava o chamado pra
    // funcionário de OUTRA empresa se alguém chamasse a rota direto. A empresa
    // de referência é a EFETIVA desta gravação: se `companyId` está mudando
    // no mesmo payload, usa o valor novo; senão, a que já está no banco.
    if (Array.isArray(ticket.employeeIds) && ticket.employeeIds.length > 0) {
      const effectiveCompanyId = 'companyId' in ticket && ticket.companyId !== undefined
        ? (ticket.companyId || null)
        : (oldTicket?.company_id || null);
      if (!effectiveCompanyId) {
        return NextResponse.json({ error: 'Chamado sem empresa definida — não é possível adicionar colaboradores.' }, { status: 400 });
      }
      // role IN ('Funcionário', 'Cliente') — ver comentário equivalente na
      // criação (action=create), acima: empresa sem nenhum Funcionário
      // cadastrado (só a conta "Cliente") precisa poder vincular essa conta
      // como colaborador também.
      const validRes = await query(
        `SELECT id FROM public.profiles WHERE id = ANY($1::uuid[]) AND role IN ('Funcionário', 'Cliente') AND company_id = $2`,
        [ticket.employeeIds, effectiveCompanyId]
      );
      const validIds = new Set(validRes.rows.map((r: any) => r.id));
      const invalid = ticket.employeeIds.filter((eid: string) => !validIds.has(eid));
      if (invalid.length > 0) {
        return NextResponse.json({ error: 'Um ou mais colaboradores não pertencem à empresa deste chamado.' }, { status: 400 });
      }
    }

    const sets: string[] = [];
    const params: any[] = [];
    for (const [key, column] of Object.entries(FIELDS)) {
      if (!(key in ticket) || ticket[key] === undefined) continue;
      const raw = ticket[key];
      const isStatusField = key === 'status' || key === 'subStatus';

      // Quem só tem tickets:status_change (sem tickets:write) não pode
      // alterar NENHUM outro campo — mas quem chama manda o objeto INTEIRO
      // do chamado (ver comentário acima), então título/prioridade/etc.
      // chegam aqui com o valor ATUAL, sem ninguém ter mexido. Só barra de
      // verdade quando o valor enviado é DIFERENTE do que já está gravado.
      if (!hasFullWrite && !isStatusField) {
        const oldValue = oldTicket?.[column];
        const changed = ARRAY_FIELDS.has(key)
          ? JSON.stringify(raw ?? []) !== JSON.stringify(oldValue ?? [])
          : (raw === '' ? null : (raw ?? null)) !== (oldValue ?? null);
        if (changed) {
          return NextResponse.json({ error: 'Você só tem permissão para alterar o status deste chamado.' }, { status: 403 });
        }
        continue;
      }

      if (ARRAY_FIELDS.has(key)) {
        params.push(raw ?? []);
      } else if (NOT_NULL_FIELDS.has(key)) {
        // null/undefined aqui só pode ser lixo do client: ignora o campo em vez
        // de estourar a constraint — a coluna fica com o valor que já tinha.
        if (raw === null) continue;
        params.push(raw);
      } else {
        // Chaves estrangeiras e sub-status: '' vindo de um <select> vazio
        // significa "desmarcar", e aí NULL é o valor certo.
        params.push(raw === '' ? null : (raw ?? null));
      }
      sets.push(`${column} = $${params.length}`);
    }

    if (sets.length === 0) {
      return NextResponse.json({ error: 'Nenhum campo informado.' }, { status: 400 });
    }

    sets.push('updated_at = NOW()');
    // Usado só pelo polling de notificações (app/api/notifications/check),
    // pra não avisar o próprio usuário de uma edição que ele mesmo fez
    // (fechou o chamado, se auto-atribuiu, etc.).
    sets.push(`updated_by = $${params.length + 1}`);
    params.push(actor.id);
    params.push(id);

    const updateRes = await query(
      `UPDATE public.tickets SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params
    );

    if (updateRes.rowCount === 0) {
      return NextResponse.json({ error: 'Chamado não encontrado.' }, { status: 404 });
    }

    const newTicket = updateRes.rows[0];
    handleTicketUpdated(oldTicket, newTicket);

    // Chamados e tickets internos vinculados devem ter a mesma quantidade
    // de estrelas (pedido do usuário, 2026-10-20) — reflete em todo ticket
    // interno já vinculado sempre que a prioridade aparecer no payload
    // (seguro mesmo sem ter mudado de verdade: a própria função só toca
    // quem estiver de fato fora de sincronia).
    if ('priority' in ticket && ticket.priority) {
      cascadePriorityFromTicket(id, newTicket.priority, { id: actor.id, name: actor.name }).catch(err =>
        console.error('[priority-sync] Falha ao sincronizar prioridade do chamado pros tickets internos vinculados:', err)
      );
    }

    // Edição de campo (status, prioridade, responsável etc.) não gera push:
    // quem editou já vê a confirmação visual na própria tela (flashSaved em
    // ticket-detail-modal.tsx), e um aviso genérico "Chamado atualizado" pros
    // demais é ruído — quem precisa saber de verdade (nova mensagem, chamado
    // encerrado, chamado atribuído a você) continua avisado por outros
    // caminhos (create-message acima, e o polling de notificações).

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Error in tickets PUT:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await getTicketActor(request);
  if (!actor) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });

  try {
    const { ids, updates } = await request.json();

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'IDs dos chamados são obrigatórios.' }, { status: 400 });
    }

    // Diferente do PUT único, `updates` aqui já é PARCIAL de propósito (quem
    // chama — botão de status em massa, drag-and-drop do Kanban, transferir,
    // etc. — só manda as chaves que quer mudar). Então dá pra checar direto:
    // se for status/subStatus só, tickets:status_change basta; qualquer
    // outra chave junto exige tickets:write de verdade.
    const updateKeys = Object.keys(updates || {});
    const touchesOnlyStatus = updateKeys.length > 0 && updateKeys.every(k => k === 'status' || k === 'subStatus');
    const authorized = touchesOnlyStatus ? canChangeTicketStatus(actor) : canWriteTickets(actor);
    if (!authorized) {
      return NextResponse.json({ error: 'Você não tem permissão para editar chamados.' }, { status: 403 });
    }
    if (updates.assigneeId !== undefined && !canAssignTickets(actor)) {
      return NextResponse.json({ error: 'Você não tem permissão para trocar o responsável do chamado.' }, { status: 403 });
    }

    const setClauses: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;
    
    if (updates.assigneeId !== undefined) {
      setClauses.push(`assignee_id = $${paramIndex}`);
      params.push(updates.assigneeId || null);
      paramIndex++;
    }
    
    if (updates.status !== undefined) {
      setClauses.push(`status = $${paramIndex}`);
      params.push(updates.status);
      paramIndex++;
      // Igual ao caminho manual único (ticket-detail-modal, que sempre
      // zera subStatus junto de qualquer troca de status): sem isso, um
      // chamado ficava com sub_status de um status pai antigo depois de
      // uma mudança de status em massa, combinação que a UI normal nunca
      // produz sozinha.
      if (updates.subStatus !== undefined) {
        setClauses.push(`sub_status = $${paramIndex}`);
        params.push(updates.subStatus || null);
        paramIndex++;
      } else {
        setClauses.push(`sub_status = NULL`);
      }
    }

    if (updates.title !== undefined) {
      setClauses.push(`title = $${paramIndex}`);
      params.push(updates.title);
      paramIndex++;
    }
    
    if (updates.priority !== undefined) {
      setClauses.push(`priority = $${paramIndex}`);
      params.push(updates.priority);
      paramIndex++;
    }
    
    if (updates.tags !== undefined) {
      setClauses.push(`tags = $${paramIndex}`);
      params.push(updates.tags);
      paramIndex++;
    }
    
    if (setClauses.length === 0) {
      return NextResponse.json({ error: 'Nenhuma alteração informada.' }, { status: 400 });
    }

    setClauses.push(`updated_at = NOW()`);
    // Mesmo motivo do PUT único: exclui o autor da notificação no polling.
    setClauses.push(`updated_by = $${paramIndex}`);
    params.push(actor.id);
    paramIndex++;

    const idParamsStart = paramIndex;
    const idPlaceholders = ids.map((_, i) => `$${idParamsStart + i}`).join(',');
    params.push(...ids);

    const selectIdPlaceholders = ids.map((_: any, i: number) => `$${i + 1}`).join(',');
    const oldRes = await query(`SELECT * FROM public.tickets WHERE id IN (${selectIdPlaceholders})`, ids);
    const oldById = new Map(oldRes.rows.map((r: any) => [r.id, r]));

    const sql = `
      UPDATE public.tickets
      SET ${setClauses.join(', ')}
      WHERE id IN (${idPlaceholders})
      RETURNING *
    `;

    const updateRes = await query(sql, params);
    // Mesmo raciocínio do PUT único acima: edição em massa já mostra
    // confirmação visual pra quem fez (toasts em tickets-view.tsx) — sem
    // push genérico de "Chamado atualizado" pra cada um dos chamados afetados.
    for (const newTicket of updateRes.rows) {
      handleTicketUpdated(oldById.get(newTicket.id), newTicket);
    }

    // Prioridade em massa — mesma sincronização do PUT único, pra cada
    // chamado afetado (ver lib/services/priority-sync-service.ts).
    if (updates.priority !== undefined) {
      Promise.all(updateRes.rows.map((t: any) => cascadePriorityFromTicket(t.id, t.priority, { id: actor.id, name: actor.name })))
        .catch(err => console.error('[priority-sync] Falha ao sincronizar prioridade em massa pros tickets internos vinculados:', err));
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('Error in tickets PATCH:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
