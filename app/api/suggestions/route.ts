import { NextRequest, NextResponse } from 'next/server';
import { pool, query } from '@/lib/db';
import {
  assertCanUseSuggestions,
  assertCanManageSuggestions,
  actorCanManageSuggestions,
  permissionErrorStatus,
} from '@/lib/server-permissions';
import {
  SUGGESTION_MODULES,
  SUGGESTION_STATUS_IDS,
  SUGGESTION_STATUS_GROUPS,
  SUGGESTION_OPEN_STATUSES,
  SUGGESTION_PRIORITY_IDS,
  SUGGESTION_IMPACT_IDS,
  SUGGESTION_LIMITS,
} from '@/lib/suggestions';
import { unaccentCol, likeTerm } from '@/lib/sql-unaccent';
import { logAudit } from '@/lib/audit-log';

/**
 * Sugestões e relatos de erro (aba de /novidades, 2026-12-11). Porta nativa
 * do site externo de sugestões (worker.js da referência) — mesmas regras de
 * visibilidade (serialize/canSee), agora no servidor do Desk:
 *
 * - Usar (enviar, votar, ver ideias e as próprias): papel de equipe, sem
 *   permissão própria (canUseSuggestions). Triagem: `suggestions:manage`.
 * - Erro: só o autor e quem faz triagem veem. Ideia oculta sai da lista
 *   pública (o autor continua vendo a dele). Ideia anônima esconde o autor de
 *   todos, menos do próprio autor e da triagem.
 * - Nota interna, prioridade, favorito e oculta: só para a triagem.
 * - Autor sempre da sessão. Anexos só com URL do armazenamento do Desk
 *   (/api/files/…), nunca base64 — vêm de uploadAttachment.
 * - Voto: uma vez por pessoa, só em ideia visível e aberta/em andamento
 *   (409 nas encerradas); o contador muda na MESMA transação do voto.
 */
export const dynamic = 'force-dynamic';

// --- limite de envio/voto ----------------------------------------------------
// Em memória, por processo — o Desk roda num container só (CLAUDE.md, seção 11),
// mesmo padrão do rate limit da API de integração (lib/integration-auth.ts).
const buckets = new Map<string, { count: number; start: number }>();
function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || now - b.start >= windowMs) {
    buckets.set(key, { count: 1, start: now });
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (now - v.start >= windowMs) buckets.delete(k);
    }
    return false;
  }
  b.count += 1;
  return b.count > max;
}
const TEN_MIN = 10 * 60 * 1000;

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function validLinks(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, 'Links inválidos.');
  const out: string[] = [];
  for (const raw of value) {
    const s = str(raw, 2000);
    if (!s) continue;
    let u: URL;
    try { u = new URL(s); } catch { throw new HttpError(400, `Link inválido: ${s.slice(0, 80)}`); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'Os links precisam começar com http:// ou https://.');
    if (!out.includes(u.toString())) out.push(u.toString());
  }
  if (out.length > SUGGESTION_LIMITS.links) throw new HttpError(400, `Máximo de ${SUGGESTION_LIMITS.links} links.`);
  return out;
}

// Anexo = o objeto que uploadAttachment devolve. Só aceita arquivo que já está
// no armazenamento do Desk: nada de data: URL (base64 no banco) nem link de fora.
function validAttachments(value: unknown) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, 'Anexos inválidos.');
  if (value.length > SUGGESTION_LIMITS.attachments) throw new HttpError(400, `Máximo de ${SUGGESTION_LIMITS.attachments} anexos por envio.`);
  return value.map((a: any) => {
    const url = typeof a?.url === 'string' ? a.url : '';
    if (!url.startsWith('/api/files/') || url.includes('..')) {
      throw new HttpError(400, 'Um dos anexos não foi enviado corretamente. Anexe o arquivo de novo.');
    }
    return {
      id: str(a.id, 80) || url,
      name: str(a.name, 200) || 'arquivo',
      type: str(a.type, 120) || 'application/octet-stream',
      url,
      size: Number.isFinite(Number(a.size)) ? Number(a.size) : null,
    };
  });
}

