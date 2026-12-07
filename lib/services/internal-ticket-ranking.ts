import { query } from '@/lib/db';
import { getTicketConfig } from '@/lib/services/ticket-points-service';
import {
  computeDevWait, parseQueueMoveNote, rankTickets, scoreTicket, explainPriority, positionLabel,
  suggestedStarsForGut, compareRankingInfo,
  DevWaitMode, GutConfig, GutRankingInfo, GutScores, QueueMove, StatusPeriod, RankInput,
} from '@/lib/gut';
import { starsForPriorityLevel } from '@/lib/priority-stars';

// Ranking GUT da fila do desenvolvimento (2026-12-04) — o lado com banco de
// lib/gut.ts. Tudo é calculado na hora, a cada consulta: nada de prioridade,
// bônus ou posição gravados, nem rotina agendada (um valor gravado ficaria
// errado no dia seguinte). Mudar carência/fator/teto reordena a fila na
// consulta seguinte.
//
// Escopo, decidido pelo usuário:
//  - "desenvolvimento" = filas com internal_ticket_queues.is_development;
//  - a posição é contada dentro de CADA fila, por nível de estrela;
//  - status com dev_wait_mode 'pause' param o relógio e o ticket segue no
//    ranking; 'exclude' param o relógio e o ticket sai do ranking.
//
// A chegada ao desenvolvimento vem de internal_ticket_status_periods (desde
// 23/11/2026) e, antes disso, das notas automáticas de troca de fila
// ("A → B (Fila)", registradas desde 17/11/2026). Ticket que já estava numa
// fila de desenvolvimento antes disso tem a idade estimada pela abertura.
export const QUEUE_HISTORY_SINCE = new Date('2026-11-17T00:00:00-03:00');

const UNDEFINED_COLUMN = '42703';
const UNDEFINED_TABLE = '42P01';

interface RankingContext {
  cfg: GutConfig;
  devQueueIds: Set<string>;
  devQueueNames: Set<string>;
  closedStatuses: Set<string>;
  modeFor: (status: string | null, subStatus: string | null) => DevWaitMode;
  available: boolean; // false = banco sem a migration (internal_ticket_gut.sql)
}

async function loadContext(): Promise<RankingContext> {
  const { config } = await getTicketConfig();
  try {
    const [queuesRes, statusRes] = await Promise.all([
      query(`SELECT id, name FROM public.internal_ticket_queues WHERE is_development = true`),
      query(
        `SELECT s.label, p.label AS parent_label, s.dev_wait_mode, s.is_closed
           FROM public.config_statuses s
           LEFT JOIN public.config_statuses p ON p.id = s.parent_status_id
          WHERE s.scope = 'internal_ticket'`
      ),
    ]);
    const topMode = new Map<string, DevWaitMode>();
    const subMode = new Map<string, DevWaitMode>();
    const closed = new Set<string>();
    for (const r of statusRes.rows) {
      const mode = (r.dev_wait_mode as DevWaitMode | null) ?? null;
      if (!r.parent_label) {
        if (mode) topMode.set(r.label, mode);
        if (r.is_closed) closed.add(r.label);
      } else if (mode) {
        subMode.set(`${r.parent_label}\u0000${r.label}`, mode);
      }
    }
    return {
      cfg: config.gut,
      devQueueIds: new Set(queuesRes.rows.map((q: any) => q.id)),
      devQueueNames: new Set(queuesRes.rows.map((q: any) => String(q.name).trim().toLowerCase())),
      closedStatuses: closed,
      modeFor: (status, sub) =>
        (sub ? subMode.get(`${status ?? ''}\u0000${sub}`) : undefined) ?? topMode.get(status ?? 'Novo') ?? 'count',
      available: true,
    };
  } catch (err: any) {
    if (err?.code !== UNDEFINED_COLUMN && err?.code !== UNDEFINED_TABLE) throw err;
    return {
      cfg: config.gut, devQueueIds: new Set(), devQueueNames: new Set(), closedStatuses: new Set(),
      modeFor: () => 'count', available: false,
    };
  }
}

