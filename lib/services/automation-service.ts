import { query } from '../db';
import { isClosedTicketStatus } from '../ticket-status';
import { htmlToWhatsAppText, ticketHeadline } from '../utils';
import { AUTOMATION_EVENTS, renderTemplate } from '../automation-events';
import { PyvonService } from './pyvon-service';
import { EmailService } from './email-service';
import { wrapEmailHtml, ticketRefBlock } from '../email-templates';
import { loadEmailPrefs } from './email-notification-prefs-service';
import { isEmailPrefOn } from '../email-notification-prefs';

// Linha crua de public.tickets (snake_case), como vem de SELECT/RETURNING —
// os 7 pontos de disparo (ver app/api/tickets/route.ts e
// app/api/compat/supabase/route.ts) sempre têm essa forma disponível sem
// precisar converter para o tipo Ticket (camelCase) do resto do app.
export interface TicketRow {
  id: string;
  public_ticket_number: number;
  title: string;
  description?: string;
  status: string;
  priority: string;
  category_id: string | null;
  company_id: string | null;
  customer_id: string | null;
  assignee_id: string | null;
  queue_id?: string | null;
  employee_ids?: string[] | null;
  created_by?: string | null;
  created_at: string;
  updated_at?: string;
}

interface TicketMessageRow {
  id: string;
  ticket_id: string;
  is_visible_to_customer: boolean;
  type: string;
  content: string;
  author_id?: string | null;
}

const STATUS_KEYED_EVENTS = ['solicitacao_informacoes', 'aguardando_aprovacao', 'aguardando_nota', 'chamado_finalizado'];

// Mesma instância que o botão manual "Enviar por WhatsApp" e o chat usam:
// a da Fila do chamado (queues.whatsapp_instance_id), não uma fixa. Sem
// Fila, ou Fila sem instância configurada, devolve null e quem chamou cai
// no fallback de sempre (sole Pyvon / 'default' Baileys).
export async function resolveTicketWhatsappInstance(ticket: Pick<TicketRow, 'queue_id'>): Promise<{ id: string; provider: string } | null> {
  if (!ticket.queue_id) return null;
  const r = await query(
    `SELECT wi.id, wi.provider FROM public.queues q
     JOIN public.whatsapp_instances wi ON wi.id = q.whatsapp_instance_id
     WHERE q.id = $1`,
    [ticket.queue_id]
  );
  return r.rows[0] || null;
}

let seeded = false;

export async function ensureAutomationSettingsSeeded(): Promise<void> {
  if (seeded) return;
  for (const ev of AUTOMATION_EVENTS) {
    await query(
      `INSERT INTO public.automation_settings (event_key, message, trigger_status)
       VALUES ($1, $2, $3) ON CONFLICT (event_key) DO NOTHING`,
      [ev.key, ev.defaultMessage, ev.defaultTriggerStatus || null]
    );
  }
  seeded = true;
}

export async function getAutomationSettings(): Promise<any[]> {
  await ensureAutomationSettingsSeeded();
  const res = await query('SELECT * FROM public.automation_settings ORDER BY event_key');
  return res.rows;
}

export async function saveAutomationSetting(eventKey: string, updates: {
  enabled: boolean;
  message: string;
  delayMinutes: number;
  firstOccurrenceOnly: boolean;
  triggerStatus?: string | null;
  emailEnabled?: boolean;
  emailSubject?: string | null;
  pyvonTemplateId?: string | null;
}): Promise<any> {
  await ensureAutomationSettingsSeeded();
  const res = await query(
    `UPDATE public.automation_settings
     SET enabled = $1, message = $2, delay_minutes = $3, first_occurrence_only = $4, trigger_status = $5,
         email_enabled = $6, email_subject = $7, pyvon_template_id = $8, updated_at = now()
     WHERE event_key = $9
     RETURNING *`,
    [updates.enabled, updates.message, updates.delayMinutes, updates.firstOccurrenceOnly, updates.triggerStatus || null,
     !!updates.emailEnabled, updates.emailSubject || null, updates.pyvonTemplateId || null, eventKey]
  );
  return res.rows[0];
}

