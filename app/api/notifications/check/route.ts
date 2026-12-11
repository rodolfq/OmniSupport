import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { verifyJWT } from '@/lib/jwt';
import { isClosedTicketStatus } from '@/lib/ticket-status';
import { ticketHeadline } from '@/lib/utils';
import { suggestionStatusLabel } from '@/lib/suggestions';

function isCompanyUser(role?: string | null) {
  return role === 'Cliente' || role === 'Funcionário';
}

function isTeamUser(role?: string | null) {
  return role === 'Administrador' || role === 'Equipe' || role === 'Time Interno';
}

function ticketNumberLabel(ticketNumber?: number | string | null, id?: string) {
  return ticketNumber ? `#${String(ticketNumber).padStart(4, '0')}` : `#${String(id || '').slice(0, 8)}`;
}

function internalTicketLabel(ticketNumber?: number | string | null, id?: string) {
  return ticketNumber ? `INT-${String(ticketNumber).padStart(4, '0')}` : `INT-${String(id || '').slice(0, 8)}`;
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value;

    if (!token) {
      return NextResponse.json({ notifications: [] }, { status: 401 });
    }

    const decoded = await verifyJWT(token);
    if (!decoded?.id) {
      return NextResponse.json({ notifications: [] }, { status: 401 });
    }

    const sinceParam = request.nextUrl.searchParams.get('since');
    const since = sinceParam && !Number.isNaN(Date.parse(sinceParam))
      ? new Date(sinceParam).toISOString()
      : new Date(Date.now() - 30_000).toISOString();

    const userResult = await query(
      // now() junto: é a hora DO BANCO em que esta checagem começou, devolvida
      // como checkedAt para o cliente usar como próximo "since". Antes o cliente
      // usava a hora do próprio computador — com relógio atrasado em relação ao
      // banco (151 s no caso real de 2026-12-07), o mesmo evento voltava a cada
      // 3 s até o atraso passar, e cada volta recarregava as listas da tela.
      'SELECT id, name, role, company_id, phone, view_all_company_tickets, internal_team_ids, now() AS checked_at FROM public.profiles WHERE id = $1',
      [decoded.id]
    );

    if (userResult.rowCount === 0) {
      return NextResponse.json({ notifications: [] }, { status: 401 });
    }

    const user = userResult.rows[0];
    const events: any[] = [];

    // Time: igual à regra de push nativo (getChatRecipientIds em
    // notification-recipients.ts) — responsável já atribuído = só ele; sem
    // responsável = pool de quem atende a fila da conversa; sem fila (ou fila
    // sem membros) = time inteiro. Faltava aqui (achado em 2026-09-18): esta
    // consulta nunca filtrou por responsável/fila, só excluía o próprio
    // remetente — qualquer analista online recebia aviso de TODA conversa,
    // mesmo já atribuída a outra pessoa.
    const chatWhere = isTeamUser(user.role)
      ? `(m.sender_id IS NULL OR m.sender_id <> $2::uuid)
         AND (
           s.assignee_id = $2::uuid
           OR (
             s.assignee_id IS NULL
             AND (
               s.queue_id IS NULL
               OR EXISTS (SELECT 1 FROM public.queues q WHERE q.id = s.queue_id AND $2::uuid = ANY(q.member_ids))
               OR NOT EXISTS (SELECT 1 FROM public.queues q WHERE q.id = s.queue_id AND q.member_ids IS NOT NULL AND array_length(q.member_ids, 1) > 0)
             )
           )
         )`
      : `(s.customer_id = $2::uuid OR (s.customer_phone IS NOT NULL AND $3::text IS NOT NULL AND regexp_replace(s.customer_phone, '\\D', '', 'g') = regexp_replace($3::text, '\\D', '', 'g'))) AND (m.sender_id IS NULL OR m.sender_id <> $2::uuid)`;

    const chatParams = isTeamUser(user.role) ? [since, user.id] : [since, user.id, user.phone || null];
    const chatMessages = await query(
      `SELECT m.id, m.session_id, m.sender_name, m.text, m.created_at, s.customer_name
       FROM public.chat_messages m
       JOIN public.chat_sessions s ON s.id = m.session_id
       WHERE m.created_at > $1
         -- Sessão fechada só recebe mensagem nova no caso da resposta da
         -- pesquisa de satisfação ("1"/"0" atrasado, ver whatsapp-service.ts)
         -- — essa já tem notificação própria
         -- (chat_survey_response, abaixo). Sem este filtro, a mesma mensagem
         -- virava também um "Nova mensagem" duplicado e confuso.
         AND s.status != 'closed'
         -- Log de troca de marcador tem notificação própria, mais abaixo,
         -- restrita ao responsável — sem este filtro, todo o time recebia
         -- "nova mensagem" a cada marcador trocado (m.sender_id é sempre NULL
         -- nesse log, e chatWhere aceita NULL pra qualquer um do time).
         AND (m.metadata->>'systemEvent') IS DISTINCT FROM 'tags-updated'
         AND ${chatWhere}
       ORDER BY m.created_at ASC
       LIMIT 50`,
      chatParams
    );

    chatMessages.rows.forEach((message) => {
      const senderName = message.sender_name || (isCompanyUser(user.role) ? 'Suporte' : message.customer_name || 'Cliente');
      events.push({
        sourceId: `chat_message:${message.id}`,
        title: `Nova mensagem de ${senderName}`,
        message: message.text || 'Anexo enviado',
        type: 'chat_message',
        targetId: message.session_id,
        createdAt: message.created_at
      });
    });

    // Marcador de conversa trocado — ao contrário da "nova mensagem" acima,
    // só quem é responsável pela conversa precisa saber, e só quando quem
    // trocou não foi ele mesmo (ver actorId gravado em set-tags,
    // app/api/chat-sessions/route.ts). Time inteiro / conversa sem
    // responsável não gera aviso nenhum aqui — marcador é organização de
    // quem já está com o atendimento, não um chamado à ação pro resto do
    // time.
    if (isTeamUser(user.role)) {
      const tagMessages = await query(
        `SELECT m.id, m.session_id, m.text, m.created_at
         FROM public.chat_messages m
         JOIN public.chat_sessions s ON s.id = m.session_id
         WHERE m.created_at > $1
           AND s.status != 'closed'
           AND m.metadata->>'systemEvent' = 'tags-updated'
           AND s.assignee_id = $2::uuid
           AND (m.metadata->>'actorId') IS DISTINCT FROM $2::text
         ORDER BY m.created_at ASC
         LIMIT 50`,
        [since, user.id]
      );

      tagMessages.rows.forEach((message) => {
        events.push({
          sourceId: `chat_message:${message.id}`,
          title: 'Marcadores atualizados',
          message: message.text,
          type: 'chat_message',
          targetId: message.session_id,
          createdAt: message.created_at
        });
      });
    }

    const relevantTicketClause = isCompanyUser(user.role)
      ? user.view_all_company_tickets
        ? `($3::boolean IS NOT NULL AND (t.company_id = $4::uuid OR t.customer_id = $2::uuid OR $2::uuid = ANY(COALESCE(t.employee_ids, '{}'::uuid[]))))`
        : `($3::boolean IS NOT NULL AND (t.customer_id = $2::uuid OR $2::uuid = ANY(COALESCE(t.employee_ids, '{}'::uuid[]))))`
      : `($3::boolean = true OR t.assignee_id = $2::uuid OR t.created_by = $2::uuid)`;
    const relevantTicketParams = isCompanyUser(user.role) && user.view_all_company_tickets
      ? [since, user.id, true, user.company_id || null]
      : [since, user.id, user.role === 'Administrador' || user.role === 'Equipe' || isCompanyUser(user.role)];

    const ticketMessages = await query(
      `SELECT m.id, m.ticket_id, m.content, m.created_at, t.title, t.public_ticket_number
       FROM public.ticket_messages m
       JOIN public.tickets t ON t.id = m.ticket_id
       WHERE m.created_at > $1
         AND (m.author_id IS NULL OR m.author_id <> $2::uuid)
         AND m.type NOT IN ('system', 'system_log')
         AND (${isCompanyUser(user.role) ? 'm.is_visible_to_customer = true' : 'true'})
         AND ${relevantTicketClause}
       ORDER BY m.created_at ASC
       LIMIT 50`,
      relevantTicketParams
    );

    ticketMessages.rows.forEach((message) => {
      events.push({
        sourceId: `ticket_message:${message.id}`,
        title: `Atualização: ${ticketHeadline(message.title, ticketNumberLabel(message.public_ticket_number, message.ticket_id))}`,
        message: message.content || message.title,
        type: 'ticket_update',
        targetId: message.ticket_id,
        createdAt: message.created_at
      });
    });

    const changedTickets = await query(
      `SELECT t.id, t.public_ticket_number, t.title, t.status, t.created_at, t.updated_at, t.assignee_id
       FROM public.tickets t
       WHERE t.updated_at > $1
         AND t.updated_at > t.created_at
         -- Quem editou o próprio chamado (fechou, se auto-atribuiu) já viu a
         -- confirmação visual na hora — não precisa do aviso de volta.
         AND (t.updated_by IS NULL OR t.updated_by <> $2::uuid)
         AND ${relevantTicketClause}
       ORDER BY t.updated_at ASC
       LIMIT 50`,
      relevantTicketParams
    );

    changedTickets.rows.forEach((ticket) => {
      const closed = isClosedTicketStatus(ticket.status);
      const assignedToUser = ticket.assignee_id === user.id;
      const becameMine = assignedToUser && !isCompanyUser(user.role);

      // Uma edição de campo "silenciosa" (sem mensagem) só vira notificação
      // quando muda o que a pessoa precisa fazer: o chamado fechou, ou
      // passou a ser dela agora. Troca de prioridade/categoria/tag etc. não
      // gera aviso — quem editou já viu a confirmação visual na hora (ver
      // ticket-detail-modal.tsx), e o resto do time não precisa ser avisado
      // de cada campo alterado nos outros chamados.
      if (!closed && !becameMine) return;

      const type = closed ? 'ticket_closed' : 'ticket_assigned';
      // Nome do chamado no título, número no fim (2026-12-07, pedido do
      // usuário) — o texto do aviso fica só com o número, para não repetir o nome.
      const numberLabel = ticketNumberLabel(ticket.public_ticket_number, ticket.id);
      const title = closed
        ? `Chamado encerrado: ${ticketHeadline(ticket.title, numberLabel)}`
        : `Chamado atribuído: ${ticketHeadline(ticket.title, numberLabel)}`;

      events.push({
        sourceId: `${type}:${ticket.id}:${new Date(ticket.updated_at).getTime()}`,
        title,
        message: `Chamado ${numberLabel}`,
        type,
        targetId: ticket.id,
        createdAt: ticket.updated_at
      });
    });

    if (isTeamUser(user.role)) {
      // "Novo chamado" só aparece quando o PRÓPRIO cliente abriu o chamado,
      // pelo acesso de cliente (decisão do usuário, 2026-09-24): quem criou é
      // Cliente ou Funcionário. Chamado aberto por analista, pela integração
      // (created_by nulo) ou gerado de uma conversa não avisa ninguém. Mesma
      // regra do push em app/api/tickets/route.ts.
      const newTickets = await query(
        `SELECT t.id, t.public_ticket_number, t.title, t.created_at
         FROM public.tickets t
         WHERE t.created_at > $1
           AND EXISTS (
             SELECT 1 FROM public.profiles creator
             WHERE creator.id = t.created_by AND creator.role IN ('Cliente', 'Funcionário')
           )
         ORDER BY t.created_at ASC
         LIMIT 50`,
        [since]
      );

      newTickets.rows.forEach((ticket) => {
        events.push({
          sourceId: `ticket_new:${ticket.id}`,
          title: `Novo chamado: ${ticketHeadline(ticket.title, ticketNumberLabel(ticket.public_ticket_number, ticket.id))}`,
          message: `Chamado ${ticketNumberLabel(ticket.public_ticket_number, ticket.id)}`,
          type: 'ticket_new',
          targetId: ticket.id,
          createdAt: ticket.created_at
        });
      });

      // Tickets internos são só pra quem atende ou dá suporte (Administrador/
      // Equipe/Time Interno) — clientes/funcionários nunca enxergam essa
      // tela, então nem vale a pena consultar pra eles.
      const internalMessages = await query(
        `SELECT m.id, m.internal_ticket_id, m.content, m.type AS msg_type, m.created_at,
                it.internal_ticket_number, it.title AS ticket_title
         FROM public.internal_ticket_messages m
         JOIN public.internal_tickets it ON it.id = m.internal_ticket_id
         WHERE m.created_at > $1
           AND (m.author_id IS NULL OR m.author_id <> $2::uuid)
           -- Só o CRIADOR e o RESPONSÁVEL atual são avisados (2026-11-13,
           -- pedido do usuário). Antes também entravam toda a equipe do
           -- ticket e quem estava nos chamados vinculados — o aviso chegava
           -- pra todo mundo.
           -- + quem foi marcado com @ NESTA nota (2026-11-16), só nela.
           AND (it.assignee_id = $2::uuid OR it.creator_id = $2::uuid
                OR (m.type NOT IN ('system', 'system_log') AND m.content LIKE $3))
         ORDER BY m.created_at ASC
         LIMIT 50`,
        [since, user.id, `%data-id="${user.id}"%`]
      );

      internalMessages.rows.forEach((message) => {
        const label = internalTicketLabel(message.internal_ticket_number, message.internal_ticket_id);
        const isStatusEvent = message.msg_type === 'system' || message.msg_type === 'system_log';
        const mentionedMe = !isStatusEvent && String(message.content || '').includes(`data-id="${user.id}"`);
        events.push({
          sourceId: `internal_ticket_${isStatusEvent ? 'status' : 'message'}:${message.id}`,
          // Nome do ticket no título, número no fim (2026-12-07, pedido do usuário).
          title: isStatusEvent
            ? `Atualizado: ${ticketHeadline(message.ticket_title, label)}`
            : mentionedMe
              ? `Você foi mencionado: ${ticketHeadline(message.ticket_title, label)}`
              : `Nova nota: ${ticketHeadline(message.ticket_title, label)}`,
          message: message.content,
          type: isStatusEvent ? 'internal_ticket_status' : 'internal_ticket_message',
          targetId: message.internal_ticket_id,
          createdAt: message.created_at
        });
      });

      // Chat interno não tinha evento de origem nenhum aqui — por isso o som
      // de notificação nunca disparava (não era bug de autoplay do browser).
      // Mesmo padrão de chatMessages acima, mas escopado a quem é membro do
      // grupo/DM (member_ids), já que chat interno não tem noção de fila.
      const internalChatMessages = await query(
        `SELECT m.id, m.chat_id, m.sender_name, m.text, m.created_at
         FROM public.internal_chat_messages m
         JOIN public.internal_chats c ON c.id = m.chat_id
         WHERE m.created_at > $1
           AND (m.sender_id IS NULL OR m.sender_id <> $2::uuid)
           AND $2::uuid = ANY(COALESCE(c.member_ids, '{}'::uuid[]))
         ORDER BY m.created_at ASC
         LIMIT 50`,
        [since, user.id]
      );

      internalChatMessages.rows.forEach((message) => {
        events.push({
          sourceId: `internal_chat_message:${message.id}`,
          title: `Nova mensagem de ${message.sender_name || 'alguém do time'}`,
          message: message.text || 'Anexo enviado',
          type: 'internal_chat_message',
          targetId: message.chat_id,
          createdAt: message.created_at
        });
      });

      // Resposta "1"/"0" da pesquisa de satisfação, só pra quem atendeu
      // (chat_histories.assignee_id) — rating_at é o cursor porque created_at
      // é fixado no fechamento do chamado, antes de o cliente responder.
      const surveyResponses = await query(
        `SELECT id, session_id, customer_name, rating, rating_at
         FROM public.chat_histories
         WHERE rating_at > $1 AND assignee_id = $2
         ORDER BY rating_at ASC
         LIMIT 50`,
        [since, user.id]
      );

      surveyResponses.rows.forEach((history) => {
        events.push({
          sourceId: `chat_survey_response:${history.id}`,
          title: history.rating === 1 ? 'Avaliação positiva' : 'Avaliação negativa',
          message: `${history.customer_name || 'Cliente'} avaliou o atendimento`,
          type: 'chat_survey_response',
          targetId: history.id,
          createdAt: history.rating_at
        });
      });

      // Item 17 do roadmap: hotfixes atrasados que o scheduler de fundo
      // (lib/services/hotfix-scheduler.ts) já marcou com alerted_at — só pro
      // responsável, mesmo mecanismo de "comparar contra since" do resto
      // desta rota.
      const overdueHotfixes = await query(
        `SELECT id, name, expected_date, alerted_at
         FROM public.hotfixes
         WHERE alerted_at > $1 AND responsible_id = $2
         ORDER BY alerted_at ASC
         LIMIT 50`,
        [since, user.id]
      );

      overdueHotfixes.rows.forEach((hotfix) => {
        events.push({
          sourceId: `hotfix_overdue:${hotfix.id}:${new Date(hotfix.alerted_at).getTime()}`,
          title: 'Hotfix atrasado',
          message: `"${hotfix.name}" era esperado para ${new Date(hotfix.expected_date).toLocaleDateString('pt-BR')} e ainda não foi publicado.`,
          type: 'hotfix_overdue',
          targetId: hotfix.id,
          createdAt: hotfix.alerted_at
        });
      });

      // Lembretes de evento da Google Agenda que o scheduler de fundo
      // (lib/services/google-calendar-scheduler.ts) já registrou — mesmo
      // mecanismo de "comparar contra since" acima, pra alimentar o
      // pop-up (components/calendar-event-reminder.tsx) enquanto a aba
      // está aberta.
      const calendarReminders = await query(
        `SELECT id, event_id, event_title, event_start, event_url, notified_at
         FROM public.google_calendar_reminder_log
         WHERE notified_at > $1 AND user_id = $2
         ORDER BY notified_at ASC
         LIMIT 50`,
        [since, user.id]
      );

      calendarReminders.rows.forEach((reminder) => {
        const minutesUntil = Math.max(1, Math.round((new Date(reminder.event_start).getTime() - Date.now()) / 60000));
        events.push({
          sourceId: `calendar_event:${reminder.id}`,
          title: 'Evento em breve',
          message: `"${reminder.event_title || 'Sem título'}" começa em ${minutesUntil} min.`,
          type: 'calendar_event',
          targetId: reminder.event_id,
          createdAt: reminder.notified_at,
          meta: reminder.event_url ? { eventUrl: reminder.event_url } : undefined
        });
      });

      // Sugestões (2026-12-11): avisa o AUTOR quando a triagem muda o status
      // ou publica/edita a resposta pública. Mudança feita pelo próprio autor
      // (ele mesmo na triagem) não avisa. Banco sem a migration: ignora, para
      // não derrubar o resto dos avisos.
      try {
        const statusChanges = await query(
          `SELECT h.id, h.to_status, h.changed_at, s.id AS suggestion_id, s.number, s.title, s.type
             FROM public.suggestion_status_history h
             JOIN public.suggestions s ON s.id = h.suggestion_id
            WHERE h.changed_at > $1 AND s.author_id = $2 AND h.from_status IS NOT NULL
              AND (h.changed_by IS NULL OR h.changed_by <> $2)
            ORDER BY h.changed_at ASC
            LIMIT 50`,
          [since, user.id]
        );
        statusChanges.rows.forEach((row) => {
          events.push({
            sourceId: `suggestion_status:${row.id}`,
            title: `Sua sugestão #${row.number} mudou de status`,
            message: `"${row.title}" agora está como ${suggestionStatusLabel(row.to_status, row.type)}.`,
            type: 'suggestion_update',
            targetId: row.suggestion_id,
            createdAt: row.changed_at
          });
        });
        const replies = await query(
          `SELECT id, number, title, replied_at
             FROM public.suggestions
            WHERE replied_at > $1 AND author_id = $2 AND public_reply IS NOT NULL
              AND (replied_by IS NULL OR replied_by <> $2)
            ORDER BY replied_at ASC
            LIMIT 50`,
          [since, user.id]
        );
        replies.rows.forEach((row) => {
          events.push({
            sourceId: `suggestion_reply:${row.id}:${new Date(row.replied_at).getTime()}`,
            title: `Resposta na sua sugestão #${row.number}`,
            message: `"${row.title}" recebeu uma resposta da equipe.`,
            type: 'suggestion_update',
            targetId: row.id,
            createdAt: row.replied_at
          });
        });
      } catch (err: any) {
        if (err?.code !== '42P01') console.error('[notifications] sugestões', err);
      }
    }

    events.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    return NextResponse.json({
      notifications: events.slice(-100),
      checkedAt: new Date(user.checked_at).toISOString(),
    });
  } catch (error) {
    console.error('Erro ao verificar notificações:', error);
    return NextResponse.json({ error: 'Erro ao verificar notificações.' }, { status: 500 });
  }
}