export function gutFromRow(row: any): GutScores | null {
  if (row?.gut_g == null || row?.gut_u == null || row?.gut_t == null) return null;
  return { g: Number(row.gut_g), u: Number(row.gut_u), t: Number(row.gut_t) };
}

interface TicketRow {
  id: string;
  internal_ticket_number: number;
  priority: number | null;
  gut_g: number | null; gut_u: number | null; gut_t: number | null;
  status: string | null;
  sub_status: string | null;
  created_at: Date;
  internal_queue_id: string | null;
}

// Monta as informações de ranking de TODOS os tickets abertos das filas de
// desenvolvimento pedidas. A posição precisa da fila inteira (não da página
// ou do filtro da tela), por isso a consulta é sempre por fila.
async function rankDevQueues(ctx: RankingContext, queueIds: string[], now: Date): Promise<Map<string, GutRankingInfo>> {
  const out = new Map<string, GutRankingInfo>();
  const devIds = [...new Set(queueIds)].filter(id => ctx.devQueueIds.has(id));
  if (devIds.length === 0) return out;

  const ticketsRes = await query(
    `SELECT id, internal_ticket_number, priority, gut_g, gut_u, gut_t, status, sub_status, created_at, internal_queue_id
       FROM public.internal_tickets
      WHERE internal_queue_id = ANY($1::uuid[])
        AND COALESCE(status, 'Novo') <> ALL($2::text[])`,
    [devIds, [...ctx.closedStatuses]]
  );
  const tickets: TicketRow[] = ticketsRes.rows;
  if (tickets.length === 0) return out;
  const ids = tickets.map(t => t.id);

  const [periodsRes, notesRes] = await Promise.all([
    query(
      `SELECT internal_ticket_id, status, sub_status, queue_id, started_at, ended_at
         FROM public.internal_ticket_status_periods
        WHERE internal_ticket_id = ANY($1::text[])
        ORDER BY started_at`,
      [ids]
    ).catch((err: any) => {
      if (err?.code === UNDEFINED_TABLE) return { rows: [] as any[] };
      throw err;
    }),
    query(
      `SELECT internal_ticket_id, content, created_at
         FROM public.internal_ticket_messages
        WHERE internal_ticket_id = ANY($1::text[])
          AND type IN ('system', 'system_log')
          AND content LIKE '%(Fila)%'
        ORDER BY created_at`,
      [ids]
    ),
  ]);

  const periodsBy = new Map<string, StatusPeriod[]>();
  for (const p of periodsRes.rows) {
    const list = periodsBy.get(p.internal_ticket_id) || [];
    list.push({ status: p.status, subStatus: p.sub_status, queueId: p.queue_id, startedAt: new Date(p.started_at), endedAt: p.ended_at ? new Date(p.ended_at) : null });
    periodsBy.set(p.internal_ticket_id, list);
  }
  const movesBy = new Map<string, QueueMove[]>();
  for (const n of notesRes.rows) {
    const mv = parseQueueMoveNote(n.content);
    if (!mv) continue;
    const list = movesBy.get(n.internal_ticket_id) || [];
    list.push({ at: new Date(n.created_at), from: mv.from, to: mv.to });
    movesBy.set(n.internal_ticket_id, list);
  }

  const byQueue = new Map<string, { input: RankInput; estimated: boolean; row: TicketRow }[]>();
  const excluded: { input: RankInput; estimated: boolean; row: TicketRow }[] = [];
  for (const row of tickets) {
    const wait = computeDevWait({
      createdAt: new Date(row.created_at),
      now,
      periods: periodsBy.get(row.id) || [],
      queueMoves: movesBy.get(row.id) || [],
      currentQueueId: row.internal_queue_id,
      isDevQueueId: id => !!id && ctx.devQueueIds.has(id),
      isDevQueueName: name => ctx.devQueueNames.has(name.trim().toLowerCase()),
      modeFor: ctx.modeFor,
      queueHistorySince: QUEUE_HISTORY_SINCE,
    });
    const item = {
      input: {
        id: row.id,
        number: Number(row.internal_ticket_number) || 0,
        priorityLevel: Number(row.priority ?? 1),
        gut: gutFromRow(row),
        businessDays: wait.businessDays,
        arrivalAt: wait.arrivalAt,
      },
      estimated: wait.estimated,
      row,
    };
    if (ctx.modeFor(row.status, row.sub_status) === 'exclude') excluded.push(item);
    else {
      const list = byQueue.get(row.internal_queue_id!) || [];
      list.push(item);
      byQueue.set(row.internal_queue_id!, list);
    }
  }

  for (const [queueId, items] of byQueue) {
    const estimatedById = new Map(items.map(i => [i.input.id, i.estimated]));
    for (const r of rankTickets(items.map(i => i.input), ctx.cfg)) {
      out.set(r.id, toInfo(r, ctx.cfg, { inRanking: true, queueId, estimated: !!estimatedById.get(r.id), position: r.position, positionOf: r.positionOf }));
    }
  }
  for (const i of excluded) {
    const s = scoreTicket(i.input, ctx.cfg);
    out.set(i.input.id, toInfo({ ...i.input, ...s }, ctx.cfg, { inRanking: false, queueId: i.row.internal_queue_id, estimated: i.estimated, position: null, positionOf: null }));
  }
  return out;
}