// Converte o texto puro (com \n, emojis) do template já usado pelo
// WhatsApp num HTML simples pro corpo do e-mail — evita duplicar o texto de
// cada evento por canal.
export function plainTextToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<div style="font-family:sans-serif;white-space:pre-wrap;">${escaped.replace(/\n/g, '<br>')}</div>`;
}

function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `${days} dia${days > 1 ? 's' : ''} e ${hours} hora${hours > 1 ? 's' : ''}` : `${days} dia${days > 1 ? 's' : ''}`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} hora${hours > 1 ? 's' : ''} e ${minutes} minuto${minutes !== 1 ? 's' : ''}` : `${hours} hora${hours > 1 ? 's' : ''}`;
  }
  return `${minutes} minuto${minutes !== 1 ? 's' : ''}`;
}

export async function buildPlaceholderContext(ticket: TicketRow, extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const namesRes = await query(
    `SELECT
       (SELECT name FROM public.profiles WHERE id = $1) AS customer_name,
       (SELECT name FROM public.companies WHERE id = $2) AS company_name,
       (SELECT name FROM public.profiles WHERE id = $3) AS assignee_name,
       (SELECT label FROM public.config_categories WHERE id = $4) AS category_label`,
    [ticket.customer_id, ticket.company_id, ticket.assignee_id, ticket.category_id]
  );
  const names = namesRes.rows[0] || {};
  const now = new Date();
  const createdAt = new Date(ticket.created_at);
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL;

  return {
    numero_chamado: String(ticket.public_ticket_number ?? '').padStart(4, '0'),
    titulo: ticket.title || '',
    cliente: names.customer_name || '',
    empresa: names.company_name || '',
    analista: names.assignee_name || '',
    status: ticket.status || '',
    prioridade: ticket.priority || '',
    categoria: names.category_label || '',
    data: now.toLocaleDateString('pt-BR'),
    hora: now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    // /tickets/<número> — link curto e compartilhável, resolvido pra onde o
    // chamado realmente abre (cliente ou equipe) por app/(portal)/tickets/[id]/page.tsx.
    link: baseUrl ? `${baseUrl}/tickets/${ticket.public_ticket_number}` : '',
    tempo_atendimento: formatDuration(now.getTime() - createdAt.getTime()),
    nota: extra.nota || '',
    motivo: extra.motivo || ''
  };
}

interface TicketRecipient { id: string; name: string; phone: string; email: string; }

// profiles.email é NOT NULL/UNIQUE — ao contrário do telefone, nunca falta,
// então todo perfil encontrado vira um destinatário válido pro canal de
// e-mail; o de WhatsApp continua exigindo telefone (missingPhone).
async function resolveTicketRecipients(ticket: TicketRow): Promise<{ recipients: TicketRecipient[]; missingPhone: TicketRecipient[] }> {
  const employeeIds = ticket.employee_ids || [];
  const res = await query(
    `SELECT DISTINCT id, name, phone, email FROM public.profiles
     WHERE id = $1
        OR id = ANY($2::uuid[])
        OR (company_id = $3 AND view_all_company_tickets = true)`,
    [ticket.customer_id, employeeIds, ticket.company_id]
  );

  const seenIds = new Set<string>();
  const recipients: TicketRecipient[] = [];
  const missingPhone: TicketRecipient[] = [];

  for (const row of res.rows) {
    if (!row.id || seenIds.has(row.id)) continue;
    seenIds.add(row.id);
    const normalizedPhone = (row.phone || '').replace(/\D/g, '');
    const recipient: TicketRecipient = { id: row.id, name: row.name || '', phone: normalizedPhone, email: row.email || '' };
    if (!normalizedPhone) missingPhone.push(recipient);
    recipients.push(recipient);
  }

  return { recipients, missingPhone };
}

// Resultado de um disparo pelo Pyvon: false = nada saiu; objeto = aceito pelo
// Pyvon, com o message_id que ele devolveu. O id é guardado no log de disparos
// (automation_dispatches.pyvon_message_id) porque a falha de entrega só chega
// depois, de forma assíncrona, e vem identificada apenas por ele — ver
// lib/services/pyvon-delivery-status.ts.
type PyvonDispatchOutcome = { messageId: number | null } | false;

