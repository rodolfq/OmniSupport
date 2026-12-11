import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { query, pool } from '@/lib/db';
import { logAudit } from '@/lib/audit-log';
import { verifyJWT } from '@/lib/jwt';
import { emitChatEvent, emitSessionsChanged, excludeActiveViewers, emitInternalChatEvent } from '@/lib/chat-events';
import { notifyUser } from '@/lib/services/push-service';
import { getChatRecipientIds, isTeamRole } from '@/lib/services/notification-recipients';
import { resolveCombinedQueuePool, pickNextQueueAssignee, dispatchPendingChatSessions, RoutingQueue } from '@/lib/services/queue-routing';
import { transcribeMessageAudio, isAudioAttachment, isTranscriptionEnabled } from '@/lib/services/transcription-service';
import { Attachment } from '@/lib/types';
import { runExclusive } from '@/lib/key-mutex';
import { canForceOthersOffline } from '@/lib/services/presence-authorization';
import { isStalePresence } from '@/lib/presence';
import { persistAttachments } from '@/lib/services/attachment-storage';
import { resolveReplyQuote } from '@/lib/services/chat-reply';
import { getOrGenerateChatSummary, ChatSummaryNotFoundError, ChatSummaryGenerationError } from '@/lib/services/chat-summary-service';
import { AssistantNotConfiguredError, parseGroqRetryWait } from '@/lib/groq-client';
import { normalizeBrazilianPhoneDigits } from '@/lib/utils';
import { isCrisisModeEnabled, recordCrisisModeMessage } from '@/lib/services/crisis-mode-service';
import { getCurrentActionUser, getActorEffectivePermissions } from '@/lib/server-auth';
import { unaccentCol, likeTerm } from '@/lib/sql-unaccent';

function normalizePhone(value?: string | null): string {
  return (value || '').replace(/\D/g, '');
}

function phoneLookupVariants(phone?: string | null): string[] {
  const digits = normalizeBrazilianPhoneDigits(normalizePhone(phone));
  if (!digits) return [];
  const variants = new Set<string>([digits]);
  if (digits.startsWith('55') && digits.length > 11) {
    variants.add(digits.slice(2));
  } else if (digits.length <= 11) {
    variants.add(`55${digits}`);
  }
  return [...variants];
}

// Achado em 2026-09-23 (varredura de permissões): todas as ações de Chat
// Interno abaixo (listar/ler salas, criar/mandar mensagem, digitando,
// reação) só exigiam sessão válida — CHAT_INTERNAL_VIEW só era checado no
// CLIENTE (redirect da tela). Qualquer papel autenticado, incluindo
// Cliente/Funcionário, conseguia criar sala e mandar mensagem chamando a
// rota direto.
async function temPermissaoChatInterno(user: { id: string; role?: string } | null | undefined): Promise<boolean> {
  if (!user?.id) return false;
  if (user.role === 'Administrador') return true;
  const permissions = await getActorEffectivePermissions(user.id);
  return permissions.includes('chat:internal');
}