function toInfo(
  r: RankInput & ReturnType<typeof scoreTicket>,
  cfg: GutConfig,
  extra: { inRanking: boolean; queueId: string | null; estimated: boolean; position: number | null; positionOf: number | null }
): GutRankingInfo {
  const suggestion = r.gutScore !== null ? suggestedStarsForGut(r.gutScore, cfg) : null;
  return {
    inRanking: extra.inRanking,
    queueId: extra.queueId,
    stars: r.stars,
    gut: r.gut,
    gutScore: r.gutScore,
    provisional: r.provisional,
    baseScore: r.baseScore,
    bonus: r.bonus,
    priority: r.priority,
    businessDays: r.businessDays,
    arrivalAt: r.arrivalAt ? r.arrivalAt.toISOString() : null,
    estimated: extra.estimated,
    position: extra.position,
    positionOf: extra.positionOf,
    positionLabel: extra.position !== null && extra.positionOf !== null ? positionLabel(extra.position, extra.positionOf, r.stars) : null,
    explanation: explainPriority({ ...r, estimated: extra.estimated }, cfg),
    suggestedStars: suggestion !== null && suggestion !== r.stars ? suggestion : null,
  };
}

// Ranking dos tickets de uma listagem (lista, quadro, dashboard). Tickets
// abertos de fila do desenvolvimento vêm com posição; os demais que JÁ TÊM GUT
// (outra fila, encerrado, status que tira da fila) vêm só com a nota — o GUT
// aparece em toda lista, não só na fila do desenvolvimento (pedido do usuário,
// 2026-12-07). Sem GUT e fora do desenvolvimento também vem (com a nota
// provisória), só para ordenar a lista — o selo não mostra nada nesse caso.
export async function getRankingForRows(
  rows: { id?: string; internal_queue_id?: string | null; internal_ticket_number?: number; priority?: number | null; gut_g?: number | null; gut_u?: number | null; gut_t?: number | null }[],
  now = new Date()
): Promise<Map<string, GutRankingInfo>> {
  const ctx = await loadContext();
  if (!ctx.available) return new Map();
  const queueIds = rows.map(r => r.internal_queue_id).filter((x): x is string => !!x);
  const out = queueIds.length > 0 ? await rankDevQueues(ctx, queueIds, now) : new Map<string, GutRankingInfo>();
  for (const row of rows) {
    if (!row.id || out.has(row.id)) continue;
    const gut = gutFromRow(row);
    const input: RankInput = {
      id: row.id,
      number: Number(row.internal_ticket_number) || 0,
      priorityLevel: Number(row.priority ?? 1),
      gut,
      businessDays: 0,
      arrivalAt: null,
    };
    out.set(row.id, toInfo({ ...input, ...scoreTicket(input, ctx.cfg) }, ctx.cfg, {
      inRanking: false, queueId: row.internal_queue_id ?? null, estimated: false, position: null, positionOf: null,
    }));
  }
  return out;
}