// Envia a mensagem de automação pelo canal Pyvon: texto livre quando a
// janela de 24h está aberta, ou o template configurado como fallback quando
// não está. A mensagem inteira (já renderizada, sem variáveis do template
// Meta) vai na PRIMEIRA variável do template — por isso o template usado
// aqui precisa ter exatamente uma variável, pensada pra caber um texto
// livre; não há como mapear automaticamente pra um template com várias
// variáveis nomeadas específicas. Devolve o message_id do Pyvon se algo foi de
// fato aceito, false se não havia como (janela fechada sem template).
async function dispatchPyvonAutomationMessage(
  instanceId: string,
  recipient: TicketRecipient,
  renderedMessage: string,
  pyvonTemplateId: string | null
): Promise<PyvonDispatchOutcome> {
  const ctx = await PyvonService.resolveOutboundContext(recipient.phone);

  if (ctx.cadastroId && ctx.withinWindow) {
    const result = await PyvonService.sendMessage(instanceId, { cadastroId: ctx.cadastroId }, renderedMessage);
    if (result.skipped) return false;
    // bot-response responde 200 mesmo quando o envio ao provedor falhou na hora;
    // delivery/delivery_error é o único sinal. Antes isso era contado como
    // "sent" no log de disparos.
    if (result.delivery && result.delivery !== 'sent') {
      throw new Error(`Pyvon não entregou a mensagem: ${result.delivery_error || result.delivery}`);
    }
    return { messageId: result.message_id ?? null };
  }

  if (!pyvonTemplateId) return false;

  const templateRes = await query('SELECT template_name, language, variables_schema FROM public.pyvon_templates WHERE id = $1 AND is_active = true', [pyvonTemplateId]);
  const template = templateRes.rows[0];
  if (!template) return false;

  const firstVarKey = template.variables_schema?.[0]?.key || '1';
  const result = await PyvonService.sendTemplate(instanceId, {
    templateName: template.template_name,
    cadastroId: ctx.cadastroId || undefined,
    phone: ctx.cadastroId ? undefined : recipient.phone,
    name: recipient.name,
    language: template.language,
    variables: { [firstVarKey]: renderedMessage },
    contentPreview: renderedMessage
  });
  // skipped: 200 "aceito" mas nada foi enviado (bot-debug-mode /
  // bot-reply-test-only) — cadastro_id pode vir preenchido mesmo assim, não
  // basta checar a presença dele.
  if (result?.skipped || !result?.cadastro_id) return false;

  await PyvonService.recordOutboundTemplateMessage({
    instanceId,
    phone: recipient.phone,
    cadastroId: result.cadastro_id,
    customerName: recipient.name,
    analystId: null, // sem analista real aqui — mensagem automática, "sender" fica anônimo/sistema
    analystName: 'SSX Desk (automático)',
    text: renderedMessage,
    deferUntilReply: true, // sem conversa aberta, só nasce conversa se o cliente responder
    pyvonMessageId: result.message_id
  });
  return { messageId: result.message_id ?? null };
}