// Quem pode ler o histórico de uma conversa a partir da tela de um chamado.
// Equipe/Administrador/Time Interno: qualquer uma. Cliente/Funcionário: só a
// própria conversa, ou a de um chamado que já enxerga (dono, funcionário com
// acesso, ou toda a empresa quando tem "ver todos os chamados da empresa") —
// a mesma regra de visibilidade do próprio chamado.
async function canReadChatSessionFromTicket(
  actor: { id: string; role?: string; company_id?: string | null } | null,
  sessionId: string
): Promise<boolean> {
  if (!actor?.id) return false;
  if (isTeamRole(actor.role)) return true;
  const res = await query(
    `SELECT 1
       FROM public.chat_sessions s
      WHERE s.id = $1
        AND (
          s.customer_id = $2
          OR EXISTS (
            SELECT 1 FROM public.tickets t
             WHERE t.chat_session_id = s.id
               AND (
                 t.customer_id = $2
                 OR $2 = ANY(COALESCE(t.employee_ids, '{}'))
                 OR (t.company_id IS NOT NULL AND t.company_id = $3
                     AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = $2 AND p.view_all_company_tickets))
               )
          )
        )
      LIMIT 1`,
    [sessionId, actor.id, actor.company_id || null]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  try {
    // Auditoria de permissões (2026-12-11): várias leituras desta rota só
    // exigiam sessão válida — um Cliente logado recebia TODAS as conversas do
    // sistema com as mensagens (action=sessions), o histórico de status da
    // equipe, o cadastro por telefone e os atendimentos de qualquer empresa.
    // Agora quem não é da equipe só alcança o que a área do cliente usa, e
    // sempre recortado ao próprio usuário/empresa; o resto devolve 403.
    const viewer = await getCurrentActionUser();
    if (!viewer) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
    const viewerIsTeam = isTeamRole(viewer.role);
    const CUSTOMER_GET_ACTIONS = new Set([
      'sessions', 'session-messages', 'ticket-sessions', 'chat-message-history',
      'previous-histories', 'histories-by-company', 'sessions-by-company',
      'analyst-status', 'absence-reasons',
    ]);
    if (!viewerIsTeam && !CUSTOMER_GET_ACTIONS.has(action || '')) {
      return NextResponse.json({ error: 'Sem permissão.' }, { status: 403 });
    }
    if (!viewerIsTeam && (action === 'histories-by-company' || action === 'sessions-by-company')) {
      if (!viewer.company_id || searchParams.get('companyId') !== viewer.company_id) {
        return NextResponse.json({ error: 'Sem permissão.' }, { status: 403 });
      }
    }
    if (!viewerIsTeam && action === 'previous-histories') {
      // Cliente só vê os próprios atendimentos: o filtro por telefone
      // alcançaria conversa de outra pessoa com o mesmo número.
      searchParams.set('customerId', viewer.id);
      searchParams.delete('customerPhone');
    }

    if (action === 'sessions') {
      // Cliente/Funcionário: só as próprias conversas (o widget do cliente
      // escolhe a dele por customerId).
      const ownOnly = viewerIsTeam ? null : viewer.id;
      // Obter todas as sessões e suas respectivas mensagens.
      // Sessões cujo "telefone" tem mais dígitos do que um número real (E.164, até 15)
      // são resquícios de mensagens de grupo/broadcast processadas por engano no passado.
      // openOnly=1 (widget de chat): só conversa aberta ou encerrada ainda na
      // janela da pesquisa — as únicas que o widget mostra. Sem isso, cada
      // recarga do widget (a cada 30 s, a cada evento em tempo real e a cada
      // "Finalizar", em cada analista conectado) baixava TODAS as conversas
      // já existentes (2026-11-13). A Central de Atendimento não manda o
      // parâmetro: ela lista as encerradas em "Registros".
      const openOnly = searchParams.get('openOnly') === '1';
      const sessionsRes = await query(
        `SELECT * FROM public.chat_sessions
         WHERE (customer_phone IS NULL OR length(regexp_replace(customer_phone, '\\D', '', 'g')) <= 15)
           ${openOnly ? `AND (status <> 'closed' OR (awaiting_survey_until IS NOT NULL AND awaiting_survey_until > NOW()))` : ''}
           ${ownOnly ? 'AND customer_id = $1' : ''}
         ORDER BY COALESCE(last_message_at, updated_at, created_at) DESC`,
        ownOnly ? [ownOnly] : []
      );

      // "Entregue" (2o check, cinza): marca só pra quem de fato é parte da
      // conversa (cliente dono, ou analista responsável) — evita marcar
      // "entregue" pra todo mundo do time só porque o painel de fila listou
      // a sessão. `userId` é opcional (rotas antigas/scripts continuam
      // funcionando sem isso, só sem o efeito colateral de entrega).
      // Cliente só marca "entregue" como ele mesmo (o userId vinha do navegador).
      const deliveredForUserId = ownOnly || searchParams.get('userId');
      if (deliveredForUserId) {
        await query(
          `UPDATE public.chat_messages m
           SET delivered_by = array_append(m.delivered_by, $1::uuid)
           FROM public.chat_sessions s
           WHERE m.session_id = s.id
             AND (s.customer_id = $1::uuid OR s.assignee_id = $1::uuid)
             -- Conversa encerrada não precisa mais de "entregue": sem este
             -- filtro o UPDATE varria o histórico inteiro do analista a cada
             -- recarga da lista (2026-11-13).
             AND s.status <> 'closed'
             AND m.sender_id IS DISTINCT FROM $1
             AND NOT ($1::uuid = ANY(m.delivered_by))`,
          [deliveredForUserId]
        );
      }

      // Conversas fechadas já têm o histórico salvo em chat_histories (texto) e não
      // aparecem na fila/lista ativa — não há motivo para reenviar seus anexos (áudio/
      // imagem em base64) a cada polling do widget de chat. Exceção: enquanto a janela
      // da pesquisa de satisfação estiver aberta, a sessão fechada ainda precisa expor
      // a mensagem de encerramento (e uma eventual resposta "1"/"0") no widget.
      //
      // Widget (openOnly=1, 2026-12-08 — lentidão em produção): as conversas
      // encerradas na janela da pesquisa (até 24h) eram ~95% de cada resposta
      // (83 encerradas x 13 abertas, ~1,1 MB), mandadas a TODO analista a cada
      // recarga — 6,5 GB num dia. A lista do analista nem mostra conversa
      // encerrada; as mensagens dela só servem ao cliente dono (responder a
      // pesquisa) e ao responsável (que pode estar com ela aberta logo depois
      // de finalizar). Para os demais, a sessão vem sem mensagens. A Central
      // (sem openOnly) continua recebendo tudo, como antes.
      const surveyViewer = openOnly ? await getCurrentActionUser() : null;
      const messagesRes = await query(
        `SELECT m.*, COALESCE(r.reactions, '[]'::json) AS reactions
         FROM public.chat_messages m
         JOIN public.chat_sessions s ON s.id = m.session_id
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object('userId', mr.user_id, 'emoji', mr.emoji)) AS reactions
           FROM public.chat_message_reactions mr
           WHERE mr.message_id = m.id
         ) r ON true
         WHERE (s.status != 'closed'
            OR (s.awaiting_survey_until IS NOT NULL AND s.awaiting_survey_until > NOW()
                AND ($1::uuid IS NULL OR s.customer_id = $1::uuid OR s.assignee_id = $1::uuid)))
         ${ownOnly ? `AND s.customer_id = $2::uuid AND m.type NOT IN ('internal', 'system_log')` : ''}
         ORDER BY m.created_at ASC`,
        ownOnly
          ? [openOnly ? (surveyViewer?.id ?? '00000000-0000-0000-0000-000000000000') : null, ownOnly]
          : [openOnly ? (surveyViewer?.id ?? '00000000-0000-0000-0000-000000000000') : null]
      );

      const messagesBySession = new Map<string, any[]>();
      messagesRes.rows.forEach(m => {
        const arr = messagesBySession.get(m.session_id) || [];
        arr.push({
          id: m.id,
          senderId: m.sender_id,
          senderName: m.sender_name,
          text: m.text,
          timestamp: m.created_at,
          type: m.type,
          metadata: m.metadata,
          readBy: m.read_by || [],
          deliveredBy: m.delivered_by || [],
          whatsappStatus: m.whatsapp_status || undefined,
          whatsappError: m.whatsapp_error || undefined,
          // Só as que o Pyvon conhece podem ser citadas (ver ChatMessage.pyvonQuotable)
          pyvonQuotable: !!m.pyvon_message_id,
          reactions: m.reactions || [],
          isEdited: !!m.edited_at,
          editedAt: m.edited_at,
          isDeleted: !!m.deleted_at,
          deletedAt: m.deleted_at,
          attachments: m.metadata?.attachments || []
        });
        messagesBySession.set(m.session_id, arr);
      });

      const sessions = sessionsRes.rows.map(s => ({
        id: s.id,
        customerId: s.customer_id,
        customerName: s.customer_name,
        customerPhone: s.customer_phone,
        assigneeId: s.assignee_id,
        queueId: s.queue_id,
        status: s.status,
        ticketId: s.ticket_id,
        ticketNumber: s.ticket_number,
        startedAt: s.created_at,
        lastMessageAt: s.last_message_at || s.created_at,
        awaitingSurveyUntil: s.awaiting_survey_until,
        tags: s.tags || [],
        channel: s.channel || undefined,
        messages: messagesBySession.get(s.id) || []
      }));

      return NextResponse.json(sessions);
    }

    if (action === 'sessions-summary') {
      // Versão leve de `sessions`: sem o array de mensagens completo (que inclui
      // anexos em base64) — pensada para a lista de conversas em conexões
      // móveis, onde baixar o histórico inteiro de toda sessão aberta a cada
      // poll é desnecessário. Mensagens completas continuam vindo só da ação
      // `sessions` (ou do SSE), buscadas quando uma conversa é de fato aberta.
      const sessionsRes = await query(
        `SELECT * FROM public.chat_sessions
         WHERE customer_phone IS NULL OR length(regexp_replace(customer_phone, '\\D', '', 'g')) <= 15
         ORDER BY COALESCE(last_message_at, updated_at, created_at) DESC`
      );

      const lastMessagesRes = await query(
        `SELECT DISTINCT ON (session_id) session_id, id, sender_id, sender_name, text, type, created_at
         FROM public.chat_messages
         ORDER BY session_id, created_at DESC`
      );
      const lastMessageBySession = new Map(lastMessagesRes.rows.map(m => [m.session_id, m]));

      const sessions = sessionsRes.rows.map(s => {
        const lastMessage = lastMessageBySession.get(s.id);
        return {
          id: s.id,
          customerId: s.customer_id,
          customerName: s.customer_name,
          customerPhone: s.customer_phone,
          assigneeId: s.assignee_id,
          queueId: s.queue_id,
          status: s.status,
          ticketId: s.ticket_id,
          ticketNumber: s.ticket_number,
          startedAt: s.created_at,
          lastMessageAt: s.last_message_at || s.created_at,
          awaitingSurveyUntil: s.awaiting_survey_until,
          tags: s.tags || [],
          channel: s.channel || undefined,
          lastMessage: lastMessage ? {
            id: lastMessage.id,
            senderId: lastMessage.sender_id,
            senderName: lastMessage.sender_name,
            text: lastMessage.text,
            timestamp: lastMessage.created_at,
            type: lastMessage.type
          } : null
        };
      });

      return NextResponse.json(sessions);
    }

    if (action === 'session-messages') {
      // Histórico ao vivo de UMA sessão específica, pra tela de detalhe do
      // chamado vinculado (ver chatSessionId em app/api/tickets/route.ts) —
      // ao contrário de `sessions`, inclui as mensagens mesmo com a sessão
      // fechada, já que aqui o objetivo é exatamente ver o que já aconteceu.
      const sessionId = searchParams.get('sessionId');
      if (!sessionId) return NextResponse.json({ error: 'sessionId é obrigatório' }, { status: 400 });

      // Antes qualquer sessão logada lia QUALQUER conversa por id (e as notas
      // internas junto). Agora vale a mesma regra do chamado (ver helper acima).
      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
      if (!(await canReadChatSessionFromTicket(actor, sessionId))) {
        return NextResponse.json({ error: 'Sem permissão para ver esta conversa.' }, { status: 403 });
      }
      const isTeam = isTeamRole(actor.role);

      const sessionRes = await query(
        `SELECT id, customer_name, customer_phone, status, created_at, last_message_at
         FROM public.chat_sessions WHERE id = $1`,
        [sessionId]
      );
      const session = sessionRes.rows[0];
      if (!session) return NextResponse.json({ error: 'Sessão não encontrada' }, { status: 404 });

      // Nota interna e log de sistema são da equipe: quem é da empresa-cliente
      // vê só a conversa de verdade.
      const messagesRes = await query(
        `SELECT * FROM public.chat_messages
          WHERE session_id = $1 ${isTeam ? '' : "AND type NOT IN ('internal', 'system_log')"}
          ORDER BY created_at ASC`,
        [sessionId]
      );

      return NextResponse.json({
        session: {
          id: session.id,
          customerName: session.customer_name,
          customerPhone: session.customer_phone,
          status: session.status,
          startedAt: session.created_at,
          lastMessageAt: session.last_message_at || session.created_at
        },
        messages: messagesRes.rows.map(m => ({
          id: m.id,
          senderId: m.sender_id,
          senderName: m.sender_name,
          text: m.text,
          timestamp: m.created_at,
          type: m.type,
          attachments: m.metadata?.attachments || []
        }))
      });
    }

    if (action === 'ticket-sessions') {
      // Lista (sem mensagens) das conversas vinculadas a um chamado: a conversa
      // de origem, as dos chamados mesclados nele e as que apontam pra ele.
      // As mensagens só são buscadas quando uma conversa é aberta
      // (action=session-messages).
      const ticketId = searchParams.get('ticketId');
      if (!ticketId) return NextResponse.json({ error: 'ticketId é obrigatório' }, { status: 400 });

      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });

      const ticketRes = await query(
        `SELECT id, customer_id, company_id, employee_ids FROM public.tickets WHERE id = $1`,
        [ticketId]
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) return NextResponse.json({ error: 'Chamado não encontrado.' }, { status: 404 });

      if (!isTeamRole(actor.role)) {
        const viewAll = (await query(`SELECT view_all_company_tickets FROM public.profiles WHERE id = $1`, [actor.id])).rows[0]?.view_all_company_tickets;
        const canSee =
          ticket.customer_id === actor.id ||
          (ticket.employee_ids || []).includes(actor.id) ||
          (!!viewAll && !!ticket.company_id && ticket.company_id === actor.company_id);
        if (!canSee) return NextResponse.json({ error: 'Sem permissão para ver este chamado.' }, { status: 403 });
      }

      const sessionsRes = await query(
        `SELECT s.id, s.customer_name, s.customer_phone, s.channel, s.status, s.ticket_number,
                s.created_at, s.last_message_at, p.name AS assignee_name,
                (SELECT COUNT(*)::int FROM public.chat_messages m
                  WHERE m.session_id = s.id AND m.type NOT IN ('internal', 'system_log', 'system')) AS message_count
           FROM public.chat_sessions s
           LEFT JOIN public.profiles p ON p.id = s.assignee_id
          WHERE s.id IN (SELECT chat_session_id FROM public.tickets
                          WHERE (id = $1 OR merged_into_id = $1) AND chat_session_id IS NOT NULL)
             OR s.ticket_id = $1
          ORDER BY s.created_at DESC`,
        [ticketId]
      );

      return NextResponse.json(sessionsRes.rows.map(s => ({
        id: s.id,
        customerName: s.customer_name,
        customerPhone: s.customer_phone,
        channel: s.channel || undefined,
        status: s.status,
        conversationNumber: s.ticket_number,
        assigneeName: s.assignee_name,
        startedAt: s.created_at,
        lastMessageAt: s.last_message_at || s.created_at,
        messageCount: s.message_count
      })));
    }

    if (action === 'sessions-for-ticket-link') {
      // Candidatas do "Vincular conversa" DENTRO do chamado (aba Conversa): sem
      // busca, as conversas da EMPRESA do chamado (contato do chamado, funcionários
      // dele, qualquer contato da empresa); com busca (2+ letras / 4+ dígitos), qualquer
      // conversa por nome, empresa, telefone ou nº do chamado — o caso "o cliente
      // ligou de outro número" — com as da empresa do chamado primeiro. Só metadados
      // (nada de mensagem). Mesma autorização de 'link-ticket'.
      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
      if (!isTeamRole(actor.role)) {
        return NextResponse.json({ error: 'Sem permissão para vincular conversas a chamados.' }, { status: 403 });
      }
      if (actor.role !== 'Administrador') {
        const permissions = await getActorEffectivePermissions(actor.id);
        if (!permissions.includes('tickets:link_chat') && !permissions.includes('tickets:outside_queue')) {
          return NextResponse.json({ error: 'Sem permissão para vincular conversas a chamados.' }, { status: 403 });
        }
      }

      const ticketId = searchParams.get('ticketId');
      if (!ticketId) return NextResponse.json({ error: 'ticketId é obrigatório.' }, { status: 400 });
      const ticketRes = await query(
        `SELECT t.id, t.public_ticket_number, t.company_id, t.customer_id, t.employee_ids, co.name AS company_name
           FROM public.tickets t LEFT JOIN public.companies co ON co.id = t.company_id
          WHERE t.id = $1`,
        [ticketId]
      );
      const ticket = ticketRes.rows[0];
      if (!ticket) return NextResponse.json({ error: 'Chamado não encontrado.' }, { status: 404 });

      const q = (searchParams.get('q') || '').trim().slice(0, 80);
      const qDigits = q.replace(/\D/g, '');
      const knownIds = [ticket.customer_id, ...(ticket.employee_ids || [])].filter(Boolean);
      const params: any[] = [ticket.id, ticket.company_id || null, knownIds];

      let where: string;
      if (q.length >= 2 || qDigits.length >= 4) {
        const conds: string[] = [];
        if (q.length >= 2) {
          params.push(`%${q.toLowerCase()}%`);
          conds.push(`lower(coalesce(s.customer_name, '')) LIKE $${params.length}`, `lower(coalesce(co.name, '')) LIKE $${params.length}`);
        }
        if (qDigits.length >= 4) {
          params.push(`%${qDigits}%`);
          conds.push(`regexp_replace(coalesce(s.customer_phone, ''), '\\D', '', 'g') LIKE $${params.length}`);
          params.push(qDigits);
          conds.push(`s.ticket_number::text = $${params.length}`);
        }
        where = `(${conds.join(' OR ')})`;
      } else {
        where = `(s.customer_id = ANY($3::uuid[]) OR ($2::uuid IS NOT NULL AND p.company_id = $2::uuid))`;
      }

      const rowsRes = await query(
        `SELECT x.*,
                (SELECT COUNT(*)::int FROM public.chat_messages m
                  WHERE m.session_id = x.id AND m.type NOT IN ('internal', 'system_log', 'system')) AS message_count
           FROM (
             SELECT s.id, s.customer_name, s.customer_phone, s.channel, s.status, s.ticket_id, s.ticket_number,
                    s.created_at, s.last_message_at, a.name AS assignee_name,
                    p.company_id AS customer_company_id, co.name AS customer_company_name,
                    (s.customer_id = ANY($3::uuid[]) OR ($2::uuid IS NOT NULL AND p.company_id = $2::uuid)) AS same_scope,
                    (s.ticket_id = $1 OR s.id = (SELECT chat_session_id FROM public.tickets WHERE id = $1)) AS linked_here
               FROM public.chat_sessions s
               LEFT JOIN public.profiles p ON p.id = s.customer_id
               LEFT JOIN public.companies co ON co.id = p.company_id
               LEFT JOIN public.profiles a ON a.id = s.assignee_id
              WHERE ${where}
                AND (s.customer_phone IS NULL OR length(regexp_replace(s.customer_phone, '\\D', '', 'g')) <= 15)
              ORDER BY same_scope DESC, COALESCE(s.last_message_at, s.created_at) DESC
              LIMIT 30
           ) x
          ORDER BY x.same_scope DESC, COALESCE(x.last_message_at, x.created_at) DESC`,
        params
      );

      return NextResponse.json({
        ticket: { id: ticket.id, number: ticket.public_ticket_number, companyId: ticket.company_id, companyName: ticket.company_name || null },
        sessions: rowsRes.rows.map((r: any) => ({
          id: r.id,
          customerName: r.customer_name,
          customerPhone: r.customer_phone,
          channel: r.channel || undefined,
          status: r.status,
          startedAt: r.created_at,
          lastMessageAt: r.last_message_at || r.created_at,
          assigneeName: r.assignee_name || undefined,
          messageCount: r.message_count,
          companyId: r.customer_company_id || null,
          companyName: r.customer_company_name || null,
          // Badge atual da conversa (chamado mais recente dela), se for de OUTRO chamado.
          otherTicketNumber: r.ticket_number && r.ticket_id !== ticket.id ? r.ticket_number : null,
          linkedHere: !!r.linked_here,
          differentCompany: !!(ticket.company_id && r.customer_company_id && ticket.company_id !== r.customer_company_id)
        }))
      });
    }

    if (action === 'previous-histories') {
      // Atendimentos anteriores do MESMO contato, pra exibir como resumo
      // (expansível) dentro do chat em andamento — ver chat-widget.tsx. Contato
      // é identificado por customer_id OU customer_phone (nunca só um dos
      // dois, tem sessão antiga só com telefone), igual ao resto do arquivo.
      const customerId = searchParams.get('customerId');
      const customerPhone = searchParams.get('customerPhone');
      const excludeSessionId = searchParams.get('excludeSessionId');
      const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '2', 10) || 2, 1), 20);
      const offset = Math.max(parseInt(searchParams.get('offset') || '0', 10) || 0, 0);

      const phoneVariants = phoneLookupVariants(customerPhone);
      if (!customerId && phoneVariants.length === 0) {
        return NextResponse.json({ histories: [], total: 0 });
      }

      const conditions: string[] = [];
      const params: any[] = [];
      if (customerId) {
        params.push(customerId);
        conditions.push(`h.customer_id = $${params.length}`);
      }
      if (phoneVariants.length > 0) {
        params.push(phoneVariants);
        conditions.push(`h.customer_phone = ANY($${params.length}::text[])`);
      }
      let whereClause = `(${conditions.join(' OR ')})`;
      if (excludeSessionId) {
        params.push(excludeSessionId);
        whereClause += ` AND h.session_id != $${params.length}`;
      }

      const countRes = await query(`SELECT COUNT(*)::int AS count FROM public.chat_histories h WHERE ${whereClause}`, params);

      params.push(limit);
      const limitParam = params.length;
      params.push(offset);
      const offsetParam = params.length;

      const rowsRes = await query(
        `SELECT h.*, p2.name as assignee_profile_name
         FROM public.chat_histories h
         LEFT JOIN public.profiles p2 ON h.assignee_id = p2.id
         WHERE ${whereClause}
         ORDER BY h.finished_at DESC
         LIMIT $${limitParam} OFFSET $${offsetParam}`,
        params
      );

      return NextResponse.json({
        total: countRes.rows[0]?.count || 0,
        histories: rowsRes.rows.map(h => ({
          id: h.id,
          sessionId: h.session_id,
          assigneeName: h.assignee_profile_name,
          startedAt: h.started_at,
          finishedAt: h.finished_at,
          durationSeconds: h.duration_seconds,
          rating: h.rating
        }))
      });
    }

    if (action === 'histories-by-company') {
      // Atendimentos finalizados de uma empresa (via profiles.company_id do
      // contato) — tela dedicada /customers/[id] (item 13 do roadmap). Mesmo
      // JOIN de 'histories', mas filtrado e paginado (essa aqui pode ter
      // volume alto, 'histories' original não pagina).
      const companyId = searchParams.get('companyId');
      if (!companyId) return NextResponse.json({ total: 0, histories: [] });
      const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '5', 10) || 5, 1), 20);
      const offset = Math.max(parseInt(searchParams.get('offset') || '0', 10) || 0, 0);

      const countRes = await query(
        `SELECT COUNT(*)::int AS count
         FROM public.chat_histories h
         LEFT JOIN public.profiles p1 ON h.customer_id = p1.id
         WHERE p1.company_id = $1`,
        [companyId]
      );

      const rowsRes = await query(
        `SELECT h.*, p1.name as customer_profile_name, p2.name as assignee_profile_name
         FROM public.chat_histories h
         LEFT JOIN public.profiles p1 ON h.customer_id = p1.id
         LEFT JOIN public.profiles p2 ON h.assignee_id = p2.id
         WHERE p1.company_id = $1
         ORDER BY h.finished_at DESC
         LIMIT $2 OFFSET $3`,
        [companyId, limit, offset]
      );

      return NextResponse.json({
        total: countRes.rows[0]?.count || 0,
        histories: rowsRes.rows.map(h => ({
          id: h.id,
          sessionId: h.session_id,
          customerName: h.customer_name || h.customer_profile_name,
          assigneeName: h.assignee_profile_name,
          startedAt: h.started_at,
          finishedAt: h.finished_at,
          durationSeconds: h.duration_seconds,
          rating: h.rating
        }))
      });
    }

    if (action === 'sessions-by-company') {
      // Atendimentos EM ANDAMENTO de uma empresa — tela dedicada
      // /customers/[id] (item 13 do roadmap). Lista leve (sem array de
      // mensagens, diferente de 'sessions'/'sessions-summary' que trazem tudo
      // que está ativo no sistema inteiro). Sessões só com telefone avulso
      // (sem customer_id vinculado a um profile) não têm como ser amarradas a
      // uma empresa e ficam de fora — mesma limitação de 'previous-histories'.
      const companyId = searchParams.get('companyId');
      if (!companyId) return NextResponse.json([]);

      const res = await query(
        `SELECT s.*, p2.name as assignee_profile_name
         FROM public.chat_sessions s
         JOIN public.profiles p1 ON p1.id = s.customer_id
         LEFT JOIN public.profiles p2 ON p2.id = s.assignee_id
         WHERE p1.company_id = $1 AND s.status != 'closed'
         ORDER BY COALESCE(s.last_message_at, s.updated_at, s.created_at) DESC`,
        [companyId]
      );

      return NextResponse.json(res.rows.map(s => ({
        id: s.id,
        customerName: s.customer_name,
        assigneeName: s.assignee_profile_name,
        status: s.status,
        startedAt: s.created_at,
        lastMessageAt: s.last_message_at || s.created_at,
        ticketId: s.ticket_id,
        ticketNumber: s.ticket_number
      })));
    }

    if (action === 'histories') {
      // Só a autenticação global do middleware protegia isto antes (achado em
      // 2026-09-17, mesma varredura que corrigiu a tela pra usar permissão em
      // vez de role fixo) — qualquer sessão válida, incluindo Cliente/
      // Funcionário, conseguia listar o histórico de TODAS as empresas
      // chamando a rota direto, já que o componente é só a barreira do lado
      // do navegador.
      const token = request.cookies.get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      if (authenticatedUser.role !== 'Administrador') {
        const permissions = await getActorEffectivePermissions(authenticatedUser.id);
        if (!permissions.includes('chat:history')) {
          return NextResponse.json({ error: 'Sem permissão para ver o histórico de conversas.' }, { status: 403 });
        }
      }

      // Filtros + paginação em lote crescente no servidor (2026-10-21) — antes
      // esta rota trazia TODO o histórico desde sempre (sem LIMIT nenhum,
      // filtro só no navegador) e a tela travava conforme a tabela crescia
      // (achado em produção: tela ficando "travada" na aba Histórico de
      // Conversas). Mesmo padrão já usado no Kanban de "Todos os Chamados"
      // (app/(portal)/tickets/tickets-view.tsx + app/api/search/route.ts):
      // sempre busca do começo com um `limit` que só cresce via "Carregar
      // mais"/"Carregar todos", nunca OFFSET de verdade — mais simples e
      // evita duplicar/pular linha se uma conversa nova entrar no meio.
      // Deep link (?historyId= em /chat-history, ex.: vindo do relatório de
      // avaliações negativas) — busca essa conversa específica direto por id,
      // ignorando os demais filtros/paginação: ela pode estar fora do lote
      // carregado na tela.
      const idParam = searchParams.get('id') || '';
      const search = (searchParams.get('search') || '').trim();
      const dateFrom = searchParams.get('dateFrom') || '';
      const dateTo = searchParams.get('dateTo') || '';
      const ratingFilter = searchParams.get('rating') || 'all';
      const dissatisfactionFilter = searchParams.get('dissatisfaction') || 'all';
      const trainingFilter = searchParams.get('training') || 'all';
      const teamId = searchParams.get('teamId') || 'all';
      const employeeId = searchParams.get('employeeId') || 'all';
      const companyIdFilter = searchParams.get('companyId') || 'all';
      const queueIdFilter = searchParams.get('queueId') || 'all';
      // Mesmo teto de 500 do servidor pra Tickets (app/api/search/route.ts) —
      // aqui um pouco mais alto porque o histórico de chat já nasce com mais
      // volume (2.397 linhas em 2026-10-21) do que chamados costumam ter.
      const requestedLimit = parseInt(searchParams.get('limit') || '150', 10);
      const limit = Math.min(3000, Math.max(1, Number.isFinite(requestedLimit) ? requestedLimit : 150));
      // Paginação de verdade (2026-11-08) — o "lote crescente" de 2026-10-21
      // (sempre OFFSET 0, só o LIMIT crescia via "Carregar mais") evitava
      // pular/duplicar linha se uma conversa nova entrasse no meio, mas cada
      // "Carregar mais" rebaixava TUDO de novo (inclusive o que já tinha
      // carregado) — com `limit` pequeno (ver o pageSize=25 do client) isso
      // ainda "carregava bastante de uma vez" na prática, que era a queixa do
      // usuário. OFFSET de verdade agora: cada página busca só a sua fatia.
      const requestedOffset = parseInt(searchParams.get('offset') || '0', 10);
      const offset = Math.max(0, Number.isFinite(requestedOffset) ? requestedOffset : 0);

      const conditions: string[] = [];
      const params: any[] = [];

      if (idParam) {
        params.push(idParam);
        conditions.push(`h.id = $${params.length}`);
      } else {
        if (search) {
          // Sem diferenciar acento (2026-11-24) — ver lib/sql-unaccent.ts.
          params.push(likeTerm(search));
          const likeParam = params.length;
          const digits = search.replace(/\D/g, '');
          let cond = `(${unaccentCol('h.customer_name')} ILIKE $${likeParam} OR ${unaccentCol('p1.name')} ILIKE $${likeParam} OR ${unaccentCol('co.name')} ILIKE $${likeParam} OR ${unaccentCol('h.transcript')} ILIKE $${likeParam} OR ${unaccentCol('p2.name')} ILIKE $${likeParam}`;
          if (digits) {
            params.push(`%${digits}%`);
            cond += ` OR s.ticket_number::text LIKE $${params.length}`;
          }
          cond += ')';
          conditions.push(cond);
        }
        if (dateFrom) {
          params.push(dateFrom);
          conditions.push(`h.started_at >= $${params.length}::date`);
        }
        if (dateTo) {
          params.push(dateTo);
          conditions.push(`h.started_at < ($${params.length}::date + INTERVAL '1 day')`);
        }
        if (ratingFilter === 'liked') conditions.push(`h.rating = 1`);
        else if (ratingFilter === 'disliked') conditions.push(`h.rating = -1`);
        else if (ratingFilter === 'unrated') conditions.push(`h.rating IS DISTINCT FROM 1 AND h.rating IS DISTINCT FROM -1`);

        if (dissatisfactionFilter === 'detected') conditions.push(`h.dissatisfaction_detected = true`);
        else if (dissatisfactionFilter === 'not_detected') conditions.push(`h.dissatisfaction_processed_at IS NOT NULL AND h.dissatisfaction_detected IS DISTINCT FROM true`);
        else if (dissatisfactionFilter === 'unprocessed') conditions.push(`h.dissatisfaction_processed_at IS NULL`);

        if (trainingFilter === 'training') conditions.push(`co.training_status = 'em_treinamento'`);
        else if (trainingFilter === 'not_training') conditions.push(`co.training_status IS DISTINCT FROM 'em_treinamento'`);

        if (teamId !== 'all') { params.push(teamId); conditions.push(`h.assignee_id = $${params.length}`); }
        if (employeeId !== 'all') { params.push(employeeId); conditions.push(`h.customer_id = $${params.length}`); }
        if (companyIdFilter !== 'all') { params.push(companyIdFilter); conditions.push(`p1.company_id = $${params.length}`); }
        if (queueIdFilter !== 'all') { params.push(queueIdFilter); conditions.push(`s.queue_id = $${params.length}`); }
      }

      const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      // "Cliente" = a empresa contratante (companies.name, via profiles.company_id
      // do usuário que conversou) — não confundir com "Funcionário", que é a
      // PESSOA do lado do cliente que efetivamente conversou (customer_name),
      // nem com "Equipe", que é quem da equipe interna atendeu (assignee_name).
      const fromSql = `
         FROM public.chat_histories h
         LEFT JOIN public.profiles p1 ON h.customer_id = p1.id
         LEFT JOIN public.companies co ON co.id = p1.company_id
         LEFT JOIN public.profiles p2 ON h.assignee_id = p2.id
         LEFT JOIN public.chat_sessions s ON s.id = h.session_id
         LEFT JOIN public.queues q ON q.id = s.queue_id`;

      const countParams = [...params];
      params.push(limit, offset);
      const [countRes, res] = await Promise.all([
        query(`SELECT COUNT(*)::int AS total ${fromSql} ${whereSql}`, countParams),
        query(
          `SELECT h.*, p1.name as customer_profile_name, p1.company_id as customer_company_id,
                  co.name as company_name, (co.training_status = 'em_treinamento') as company_is_in_training,
                  p2.name as assignee_profile_name,
                  s.ticket_id, s.ticket_number, s.queue_id, q.name as queue_name, s.tags as session_tags
           ${fromSql} ${whereSql}
           ORDER BY h.finished_at DESC
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params
        )
      ]);
      const total = countRes.rows[0]?.total ?? 0;

      // Marcador (tag) da conversa — pedido do usuário (2026-10-14): mostrar
      // no Histórico pra avaliar em massa se a categorização do atendimento
      // está sendo bem feita. `chat_sessions.tags` guarda só o ID; resolve pro
      // {id,label,color} aqui (mesmo padrão de /api/integrations/v1/training-
      // conversations) pra não espalhar essa junção em cada consumidor. Tag
      // apagada do cadastro depois simplesmente não aparece mais (filtrada
      // pelo `tagById.has`), sem erro.
      const tagCatalogRes = await query(`SELECT id::text AS id, label, color FROM public.config_tags WHERE domain = 'chat'`);
      const tagById = new Map<string, { label: string; color: string }>(
        tagCatalogRes.rows.map((t: any) => [t.id, { label: t.label, color: t.color }])
      );
      const resolveTags = (ids: string[] | null) => ((ids || []) as string[])
        .filter(id => tagById.has(id))
        .map(id => ({ id, label: tagById.get(id)!.label, color: tagById.get(id)!.color }))
        .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

      return NextResponse.json({
        total,
        data: res.rows.map(h => ({
        id: h.id,
        sessionId: h.session_id,
        customerId: h.customer_id,
        customerName: h.customer_name || h.customer_profile_name,
        // Nome do CADASTRO vinculado (customerName segue sendo o da conversa,
        // que a tela usa pra saber quais balões são do cliente).
        customerProfileName: h.customer_profile_name || undefined,
        customerPhone: h.customer_phone,
        companyId: h.customer_company_id,
        companyName: h.company_name,
        // Situação ATUAL da empresa do contato (perfil interno — esta listagem só
        // serve a equipe com "Histórico de Conversas"). Conversa sem cliente
        // vinculado (sem empresa) conta como fora de treinamento.
        companyIsInTraining: h.company_is_in_training === true,
        assigneeId: h.assignee_id,
        assigneeName: h.assignee_profile_name,
        startedAt: h.started_at,
        finishedAt: h.finished_at,
        durationSeconds: h.duration_seconds,
        firstResponseSeconds: h.first_response_seconds,
        rating: h.rating,
        transcript: h.transcript,
        summary: h.summary,
        summaryGeneratedAt: h.summary_generated_at,
        dissatisfactionProcessedAt: h.dissatisfaction_processed_at,
        dissatisfactionDetected: h.dissatisfaction_detected,
        dissatisfactionDepartment: h.dissatisfaction_department,
        dissatisfactionCategory: h.dissatisfaction_category,
        dissatisfactionReason: h.dissatisfaction_reason,
        ticketId: h.ticket_id,
        ticketNumber: h.ticket_number,
        queueId: h.queue_id,
        queueName: h.queue_name,
        tags: resolveTags(h.session_tags)
        }))
      });
    }

    if (action === 'status-history') {
      // Filtrar por usuário/período no servidor (em vez de trazer sempre o
      // teto fixo global e filtrar no client) importa aqui especificamente
      // porque o heartbeat de 60s grava uma linha nova mesmo sem trocar de
      // status — com todo mundo online o dia inteiro, um LIMIT fixo sem
      // filtro estoura em poucas horas e corta o histórico de quem não foi
      // pedido. A tela (status-history-panel.tsx) agrupa essas linhas em
      // "turnos" contínuos por status, então o teto aqui só precisa ser alto
      // o bastante pra cobrir o período pedido, não a lista final exibida.
      const userId = searchParams.get('userId');
      const from = searchParams.get('from');
      const to = searchParams.get('to');
      const conditions: string[] = [];
      const params: any[] = [];
      if (userId && userId !== 'all') {
        params.push(userId);
        conditions.push(`user_id = $${params.length}`);
      }
      if (from) {
        params.push(from);
        conditions.push(`timestamp >= $${params.length}`);
      }
      if (to) {
        params.push(to);
        conditions.push(`timestamp < $${params.length}`);
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await query(
        `SELECT * FROM public.user_status_history ${where} ORDER BY timestamp DESC LIMIT 5000`,
        params
      );
      return NextResponse.json(res.rows.map(h => ({
        id: h.id,
        userId: h.user_id,
        status: h.status,
        reason: h.reason,
        timestamp: h.timestamp,
        duration: h.duration
      })));
    }

    if (action === 'absence-reasons') {
      const res = await query('SELECT * FROM public.absence_reasons ORDER BY created_at ASC');
      return NextResponse.json(res.rows.map(r => ({ id: r.id, label: r.label })));
    }

    if (action === 'analyst-status') {
      const res = await query('SELECT * FROM public.analyst_status');
      return NextResponse.json(res.rows.map(s => ({
        userId: s.user_id,
        isOnline: s.is_online,
        lastActive: s.last_active,
        currentLoad: s.current_load,
        currentReason: s.current_reason
      })));
    }

    // Painel de confirmação ao clicar num telefone dentro de uma mensagem
    // (ver components/phone-contact-panel.tsx) — leitura pura, não
    // acha/cria nada: só diz se o número bate com um perfil cadastrado e/ou
    // se já tem uma conversa ABERTA (não fechada) com ele, pra decidir o que
    // mostrar (nome+empresa / "cadastrar contato", e se precisa avisar sobre
    // conversa em andamento antes de abrir uma nova).
    if (action === 'contact-lookup') {
      const variants = phoneLookupVariants(searchParams.get('phone'));
      if (!variants.length) return NextResponse.json({ profile: null, activeSession: null });

      const placeholders = variants.map((_, i) => `$${i + 1}`).join(',');
      const profileRes = await query(
        `SELECT p.id, p.name, p.role, p.company_id, c.name AS company_name
         FROM public.profiles p
         LEFT JOIN public.companies c ON c.id = p.company_id
         WHERE regexp_replace(COALESCE(p.phone, ''), '\\D', '', 'g') IN (${placeholders})
         LIMIT 1`,
        variants
      );
      const sessionRes = await query(
        `SELECT s.id, s.customer_id, s.customer_name, s.customer_phone, s.assignee_id,
                p.name AS assignee_name, s.created_at, s.last_message_at
         FROM public.chat_sessions s
         LEFT JOIN public.profiles p ON p.id = s.assignee_id
         WHERE regexp_replace(COALESCE(s.customer_phone, ''), '\\D', '', 'g') IN (${placeholders})
           AND s.status != 'closed'
         ORDER BY s.updated_at DESC LIMIT 1`,
        variants
      );

      const p = profileRes.rows[0];
      const s = sessionRes.rows[0];
      return NextResponse.json({
        profile: p ? {
          id: p.id, name: p.name, role: p.role, companyId: p.company_id, companyName: p.company_name
        } : null,
        activeSession: s ? {
          id: s.id,
          customerId: s.customer_id,
          customerName: s.customer_name,
          customerPhone: s.customer_phone,
          assigneeId: s.assignee_id,
          assigneeName: s.assignee_name,
          startedAt: s.created_at,
          lastMessageAt: s.last_message_at
        } : null
      });
    }

    if (action === 'internal-chats') {
      const token = request.cookies.get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      if (!(await temPermissaoChatInterno(authenticatedUser as any))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }

      // "Entregue" (2o check, cinza) = o cliente deste usuário sincronizou a
      // lista de conversas — acontece aqui, toda vez que a lista carrega,
      // mesmo pra salas que não estão abertas agora. "Lido" (3o check,
      // colorido) é mais estrito e só acontece em internal-messages GET
      // abaixo, quando a sala é de fato aberta.
      await query(
        `UPDATE public.internal_chat_messages m
         SET delivered_by = array_append(m.delivered_by, $1::uuid)
         FROM public.internal_chats c
         WHERE m.chat_id = c.id
           AND $1::uuid = ANY(c.member_ids)
           AND m.sender_id IS DISTINCT FROM $1
           AND NOT ($1::uuid = ANY(m.delivered_by))`,
        [authenticatedUser.id]
      );

      const res = await query(
        `SELECT *
         FROM public.internal_chats
         WHERE $1::uuid = ANY(member_ids)
         ORDER BY last_message_at DESC`,
        [authenticatedUser.id]
      );

      // Mesmo padrão de `sessions-summary` (chat com cliente): busca só a
      // última mensagem de cada sala, sem trazer o histórico inteiro —
      // messages: [] acima nunca foi populado, e a lista não tinha como
      // mostrar preview nenhum.
      const chatIds = res.rows.map(c => c.id);
      const lastMessageByChat = new Map<string, any>();
      const unreadCountByChat = new Map<string, number>();
      if (chatIds.length > 0) {
        const lastMessagesRes = await query(
          `SELECT DISTINCT ON (chat_id) chat_id, id, sender_id, sender_name, text, type, created_at
           FROM public.internal_chat_messages
           WHERE chat_id = ANY($1::text[])
           ORDER BY chat_id, created_at DESC`,
          [chatIds]
        );
        lastMessagesRes.rows.forEach(m => lastMessageByChat.set(m.chat_id, m));

        // Badge de não lidas por sala (ícone do contato/grupo na lista),
        // mesmo critério do "3o check" acima: mensagem de outra pessoa que
        // este usuário ainda não abriu (read_by não contém o próprio id).
        const unreadRes = await query(
          `SELECT chat_id, COUNT(*)::int AS count
           FROM public.internal_chat_messages
           WHERE chat_id = ANY($1::text[])
             AND sender_id IS DISTINCT FROM $2
             AND NOT ($2::uuid = ANY(read_by))
           GROUP BY chat_id`,
          [chatIds, authenticatedUser.id]
        );
        unreadRes.rows.forEach(r => unreadCountByChat.set(r.chat_id, r.count));
      }

      return NextResponse.json(res.rows.map(c => {
        const lastMessage = lastMessageByChat.get(c.id);
        return {
          id: c.id,
          name: c.name,
          imageUrl: c.image_url,
          type: c.type,
          memberIds: c.member_ids || [],
          messages: [],
          lastMessage: lastMessage ? {
            id: lastMessage.id,
            senderId: lastMessage.sender_id,
            senderName: lastMessage.sender_name,
            text: lastMessage.text,
            timestamp: lastMessage.created_at,
            type: lastMessage.type
          } : null,
          lastMessageAt: c.last_message_at || c.created_at,
          unreadCount: unreadCountByChat.get(c.id) || 0,
          pinnedBy: c.pinned_by || [],
          pinnedMessageIds: c.pinned_message_ids || [],
          mutedBy: c.muted_by || [],
          readLaterBy: c.read_later_by || [],
          hiddenBy: c.hidden_by || []
        };
      }));
    }

    if (action === 'internal-messages') {
      const chatId = searchParams.get('chatId');
      if (!chatId) return NextResponse.json({ error: 'chatId é obrigatório' }, { status: 400 });

      const token = request.cookies.get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      if (!(await temPermissaoChatInterno(authenticatedUser as any))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }

      // Abrir a sala de verdade = "lido" (3o check, colorido). Também cobre
      // delivered_by por segurança (ex.: mensagem chegou via SSE com a sala
      // já aberta, sem passar pelo internal-chats GET antes).
      const markRead = await query(
        `UPDATE public.internal_chat_messages
         SET read_by = array_append(read_by, $2::uuid),
             delivered_by = CASE WHEN $2::uuid = ANY(delivered_by) THEN delivered_by ELSE array_append(delivered_by, $2::uuid) END
         WHERE chat_id = $1 AND sender_id IS DISTINCT FROM $2 AND NOT ($2::uuid = ANY(read_by))
         RETURNING id`,
        [chatId, authenticatedUser.id]
      );
      if ((markRead.rowCount ?? 0) > 0) {
        emitInternalChatEvent(chatId, { type: 'receipt', chatId });
      }

      const res = await query(
        `SELECT m.*, COALESCE(r.reactions, '[]'::json) AS reactions
         FROM public.internal_chat_messages m
         JOIN public.internal_chats c ON c.id = m.chat_id
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object('userId', mr.user_id, 'emoji', mr.emoji)) AS reactions
           FROM public.internal_chat_message_reactions mr
           WHERE mr.message_id = m.id
         ) r ON true
         WHERE m.chat_id = $1
           AND $2::uuid = ANY(c.member_ids)
         ORDER BY m.created_at ASC`,
        [chatId, authenticatedUser.id]
      );
      return NextResponse.json(res.rows.map(m => ({
        id: m.id,
        senderId: m.sender_id,
        senderName: m.sender_name,
        text: m.text,
        timestamp: m.created_at,
        type: m.type,
        metadata: m.metadata,
        readBy: m.read_by || [],
        deliveredBy: m.delivered_by || [],
        reactions: m.reactions || [],
        attachments: m.metadata?.attachments || []
      })));
    }

    if (action === 'chat-message-history') {
      // Histórico de versões de uma mensagem editada (auditoria) — mostrado
      // ao clicar em "editado" na bolha da mensagem, ver
      // migrations/chat_messages_realtime_features.sql.
      // Restrito a quem é da equipe ou dono da sessão (achado de segurança:
      // antes, qualquer usuário autenticado alcançava o texto original de
      // qualquer conversa só sabendo o messageId).
      const messageId = searchParams.get('messageId');
      if (!messageId) return NextResponse.json({ error: 'messageId é obrigatório' }, { status: 400 });

      const token = request.cookies.get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });

      const ownerRes = await query(
        `SELECT cs.customer_id, p.role
         FROM public.chat_messages cm
         JOIN public.chat_sessions cs ON cs.id = cm.session_id
         JOIN public.profiles p ON p.id = $2
         WHERE cm.id = $1`,
        [messageId, authenticatedUser.id]
      );
      const owner = ownerRes.rows[0];
      if (!owner) return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });
      const isOwner = owner.customer_id === authenticatedUser.id;
      if (!isTeamRole(String(owner.role)) && !isOwner) {
        return NextResponse.json({ error: 'Sem permissão para ver este histórico.' }, { status: 403 });
      }

      const res = await query(
        `SELECT e.previous_text, e.edited_at, p.name AS edited_by_name
         FROM public.chat_message_edits e
         LEFT JOIN public.profiles p ON p.id = e.edited_by
         WHERE e.message_id = $1
         ORDER BY e.edited_at ASC`,
        [messageId]
      );
      return NextResponse.json(res.rows.map(r => ({
        previousText: r.previous_text,
        editedAt: r.edited_at,
        editedByName: r.edited_by_name
      })));
    }

    return NextResponse.json({ error: 'Action não suportada.' }, { status: 400 });
  } catch (error: any) {
    console.error('Error in chats GET:', {
      action,
      message: error?.message,
      code: error?.code,
      detail: error?.detail,
      stack: error?.stack
    });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action } = body;

    if (action === 'set-session-contact') {
      // Vincula a conversa a um contato cadastrado (modal "Vincular
      // contato"). Ação focada em vez de reaproveitar save-session: aquele
      // faz upsert da linha inteira, e chamá-lo com um objeto parcial
      // apagaria responsável, fila e vínculo com chamado.
      //
      // Autorização (achado em 2026-09-28): a ação só exigia sessão válida —
      // qualquer papel, inclusive Cliente/Funcionário, vinculava qualquer
      // conversa a qualquer cadastro chamando a rota direto (o botão só existe
      // na Central de Atendimento, mas esconder o botão não protege a rota).
      // Mesma regra das demais ações da Central (ver app/api/chat-sessions/route.ts):
      // equipe com a permissão "Central de Atendimento" (tickets:outside_queue);
      // Administrador passa direto.
      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
      if (!isTeamRole(actor.role)) {
        return NextResponse.json({ error: 'Sem permissão para vincular contatos.' }, { status: 403 });
      }
      if (actor.role !== 'Administrador') {
        const permissions = await getActorEffectivePermissions(actor.id);
        if (!permissions.includes('tickets:outside_queue')) {
          return NextResponse.json({ error: 'Sem permissão para vincular contatos.' }, { status: 403 });
        }
      }

      const { sessionId, customerId, customerName } = body;
      if (!sessionId) return NextResponse.json({ error: 'sessionId é obrigatório.' }, { status: 400 });

      let res;
      try {
        res = await query(
          `UPDATE public.chat_sessions
              SET customer_id = $2, customer_name = $3, updated_at = NOW()
            WHERE id = $1 RETURNING id`,
          [sessionId, customerId || null, customerName || null]
        );
      } catch (err: any) {
        // 23505: o cliente já tem outra conversa ABERTA do mesmo tipo (só o
        // canal 'widget' é limitado a uma por cliente, ver
        // migrations/chat_sessions_open_customer_widget_only.sql). Mensagem clara
        // em vez do texto cru do Postgres.
        if (err?.code === '23505') {
          return NextResponse.json({ error: 'Este contato já tem outra conversa aberta no portal. Encerre uma delas antes de vincular.' }, { status: 409 });
        }
        throw err;
      }
      if (res.rowCount === 0) return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
      return NextResponse.json({ success: true });
    }

    if (action === 'set-history-contact') {
      // Vincula uma conversa ENCERRADA (linha de chat_histories) a um
      // cliente/funcionário cadastrado, direto em /chat-history. Muda a que
      // EMPRESA a conversa pertence (a empresa vem de profiles.company_id do
      // customer_id) — por isso exige a permissão própria e, como a tela é do
      // histórico, também a de ver o histórico. A checagem é aqui, não só no
      // botão: esconder o botão não protege a rota.
      const actor = await getCurrentActionUser();
      if (!actor) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
      if (!isTeamRole(actor.role)) {
        return NextResponse.json({ error: 'Sem permissão para vincular contatos no histórico de conversas.' }, { status: 403 });
      }
      if (actor.role !== 'Administrador') {
        const permissions = await getActorEffectivePermissions(actor.id);
        if (!permissions.includes('chat:history') || !permissions.includes('chat:history_link_contact')) {
          return NextResponse.json({ error: 'Sem permissão para vincular contatos no histórico de conversas.' }, { status: 403 });
        }
      }

      const { historyId, customerId, applyToSamePhone } = body;
      if (!historyId || !customerId) {
        return NextResponse.json({ error: 'historyId e customerId são obrigatórios.' }, { status: 400 });
      }

      const historyRes = await query(
        'SELECT id, session_id, customer_id, customer_name, customer_phone FROM public.chat_histories WHERE id::text = $1',
        [String(historyId)]
      );
      const history = historyRes.rows[0];
      if (!history) return NextResponse.json({ error: 'Conversa não encontrada no histórico.' }, { status: 404 });

      const profileRes = await query(
        `SELECT p.id, p.name, p.role, p.phone, p.company_id, co.name AS company_name
           FROM public.profiles p LEFT JOIN public.companies co ON co.id = p.company_id
          WHERE p.id::text = $1`,
        [String(customerId)]
      );
      const profile = profileRes.rows[0];
      if (!profile) return NextResponse.json({ error: 'Cliente não encontrado.' }, { status: 404 });
      if (profile.role !== 'Cliente' && profile.role !== 'Funcionário') {
        return NextResponse.json({ error: 'Só é possível vincular a um cliente ou funcionário de empresa-cliente.' }, { status: 400 });
      }

      // NÃO mexe em chat_histories.customer_name (nem em chat_sessions.customer_name):
      // a tela de histórico decide quem é o cliente e quem é o analista de cada
      // balão comparando o nome do remetente da mensagem com esse campo — trocar
      // pelo nome do cadastro faria as falas do cliente virarem "analista".
      // O nome do cadastro aparece por customerProfileName na listagem.
      const client = await pool.connect();
      let historyIds: string[] = [history.id];
      try {
        await client.query('BEGIN');

        // Opcional: as outras conversas do MESMO número que ainda não têm
        // cliente (nunca sobrescreve um vínculo que já existe).
        if (applyToSamePhone === true) {
          const variants = phoneLookupVariants(history.customer_phone);
          if (variants.length > 0) {
            const others = await client.query(
              `SELECT id FROM public.chat_histories
                WHERE id <> $1 AND customer_id IS NULL AND customer_phone = ANY($2::text[])`,
              [history.id, variants]
            );
            historyIds = [history.id, ...others.rows.map((r: { id: string }) => r.id)];
          }
        }

        await client.query(
          'UPDATE public.chat_histories SET customer_id = $2 WHERE id = ANY($1::uuid[])',
          [historyIds, profile.id]
        );
        // A conversa em si (já encerrada) fica coerente com o histórico. Só as
        // encerradas: uma que reabriu é atendimento vivo, não é daqui que se mexe.
        await client.query(
          `UPDATE public.chat_sessions SET customer_id = $2
            WHERE status = 'closed'
              AND id IN (SELECT session_id FROM public.chat_histories WHERE id = ANY($1::uuid[]) AND session_id IS NOT NULL)`,
          [historyIds, profile.id]
        );
        // Mesma regra do "Vincular" do chat: o telefone da conversa vira o do
        // cadastro só quando o cadastro ainda não tem nenhum (nunca troca um existente).
        if (history.customer_phone && !String(profile.phone || '').trim()) {
          await client.query('UPDATE public.profiles SET phone = $2 WHERE id = $1', [profile.id, history.customer_phone]);
        }
        await client.query('COMMIT');
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* conexão já caiu */ }
        throw err;
      } finally {
        client.release();
      }

      await logAudit({
        actorId: actor.id,
        actorName: actor.name,
        action: 'update',
        entityType: 'chat_history',
        entityId: history.id,
        entityLabel: `Conversa de ${history.customer_name || history.customer_phone || 'contato sem nome'}`,
        changes: {
          customerId: { from: history.customer_id, to: profile.id },
          customer: profile.name,
          company: profile.company_name || null,
          conversasAtualizadas: historyIds.length
        }
      });

      return NextResponse.json({
        success: true,
        customerId: profile.id,
        customerProfileName: profile.name,
        companyId: profile.company_id,
        companyName: profile.company_name || null,
        historyIds
      });
    }

    if (action === 'save-session') {
      const { session } = body;
      await query(
        `INSERT INTO public.chat_sessions (id, customer_id, customer_name, customer_phone, assignee_id, queue_id, status, ticket_id, ticket_number, created_at, last_message_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
         ON CONFLICT (id) DO UPDATE SET
           customer_id = EXCLUDED.customer_id,
           customer_name = EXCLUDED.customer_name,
           customer_phone = EXCLUDED.customer_phone,
           assignee_id = EXCLUDED.assignee_id,
           queue_id = EXCLUDED.queue_id,
           status = EXCLUDED.status,
           ticket_id = COALESCE(EXCLUDED.ticket_id, chat_sessions.ticket_id),
           ticket_number = COALESCE(EXCLUDED.ticket_number, chat_sessions.ticket_number),
           last_message_at = EXCLUDED.last_message_at,
           updated_at = NOW()`,
        [
          session.id,
          session.customerId || null,
          session.customerName || null,
          session.customerPhone || null,
          session.assigneeId || null,
          session.queueId || null,
          session.status,
          session.ticketId || null,
          session.ticketNumber || null,
          session.startedAt,
          session.lastMessageAt
        ]
      );
      return NextResponse.json({ success: true });
    }

    if (action === 'create-session') {
      const { session } = body;
      const phoneVariants = phoneLookupVariants(session.customerPhone);

      // Quando quem chamou não já sabe quem é (nem customerId nem
      // customerName vieram prontos — é o caso do clique num telefone
      // detectado dentro de uma mensagem, ver resolveChatSessionForPhone em
      // lib/services/chat-service.ts), tenta achar um funcionário/cliente já
      // cadastrado com esse telefone ANTES de decidir achar/criar a sessão —
      // assim a conversa (nova ou reaproveitada) já nasce com nome/empresa
      // corretos em vez de "anônima" só com o número. Fica aqui (servidor)
      // em vez de round-trip separado do client: menos requisição, e não
      // corre risco de o widget ler uma sessão "anônima" antes do
      // enriquecimento chegar.
      let resolvedCustomerId: string | null = session.customerId || null;
      let resolvedCustomerName: string | null = session.customerName || null;
      if (!resolvedCustomerId && !resolvedCustomerName && phoneVariants.length > 0) {
        const profileRes = await query(
          `SELECT id, name FROM public.profiles
           WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') IN (${phoneVariants.map((_, i) => `$${i + 1}`).join(',')})
           LIMIT 1`,
          phoneVariants
        );
        if (profileRes.rows[0]) {
          resolvedCustomerId = profileRes.rows[0].id;
          resolvedCustomerName = profileRes.rows[0].name;
        }
      }

      const lookupClauses: string[] = [];
      const lookupParams: any[] = [];

      if (resolvedCustomerId) {
        lookupParams.push(resolvedCustomerId);
        lookupClauses.push(`customer_id = $${lookupParams.length}`);
      }

      if (phoneVariants.length > 0) {
        const placeholders = phoneVariants.map((_, i) => `$${lookupParams.length + i + 1}`).join(',');
        lookupClauses.push(`regexp_replace(COALESCE(customer_phone, ''), '\\D', '', 'g') IN (${placeholders})`);
        lookupParams.push(...phoneVariants);
      }
      const lookupWhere = lookupClauses.map(c => `(${c})`).join(' OR ');

      // O próprio cliente/funcionário mandando a 1a mensagem (sem sessão
      // selecionada ainda) nunca pode reaproveitar uma conversa que um
      // analista abriu por WhatsApp (channel='pyvon'/'whatsapp_baileys') —
      // achado em 2026-10-21 (ticket #5368, Guilherme/ELITHIUM): o widget do
      // cliente escrevendo numa sessão assim faz forwardMessageToWhatsApp
      // tentar encaminhar a própria resposta dele de volta pro WhatsApp
      // (Pyvon recusa, fora da janela de verdade — nunca houve resposta
      // genuína por lá). Uma conversa por WhatsApp só continua por WhatsApp.
      // Esta ação é compartilhada com fluxos de ANALISTA (clique em telefone,
      // "Novo WhatsApp" por fora do widget) que legitimamente querem achar/
      // reaproveitar uma sessão pyvon por telefone — a trava vale só quando
      // quem está chamando é o próprio cliente.
      const actor = await getCurrentActionUser();
      const channelGuard = actor && ['Cliente', 'Funcionário'].includes(actor.role)
        ? ` AND channel NOT IN ('pyvon', 'whatsapp_baileys')`
        : '';

      async function findOpenExisting() {
        if (!lookupClauses.length) return null;
        const res = await query(
          `SELECT id, assignee_id FROM public.chat_sessions WHERE (${lookupWhere}) AND status != 'closed'${channelGuard} ORDER BY updated_at DESC, created_at DESC LIMIT 1`,
          lookupParams
        );
        return res.rows[0] || null;
      }

      // Tudo dentro do lock (checagem + insert), pra uma segunda chamada quase
      // simultânea do mesmo cliente (ex.: widget montando duas vezes, aba
      // duplicada) esperar esta terminar em vez de rodar em paralelo — mesma
      // proteção que já existia pro lado do WhatsApp, agora também aqui.
      const mutexKey = resolvedCustomerId || phoneVariants[0] || `anon:${session.id || 'new'}`;
      const result = await runExclusive(`create-session:${mutexKey}`, async () => {
        // "Fechada" significa fechada de verdade: um novo contato do mesmo
        // cliente é sempre outro atendimento, com sessão (e número de
        // conversa) novos — nunca uma reabertura silenciosa da anterior, nem
        // durante a janela de resposta da pesquisa de satisfação (é só o
        // widget quem decide, olhando o estado já carregado, se um "0"/"1"
        // deve ir para submit-survey-response em vez de criar sessão nova).
        const existing = await findOpenExisting();
        if (existing) {
          await query(
            `UPDATE public.chat_sessions
             SET customer_id = COALESCE($1, customer_id),
                 customer_name = COALESCE($2, customer_name),
                 customer_phone = COALESCE($3, customer_phone),
                 status = $4,
                 updated_at = NOW()
             WHERE id = $5`,
            [
              resolvedCustomerId,
              resolvedCustomerName,
              session.customerPhone || null,
              session.status || 'active',
              existing.id
            ]
          );
          return { id: existing.id, assigneeId: existing.assignee_id, reused: true };
        }

        const id = session.id || crypto.randomUUID();
        const initialStatus = session.status || 'pending';

        // Distribuição automática: só entra em ação quando a conversa chega como
        // 'pending' (é o caso da primeira mensagem de um cliente logado pelo
        // widget, chat-widget.tsx — abrir o widget não cria nada, justamente
        // pra não ocupar a fila sem ninguém ter escrito) — se já veio 'active'
        // é porque um agente iniciou a conversa manualmente (ex.: "Novo
        // WhatsApp"), e nesse caso o
        // próprio agente já é quem está assumindo, sem round-robin. Como essa
        // conversa não chegou por nenhuma instância de WhatsApp específica, usa
        // o pool combinado de todas as filas (mesmo comportamento/rodízio das
        // conversas de WhatsApp, só que somando os analistas de todas as filas).
        //
        // Escolha + gravação sob o mesmo lock por fila: o mutex de fora é por
        // cliente, não impede duas conversas de clientes diferentes lendo o
        // mesmo "último atribuído" ao mesmo tempo e caindo no mesmo analista.
        const pool = initialStatus === 'pending' ? await resolveCombinedQueuePool() : null;

        // Conversa que chega 'active' foi iniciada por um agente ("Novo
        // WhatsApp", clique num telefone, tela de Empresas). O comentário acima
        // sempre disse que nesse caso "o próprio agente é quem assume" — mas
        // ninguém executava essa atribuição, e o rodízio não roda para 'active'.
        // Resultado: a conversa nascia SEM responsável, sem aparecer como de
        // ninguém. Resolver aqui, e não em cada tela, cobre os três pontos de
        // entrada de uma vez (chat-widget.tsx, phone-contact-panel.tsx e
        // customers/page.tsx).
        //
        // Só papéis de atendimento assumem: um Cliente/Funcionário abrindo
        // conversa pelo widget não pode virar responsável por ela.
        let starterId: string | null = null;
        if (initialStatus !== 'pending') {
          // POST recebe Request (não NextRequest), então o cookie vem por
          // cookies() do next/headers — mesmo padrão das outras ações deste
          // arquivo que precisam da sessão.
          const token = (await cookies()).get('token')?.value;
          const authenticated = token ? await verifyJWT(token) : null;
          if (authenticated?.id && isTeamRole(String(authenticated.role))) {
            starterId = authenticated.id;
          }
        }

        const insertRes = await runExclusive(`queue-assign:${pool?.id ?? 'combined'}`, async () => {
          let status = initialStatus;
          let assigneeId: string | null = starterId;
          if (pool) {
            assigneeId = await pickNextQueueAssignee(pool);
            if (assigneeId) status = 'active';
          }

          // ON CONFLICT sem alvo explícito cobre tanto o índice único de
          // telefone aberto quanto o de customer_id aberto — segunda rede de
          // segurança pra corrida entre processos/instâncias diferentes (o
          // mutex acima só vale dentro deste processo Node).
          return query(
            // created_at = NOW(): a sessão está nascendo agora, e session.startedAt
            // vinha do relógio do navegador. Como o tempo de espera e o de
            // primeira resposta são medidos a partir daqui, um relógio errado
            // no cliente distorcia métrica de atendimento.
            // channel = 'widget': esta ação só nasce de um cliente/funcionário
            // logado no portal (ver comentário acima) — nunca de uma instância
            // de WhatsApp de verdade, mesmo que o perfil tenha telefone cadastrado.
            `INSERT INTO public.chat_sessions (id, customer_id, customer_name, customer_phone, status, queue_id, assignee_id, channel, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, NULL, $6, 'widget', NOW(), NOW())
             ON CONFLICT DO NOTHING
             RETURNING id, assignee_id`,
            [id, resolvedCustomerId, resolvedCustomerName, session.customerPhone || null, status, assigneeId]
          );
        });

        if (insertRes.rows[0]) {
          return { id: insertRes.rows[0].id, assigneeId: insertRes.rows[0].assignee_id };
        }

        // Perdeu a corrida contra outro processo — usa a sessão que venceu.
        const winner = await findOpenExisting();
        return winner
          ? { id: winner.id, assigneeId: winner.assignee_id, reused: true }
          : { id, assigneeId: null };
      });

      // 'reused' é uma conversa que já existia (e por tanto já apareceu na
      // lista antes) — só uma sessão de verdade nova precisa avisar a lista
      // agora; a próxima mensagem dela (ação abaixo) já cobre o resto.
      if (!result.reused) {
        emitSessionsChanged({ reason: 'new-session', sessionId: result.id });
        // Modo de Crise (ver crisis-mode-service.ts) — widget não precisa de
        // envio externo, só de aparecer na conversa (o cliente já está com a
        // tela aberta). Disparo sem bloquear a resposta desta ação.
        isCrisisModeEnabled().then(enabled => {
          if (enabled) return recordCrisisModeMessage(result.id);
        }).catch(err => console.error('[Chats] Falha ao enviar mensagem do Modo de Crise:', err));
      }

      return NextResponse.json(result);
    }

    if (action === 'push-message') {
      const { sessionId, message } = body;

      const sessionRes = await query(
        `SELECT id, customer_id, customer_name, customer_phone, status, queue_id, assignee_id, channel
         FROM public.chat_sessions WHERE id = $1`,
        [sessionId]
      );
      const session = sessionRes.rows[0];
      if (!session) {
        return NextResponse.json({ error: 'Sessão não encontrada' }, { status: 404 });
      }

      let targetSessionId = sessionId;
      // Sessão reaberta (abaixo) cria um atendimento novo com seu próprio
      // responsável/fila — session.assignee_id/queue_id (do atendimento
      // ANTERIOR, fechado) não valem mais pra decidir quem é notificado.
      let effectiveAssigneeId: string | null = session.assignee_id;
      let effectiveQueueId: string | null = session.queue_id;

      // Mensagem de SISTEMA (aviso de chamado, pesquisa de satisfação) numa
      // conversa já encerrada nunca abre atendimento novo. Achado 2026-11-10,
      // chamado #6779/#6780: a pesquisa do encerramento do Mauro foi reenviada
      // depois de a conversa estar fechada, caiu na regra abaixo (pensada para
      // o CLIENTE voltar a escrever) e virou uma conversa nova entregue pelo
      // rodízio ao Pedro — que recebeu a avaliação do atendimento do Mauro.
      // 20 conversas "fantasmas" assim desde julho. Mensagem normal (texto/
      // arquivo) segue abrindo conversa nova, como sempre.
      if (session.status === 'closed' && message?.type === 'system') {
        return NextResponse.json(
          { error: 'A conversa já foi encerrada; a mensagem do sistema não foi registrada.', code: 'session_closed' },
          { status: 409 }
        );
      }

      // Mensagem de encerramento (com a pesquisa) é UMA por conversa
      // (2026-11-13): o "Finalizar" demorava, o analista clicava de novo (ou
      // outro analista finalizava a mesma conversa ao mesmo tempo) e o cliente
      // recebia a avaliação duas vezes — 9 conversas assim em 7 dias. Se já
      // existe uma nos últimos 30 min desta conversa ainda aberta, não grava
      // outra e avisa quem chamou (duplicate) para não reenviar ao WhatsApp.
      // Reconhece pela marca nova (metadata.closingSurvey) e pelo texto fixo,
      // que cobre mensagens gravadas antes da marca existir.
      if (message?.type === 'system' && message?.metadata?.closingSurvey === true) {
        const jaTem = await query(
          `SELECT id FROM public.chat_messages
            WHERE session_id = $1 AND type = 'system'
              AND (metadata->>'closingSurvey' = 'true' OR text LIKE 'Sua conversa #% foi finalizada.%')
              AND created_at > NOW() - interval '30 minutes'
            LIMIT 1`,
          [sessionId]
        );
        if (jaTem.rows[0]) {
          return NextResponse.json({ success: true, sessionId, duplicate: true, existingMessageId: jaTem.rows[0].id });
        }
      }

      if (session.status === 'closed') {
        // Atendimento anterior está de fato encerrado: mensagem nova é outro
        // atendimento, com sessão (e número de conversa) novos — nunca uma
        // reabertura silenciosa do anterior, mesmo que ainda esteja na janela
        // de resposta da pesquisa de satisfação (isso é tratado à parte, pelo
        // widget, antes de chamar esta ação — ver isSurveyResponse em
        // chat-widget.tsx e a ação submit-survey-response). Mesma regra de
        // create-session e findOrCreateChatSession, aplicada aqui pro funil
        // de mensagens do widget.
        let queue: RoutingQueue | null = null;
        if (session.queue_id) {
          const queueRes = await query('SELECT id, member_ids FROM public.queues WHERE id = $1', [session.queue_id]);
          if (queueRes.rows[0]) queue = { id: queueRes.rows[0].id, memberIds: queueRes.rows[0].member_ids || [] };
        }
        if (!queue) queue = await resolveCombinedQueuePool();

        // Escolha + gravação sob o mesmo lock por fila — este ponto não tinha
        // nenhum lock antes, então duas reaberturas quase simultâneas (dois
        // clientes diferentes reabrindo pela mesma fila) podiam calcular o
        // mesmo "próximo" e cair no mesmo analista.
        const newId = crypto.randomUUID();
        await runExclusive(`queue-assign:${queue?.id ?? 'combined'}`, async () => {
          const assigneeId = queue ? await pickNextQueueAssignee(queue) : null;
          // Achado 2026-10-14 (chamado do Felipe Pasti): aqui gravava
          // channel='widget' incondicionalmente, achando que esta ação só
          // nascia do widget do portal — mas pushChatMessage(chat-widget.tsx)
          // também é o caminho genérico de ENVIAR MENSAGEM pra uma conversa
          // qualquer já selecionada na tela, pyvon incluso (ex.: uma conversa
          // Pyvon fechada reaberta — PyvonService.resolveOutboundContext já
          // foi corrigido pra nunca devolver sessionId de sessão fechada, mas
          // nada aqui impede alguém chegar numa sessão pyvon fechada por
          // outro caminho, ex.: busca/link direto). Resultado: a conversa
          // reaberta virava Portal mesmo sendo WhatsApp — a mensagem nunca
          // saía (forwardMessageToWhatsApp não envia nada pra channel=
          // 'widget'), sem erro visível. Herdar o canal da sessão ANTERIOR
          // corrige na raiz; 'widget' só como fallback de sessão muito antiga
          // sem a coluna preenchida.
          const channel = session.channel || 'widget';
          await query(
            `INSERT INTO public.chat_sessions (id, customer_id, customer_name, customer_phone, status, queue_id, assignee_id, channel, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())`,
            [newId, session.customer_id, session.customer_name, session.customer_phone, assigneeId ? 'active' : 'pending', queue?.id || null, assigneeId, channel]
          );
          effectiveAssigneeId = assigneeId;
          effectiveQueueId = queue?.id || null;
        });
        targetSessionId = newId;
      }

      // Anexo chega do client como data: URL e é gravado em disco aqui (ver
      // lib/services/attachment-storage.ts) — no banco fica só a URL curta.
      const persistedAttachments = await persistAttachments(
        message.attachments || message.metadata?.attachments || []
      );
      // Citação ("responder", canal Pyvon): o navegador só informa QUAL mensagem
      // quer citar (replyToMessageId); nome/texto gravados vêm do banco, e um
      // replyTo já pronto vindo do navegador é descartado. Só vale dentro da
      // mesma conversa — se a sessão acabou de ser reaberta (targetSessionId
      // novo), a mensagem citada é do atendimento anterior e fica sem citação.
      const clientMetadata: any = { ...(message.metadata || {}) };
      const replyToMessageId = clientMetadata.replyToMessageId;
      delete clientMetadata.replyToMessageId;
      delete clientMetadata.replyTo;
      const replyQuote = replyToMessageId && targetSessionId === sessionId
        ? await resolveReplyQuote(sessionId, String(replyToMessageId))
        : null;
      const metadata = {
        ...clientMetadata,
        attachments: persistedAttachments,
        ...(replyQuote ? { replyTo: replyQuote } : {})
      };

      // created_at = NOW() do servidor, e não message.timestamp do navegador.
      // A conversa é ordenada por created_at: com o relógio do cliente, uma
      // máquina adiantada ou atrasada jogava a mensagem para o lugar errado da
      // conversa (e, no caso de atraso, para trás de mensagens que vieram
      // depois). RETURNING devolve o valor gravado, que é o mesmo devolvido ao
      // cliente e emitido no SSE abaixo — assim a tela nunca mostra um horário
      // diferente do que está no banco.
      const inserted = await query(
        `INSERT INTO public.chat_messages (id, session_id, sender_id, sender_name, text, type, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
         RETURNING created_at`,
        [
          message.id,
          targetSessionId,
          message.senderId || null,
          message.senderName || null,
          message.text,
          message.type || 'text',
          JSON.stringify(metadata)
        ]
      );
      const serverTimestamp = new Date(inserted.rows[0].created_at).toISOString();

      await query(
        `UPDATE public.chat_sessions SET last_message_at = $1, updated_at = NOW() WHERE id = $2`,
        [serverTimestamp, targetSessionId]
      );

      // Conversa que ficou 'pending' por não haver ninguém online na hora tenta
      // a distribuição de novo a cada mensagem nova — no-op barato (o filtro é
      // por id + status) quando ela já tem responsável.
      try {
        const dispatched = await dispatchPendingChatSessions({ sessionId: targetSessionId });
        dispatched.forEach(d => emitSessionsChanged({ reason: 'assigned', sessionId: d.sessionId }));
        await Promise.all(dispatched.map(d => notifyUser(d.assigneeId, {
          title: 'Novo atendimento atribuído a você',
          body: `${d.customerName || 'Cliente'} está aguardando atendimento.`,
          url: `/chat?chat=${d.sessionId}`,
          tag: `chat_assign:${d.sessionId}`
        })));
      } catch (err) {
        console.error('[queue] Falha ao redistribuir atendimento pendente:', err);
      }

      emitSessionsChanged({ reason: 'message', sessionId: targetSessionId });
      emitChatEvent(targetSessionId, {
        type: 'message',
        sessionId: targetSessionId,
        message: {
          id: message.id,
          senderId: message.senderId || null,
          senderName: message.senderName || null,
          text: message.text,
          // O horário do servidor, o mesmo que foi gravado — não o que o
          // navegador enviou.
          timestamp: serverTimestamp,
          type: message.type || 'text',
          metadata,
          readBy: [],
          deliveredBy: [],
          reactions: [],
          attachments: metadata.attachments || []
        }
      });

      // Transcrição automática: dispara pra qualquer anexo de áudio, enviado
      // por quem for (agente ou cliente, via widget) — não espera clique no
      // botão "Transcrever" (que continua existindo como fallback/retry).
      if (isTranscriptionEnabled()) {
        const audioAttachments: Attachment[] = (metadata.attachments || []).filter((a: Attachment) => isAudioAttachment(a));
        audioAttachments.forEach((attachment: Attachment) => {
          transcribeMessageAudio({ messageId: message.id, sessionId: targetSessionId, attachment }).catch(err => {
            console.error('[transcription] Falha ao transcrever áudio automaticamente:', err);
          });
        });
      }

      (async () => {
        try {
          const senderRoleRes = message.senderId
            ? await query('SELECT role FROM public.profiles WHERE id = $1', [message.senderId])
            : { rows: [] as any[] };
          const senderIsTeam = isTeamRole(senderRoleRes.rows[0]?.role);
          const recipients = await getChatRecipientIds({ customerId: session.customer_id, assigneeId: effectiveAssigneeId, queueId: effectiveQueueId }, message.senderId || null, senderIsTeam);
          // Não manda push pra quem já está com essa conversa aberta (conectado
          // ao SSE dela agora) — mesmo espírito do WhatsApp.
          const toNotify = await excludeActiveViewers(targetSessionId, recipients);

          await Promise.all(toNotify.map(id => notifyUser(id, {
            title: `Nova mensagem de ${message.senderName || session.customer_name || 'Cliente'}`,
            body: message.text || 'Anexo enviado',
            url: `/chat?chat=${targetSessionId}`,
            tag: `chat_message:${message.id}`
          })));
        } catch (err) {
          console.error('[push] Falha ao notificar mensagem de chat:', err);
        }
      })();

      // timestamp devolvido para quem chamou poder corrigir a bolha otimista
      // que já desenhou com o horário local.
      return NextResponse.json({ success: true, sessionId: targetSessionId, timestamp: serverTimestamp });
    }

    if (action === 'chat-typing') {
      const { sessionId, userId, userName } = body;
      if (!sessionId || !userId) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }
      emitChatEvent(sessionId, { type: 'typing', sessionId, userId, userName });
      return NextResponse.json({ success: true });
    }

    if (action === 'mark-chat-messages-read') {
      const { sessionId, userId } = body;
      if (!sessionId || !userId) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }
      const marked = await query(
        `UPDATE public.chat_messages
         SET read_by = array_append(read_by, $2::uuid),
             delivered_by = CASE WHEN $2::uuid = ANY(delivered_by) THEN delivered_by ELSE array_append(delivered_by, $2::uuid) END
         WHERE session_id = $1 AND sender_id IS DISTINCT FROM $2 AND NOT ($2::uuid = ANY(read_by))
         RETURNING id`,
        [sessionId, userId]
      );
      if ((marked.rowCount ?? 0) > 0) {
        emitChatEvent(sessionId, { type: 'receipt', sessionId });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'update-message-whatsapp-status') {
      // Grava o resultado de UMA tentativa de encaminhar a mensagem pro
      // WhatsApp (ver forwardMessageToWhatsApp em chat-widget.tsx) — sem
      // isso, uma falha de envio (instância desconectada, limite da Meta
      // atingido, Pyvon em modo de teste...) só existia como toast
      // passageiro, sem nada persistido na mensagem em si nem visível pra
      // quem reabrisse a conversa depois.
      const { messageId, sessionId, status, error } = body;
      if (!messageId || !sessionId || !status) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }
      if (!['sent', 'failed'].includes(status)) {
        return NextResponse.json({ error: 'Status inválido.' }, { status: 400 });
      }
      await query(
        `UPDATE public.chat_messages SET whatsapp_status = $1, whatsapp_error = $2 WHERE id = $3 AND session_id = $4`,
        [status, error || null, messageId, sessionId]
      );
      emitChatEvent(sessionId, { type: 'receipt', sessionId });
      return NextResponse.json({ success: true });
    }

    if (action === 'toggle-chat-message-reaction') {
      const { messageId, userId, emoji } = body;
      if (!messageId || !userId || !emoji) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }
      const sessionRes = await query('SELECT session_id FROM public.chat_messages WHERE id = $1', [messageId]);
      const sessionId = sessionRes.rows[0]?.session_id;
      if (!sessionId) {
        return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });
      }

      const removed = await query(
        `DELETE FROM public.chat_message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3 RETURNING id`,
        [messageId, userId, emoji]
      );
      if ((removed.rowCount ?? 0) === 0) {
        await query(
          `INSERT INTO public.chat_message_reactions (message_id, user_id, emoji)
           VALUES ($1, $2, $3)
           ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji, created_at = NOW()`,
          [messageId, userId, emoji]
        );
      }
      emitChatEvent(sessionId, { type: 'reaction', sessionId, messageId });
      return NextResponse.json({ success: true });
    }

    if (action === 'edit-chat-message') {
      // Achado em 2026-09-23 (varredura de permissões): a identidade vinha
      // do CORPO da requisição (`userId`) — qualquer um editava mensagem de
      // qualquer outra pessoa só mandando o id de outro usuário no JSON. A
      // regra "só quem enviou edita" precisa comparar contra a sessão
      // verificada, nunca contra um valor que o próprio cliente escolhe.
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }

      const { messageId, text } = body;
      if (!messageId || typeof text !== 'string' || !text.trim()) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }

      const current = await query(
        `SELECT session_id, sender_id, text FROM public.chat_messages WHERE id = $1`,
        [messageId]
      );
      const row = current.rows[0];
      if (!row) {
        return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });
      }
      if (row.sender_id !== authenticatedUser.id) {
        return NextResponse.json({ error: 'Só quem enviou pode editar esta mensagem.' }, { status: 403 });
      }
      if (row.text === text.trim()) {
        return NextResponse.json({ success: true });
      }

      // Guarda a versão ANTERIOR antes de sobrescrever — histórico completo
      // fica em chat_message_edits, chat_messages.text sempre reflete a
      // versão atual (mesmo padrão de uso do internal_chat_messages, só que
      // aqui com histórico real em vez de sobrescrever sem rastro).
      await query(
        `INSERT INTO public.chat_message_edits (message_id, previous_text, edited_by) VALUES ($1, $2, $3)`,
        [messageId, row.text, authenticatedUser.id]
      );
      await query(
        `UPDATE public.chat_messages SET text = $1, edited_at = NOW() WHERE id = $2`,
        [text.trim(), messageId]
      );
      emitChatEvent(row.session_id, { type: 'edited', sessionId: row.session_id, messageId, text: text.trim() });
      return NextResponse.json({ success: true });
    }

    if (action === 'delete-chat-message') {
      // Mesmo achado/correção de edit-chat-message acima: identidade vem da
      // sessão verificada, não do corpo da requisição.
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }

      const { messageId } = body;
      if (!messageId) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }

      // Soft-delete só: o texto original NUNCA é apagado da linha (nem o
      // histórico de edições é removido) — só fica marcado como excluído
      // pra sumir da visualização normal, mantendo rastro auditável (ver
      // migrations/chat_messages_realtime_features.sql).
      const deleted = await query(
        `UPDATE public.chat_messages
         SET deleted_at = NOW(), deleted_by = $2
         WHERE id = $1 AND sender_id = $2 AND deleted_at IS NULL
         RETURNING session_id`,
        [messageId, authenticatedUser.id]
      );
      if (deleted.rowCount === 0) {
        return NextResponse.json({ error: 'Mensagem não encontrada ou sem permissão para excluir.' }, { status: 404 });
      }
      const sessionId = deleted.rows[0].session_id;
      emitChatEvent(sessionId, { type: 'deleted', sessionId, messageId });
      return NextResponse.json({ success: true });
    }

    if (action === 'transcribe-audio') {
      if (!isTranscriptionEnabled()) {
        return NextResponse.json({ error: 'Transcrição desativada neste servidor' }, { status: 403 });
      }

      const { sessionId, messageId, attachmentId } = body;
      const msgRes = await query('SELECT metadata FROM public.chat_messages WHERE id = $1 AND session_id = $2', [messageId, sessionId]);
      const row = msgRes.rows[0];
      if (!row) {
        return NextResponse.json({ error: 'Mensagem não encontrada' }, { status: 404 });
      }

      const attachments: Attachment[] = row.metadata?.attachments || [];
      const attachment = attachments.find(a => a.id === attachmentId);
      if (!attachment || !isAudioAttachment(attachment)) {
        return NextResponse.json({ error: 'Anexo de áudio não encontrado' }, { status: 404 });
      }

      // throwOnError: aqui tem alguém esperando na tela. Devolver a causa real
      // (ffmpeg ausente, timeout, arquivo sumido do volume) evita que todo
      // problema diferente apareça como a mesma frase genérica.
      let transcription: string | null;
      try {
        transcription = await transcribeMessageAudio({ messageId, sessionId, attachment, throwOnError: true });
      } catch (err: any) {
        return NextResponse.json(
          { error: `Não foi possível transcrever o áudio: ${err?.message || 'erro desconhecido'}` },
          { status: 500 }
        );
      }
      if (!transcription) {
        return NextResponse.json({ error: 'Não foi possível transcrever o áudio' }, { status: 500 });
      }

      return NextResponse.json({ success: true, transcription });
    }

    if (action === 'submit-survey-response') {
      const { sessionId, rating, message } = body;

      // Grava a resposta ("1"/"0") como mensagem normal, mas via INSERT direto
      // (sem passar pelo fluxo de push-message) para NÃO acionar o
      // reabre-sessão-fechada — responder a pesquisa não deve reabrir o
      // atendimento como se fosse uma nova conversa.
      if (message) {
        await query(
          `INSERT INTO public.chat_messages (id, session_id, sender_id, sender_name, text, type, metadata, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
          [
            message.id,
            sessionId,
            message.senderId || null,
            message.senderName || null,
            message.text,
            message.type || 'text',
            JSON.stringify({}),
            message.timestamp
          ]
        );
        await query(
          'UPDATE public.chat_sessions SET last_message_at = $1, updated_at = NOW() WHERE id = $2',
          [message.timestamp, sessionId]
        );
        emitChatEvent(sessionId, {
          type: 'survey-response',
          sessionId,
          message: {
            id: message.id,
            senderId: message.senderId || null,
            senderName: message.senderName || null,
            text: message.text,
            timestamp: message.timestamp,
            type: message.type || 'text',
            metadata: {},
            attachments: []
          }
        });
      }

      // Escala de chat_histories.rating é -1 (negativo) / 1 (positivo) — o
      // widget já manda nessa escala, mas clientes com bundle antigo em cache
      // ainda mandam 0 para "ruim", que seria lido como "neutro" e sumiria de
      // todas as contagens de avaliação. Normaliza aqui também.
      const normalizedRating = rating === 1 ? 1 : -1;
      await query(
        `UPDATE public.chat_histories SET rating = $1, rating_at = NOW()
         WHERE id = (SELECT id FROM public.chat_histories WHERE session_id = $2 ORDER BY created_at DESC LIMIT 1)`,
        [normalizedRating, sessionId]
      );
      await query(
        'UPDATE public.chat_sessions SET awaiting_survey_until = NULL WHERE id = $1',
        [sessionId]
      );
      return NextResponse.json({ success: true });
    }

    if (action === 'save-status') {
      const { status } = body;

      // Só o heartbeat de presença do próprio cliente (app-context.tsx) usa
      // esta ação, sempre com o próprio id — mesma trava de log-status-change
      // pra não deixar uma requisição forjada marcar outra pessoa online.
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id || authenticatedUser.id !== status.userId) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }

      await query(
        `INSERT INTO public.analyst_status (user_id, is_online, last_active, current_load)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET
           is_online = EXCLUDED.is_online,
           last_active = EXCLUDED.last_active,
           current_load = EXCLUDED.current_load`,
        [status.userId, status.isOnline, status.lastActive, status.currentLoad]
      );
      return NextResponse.json({ success: true });
    }

    // Batimento de presença: só renova o "estou aqui" (last_active) e DEVOLVE o
    // status que está gravado — nunca grava o status que o aparelho acha que
    // tem. Antes o heartbeat de 60s reenviava o status LOCAL de cada aparelho
    // por log-status-change, então um celular recém-aberto (estado local
    // padrão "Online") sobrescrevia o "Ausente > Almoço" marcado no
    // computador, e o último aparelho a bater sempre ganhava. Agora o servidor
    // é a fonte da verdade: quem troca de status é a ação explícita
    // (log-status-change), e os outros aparelhos adotam o que voltar daqui.
    if (action === 'presence-heartbeat') {
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      const userId = authenticatedUser.id;

      const beforeRes = await query(
        'SELECT status, current_reason, status_since, last_active FROM public.analyst_status WHERE user_id = $1',
        [userId]
      );
      const before = beforeRes.rows[0];
      // Primeiro uso, sem linha ainda: quem cria é log-status-change (o
      // cliente escreve o status inicial dele uma vez).
      if (!before) return NextResponse.json({ status: null, reason: null, statusSince: null });

      const wasStale = isStalePresence(before.last_active);

      // Mesma âncora diária do log-status-change: quem segue Online a virada do
      // dia sem trocar de status ainda precisa ser reancorado.
      await query(
        `UPDATE public.analyst_status SET
           last_active = NOW(),
           is_online = (status = 'online'),
           queue_anchor_at = CASE
             WHEN status = 'online' AND (queue_anchor_date IS NULL OR queue_anchor_date < CURRENT_DATE)
             THEN NOW() ELSE queue_anchor_at END,
           queue_anchor_date = CASE
             WHEN status = 'online' AND (queue_anchor_date IS NULL OR queue_anchor_date < CURRENT_DATE)
             THEN CURRENT_DATE ELSE queue_anchor_date END
         WHERE user_id = $1`,
        [userId]
      );
      // O histórico (status-history-panel.tsx) usa a última linha de heartbeat
      // pra saber até quando um turno durou — segue gravando uma linha, mas
      // com o status REAL do servidor, não o do aparelho.
      await query(
        `INSERT INTO public.user_status_history (user_id, status, reason, timestamp)
         VALUES ($1, $2, $3, NOW())`,
        [userId, before.status, before.current_reason]
      );

      // Voltou de uma presença vencida como Online: passa a contar pro rodízio
      // agora (mesma regra de log-status-change).
      if (before.status === 'online' && wasStale) {
        try {
          const dispatched = await dispatchPendingChatSessions();
          await Promise.all(dispatched.map(d => notifyUser(d.assigneeId, {
            title: 'Novo atendimento atribuído a você',
            body: `${d.customerName || 'Cliente'} está aguardando atendimento.`,
            url: `/chat?chat=${d.sessionId}`,
            tag: `chat_assign:${d.sessionId}`
          })));
        } catch (err) {
          console.error('[queue] Falha ao redistribuir atendimentos pendentes após heartbeat:', err);
        }
      }

      return NextResponse.json({
        status: before.status,
        reason: before.current_reason || null,
        statusSince: before.status_since || null
      });
    }

    if (action === 'log-status-change') {
      const { userId, status, reason } = body;

      // Ninguém decide Online/Ausente por outra pessoa — só o próprio dono
      // do status. Colegas só podem forçar Offline (ex.: "derrubar login" de
      // alguém preso como disponível sem estar), e mesmo isso exige uma das
      // permissões de supervisão de fila/equipe. Sem isso, qualquer sessão
      // autenticada podia forjar o userId no corpo da requisição e fraudar o
      // rodízio de atendimento marcando um colega como disponível.
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      if (authenticatedUser.id !== userId) {
        if (status !== 'offline') {
          return NextResponse.json({ error: 'Só o próprio usuário pode alterar o status para Online/Ausente.' }, { status: 403 });
        }
        const actorRes = await query('SELECT role FROM public.profiles WHERE id = $1', [authenticatedUser.id]);
        const actor = { id: authenticatedUser.id, role: actorRes.rows[0]?.role || '' };
        if (!(await canForceOthersOffline(actor))) {
          return NextResponse.json({ error: 'Você não tem permissão para alterar o status de outro usuário.' }, { status: 403 });
        }
      }

      const isOnline = status === 'online';

      // Estado ANTES do upsert, pra decidir lá embaixo se vale reprocessar a
      // fila de pendentes. Esta rota é usada tanto pelo toggle manual quanto
      // pelo heartbeat de 60s (app-context.tsx) — reprocessar a cada heartbeat
      // de cada analista online seria puro desperdício.
      const beforeRes = await query(
        'SELECT status, last_active FROM public.analyst_status WHERE user_id = $1',
        [userId]
      );
      const before = beforeRes.rows[0];
      const wasOnline = before?.status === 'online';
      const wasStale = !before || isStalePresence(before.last_active);

      // Mesma lógica de âncora diária de app/actions.ts#updateUserStatus —
      // ver migrations/queue_daily_anchor.sql. Este é o ponto usado tanto
      // pelo toggle manual quanto pelo heartbeat de 60s (app-context.tsx),
      // então o heartbeat repetindo o mesmo status não pode reancorar.
      //
      // status_since (ver migrations/analyst_status_since.sql) só avança
      // quando status OU current_reason realmente mudam — o heartbeat
      // repetindo o mesmo status/motivo não pode empurrá-lo pra frente,
      // senão o cronômetro de almoço "reinicia" toda vez que o sistema é
      // reaberto (statusSince em /api/auth/me lia last_active, que o
      // heartbeat sempre atualiza; ver comentário lá).
      await query(
        `INSERT INTO public.analyst_status (user_id, is_online, last_active, current_reason, status, status_since, queue_anchor_at, queue_anchor_date)
         VALUES ($1, $2, NOW(), $3, $4, NOW(), CASE WHEN $2 THEN NOW() END, CASE WHEN $2 THEN CURRENT_DATE END)
         ON CONFLICT (user_id) DO UPDATE SET
           is_online = EXCLUDED.is_online,
           last_active = NOW(),
           current_reason = EXCLUDED.current_reason,
           status = EXCLUDED.status,
           status_since = CASE
             WHEN analyst_status.status IS DISTINCT FROM EXCLUDED.status
               OR analyst_status.current_reason IS DISTINCT FROM EXCLUDED.current_reason
             THEN NOW() ELSE COALESCE(analyst_status.status_since, NOW()) END,
           queue_anchor_at = CASE
             WHEN EXCLUDED.is_online AND (analyst_status.queue_anchor_date IS NULL OR analyst_status.queue_anchor_date < CURRENT_DATE)
             THEN NOW() ELSE analyst_status.queue_anchor_at END,
           queue_anchor_date = CASE
             WHEN EXCLUDED.is_online AND (analyst_status.queue_anchor_date IS NULL OR analyst_status.queue_anchor_date < CURRENT_DATE)
             THEN CURRENT_DATE ELSE analyst_status.queue_anchor_date END`,
        [userId, isOnline, reason || null, status]
      );
      await query(
        `INSERT INTO public.user_status_history (user_id, status, reason, timestamp)
         VALUES ($1, $2, $3, NOW())`,
        [userId, status, reason || null]
      );

      // Atendimentos que ficaram em 'pending' por não haver ninguém elegível
      // quando chegaram (ver dispatchPendingChatSessions). Só vale a pena
      // tentar quando este analista passou a contar pro rodízio agora: entrou
      // como online, ou voltou de uma presença já vencida (is_online seguia
      // true, mas sem heartbeat pickNextQueueAssignee o ignorava).
      if (isOnline && (!wasOnline || wasStale)) {
        try {
          const dispatched = await dispatchPendingChatSessions();
          await Promise.all(dispatched.map(d => notifyUser(d.assigneeId, {
            title: 'Novo atendimento atribuído a você',
            body: `${d.customerName || 'Cliente'} está aguardando atendimento.`,
            url: `/chat?chat=${d.sessionId}`,
            tag: `chat_assign:${d.sessionId}`
          })));
        } catch (err) {
          console.error('[queue] Falha ao redistribuir atendimentos pendentes após mudança de status:', err);
        }
      }

      return NextResponse.json({ success: true });
    }

    if (action === 'save-absence-reason') {
      const { reason } = body;
      await query('INSERT INTO public.absence_reasons (label) VALUES ($1)', [reason.label]);
      return NextResponse.json({ success: true });
    }

    if (action === 'delete-absence-reason') {
      const { id } = body;
      await query('DELETE FROM public.absence_reasons WHERE id = $1', [id]);
      return NextResponse.json({ success: true });
    }

    if (action === 'save-internal-chat') {
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!(await temPermissaoChatInterno(authenticatedUser as any))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }

      const { chat } = body;

      // Rede de segurança contra duplicidade de conversa 1:1 (além do índice
      // único idx_internal_chats_direct_pair, que garante isso no schema):
      // se já existe outra conversa direct com esse mesmo par de membros,
      // devolve o id dela em vez de inserir uma linha nova. Cobre a corrida
      // entre abas/cliques rápidos que o dedupe client-side (rooms.find em
      // chat-internal/page.tsx) sozinho não fecha. `id <> $1` garante que
      // isso não interfere num UPDATE normal de uma conversa já existente.
      if (chat.type === 'direct' && Array.isArray(chat.memberIds) && chat.memberIds.length === 2) {
        const [memberA, memberB] = chat.memberIds;
        const dupCheck = await query(
          `SELECT id FROM public.internal_chats
           WHERE type = 'direct' AND id <> $1
             AND cardinality(member_ids) = 2
             AND member_ids @> ARRAY[$2, $3]::uuid[]
           LIMIT 1`,
          [chat.id, memberA, memberB]
        );
        if ((dupCheck.rowCount ?? 0) > 0) {
          return NextResponse.json({ success: true, chatId: dupCheck.rows[0].id, deduped: true });
        }
      }

      await query(
        `INSERT INTO public.internal_chats (
           id, name, image_url, type, member_ids, last_message_at,
           pinned_by, pinned_message_ids, muted_by, read_later_by, hidden_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           image_url = EXCLUDED.image_url,
           type = EXCLUDED.type,
           member_ids = EXCLUDED.member_ids,
           last_message_at = EXCLUDED.last_message_at,
           pinned_by = EXCLUDED.pinned_by,
           pinned_message_ids = EXCLUDED.pinned_message_ids,
           muted_by = EXCLUDED.muted_by,
           read_later_by = EXCLUDED.read_later_by,
           hidden_by = EXCLUDED.hidden_by`,
        [
          chat.id, chat.name, chat.imageUrl || null, chat.type, chat.memberIds || [],
          chat.lastMessageAt || null, chat.pinnedBy || [], chat.pinnedMessageIds || [],
          chat.mutedBy || [], chat.readLaterBy || [], chat.hiddenBy || []
        ]
      );
      return NextResponse.json({ success: true, chatId: chat.id });
    }

    if (action === 'close-internal-chat') {
      // Fechar conversa do chat interno (2026-12-03, pedido do usuário). Só
      // quem participa fecha, e só pra si. Conversa direta SEM nenhuma
      // mensagem é apagada de vez (não há nada a perder — eram as salas
      // criadas só por clicar num contato, antes de a conversa nascer só na
      // 1ª mensagem); o resto é tirado da lista de quem fechou (hidden_by) e
      // volta sozinho quando chegar mensagem nova (save-internal-message).
      const actor = await getCurrentActionUser();
      if (!(await temPermissaoChatInterno(actor))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }
      const { chatId } = body;
      if (!chatId) return NextResponse.json({ error: 'chatId é obrigatório.' }, { status: 400 });
      const chatRes = await query(
        `SELECT c.id, c.type, ($2::uuid = ANY(c.member_ids)) AS is_member,
                EXISTS (SELECT 1 FROM public.internal_chat_messages m WHERE m.chat_id = c.id) AS has_messages
           FROM public.internal_chats c WHERE c.id = $1`,
        [String(chatId), actor!.id]
      );
      const chat = chatRes.rows[0];
      if (!chat) return NextResponse.json({ success: true, deleted: true });
      if (!chat.is_member) return NextResponse.json({ error: 'Você não participa desta conversa.' }, { status: 403 });
      if (chat.type === 'direct' && !chat.has_messages) {
        await query(
          `DELETE FROM public.internal_chats c WHERE c.id = $1
              AND NOT EXISTS (SELECT 1 FROM public.internal_chat_messages m WHERE m.chat_id = c.id)`,
          [chat.id]
        );
        return NextResponse.json({ success: true, deleted: true });
      }
      await query(
        `UPDATE public.internal_chats
            SET hidden_by = CASE WHEN $2::uuid = ANY(hidden_by) THEN hidden_by ELSE array_append(COALESCE(hidden_by, '{}'), $2::uuid) END
          WHERE id = $1`,
        [chat.id, actor!.id]
      );
      return NextResponse.json({ success: true, deleted: false });
    }

    if (action === 'delete-internal-message') {
      // Mesmo achado de edit/delete-chat-message: identidade vinha do corpo
      // (`userId`) — qualquer um apagava mensagem de qualquer outro só
      // mandando o id de outro usuário no JSON. Comparar contra a sessão
      // verificada corrige os dois lados (é a própria mensagem E o próprio
      // chat interno) de uma vez.
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }

      const { chatId, messageId } = body;
      if (!chatId || !messageId) {
        return NextResponse.json({ error: 'Dados incompletos para excluir a mensagem.' }, { status: 400 });
      }

      const deleted = await query(
        `DELETE FROM public.internal_chat_messages
         WHERE id = $1 AND chat_id = $2 AND sender_id = $3
         RETURNING id`,
        [messageId, chatId, authenticatedUser.id]
      );

      if (deleted.rowCount === 0) {
        return NextResponse.json({ error: 'Mensagem não encontrada ou sem permissão para excluir.' }, { status: 404 });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'save-internal-message') {
      // Achado em 2026-09-23: `senderId`/`senderName` vinham do corpo — dava
      // pra mandar mensagem no chat interno se passando por outra pessoa.
      // Usa a sessão verificada pros dois campos.
      const actor = await getCurrentActionUser();
      if (!(await temPermissaoChatInterno(actor))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }

      const { chatId, message } = body;
      // Anexo chega do client como data: URL e é gravado em disco aqui (ver
      // lib/services/attachment-storage.ts) — no banco fica só a URL.
      const internalAttachments = await persistAttachments(message.attachments || []);
      const internalMetadata = { ...message.metadata, attachments: internalAttachments };
      const inserted = await query(
        `INSERT INTO public.internal_chat_messages (chat_id, sender_id, sender_name, text, type, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING id, created_at`,
        [
          chatId,
          actor!.id,
          actor!.name,
          message.text,
          message.type || 'text',
          JSON.stringify(internalMetadata),
          message.timestamp || new Date().toISOString()
        ]
      );
      // Mensagem nova reabre a conversa pra quem a tinha fechado (2026-12-03):
      // fechar é tirar da lista até alguém escrever de novo, não arquivar pra
      // sempre — antes a conversa oculta não voltava e a mensagem passava
      // despercebida.
      await query(
        "UPDATE public.internal_chats SET last_message_at = $1, hidden_by = '{}' WHERE id = $2",
        [message.timestamp || new Date().toISOString(), chatId]
      );
      emitInternalChatEvent(chatId, { type: 'message', chatId });

      // Push real (Web Push) pra quem não é o remetente — sem isso, quem tem
      // a aba minimizada só sabia da mensagem no próximo poll de
      // notificações (até 10s, sujeito ainda ao throttling de aba em segundo
      // plano do navegador). Mesmo padrão sem checagem de "viewer ativo" já
      // usado pelo canal WhatsApp (não existe hoje um "internal_chat_viewers"
      // equivalente a chat_session_viewers).
      (async () => {
        try {
          const chatRes = await query('SELECT member_ids FROM public.internal_chats WHERE id = $1', [chatId]);
          const memberIds: string[] = chatRes.rows[0]?.member_ids || [];
          const recipientIds = memberIds.filter(id => id !== actor!.id);
          await Promise.all(recipientIds.map(id => notifyUser(id, {
            title: `Nova mensagem de ${actor!.name || 'alguém do time'}`,
            body: message.text || 'Anexo enviado',
            url: '/chat-internal',
            tag: `internal_chat_message:${inserted.rows[0].id}`
          })));
        } catch (err) {
          console.error('[push] Falha ao notificar chat interno:', err);
        }
      })();

      return NextResponse.json({ success: true, id: inserted.rows[0].id });
    }

    if (action === 'internal-chat-typing') {
      // Achado em 2026-09-23: `userId`/`userName` vinham do corpo — qualquer
      // um disparava "fulano está digitando" fingindo ser outra pessoa. Usa
      // a sessão verificada pros dois campos (getCurrentActionUser já traz o
      // nome, sem precisar de outra consulta).
      const actor = await getCurrentActionUser();
      if (!(await temPermissaoChatInterno(actor))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }
      const { chatId } = body;
      if (!chatId) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }
      emitInternalChatEvent(chatId, { type: 'typing', chatId, userId: actor!.id, userName: actor!.name });
      return NextResponse.json({ success: true });
    }

    if (action === 'toggle-internal-message-reaction') {
      // Mesmo achado: `userId` vinha do corpo — qualquer um reagia (ou
      // removia a reação de outro) fingindo ser outra pessoa.
      const actor = await getCurrentActionUser();
      if (!(await temPermissaoChatInterno(actor))) {
        return NextResponse.json({ error: 'Você não tem permissão para acessar o chat interno.' }, { status: 403 });
      }
      const { messageId, emoji } = body;
      if (!messageId || !emoji) {
        return NextResponse.json({ error: 'Dados incompletos.' }, { status: 400 });
      }
      const chatRes = await query('SELECT chat_id FROM public.internal_chat_messages WHERE id = $1', [messageId]);
      const chatId = chatRes.rows[0]?.chat_id;
      if (!chatId) {
        return NextResponse.json({ error: 'Mensagem não encontrada.' }, { status: 404 });
      }

      // Clicar no mesmo emoji que já reagiu remove a reação (toggle); um
      // emoji diferente substitui — só 1 reação por pessoa por mensagem,
      // igual WhatsApp/Telegram.
      const removed = await query(
        `DELETE FROM public.internal_chat_message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3 RETURNING id`,
        [messageId, actor!.id, emoji]
      );
      if ((removed.rowCount ?? 0) === 0) {
        await query(
          `INSERT INTO public.internal_chat_message_reactions (message_id, user_id, emoji)
           VALUES ($1, $2, $3)
           ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji, created_at = NOW()`,
          [messageId, actor!.id, emoji]
        );
      }
      emitInternalChatEvent(chatId, { type: 'reaction', chatId, messageId });
      return NextResponse.json({ success: true });
    }

    if (action === 'summarize-history') {
      // Mesma checagem de sessão usada em log-status-change/save-status
      // (token do cookie), sem exigir permissão fina extra — quem já pode
      // ver o Histórico de Conversas (tela gated por tickets:read) pode
      // pedir o resumo dela.
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      const actorRes = await query(
        `SELECT p.role, COALESCE(rp.permissions, '{}'::text[]) AS permissions
         FROM public.profiles p LEFT JOIN public.role_permissions rp ON rp.id = p.access_profile_id
         WHERE p.id = $1`,
        [authenticatedUser.id]
      );
      const actor = actorRes.rows[0];
      const authorized = actor?.role === 'Administrador' || (actor?.permissions || []).includes('tickets:read');
      if (!authorized) {
        return NextResponse.json({ error: 'Você não tem permissão para resumir conversas.' }, { status: 403 });
      }

      const historyId = typeof body?.historyId === 'string' ? body.historyId : null;
      if (!historyId) {
        return NextResponse.json({ error: 'historyId é obrigatório.' }, { status: 400 });
      }
      // UUID inválido faria a query estourar "invalid input syntax for type
      // uuid" antes mesmo de checar "conversa não encontrada" — valida aqui
      // pra sempre devolver um erro claro em vez do genérico de falha
      // transitória.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(historyId)) {
        return NextResponse.json({ error: 'historyId inválido.' }, { status: 400 });
      }

      try {
        const result = await getOrGenerateChatSummary(historyId);
        return NextResponse.json(result);
      } catch (err: any) {
        // Detalhe técnico completo só no log do servidor — o motivo exato da
        // falha (config ausente, limite do Groq, sem transcrição) já vira uma
        // mensagem clara e específica pro cliente, nunca um JSON cru de erro.
        console.error('[chats] Erro ao gerar resumo de conversa:', err);

        if (err instanceof ChatSummaryNotFoundError) {
          return NextResponse.json({ error: err.message }, { status: 404 });
        }
        if (err instanceof ChatSummaryGenerationError) {
          return NextResponse.json({ error: err.message }, { status: 422 });
        }
        if (err instanceof AssistantNotConfiguredError) {
          return NextResponse.json(
            { error: 'Resumo por IA ainda não configurado — peça pra alguém do time técnico configurar a chave do Groq.' },
            { status: 503 }
          );
        }

        const status = err?.status;
        const code = err?.error?.error?.code ?? err?.error?.code;
        if (status === 429 || code === 'rate_limit_exceeded') {
          const wait = parseGroqRetryWait(typeof err?.message === 'string' ? err.message : '');
          return NextResponse.json(
            { error: `O resumo por IA atingiu o limite de uso gratuito de hoje.${wait ? ` Tente novamente em ${wait}.` : ' Tente novamente mais tarde.'}` },
            { status: 429 }
          );
        }

        return NextResponse.json({ error: 'Não foi possível gerar o resumo agora. Tente de novo em instantes.' }, { status: 502 });
      }
    }

    if (action === 'requeue-dissatisfaction') {
      // Mesma checagem de permissão de 'summarize-history' — quem pode ver o
      // Histórico de Conversas pode pedir reprocessamento manual de uma
      // linha (backfill do detector é sempre opt-in, uma linha por vez, ver
      // migrations/chat_histories_dissatisfaction.sql).
      const token = (await cookies()).get('token')?.value;
      const authenticatedUser = token ? await verifyJWT(token) : null;
      if (!authenticatedUser?.id) {
        return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
      }
      const actorRes = await query(
        `SELECT p.role, COALESCE(rp.permissions, '{}'::text[]) AS permissions
         FROM public.profiles p LEFT JOIN public.role_permissions rp ON rp.id = p.access_profile_id
         WHERE p.id = $1`,
        [authenticatedUser.id]
      );
      const actor = actorRes.rows[0];
      const authorized = actor?.role === 'Administrador' || (actor?.permissions || []).includes('tickets:read');
      if (!authorized) {
        return NextResponse.json({ error: 'Você não tem permissão para reprocessar conversas.' }, { status: 403 });
      }

      const historyId = typeof body?.historyId === 'string' ? body.historyId : null;
      if (!historyId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(historyId)) {
        return NextResponse.json({ error: 'historyId inválido.' }, { status: 400 });
      }

      const res = await query(
        `UPDATE public.chat_histories
         SET dissatisfaction_processed_at = NULL, dissatisfaction_attempts = 0, dissatisfaction_last_error = NULL
         WHERE id = $1
         RETURNING id`,
        [historyId]
      );
      if (res.rowCount === 0) {
        return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'save-history') {
      const { history } = body;
      // Fim, duração e 1ª resposta são decididos AQUI, não pelo que o navegador manda
      // (history.finishedAt / durationSeconds / firstResponseSeconds são ignorados).
      // Achado em 2026-09-28: o relógio do navegador de alguns analistas está 3-4 min
      // atrasado, então o fim gravado ficava ANTES do início (duração negativa), e o
      // tempo de 1ª resposta, calculado no navegador sobre as mensagens da tela, dava
      // vazio ou negativo (contava a mensagem do próprio cliente e a de template
      // enviada antes da conversa). Fim = relógio do banco; início nunca no futuro;
      // 1ª resposta = public.chat_first_response_seconds (migrations/chat_first_response_seconds.sql).
      // Não duplica: se a conversa JÁ está encerrada e já tem um histórico
      // gravado nos últimos 10 min, é o mesmo encerramento chegando de novo
      // (2º clique em Finalizar, outra aba) — achado 2026-11-10, chamado #6779:
      // 99 conversas em produção com histórico duplicado, contadas 2x nos
      // relatórios. As duas condições juntas, e não só "já existe histórico",
      // porque uma conversa pode ser REABERTA com o mesmo id
      // (PyvonService.startConversation) e encerrada de novo — esse 2º
      // encerramento é legítimo e precisa do próprio histórico (a conversa está
      // aberta quando ele é gravado). Não depende do relógio do navegador: as
      // duas datas comparadas são do banco.
      const insertHistory = (firstResponseExpr: string) => query(
        `INSERT INTO public.chat_histories (session_id, customer_id, customer_name, customer_phone, assignee_id, started_at, finished_at, duration_seconds, first_response_seconds, rating, transcript)
         SELECT $1::uuid, $2::uuid, $3::text, $4::text, $5::uuid,
                x.started_at, NOW(), GREATEST(0, EXTRACT(EPOCH FROM (NOW() - x.started_at)))::int,
                ${firstResponseExpr}, $6::int, $7::text
           FROM (SELECT LEAST(COALESCE($8::timestamptz, NOW()), NOW()) AS started_at) x
          WHERE NOT EXISTS (
            SELECT 1 FROM public.chat_sessions s
             WHERE s.id = $1::uuid AND s.status = 'closed'
               AND EXISTS (
                 SELECT 1 FROM public.chat_histories h
                  WHERE h.session_id = s.id AND h.created_at > NOW() - INTERVAL '10 minutes'
               )
          )`,
        [
          history.sessionId,
          history.customerId || null,
          history.customerName || null,
          history.customerPhone || null,
          history.assigneeId || null,
          // ?? e não || : rating 0 ("neutro") é valor válido e virava null aqui.
          history.rating ?? null,
          history.transcript || '',
          history.startedAt || null
        ]
      );
      let inserted;
      try {
        inserted = await insertHistory('public.chat_first_response_seconds($1::uuid)');
      } catch (err: any) {
        // 42883 = função inexistente: código publicado antes da migration. Grava sem o
        // tempo de 1ª resposta (que é recalculável depois) em vez de perder o histórico.
        if (err?.code !== '42883') throw err;
        console.error('[save-history] public.chat_first_response_seconds ausente — aplique migrations/chat_first_response_seconds.sql');
        inserted = await insertHistory('NULL::int');
      }
      if (inserted.rowCount === 0) {
        console.warn(`[save-history] histórico duplicado ignorado (conversa ${history.sessionId} já encerrada e com histórico recente)`);
        return NextResponse.json({ success: true, duplicate: true });
      }
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Action não suportada.' }, { status: 400 });
  } catch (error: any) {
    console.error('Error in chats POST:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