const SORTS: Record<string, string> = {
  votos: 's.votes_count DESC, s.created_at DESC',
  recentes: 's.created_at DESC',
  antigas: 's.created_at ASC',
  atualizadas: 's.updated_at DESC',
  prioridade: "CASE s.priority WHEN 'critica' THEN 4 WHEN 'alta' THEN 3 WHEN 'media' THEN 2 WHEN 'baixa' THEN 1 ELSE 0 END DESC, s.votes_count DESC, s.created_at DESC",
};

const BASE_SELECT = `
  SELECT s.*, a.name AS author_name, a.email AS author_email,
         d.number AS duplicate_of_number,
         EXISTS (SELECT 1 FROM public.suggestion_votes v WHERE v.suggestion_id = s.id AND v.user_id = $1::uuid) AS voted
    FROM public.suggestions s
    LEFT JOIN public.profiles a ON a.id = s.author_id
    LEFT JOIN public.suggestions d ON d.id = s.duplicate_of`;

function canSee(row: any, actorId: string, manager: boolean): boolean {
  return manager || row.author_id === actorId || (row.type === 'ideia' && !row.hidden);
}

function serialize(row: any, actorId: string, manager: boolean) {
  const mine = !!row.author_id && row.author_id === actorId;
  const showAuthor = manager || mine || !row.anonymous;
  const out: any = {
    id: row.id,
    number: row.number,
    type: row.type,
    title: row.title,
    description: row.description,
    module: row.module || '',
    impact: row.impact || '',
    links: Array.isArray(row.links) ? row.links : [],
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    status: row.status,
    votes: Number(row.votes_count) || 0,
    voted: !!row.voted,
    authorName: showAuthor ? (row.author_name || 'Usuário removido') : '',
    anonymous: !!row.anonymous,
    publicReply: row.public_reply || '',
    repliedAt: row.replied_at,
    duplicateOfNumber: row.duplicate_of_number ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    doneAt: row.done_at,
    mine,
  };
  if (manager) {
    Object.assign(out, {
      authorEmail: row.author_email || '',
      priority: row.priority || '',
      favorite: !!row.favorite,
      hidden: !!row.hidden,
      internalNote: row.internal_note || '',
    });
  }
  return out;
}