// chamado_aberto: confirmação de abertura, SEMPRE via template (nunca texto
// livre, mesmo com a janela de 24h aberta) — decisão do usuário: essa
// notificação específica precisa ser confiável de verdade, não pode depender
// da janela. Só pro Solicitante Principal (ticket.customer_id); demais
// envolvidos (funcionário/empresa com view_all_company_tickets) continuam no
// texto livre configurável de sempre (dispatchPyvonAutomationMessage acima).
// Diferente do fallback genérico (que espreme a mensagem inteira numa única
// variável), este template tem duas variáveis fixas e nomeadas: {{1}} nome,
// {{2}} número do chamado — por isso é tratado à parte, não generalizado.
async function dispatchTicketOpenedTemplate(
  instanceId: string,
  recipient: TicketRecipient,
  ticketNumber: string,
  openerId: string | null
): Promise<PyvonDispatchOutcome> {
  const templateRes = await query(
    `SELECT body_text FROM public.pyvon_templates WHERE template_name = 'chamado_aberto' AND is_active = true LIMIT 1`
  );
  const template = templateRes.rows[0];
  if (!template) return false;

  const variables = { '1': recipient.name, '2': `#${ticketNumber}` };
  const ctx = await PyvonService.resolveOutboundContext(recipient.phone);
  const result = await PyvonService.sendTemplate(instanceId, {
    templateName: 'chamado_aberto',
    cadastroId: ctx.cadastroId || undefined,
    phone: ctx.cadastroId ? undefined : recipient.phone,
    name: recipient.name,
    variables,
    contentPreview: PyvonService.renderTemplateBody(template.body_text, variables)
  });
  // skipped: 200 "aceito" mas nada foi enviado (bot-debug-mode /
  // bot-reply-test-only) — cadastro_id pode vir preenchido mesmo assim, não
  // basta checar a presença dele.
  if (result?.skipped || !result?.cadastro_id) return false;

  const recorded = await PyvonService.recordOutboundTemplateMessage({
    instanceId,
    phone: recipient.phone,
    cadastroId: result.cadastro_id,
    customerName: recipient.name,
    analystId: null,
    analystName: 'SSX Desk (automático)',
    text: PyvonService.renderTemplateBody(template.body_text, variables) || '[template chamado_aberto]',
    // Sem conversa aberta, NÃO cria conversa: o template fica guardado e só
    // vira conversa se o cliente responder (ver PyvonService.handleWebhook).
    deferUntilReply: true,
    // Quem abriu o chamado fica registrado como "autor pendente" — só quando o
    // cliente RESPONDER a conversa vai pra esse analista, e só se ele estiver
    // online na fila; senão, rodízio normal. Não pisa numa nota pendente.
    pending: openerId ? { authorId: openerId } : undefined,
    pyvonMessageId: result.message_id
  });
  void recorded;
  return { messageId: result.message_id ?? null };
}