// Ordena as linhas da tela (2026-12-07, pedido do usuário — vale para toda
// lista de ticket interno, em qualquer fila): estrelas ↓ primeiro; dentro da
// mesma estrela, prioridade ↓ (GUT + bônus de espera; sem GUT = nota
// provisória), depois chegada ao desenvolvimento ↑ e número ↑. Antes só os
// tickets da fila do desenvolvimento eram ordenados, e o resto ficava na
// ordem de atualização. Sem a migration do GUT (sem `ranking`), ordena só
// pelas estrelas, mantendo a ordem em que veio dentro de cada uma.
export function sortRowsByRanking<T extends { id: string; internal_ticket_number?: number; priority?: number | null }>(rows: T[], ranking: Map<string, GutRankingInfo>): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const ia = ranking.get(a.row.id);
      const ib = ranking.get(b.row.id);
      if (ia && ib) {
        const c = compareRankingInfo(ia, ib, Number(a.row.internal_ticket_number) || 0, Number(b.row.internal_ticket_number) || 0);
        if (c !== 0) return c;
      } else {
        const sa = ia?.stars ?? starsForPriorityLevel(a.row.priority);
        const sb = ib?.stars ?? starsForPriorityLevel(b.row.priority);
        if (sa !== sb) return sb - sa;
      }
      return a.index - b.index;
    })
    .map(x => x.row);
}

// Informações de GUT/ranking de UM ticket (tela de detalhe). Ticket fora do
// desenvolvimento (ou encerrado) ainda mostra as notas e a sugestão de estrela.
export async function getRankingForTicket(row: any, now = new Date()): Promise<{ available: boolean; info: GutRankingInfo }> {
  const ctx = await loadContext();
  if (ctx.available && row.internal_queue_id) {
    const map = await rankDevQueues(ctx, [row.internal_queue_id], now);
    const found = map.get(row.id);
    if (found) return { available: true, info: found };
  }
  const input: RankInput = {
    id: row.id,
    number: Number(row.internal_ticket_number) || 0,
    priorityLevel: Number(row.priority ?? 1),
    gut: gutFromRow(row),
    businessDays: 0,
    arrivalAt: null,
  };
  const s = scoreTicket(input, ctx.cfg);
  const info = toInfo({ ...input, ...s }, ctx.cfg, { inRanking: false, queueId: row.internal_queue_id ?? null, estimated: false, position: null, positionOf: null });
  return { available: ctx.available, info };
}

// O ticket está na fila do desenvolvimento agora? (fila de desenvolvimento +
// status aberto que não tira do ranking). Usado para exigir motivo ao baixar o GUT.
export async function isInDevelopmentNow(row: any): Promise<boolean> {
  const ctx = await loadContext();
  if (!ctx.available || !row.internal_queue_id || !ctx.devQueueIds.has(row.internal_queue_id)) return false;
  if (ctx.closedStatuses.has(row.status ?? 'Novo')) return false;
  return ctx.modeFor(row.status, row.sub_status) !== 'exclude';
}

export interface GutHistoryEntry {
  id: string;
  at: string;
  actorName: string | null;
  from: GutScores | null;
  to: GutScores | null;
  reason: string | null;
}

export async function getGutHistory(internalTicketId: string): Promise<GutHistoryEntry[]> {
  try {
    const res = await query(
      `SELECT id, created_at, actor_name, old_g, old_u, old_t, new_g, new_u, new_t, reason
         FROM public.internal_ticket_gut_history
        WHERE internal_ticket_id = $1
        ORDER BY created_at DESC`,
      [internalTicketId]
    );
    return res.rows.map((r: any) => ({
      id: r.id,
      at: new Date(r.created_at).toISOString(),
      actorName: r.actor_name,
      from: r.old_g != null ? { g: r.old_g, u: r.old_u, t: r.old_t } : null,
      to: r.new_g != null ? { g: r.new_g, u: r.new_u, t: r.new_t } : null,
      reason: r.reason,
    }));
  } catch (err: any) {
    if (err?.code === UNDEFINED_TABLE) return [];
    throw err;
  }
}
