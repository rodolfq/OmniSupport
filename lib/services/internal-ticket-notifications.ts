import { query } from '../db';
import { EmailService } from './email-service';
import { wrapEmailHtml, ticketRefBlock } from '../email-templates';
import { notifyUser } from './push-service';
import { htmlLinksToText } from '../rich-link';
import { ticketHeadline } from '../utils';
import { loadEmailPrefs } from './email-notification-prefs-service';
import { isEmailPrefOn, CATEGORY_PREF, type EmailPrefKey, type InternalChangeCategory } from '../email-notification-prefs';

// Os antigos avisos por e-mail para a EQUIPE INTEIRA do ticket
// (notifyInternalTeamByEmail / handleInternalTicketCreated / Updated) foram
// removidos em 2026-11-13: não eram chamados por nenhuma rota desde a
// mudança abaixo, e a regra do usuário é avisar só criador e responsável.

// ---------------------------------------------------------------------------
// Toda mudança em ticket interno avisa por e-mail o CRIADOR e o RESPONSÁVEL
// do momento (2026-11-12, pedido do usuário) — nota nova, alteração de campo,
// descrição, edição em massa, criação com responsável. Quem fez a mudança não
// recebe. O aviso dentro da plataforma (sininho/toast) sai do polling de
// app/api/notifications/check, que lê as mesmas mensagens gravadas.
//
// Chamado pela rota (app/api/internal-tickets/route.ts) logo depois de gravar
// — fire-and-forget: SMTP desligado/fora do ar nunca atrapalha a gravação.
//
// SEGUIDORES (2026-11-16, pedido do usuário): quem foi marcado com @ numa nota
// (internal_tickets.follower_ids) também recebe o e-mail de toda atualização,
// enquanto o ticket estiver aberto. Com o ticket concluído/fechado deixa de
// receber — só a mudança que FECHA o ticket ainda chega a eles (closingNow),
// pra saberem que terminou. Quem é marcado NESTA nota recebe um e-mail próprio
// ("mencionou você") + push, no lugar do aviso comum.

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Texto da mensagem sem HTML (nota vem do editor rico), em parágrafos.
function textToEmailHtml(text: string): string {
  // Link vira "texto (endereço)" — o e-mail é montado em texto puro aqui.
  const plain = htmlLinksToText(text)
    .replace(/<img[^>]*>/gi, ' [imagem] ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .trim()
    .slice(0, 1500);
  // Linha em branco da nota continua em branco no e-mail (2026-11-29) — várias
  // seguidas viram uma só. Antes toda linha vazia era descartada.
  const lines = plain.split('\n').map(l => l.trim())
    .filter((l, i, all) => l !== '' || (i > 0 && all[i - 1] !== ''));
  return lines
    .map(l => l ? `<p style="margin:0 0 6px;">${escapeHtml(l)}</p>` : '<p style="margin:0 0 6px;">&nbsp;</p>')
    .join('');
}

export type InternalTicketChangeKind = 'note' | 'change' | 'created';

export async function notifyInternalTicketChange(params: {
  internalTicketId: string;
  actorId: string | null;
  actorName?: string | null;
  kind: InternalTicketChangeKind;
  text?: string;
  // Nomes dos arquivos anexados à nota — nota só com anexo ia por e-mail
  // sem nada além do título.
  attachmentNames?: string[];
  // Marcados com @ NESTA nota: recebem o aviso "mencionou você" (e-mail + push).
  mentionedIds?: string[];
  // Esta mudança acabou de fechar o ticket — seguidores ainda recebem esta.
  closingNow?: boolean;
  // Só avisa os marcados (edição de nota que acrescentou alguém).
  onlyMentioned?: boolean;
  // kind 'change': o que mudou de verdade (lib/services/email-notification-prefs-service.ts,
  // changedCategories) — decide quem quer receber pelas preferências de e-mail.
  // Ausente = "outras alterações".
  categories?: InternalChangeCategory[];
}): Promise<void> {
  const { internalTicketId, actorId, kind } = params;
  let t: any;
  try {
    t = (await query(
      `SELECT it.id, it.internal_ticket_number, it.title, it.creator_id, it.assignee_id, it.status,
              COALESCE(it.follower_ids, '{}') AS follower_ids,
              EXISTS (SELECT 1 FROM public.config_statuses cs
                       WHERE cs.scope = 'internal_ticket' AND cs.is_closed AND cs.label = it.status) AS is_closed
         FROM public.internal_tickets it WHERE it.id = $1`,
      [internalTicketId]
    )).rows[0];
  } catch (err: any) {
    // 42703: follower_ids ainda não existe (código publicado antes da migration).
    if (err?.code !== '42703') throw err;
    t = (await query(
      `SELECT it.id, it.internal_ticket_number, it.title, it.creator_id, it.assignee_id, '{}'::uuid[] AS follower_ids, false AS is_closed
         FROM public.internal_tickets it WHERE it.id = $1`,
      [internalTicketId]
    )).rows[0];
  }
  if (!t) return;

  const mentionedAll = [...new Set((params.mentionedIds || []).filter(id => id && id !== actorId))];
  const followers: string[] = (!t.is_closed || params.closingNow) ? (t.follower_ids || []) : [];
  const roleIds = params.onlyMentioned ? [] : [...new Set([t.creator_id, t.assignee_id, ...followers].filter(Boolean) as string[])]
    .filter(id => id !== actorId);

  // Preferências de e-mail de cada pessoa (Configurações > Notificações,
  // 2026-11-25). Chave ausente = ligada. O push de menção não depende delas.
  const prefs = await loadEmailPrefs([...roleIds, ...mentionedAll]);
  const on = (id: string, key: EmailPrefKey) => isEmailPrefOn(prefs.get(id), key);
  const wantsRegular = (id: string): boolean => {
    if (kind === 'note') return on(id, 'internal_note');
    if (kind === 'created') return on(id, id === t.assignee_id ? 'assigned_to_me' : 'internal_assignee');
    const cats = params.categories && params.categories.length ? params.categories : ['other' as const];
    return cats.some(cat => cat === 'assignee'
      ? on(id, id === t.assignee_id ? 'assigned_to_me' : 'internal_assignee')
      : on(id, CATEGORY_PREF[cat]));
  };
  // Marcado com a opção "Marcação com @" desligada: não recebe o aviso de
  // menção, mas, se já acompanha o ticket, segue a regra comum de nota.
  const mentioned = mentionedAll.filter(id => on(id, 'mention'));
  const recipientIds = roleIds.filter(id => !mentioned.includes(id) && wantsRegular(id));
  if (recipientIds.length === 0 && mentioned.length === 0 && mentionedAll.length === 0) return;
  const peopleRes = await query(`SELECT id, name, email FROM public.profiles WHERE id = ANY($1) AND email IS NOT NULL`, [[...recipientIds, ...mentioned]]);

  let actorName = params.actorName || null;
  if (!actorName && actorId) {
    actorName = (await query('SELECT name FROM public.profiles WHERE id = $1', [actorId])).rows[0]?.name || null;
  }
  const quem = escapeHtml(actorName || 'Alguém');
  const label = `int-${String(t.internal_ticket_number ?? '').padStart(4, '0')}`;
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL;
  const link = baseUrl ? `${baseUrl}/internal-tickets/${t.internal_ticket_number}` : null;

  // Assunto com o NOME do ticket na frente e o número no fim (2026-12-07,
  // pedido do usuário: "int-11227" sozinho não diz do que se trata). Sem o
  // "— SSX Desk" no fim para sobrar espaço para o nome na caixa de entrada.
  const headline = ticketHeadline(t.title, label);
  const subject = kind === 'note'
    ? `Nova nota: ${headline}`
    : kind === 'created'
      ? `Atribuído a você: ${headline}`
      : `Atualizado: ${headline}`;
  const intro = kind === 'note'
    ? `<strong>${quem}</strong> adicionou uma nota ao ticket interno:`
    : kind === 'created'
      ? `<strong>${quem}</strong> abriu um ticket interno com você como responsável:`
      : `<strong>${quem}</strong> alterou o ticket interno:`;
  const anexos = (params.attachmentNames || []).filter(Boolean).slice(0, 10);
  const detalhe = (params.text ? textToEmailHtml(params.text) : '')
    + (anexos.length
      ? `<p style="margin:6px 0 0;"><strong>Anexo${anexos.length > 1 ? 's' : ''}:</strong> ${anexos.map(escapeHtml).join(', ')}</p>`
      : '');
  const bodyHtml = `
    <p style="margin:0 0 10px;">${intro}</p>
    ${ticketRefBlock(label, t.title)}
    ${detalhe ? `<div style="margin:12px 0 0;padding:12px;border-radius:8px;background:#f5f5f5;">${detalhe}</div>` : ''}
  `.trim();
  const html = wrapEmailHtml({ bodyHtml, ctaUrl: link, ctaLabel: 'Abrir ticket interno' });

  // Aviso de MENÇÃO: mesmo conteúdo, com assunto e abertura próprios.
  const mentionSubject = `${actorName || 'Alguém'} mencionou você: ${headline}`;
  const mentionHtml = wrapEmailHtml({
    bodyHtml: `
      <p style="margin:0 0 10px;"><strong>${quem}</strong> mencionou você numa nota do ticket interno. Você passa a receber as atualizações dele por e-mail até ele ser concluído.</p>
      ${ticketRefBlock(label, t.title)}
      ${detalhe ? `<div style="margin:12px 0 0;padding:12px;border-radius:8px;background:#f5f5f5;">${detalhe}</div>` : ''}
    `.trim(),
    ctaUrl: link,
    ctaLabel: 'Abrir ticket interno'
  });

  for (const person of peopleRes.rows) {
    const isMention = mentioned.includes(person.id);
    try {
      await EmailService.send(person.email, isMention ? mentionSubject : subject, isMention ? mentionHtml : html);
    } catch (err: any) {
      // SMTP desligado é o caso comum em dev — uma linha só, sem stack.
      console.error(`[email] Ticket interno ${label}: aviso a ${person.email} não enviado — ${err?.message || err}`);
    }
  }

  // Push imediato só para quem foi marcado (o resto já recebe pelo sino).
  // Vale para todo marcado: a preferência desta tela é só de e-mail.
  await Promise.all(mentionedAll.map(id => notifyUser(id, {
    title: `${actorName || 'Alguém'} mencionou você`,
    body: headline,
    url: `/internal-tickets/${t.internal_ticket_number}`,
    tag: `internal_ticket_mention:${t.id}`
  }).catch(() => {})));
}

/** Fire-and-forget: nunca lança, nunca atrasa quem chamou. */
export function queueInternalTicketChangeEmail(params: Parameters<typeof notifyInternalTicketChange>[0]): void {
  notifyInternalTicketChange(params).catch(err => console.error('[email] notifyInternalTicketChange:', err));
}