// atualizacao_chamado: aviso de nota no "Histórico Cliente", SEMPRE via
// template (mesma lógica de chamado_aberto acima) — só pro Solicitante
// Principal. Diferença: depois de enviar, guarda o TEXTO DA NOTA na sessão
// como "pendente" (chat_sessions.pyvon_pending_note_text) — só é enviado de
// verdade se a PRÓXIMA mensagem do cliente for exatamente "Prosseguir" (ver
// PyvonService.handleWebhook, que também limpa o campo de qualquer forma).
// A conversa cai pro autor da nota quando o cliente responde, mas só se ele
// estiver online na fila — senão segue o rodízio (ver
// PyvonService.assignToPendingAuthorIfOnline).
// A nota enviada após o "Prosseguir" leva sempre, antes do texto oficial, uma
// linha em negrito dizendo de qual chamado ela é — o cliente pode ter vários
// chamados abertos e a nota chega numa conversa de WhatsApp sem contexto. Não
// vai no template (que é aprovado na Meta e não muda), e sim na própria nota.
// Asteriscos do título são retirados: quebrariam o negrito do WhatsApp.
export function withTicketPrefix(ticketNumber: string, ticketTitle: string | null | undefined, noteText: string): string {
  const number = String(ticketNumber || '').replace(/^#/, '').trim();
  const title = (ticketTitle || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
  const label = `#${number}${title ? ` - ${title}` : ''}`;
  return `*Sobre o chamado ${label}:*\n\n${noteText}`;
}

async function dispatchTicketUpdateTemplate(
  instanceId: string,
  recipient: TicketRecipient,
  ticketNumber: string,
  ticketTitle: string | null | undefined,
  noteText: string,
  noteAuthorId: string | null,
  ticketId: string,
  ticketMessageId: string | null
): Promise<PyvonDispatchOutcome> {
  if (!noteText.trim()) return false; // nota vazia não tem o que enviar depois do "Prosseguir"

  const templateRes = await query(
    `SELECT body_text FROM public.pyvon_templates WHERE template_name = 'atualizacao_chamado' AND is_active = true LIMIT 1`
  );
  const template = templateRes.rows[0];
  if (!template) return false;

  const variables = { '1': recipient.name, '2': `#${ticketNumber}` };
  const ctx = await PyvonService.resolveOutboundContext(recipient.phone);
  const result = await PyvonService.sendTemplate(instanceId, {
    templateName: 'atualizacao_chamado',
    cadastroId: ctx.cadastroId || undefined,
    phone: ctx.cadastroId ? undefined : recipient.phone,
    name: recipient.name,
    variables,
    contentPreview: PyvonService.renderTemplateBody(template.body_text, variables)
  });
  if (result?.skipped || !result?.cadastro_id) return false;

  const recorded = await PyvonService.recordOutboundTemplateMessage({
    instanceId,
    phone: recipient.phone,
    cadastroId: result.cadastro_id,
    customerName: recipient.name,
    analystId: null,
    analystName: 'SSX Desk (automático)',
    text: PyvonService.renderTemplateBody(template.body_text, variables) || '[template atualizacao_chamado]',
    // Sem conversa aberta, NÃO cria conversa (nem atribui a ninguém pelo
    // rodízio): o template e a nota ficam guardados e só viram conversa se o
    // cliente responder — aí ela nasce com o autor da nota (regra do usuário,
    // 2026-09-25).
    deferUntilReply: true,
    pending: { noteText: withTicketPrefix(ticketNumber, ticketTitle, noteText), authorId: noteAuthorId, ticketId, ticketMessageId },
    pyvonMessageId: result.message_id
  });
  if (!recorded) return false;

  // A conversa NÃO cai pro autor da nota aqui — só quando o cliente de fato
  // responder (decisão do usuário, 2026-09-22: mandar a nota sozinha não
  // deve "roubar" o atendimento de quem já estava com ele, nem criar dono pra
  // conversa que o cliente nunca respondeu). pyvon_pending_note_author_id
  // guardado acima é consumido em PyvonService.handleWebhook, que atribui só
  // na próxima mensagem inbound.

  return { messageId: result.message_id ?? null };
}

async function logDispatch(fields: {
  eventKey: string; ticketId: string; recipientId?: string | null; recipientName?: string;
  channel?: 'whatsapp' | 'email'; recipientPhone?: string; recipientEmail?: string; subject?: string;
  message: string; status: 'sent' | 'failed' | 'skipped'; error?: string;
  // message_id do Pyvon: liga este disparo ao aviso assíncrono de falha de entrega.
  pyvonMessageId?: number | null;
}): Promise<void> {
  const base = [fields.eventKey, fields.ticketId, fields.recipientId || null, fields.recipientName || '', fields.channel || 'whatsapp',
    fields.recipientPhone || '', fields.recipientEmail || null, fields.subject || null, fields.message, fields.status, fields.error || null];
  if (fields.pyvonMessageId != null) {
    try {
      await query(
        `INSERT INTO public.automation_dispatches
           (event_key, ticket_id, recipient_id, recipient_name, channel, recipient_phone, recipient_email, subject, message, status, error, send_at, sent_at, pyvon_message_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now(), CASE WHEN $10 = 'sent' THEN now() ELSE NULL END, $12)`,
        [...base, String(fields.pyvonMessageId)]
      );
      return;
    } catch (err: any) {
      // 42703 = coluna inexistente: código publicado antes da migration
      // pyvon_delivery_status.sql. Registra o disparo sem o id em vez de perdê-lo.
      if (err?.code !== '42703') throw err;
    }
  }
  await query(
    `INSERT INTO public.automation_dispatches
       (event_key, ticket_id, recipient_id, recipient_name, channel, recipient_phone, recipient_email, subject, message, status, error, send_at, sent_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now(), CASE WHEN $10 = 'sent' THEN now() ELSE NULL END)`,
    base
  );
}

const DEFAULT_EMAIL_SUBJECT = 'Chamado {{numero_chamado}} — {{titulo}}';

export async function dispatchEvent(eventKey: string, ticket: TicketRow, extra: Record<string, string> = {}): Promise<void> {
  try {
    await ensureAutomationSettingsSeeded();
    const settingRes = await query('SELECT * FROM public.automation_settings WHERE event_key = $1', [eventKey]);
    const setting = settingRes.rows[0];
    if (!setting || (!setting.enabled && !setting.email_enabled)) return;

    if (setting.first_occurrence_only) {
      const already = await query(
        `SELECT 1 FROM public.automation_dispatches WHERE ticket_id = $1 AND event_key = $2 AND status = 'sent' LIMIT 1`,
        [ticket.id, eventKey]
      );
      if ((already.rowCount ?? 0) > 0) return;
    }

    const context = await buildPlaceholderContext(ticket, extra);
    const renderedMessage = renderTemplate(setting.message, context);
    const renderedSubject = renderTemplate(setting.email_subject || DEFAULT_EMAIL_SUBJECT, context);
    const { recipients, missingPhone } = await resolveTicketRecipients(ticket);

    const delayMinutes = Number(setting.delay_minutes) || 0;

    // WhatsApp — protegido explicitamente contra duas pessoas diferentes com
    // o mesmo telefone (a lista de recipients já não dedupa mais por
    // telefone, já que precisa incluir todo mundo pro e-mail — sem isso o
    // mesmo número levaria a mensagem em dobro).
    if (setting.enabled) {
      for (const r of missingPhone) {
        await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'whatsapp', message: renderedMessage, status: 'failed', error: 'Sem telefone cadastrado' });
      }

      // Resolve pela Fila do chamado primeiro (mesma regra do botão manual
      // "Enviar por WhatsApp" e do chat) — só cai pro "qualquer Pyvon
      // configurado" quando a Fila não tem instância própria. Corrige o
      // item 2 da dívida técnica do CLAUDE.md: antes disparava sempre fixo
      // em 'default' (Baileys), ignorando a Fila por completo.
      const queueInstance = await resolveTicketWhatsappInstance(ticket);
      const pyvonInstanceId = (queueInstance?.provider === 'pyvon' ? queueInstance.id : null) || await PyvonService.getSoleInstanceId();

      const sentPhones = new Set<string>();
      for (const r of recipients) {
        if (!r.phone || sentPhones.has(r.phone)) continue;
        sentPhones.add(r.phone);

        // chamado_aberto: sempre via template pro Solicitante Principal,
        // nunca texto livre — nem espera o atraso configurado (o ponto de
        // usar template é justamente não depender de timing/janela). Se o
        // template não estiver cadastrado/ativo, ou o envio falhar por
        // qualquer motivo, cai no comportamento padrão abaixo — nunca deixa o
        // solicitante sem nenhuma notificação por causa disso.
        if (eventKey === 'novo_chamado' && r.id === ticket.customer_id && pyvonInstanceId) {
          let sentViaTemplate: PyvonDispatchOutcome = false;
          try {
            sentViaTemplate = await dispatchTicketOpenedTemplate(pyvonInstanceId, r, context.numero_chamado, ticket.created_by || null);
          } catch (err: any) {
            console.error('[automation] Falha ao enviar template chamado_aberto:', err?.message || err);
          }
          if (sentViaTemplate) {
            await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'whatsapp', recipientPhone: r.phone, message: renderedMessage, status: 'sent', pyvonMessageId: sentViaTemplate.messageId });
            continue;
          }
        }

        // atualizacao_chamado: mesma ideia, mas pra nota no Histórico
        // Cliente (evento resposta_analista) — texto real da nota vem em
        // extra.autor_id/extra.nota (buildPlaceholderContext já expõe
        // context.nota; autor_id só existe em extra, não é placeholder).
        if (eventKey === 'resposta_analista' && r.id === ticket.customer_id && pyvonInstanceId) {
          let sentViaTemplate: PyvonDispatchOutcome = false;
          try {
            sentViaTemplate = await dispatchTicketUpdateTemplate(pyvonInstanceId, r, context.numero_chamado, ticket.title, context.nota, extra.autor_id || null, ticket.id, extra.message_id || null);
          } catch (err: any) {
            console.error('[automation] Falha ao enviar template atualizacao_chamado:', err?.message || err);
          }
          if (sentViaTemplate) {
            await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'whatsapp', recipientPhone: r.phone, message: renderedMessage, status: 'sent', pyvonMessageId: sentViaTemplate.messageId });
            continue;
          }
        }

        if (delayMinutes > 0) {
          await query(
            `INSERT INTO public.automation_dispatches (event_key, ticket_id, recipient_id, recipient_name, channel, recipient_phone, message, status, send_at)
             VALUES ($1,$2,$3,$4,'whatsapp',$5,$6,'pending', now() + ($7 || ' minutes')::interval)`,
            [eventKey, ticket.id, r.id, r.name, r.phone, renderedMessage, String(delayMinutes)]
          );
          continue;
        }

        if (pyvonInstanceId) {
          try {
            const sent = await dispatchPyvonAutomationMessage(pyvonInstanceId, r, renderedMessage, setting.pyvon_template_id);
            await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'whatsapp', recipientPhone: r.phone, message: renderedMessage, status: sent ? 'sent' : 'failed', error: sent ? undefined : 'Janela de 24h fechada e sem template Pyvon configurado para este evento', pyvonMessageId: sent ? sent.messageId : undefined });
          } catch (err: any) {
            await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'whatsapp', recipientPhone: r.phone, message: renderedMessage, status: 'failed', error: err?.message || String(err) });
          }
          continue;
        }

        // Chegou aqui sem nenhuma instância Pyvon resolvida (nem pela Fila,
        // nem a "sole" de fallback) — não há mais pra onde cair: o WhatsApp
        // não-oficial (Baileys/QR Code) foi desativado e removido.
        await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'whatsapp', recipientPhone: r.phone, message: renderedMessage, status: 'failed', error: 'Nenhuma instância Pyvon configurada para enviar esta mensagem (WhatsApp não-oficial foi desativado).' });
      }
    }

    // E-mail — canal novo, independente do WhatsApp acima. profiles.email é
    // sempre presente, então todo recipient resolvido recebe.
    if (setting.email_enabled) {
      const ticketLabel = `#${context.numero_chamado}`;
      const html = wrapEmailHtml({
        bodyHtml: ticketRefBlock(ticketLabel, context.titulo) + plainTextToHtml(renderedMessage),
        ctaUrl: context.link || null,
        ctaLabel: 'Abrir chamado'
      });
      for (const r of recipients) {
        if (!r.email) continue;

        if (delayMinutes > 0) {
          await query(
            `INSERT INTO public.automation_dispatches (event_key, ticket_id, recipient_id, recipient_name, channel, recipient_email, subject, message, status, send_at)
             VALUES ($1,$2,$3,$4,'email',$5,$6,$7,'pending', now() + ($8 || ' minutes')::interval)`,
            [eventKey, ticket.id, r.id, r.name, r.email, renderedSubject, renderedMessage, String(delayMinutes)]
          );
        } else {
          try {
            await EmailService.send(r.email, renderedSubject, html);
            await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'email', recipientEmail: r.email, subject: renderedSubject, message: renderedMessage, status: 'sent' });
          } catch (err: any) {
            await logDispatch({ eventKey, ticketId: ticket.id, recipientId: r.id, recipientName: r.name, channel: 'email', recipientEmail: r.email, subject: renderedSubject, message: renderedMessage, status: 'failed', error: err?.message || String(err) });
          }
        }
      }
    }
  } catch (err) {
    console.error(`[automation] Falha ao processar evento "${eventKey}" no chamado ${ticket?.id}:`, err);
  }
}