function buildFilters(sp: URLSearchParams, params: any[], where: string[], triage: boolean) {
  const add = (v: any) => { params.push(v); return `$${params.length}`; };
  if (triage) {
    const tipo = sp.get('tipo');
    if (tipo === 'ideia' || tipo === 'erro') where.push(`s.type = ${add(tipo)}`);
    if (sp.get('favoritos') === '1') where.push('s.favorite');
    const pr = sp.get('prioridade') || '';
    if (SUGGESTION_PRIORITY_IDS.includes(pr)) where.push(`s.priority = ${add(pr)}`);
    else if (pr === 'sem') where.push('s.priority IS NULL');
    if (sp.get('ocultas') === '1') where.push('s.hidden');
    if (sp.get('ocultas') === '0') where.push('NOT s.hidden');
    const imp = sp.get('impacto') || '';
    if (SUGGESTION_IMPACT_IDS.includes(imp)) where.push(`s.impact = ${add(imp)}`);
    // Período por dia de Brasília (DD/MM/AAAA na tela, ISO aqui).
    const de = sp.get('de') || '';
    const ate = sp.get('ate') || '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(de)) where.push(`(s.created_at AT TIME ZONE 'America/Sao_Paulo')::date >= ${add(de)}::date`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(ate)) where.push(`(s.created_at AT TIME ZONE 'America/Sao_Paulo')::date <= ${add(ate)}::date`);
  }
  const status = sp.get('status') || '';
  const group = SUGGESTION_STATUS_GROUPS[status];
  if (group) where.push(`s.status = ANY(${add(group)}::text[])`);
  else if (SUGGESTION_STATUS_IDS.includes(status)) where.push(`s.status = ${add(status)}`);
  const mod = sp.get('modulo') || '';
  if (mod) where.push(`s.module = ${add(mod)}`);
  const terms = (sp.get('q') || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  for (const t of terms) {
    const p = add(likeTerm(t));
    const num = /^#?\d+$/.test(t) ? ` OR s.number = ${add(Number(t.replace('#', '')))}` : '';
    where.push(`(${unaccentCol('s.title')} ILIKE ${p} OR ${unaccentCol('s.description')} ILIKE ${p}${num})`);
  }
}

async function loadOne(id: string, actorId: string) {
  const res = await query(`${BASE_SELECT} WHERE s.id::text = $2 OR s.number::text = $2`, [actorId, id]);
  return res.rows[0] || null;
}

function errorResponse(err: any, label: string) {
  if (err instanceof HttpError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  if (err?.code === '42P01') {
    return NextResponse.json({ error: 'Sugestões ainda não estão ativas neste ambiente (falta aplicar a migration).', code: 'not_available' }, { status: 503 });
  }
  console.error(`[suggestions] ${label}`, err);
  return NextResponse.json({ error: 'Erro ao processar a sugestão.' }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const check = await assertCanUseSuggestions();
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: permissionErrorStatus(check.error) });
  const actor = check.actor;
  const sp = request.nextUrl.searchParams;
  const action = sp.get('action') || 'list';

  try {
    const manager = await actorCanManageSuggestions(actor);

    if (action === 'config') {
      return NextResponse.json({ canManage: manager, modules: SUGGESTION_MODULES });
    }

    if (action === 'detail') {
      const id = sp.get('id') || '';
      if (!id) throw new HttpError(400, 'Informe a sugestão.');
      const row = await loadOne(id, actor.id);
      if (!row || !canSee(row, actor.id, manager)) throw new HttpError(404, 'Sugestão não encontrada.');
      const history = await query(
        `SELECT h.from_status, h.to_status, h.changed_at, p.name AS changed_by_name
           FROM public.suggestion_status_history h
           LEFT JOIN public.profiles p ON p.id = h.changed_by
          WHERE h.suggestion_id = $1
          ORDER BY h.changed_at ASC`,
        [row.id]
      );
      return NextResponse.json({
        item: serialize(row, actor.id, manager),
        // Quem mudou o status só aparece para a triagem (os demais veem só a linha do tempo).
        history: history.rows.map(h => ({
          fromStatus: h.from_status,
          toStatus: h.to_status,
          changedAt: h.changed_at,
          changedBy: manager ? (h.changed_by_name || '') : undefined,
        })),
      });
    }

    const params: any[] = [actor.id];
    const where: string[] = [];
    if (action === 'mine') {
      where.push('s.author_id = $1::uuid');
      buildFilters(sp, params, where, false);
    } else if (action === 'triage') {
      if (!manager) throw new HttpError(403, 'Você não tem permissão para fazer a triagem de sugestões.');
      buildFilters(sp, params, where, true);
    } else {
      // Lista pública: só ideias visíveis.
      where.push("s.type = 'ideia'", 'NOT s.hidden');
      buildFilters(sp, params, where, false);
    }
    const order = SORTS[sp.get('ordem') || ''] || (action === 'list' ? SORTS.votos : SORTS.recentes);
    const res = await query(
      `${BASE_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT 2000`,
      params
    );
    return NextResponse.json({ items: res.rows.map(r => serialize(r, actor.id, manager)), canManage: manager });
  } catch (err) {
    return errorResponse(err, `GET ${action}`);
  }
}

export async function POST(request: NextRequest) {
  let body: any;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 }); }
  const action = body?.action;

  if (action === 'update') return handleUpdate(body);

  const check = await assertCanUseSuggestions();
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: permissionErrorStatus(check.error) });
  const actor = check.actor;

  try {
    if (action === 'create') return await handleCreate(body, actor);
    if (action === 'vote') return await handleVote(body, actor);
    throw new HttpError(400, 'Ação inválida.');
  } catch (err) {
    return errorResponse(err, `POST ${action}`);
  }
}