// Notificação de atribuição por e-mail pro responsável interno — separada do
// disparo de WhatsApp acima (que notifica o CLIENTE de que um analista foi
// atribuído, não o analista). Texto fixo (não passa por automation_settings/
// AUTOMATED_EVENTS, por decisão — mesma simplicidade das notificações push
// existentes). Falha aqui nunca deve derrubar o disparo de WhatsApp que já
// aconteceu antes no mesmo handleTicketUpdated.
async function notifyAssigneeByEmail(ticket: TicketRow): Promise<void> {
  if (!ticket.assignee_id) return;
  // Preferência "Atribuído a você" (Configurações > Notificações, 2026-11-25).
  const prefs = await loadEmailPrefs([ticket.assignee_id]);
  if (!isEmailPrefOn(prefs.get(ticket.assignee_id), 'assigned_to_me')) return;
  const res = await query('SELECT email, name FROM public.profiles WHERE id = $1', [ticket.assignee_id]);
  const assignee = res.rows[0];
  if (!assignee?.email) return;

  const ticketLabel = `#${String(ticket.public_ticket_number ?? '').padStart(4, '0')}`;
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL;
  const link = baseUrl ? `${baseUrl}/tickets/${ticket.public_ticket_number}` : null;

  const bodyHtml = `
    <p style="margin:0 0 10px;">Olá, ${assignee.name || ''}. O chamado abaixo foi atribuído a você:</p>
    ${ticketRefBlock(ticketLabel, ticket.title)}
  `.trim();
  const html = wrapEmailHtml({ bodyHtml, ctaUrl: link, ctaLabel: 'Abrir chamado' });

  // Nome do chamado na frente, número no fim (2026-12-07, pedido do usuário).
  await EmailService.send(assignee.email, `Chamado atribuído a você: ${ticketHeadline(ticket.title, ticketLabel)}`, html);
}

async function handleStatusChange(oldTicket: TicketRow, newTicket: TicketRow): Promise<void> {
  if (isClosedTicketStatus(oldTicket.status) && !isClosedTicketStatus(newTicket.status)) {
    await dispatchEvent('chamado_reaberto', newTicket);
    return;
  }

  await ensureAutomationSettingsSeeded();
  const settingsRes = await query(
    `SELECT event_key, trigger_status FROM public.automation_settings WHERE event_key = ANY($1) AND (enabled = true OR email_enabled = true)`,
    [STATUS_KEYED_EVENTS]
  );
  const match = settingsRes.rows.find((r: any) => r.trigger_status === newTicket.status);
  if (match) {
    await dispatchEvent(match.event_key, newTicket);
    return;
  }

  await dispatchEvent('mudanca_status', newTicket);
}

/** Chamar sem await (fire-and-forget) nos pontos de criação de chamado. */
export function handleTicketCreated(ticket: TicketRow): void {
  dispatchEvent('novo_chamado', ticket).catch(err => console.error('[automation] handleTicketCreated:', err));
}

/** Chamar sem await (fire-and-forget) nos pontos de atualização de chamado. */
export function handleTicketUpdated(oldTicket: TicketRow | null | undefined, newTicket: TicketRow | null | undefined): void {
  if (!oldTicket || !newTicket) return;
  (async () => {
    try {
      if (oldTicket.category_id !== newTicket.category_id) {
        await dispatchEvent('chamado_classificado', newTicket);
      }
      if (oldTicket.priority !== newTicket.priority) {
        await dispatchEvent('mudanca_prioridade', newTicket);
      }
      if (oldTicket.assignee_id !== newTicket.assignee_id && newTicket.assignee_id) {
        await dispatchEvent('analista_atribuido', newTicket);
        notifyAssigneeByEmail(newTicket).catch(err => console.error('[email] notifyAssigneeByEmail:', err));
      }
      if (oldTicket.status !== newTicket.status) {
        await handleStatusChange(oldTicket, newTicket);
      }
    } catch (err) {
      console.error('[automation] handleTicketUpdated:', err);
    }
  })();
}

/** Chamar sem await (fire-and-forget) ao criar uma ticket_message. `ticket` já deve ter sido buscado pelo chamador. */
export function handleTicketMessageCreated(message: TicketMessageRow, ticket: TicketRow | null | undefined): void {
  if (!ticket || !message.is_visible_to_customer || message.type === 'internal') return;
  // autor_id não é placeholder de mensagem (buildPlaceholderContext ignora
  // chaves que não conhece) — só carona pra dispatchEvent saber quem
  // escreveu a nota, usado pra reivindicar a conversa em atualizacao_chamado.
  // htmlToWhatsAppText: message.content é HTML (RichEditor, hoje só negrito/
  // itálico) — convertido pra *negrito*/_itálico_ (sintaxe nativa do
  // WhatsApp) em vez de só descartar a formatação. O e-mail (que só
  // escapa/renderiza texto puro aqui, não faz parse de HTML) mostra os
  // asteriscos/underscores literais — troca aceitável por não duplicar o
  // texto da nota em dois formatos.
  dispatchEvent('resposta_analista', ticket, { nota: htmlToWhatsAppText(message.content || ''), autor_id: message.author_id || '', message_id: message.id })
    .catch(err => console.error('[automation] handleTicketMessageCreated:', err));
}