async function handleCreate(body: any, actor: any) {
  if (rateLimited(`new:${actor.id}`, 10, TEN_MIN)) {
    throw new HttpError(429, 'Muitos envios em pouco tempo. Aguarde alguns minutos e tente de novo.');
  }
  const type = body.type === 'erro' ? 'erro' : body.type === 'ideia' ? 'ideia' : null;
  if (!type) throw new HttpError(400, 'Escolha se é uma ideia ou um erro.');
  const title = str(body.title, SUGGESTION_LIMITS.title);
  const description = str(body.description, SUGGESTION_LIMITS.description);
  if (title.length < 5) throw new HttpError(400, 'Escreva um título com pelo menos 5 caracteres.');
  if (description.length < 10) throw new HttpError(400, 'Descreva com um pouco mais de detalhe (mínimo de 10 caracteres).');
  const moduleName = (SUGGESTION_MODULES as readonly string[]).includes(body.module) ? body.module : null;
  const impact = type === 'erro' && SUGGESTION_IMPACT_IDS.includes(body.impact) ? body.impact : null;
  const links = validLinks(body.links);
  const attachments = validAttachments(body.attachments);
  const anonymous = type === 'ideia' && body.anonymous === true;

  const client = await pool.connect();
  let id: string;
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO public.suggestions (type, title, description, module, impact, links, attachments, author_id, anonymous, votes_count)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10)
       RETURNING id`,
      [type, title, description, moduleName, impact, JSON.stringify(links), JSON.stringify(attachments), actor.id, anonymous, type === 'ideia' ? 1 : 0]
    );
    id = ins.rows[0].id;
    await client.query(
      `INSERT INTO public.suggestion_status_history (suggestion_id, from_status, to_status, changed_by) VALUES ($1, NULL, 'nova', $2)`,
      [id, actor.id]
    );
    // Quem sugere já conta como o primeiro voto (regra da referência).
    if (type === 'ideia') {
      await client.query('INSERT INTO public.suggestion_votes (suggestion_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, actor.id]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const row = await loadOne(id, actor.id);
  const manager = await actorCanManageSuggestions(actor);
  return NextResponse.json({ item: serialize(row, actor.id, manager) }, { status: 201 });
}

async function handleVote(body: any, actor: any) {
  if (rateLimited(`vote:${actor.id}`, 300, TEN_MIN)) {
    throw new HttpError(429, 'Muitos votos em pouco tempo. Aguarde alguns minutos.');
  }
  const id = str(body.id, 80);
  if (!id) throw new HttpError(400, 'Informe a ideia.');
  const wants = body.vote !== false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // FOR UPDATE: dois votos simultâneos na mesma ideia não leem o mesmo contador.
    const r = await client.query(
      `SELECT id, type, hidden, status, author_id FROM public.suggestions WHERE id::text = $1 FOR UPDATE`,
      [id]
    );
    const row = r.rows[0];
    if (!row || row.type !== 'ideia' || row.hidden) throw new HttpError(404, 'Ideia não encontrada.');
    if (!SUGGESTION_OPEN_STATUSES.includes(row.status)) {
      throw new HttpError(409, 'Esta ideia já foi encerrada e não recebe mais votos.', 'closed');
    }
    if (wants) {
      await client.query('INSERT INTO public.suggestion_votes (suggestion_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, actor.id]);
    } else {
      await client.query('DELETE FROM public.suggestion_votes WHERE suggestion_id = $1 AND user_id = $2', [row.id, actor.id]);
    }
    const upd = await client.query(
      `UPDATE public.suggestions
          SET votes_count = (SELECT COUNT(*) FROM public.suggestion_votes WHERE suggestion_id = $1)
        WHERE id = $1
        RETURNING votes_count`,
      [row.id]
    );
    await client.query('COMMIT');
    return NextResponse.json({ votes: Number(upd.rows[0].votes_count), voted: wants });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function handleUpdate(body: any) {
  const check = await assertCanManageSuggestions();
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: permissionErrorStatus(check.error) });
  const actor = check.actor;

  const client = await pool.connect();
  try {
    const id = str(body.id, 80);
    if (!id) throw new HttpError(400, 'Informe a sugestão.');
    await client.query('BEGIN');
    const r = await client.query('SELECT * FROM public.suggestions WHERE id::text = $1 FOR UPDATE', [id]);
    const row = r.rows[0];
    if (!row) throw new HttpError(404, 'Sugestão não encontrada.');

    const sets: Record<string, any> = {};
    let type: string = row.type;
    if (body.type !== undefined) {
      if (body.type !== 'ideia' && body.type !== 'erro') throw new HttpError(400, 'Tipo inválido.');
      type = body.type;
      if (type !== row.type) {
        sets.type = type;
        // Mantém as travas do banco: anônimo só ideia, impacto só erro.
        if (type === 'erro') sets.anonymous = false;
        if (type === 'ideia') sets.impact = null;
      }
    }
    let status: string = row.status;
    if (body.status !== undefined) {
      if (!SUGGESTION_STATUS_IDS.includes(body.status)) throw new HttpError(400, 'Status inválido.');
      status = body.status;
    }
    if (status === 'nao_era_erro' && type !== 'erro') throw new HttpError(400, '"Não era um erro" só vale para relato de erro.');
    if (status !== row.status) {
      sets.status = status;
      if (status === 'concluida') sets.done_at = new Date();
      if (row.status === 'nova' && !row.first_reviewed_at) sets.first_reviewed_at = new Date();
    }
    if (status !== 'concluida' && row.done_at) sets.done_at = null;

    // "Duplicada de #N": só com status duplicada; outro status limpa o vínculo.
    if (status === 'duplicada') {
      if (body.duplicateOfNumber !== undefined) {
        const n = body.duplicateOfNumber === null || body.duplicateOfNumber === '' ? null : Number(String(body.duplicateOfNumber).replace('#', ''));
        if (n === null) sets.duplicate_of = null;
        else {
          if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Número da sugestão original inválido.');
          const orig = await client.query('SELECT id FROM public.suggestions WHERE number = $1', [n]);
          if (!orig.rows[0]) throw new HttpError(400, `A sugestão #${n} não existe.`);
          if (orig.rows[0].id === row.id) throw new HttpError(400, 'Uma sugestão não pode ser duplicada dela mesma.');
          sets.duplicate_of = orig.rows[0].id;
        }
      }
    } else if (row.duplicate_of) {
      sets.duplicate_of = null;
    }

    if (body.priority !== undefined) {
      if (body.priority !== '' && body.priority !== null && !SUGGESTION_PRIORITY_IDS.includes(body.priority)) throw new HttpError(400, 'Prioridade inválida.');
      sets.priority = body.priority || null;
    }
    if (body.module !== undefined) {
      if (body.module && !(SUGGESTION_MODULES as readonly string[]).includes(body.module) && body.module !== row.module) throw new HttpError(400, 'Módulo inválido.');
      sets.module = body.module || null;
    }
    if (body.impact !== undefined && type === 'erro') {
      if (body.impact && !SUGGESTION_IMPACT_IDS.includes(body.impact)) throw new HttpError(400, 'Impacto inválido.');
      sets.impact = body.impact || null;
    }
    if (body.favorite !== undefined) sets.favorite = !!body.favorite;
    if (body.hidden !== undefined) sets.hidden = !!body.hidden;
    if (body.title !== undefined) {
      const t = str(body.title, SUGGESTION_LIMITS.title);
      if (t.length < 5) throw new HttpError(400, 'O título precisa ter pelo menos 5 caracteres.');
      sets.title = t;
    }
    if (body.publicReply !== undefined) {
      const reply = str(body.publicReply, SUGGESTION_LIMITS.publicReply);
      if (reply !== (row.public_reply || '')) {
        sets.public_reply = reply || null;
        sets.replied_at = reply ? new Date() : null;
        sets.replied_by = reply ? actor.id : null;
      }
    }
    if (body.internalNote !== undefined) sets.internal_note = str(body.internalNote, SUGGESTION_LIMITS.internalNote) || null;

    const cols = Object.keys(sets);
    if (cols.length) {
      sets.updated_at = new Date();
      const allCols = Object.keys(sets);
      await client.query(
        `UPDATE public.suggestions SET ${allCols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`,
        [row.id, ...allCols.map(c => sets[c])]
      );
      if (sets.status) {
        await client.query(
          'INSERT INTO public.suggestion_status_history (suggestion_id, from_status, to_status, changed_by) VALUES ($1, $2, $3, $4)',
          [row.id, row.status, sets.status, actor.id]
        );
      }
    }
    await client.query('COMMIT');

    if (cols.length) {
      // Nota interna não vai para o audit_log (só registro de que mudou).
      const changes: Record<string, any> = {};
      for (const c of cols) changes[c] = c === 'internal_note' || c === 'public_reply' ? '(alterado)' : { from: row[c] ?? null, to: sets[c] ?? null };
      await logAudit({ entityType: 'suggestion', entityId: row.id, entityLabel: `#${row.number}`, action: 'update', actorId: actor.id, actorName: actor.name, changes } as any);
    }

    const fresh = await loadOne(row.id, actor.id);
    return NextResponse.json({ item: serialize(fresh, actor.id, true) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return errorResponse(err, 'POST update');
  } finally {
    client.release();
  }
}
