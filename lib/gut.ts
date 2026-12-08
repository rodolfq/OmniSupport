// Matriz GUT no ticket interno (2026-12-04, pedido do usuário).
//
// As ESTRELAS continuam sendo a classificação principal (lib/priority-stars.ts).
// O GUT (Gravidade × Urgência × Tendência, 1 a 125) só DESEMPATA os tickets
// dentro de cada nível de estrela, e o tempo de espera no desenvolvimento soma
// um bônus limitado (carência, fator, teto), para nenhum ticket ficar parado
// para sempre atrás dos mais novos.
//
// Este arquivo é só regra e conta, sem banco nem React: roda no servidor e no
// navegador e é o que os testes de tests/unit/gut.spec.ts exercitam. Quem lê
// do banco é lib/services/internal-ticket-ranking.ts.
//
// Nada daqui é GRAVADO: nota GUT, bônus e prioridade são calculados na hora
// da consulta, a partir das três notas e das datas — um valor gravado ficaria
// errado no dia seguinte.

import { starsForPriorityLevel } from '@/lib/priority-stars';

export type GutDimension = 'g' | 'u' | 't';

export interface GutScores {
  g: number;
  u: number;
  t: number;
}

// Significado de cada número, mostrado ao lado da escolha (ninguém precisa
// decorar a tabela).
export const GUT_SCALES: Record<GutDimension, { label: string; question: string; levels: Record<number, string> }> = {
  g: {
    label: 'Gravidade',
    question: 'O tamanho do impacto se nada for feito',
    levels: {
      1: 'Sem impacto real, só incômodo',
      2: 'Impacto pequeno, tem contorno simples',
      3: 'Impacto moderado, atrapalha a operação de um cliente',
      4: 'Impacto alto, para um processo importante ou afeta vários clientes',
      5: 'Gravíssimo: operação parada, risco financeiro, legal ou de segurança',
    },
  },
  u: {
    label: 'Urgência',
    question: 'Quanto tempo há antes que o dano aconteça',
    levels: {
      1: 'Pode esperar, não há prazo',
      2: 'Pode esperar um pouco',
      3: 'O mais cedo possível',
      4: 'Precisa de ação com alguma urgência (dias)',
      5: 'Precisa de ação imediata',
    },
  },
  t: {
    label: 'Tendência',
    question: 'O que acontece se nada for feito',
    levels: {
      1: 'Não vai piorar, pode até sumir sozinho',
      2: 'Vai piorar no longo prazo',
      3: 'Vai piorar no médio prazo',
      4: 'Vai piorar no curto prazo',
      5: 'Vai piorar rapidamente (mais clientes, mais dados afetados)',
    },
  },
};

export const GUT_DIMENSIONS: GutDimension[] = ['g', 'u', 't'];
export const GUT_LEVELS = [1, 2, 3, 4, 5];

// Parâmetros configuráveis (Configurações > Pontuação do Ranking > Ticket
// interno), guardados junto da regra de 2 dias em ticket_points_config.
export interface GutConfig {
  carenciaDias: number;   // dias úteis sem bônus
  fatorPorDia: number;    // pontos por dia útil depois da carência
  tetoBonus: number;      // bônus máximo
  notaProvisoria: number; // nota usada para ticket sem GUT
  faixa3Estrelas: number; // GUT a partir deste valor sugere 3 estrelas
  faixa2Estrelas: number; // ... 2 estrelas
  faixa1Estrela: number;  // ... 1 estrela (abaixo: 0 estrelas)
}

export const DEFAULT_GUT_CONFIG: GutConfig = {
  carenciaDias: 5,
  fatorPorDia: 1,
  tetoBonus: 75,
  notaProvisoria: 27,
  faixa3Estrelas: 64,
  faixa2Estrelas: 27,
  faixa1Estrela: 8,
};

function isLevel(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;
}

// Três notas juntas ou nenhuma. `null`/ausente = sem GUT.
export function parseGutInput(raw: unknown): { ok: true; value: GutScores | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'object') return { ok: false, error: 'GUT inválido.' };
  const src = raw as Record<string, unknown>;
  const vals = GUT_DIMENSIONS.map(d => (src[d] === '' || src[d] === null || src[d] === undefined ? null : Number(src[d])));
  if (vals.every(v => v === null)) return { ok: true, value: null };
  if (vals.some(v => v === null)) return { ok: false, error: 'Preencha Gravidade, Urgência e Tendência — as três notas vão juntas.' };
  if (!vals.every(isLevel)) return { ok: false, error: 'Cada nota do GUT precisa ser um número inteiro de 1 a 5.' };
  return { ok: true, value: { g: vals[0] as number, u: vals[1] as number, t: vals[2] as number } };
}

export function gutScore(s: GutScores): number {
  return s.g * s.u * s.t;
}

export function gutBreakdown(s: GutScores): string {
  return `G${s.g} · U${s.u} · T${s.t}`;
}

// B = 0 até a carência; depois cresce linearmente e para no teto.
export function ageBonus(businessDays: number, cfg: GutConfig): number {
  const d = Math.max(0, Math.floor(businessDays));
  if (d <= cfg.carenciaDias) return 0;
  return Math.min(cfg.tetoBonus, Math.round((d - cfg.carenciaDias) * cfg.fatorPorDia * 100) / 100);
}

export function suggestedStarsForGut(score: number, cfg: GutConfig): number {
  if (score >= cfg.faixa3Estrelas) return 3;
  if (score >= cfg.faixa2Estrelas) return 2;
  if (score >= cfg.faixa1Estrela) return 1;
  return 0;
}

export function starsLabel(stars: number): string {
  return stars === 1 ? '1 estrela' : `${stars} estrelas`;
}

// ---------------------------------------------------------------------------
// Dias úteis no desenvolvimento
// ---------------------------------------------------------------------------

// Brasil sem horário de verão desde 2019: Brasília = UTC-3 fixo. Mesmo critério
// de "dia útil" do resto do sistema (seg a sex, sem cadastro de feriados).
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

// Tempo dentro de dias de semana (seg a sex, horário de Brasília) entre dois instantes.
export function weekdayMsBetween(from: Date, to: Date): number {
  let a = from.getTime() - BRT_OFFSET_MS;
  const b = to.getTime() - BRT_OFFSET_MS;
  if (!(b > a)) return 0;
  let total = 0;
  while (a < b) {
    const dayStart = Math.floor(a / DAY_MS) * DAY_MS;
    const dayEnd = dayStart + DAY_MS;
    const segEnd = Math.min(dayEnd, b);
    const dow = new Date(dayStart).getUTCDay(); // 0 domingo … 6 sábado (já em "hora de Brasília")
    if (dow >= 1 && dow <= 5) total += segEnd - a;
    a = segEnd;
  }
  return total;
}

// Dias úteis pela VIRADA DE DIA (2026-12-08, pedido do usuário): quantas
// meias-noites (00h de Brasília) que abrem um dia de semana caem no intervalo
// (from, to]. Chegou segunda 15h e hoje é terça 10h = 1 dia útil (antes eram
// 0, porque contava blocos de 24h corridas). Sexta 17h a segunda 9h = 1 (só a
// virada para segunda conta). Intervalos encostados não contam a mesma
// meia-noite duas vezes: ela pertence a quem termina nela.
export function weekdayMidnightsBetween(from: Date, to: Date): number {
  const a = from.getTime() - BRT_OFFSET_MS;
  const b = to.getTime() - BRT_OFFSET_MS;
  if (!(b > a)) return 0;
  let m = Math.floor(a / DAY_MS) * DAY_MS + DAY_MS; // 1ª meia-noite depois de "from"
  let count = 0;
  for (; m <= b; m += DAY_MS) {
    const dow = new Date(m).getUTCDay();
    if (dow >= 1 && dow <= 5) count++;
  }
  return count;
}

// Como cada status trata o relógio da espera (config_statuses.dev_wait_mode):
//  'count'   — conta (padrão);
//  'pause'   — para o relógio, o ticket continua no ranking (Em Espera);
//  'exclude' — para o relógio e o ticket sai do ranking (Homologação, Resolvido).
export type DevWaitMode = 'count' | 'pause' | 'exclude';

export interface StatusPeriod {
  status: string | null;
  subStatus: string | null;
  queueId: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

// Troca de fila lida das notas automáticas "Alterações realizadas\nA → B (Fila)"
// — o único registro de fila ANTES de existir internal_ticket_status_periods.
export interface QueueMove {
  at: Date;
  from: string;
  to: string;
}

export interface DevWaitInput {
  createdAt: Date;
  now: Date;
  periods: StatusPeriod[];
  queueMoves: QueueMove[];
  currentQueueId: string | null;
  isDevQueueId: (id: string | null) => boolean;
  isDevQueueName: (name: string) => boolean;
  modeFor: (status: string | null, subStatus: string | null) => DevWaitMode;
  // A partir de quando as trocas de fila passaram a ficar registradas. Ticket
  // aberto antes disso numa fila de desenvolvimento não tem como provar desde
  // quando estava lá: a chegada vira a data de abertura, marcada como estimada.
  queueHistorySince: Date;
}

export interface DevWaitResult {
  arrivalAt: Date | null;  // 1ª chegada a uma fila de desenvolvimento
  estimated: boolean;      // chegada = data de abertura, sem prova
  businessDays: number;    // viradas de dia útil (00h) enquanto a espera contava
}

interface Segment { start: Date; end: Date; dev: boolean; mode: DevWaitMode }

export function computeDevWait(input: DevWaitInput): DevWaitResult {
  const { createdAt, now } = input;
  const periods = [...input.periods].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const trackStart = periods.length > 0 ? periods[0].startedAt : now;
  const segments: Segment[] = [];

  // Antes do registro de status: só se sabe a fila, pelas notas. O status é
  // desconhecido — esse trecho conta como espera (limite conhecido).
  if (createdAt < trackStart) {
    const moves = input.queueMoves
      .filter(m => m.at >= createdAt && m.at < trackStart)
      .sort((a, b) => a.at.getTime() - b.at.getTime());
    let dev = moves.length > 0
      ? input.isDevQueueName(moves[0].from)
      : input.isDevQueueId(periods.length > 0 ? periods[0].queueId : input.currentQueueId);
    let t = createdAt;
    for (const m of moves) {
      if (m.at > t) segments.push({ start: t, end: m.at, dev, mode: 'count' });
      dev = input.isDevQueueName(m.to);
      t = m.at;
    }
    if (trackStart > t) segments.push({ start: t, end: trackStart, dev, mode: 'count' });
  }

  for (const p of periods) {
    const end = p.endedAt ?? now;
    if (end <= p.startedAt) continue;
    segments.push({ start: p.startedAt, end, dev: input.isDevQueueId(p.queueId), mode: input.modeFor(p.status, p.subStatus) });
  }

  const first = segments.find(s => s.dev);
  if (!first) return { arrivalAt: null, estimated: false, businessDays: 0 };

  const estimated = first.start.getTime() === createdAt.getTime() && createdAt < input.queueHistorySince;
  let days = 0;
  for (const s of segments) {
    if (s.start < first.start || !s.dev || s.mode !== 'count') continue;
    days += weekdayMidnightsBetween(s.start, s.end);
  }
  return { arrivalAt: first.start, estimated, businessDays: days };
}

// "Alterações realizadas\nSuporte → Desenvolvimento - Web (Fila)" → {from, to}.
// A nota pode ter outras linhas (outros campos alterados na mesma gravação).
export function parseQueueMoveNote(content: string): { from: string; to: string } | null {
  const text = String(content || '').replace(/<[^>]*>/g, '\n');
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(.+?)\s+→\s+(.+?)\s+\(Fila\)$/);
    if (m) return { from: m[1].trim(), to: m[2].trim() };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Prioridade e ranking
// ---------------------------------------------------------------------------

export interface RankInput {
  id: string;
  number: number;
  priorityLevel: number;      // nível gravado 1-4 (estrelas = nível - 1)
  gut: GutScores | null;
  businessDays: number;
  arrivalAt: Date | null;
}

export interface RankScore {
  stars: number;
  gutScore: number | null;
  provisional: boolean;  // sem GUT: entrou com a nota provisória
  baseScore: number;     // GUT ou a nota provisória
  bonus: number;
  priority: number;      // baseScore + bonus
}

export function scoreTicket(t: RankInput, cfg: GutConfig): RankScore {
  const gutValue = t.gut ? gutScore(t.gut) : null;
  const baseScore = gutValue ?? cfg.notaProvisoria;
  const bonus = ageBonus(t.businessDays, cfg);
  return {
    stars: starsForPriorityLevel(t.priorityLevel),
    gutScore: gutValue,
    provisional: gutValue === null,
    baseScore,
    bonus,
    priority: Math.round((baseScore + bonus) * 100) / 100,
  };
}

// Ordem da fila: estrelas ↓, prioridade ↓, chegada ↑ (mais antiga primeiro),
// número ↑. Ordena TICKETS — nunca pessoas.
export function compareRanked(a: RankInput & RankScore, b: RankInput & RankScore): number {
  if (a.stars !== b.stars) return b.stars - a.stars;
  if (a.priority !== b.priority) return b.priority - a.priority;
  const aa = a.arrivalAt ? a.arrivalAt.getTime() : Number.POSITIVE_INFINITY;
  const bb = b.arrivalAt ? b.arrivalAt.getTime() : Number.POSITIVE_INFINITY;
  if (aa !== bb) return aa - bb;
  return a.number - b.number;
}

export interface RankedTicket extends RankInput, RankScore {
  position: number;        // posição dentro da mesma estrela
  positionOf: number;      // total na mesma estrela
}

// Ranking de UMA fila: posição contada dentro de cada nível de estrela.
export function rankTickets(items: RankInput[], cfg: GutConfig): RankedTicket[] {
  const scored = items.map(t => ({ ...t, ...scoreTicket(t, cfg) }));
  scored.sort(compareRanked);
  const totals = new Map<number, number>();
  for (const s of scored) totals.set(s.stars, (totals.get(s.stars) || 0) + 1);
  const seen = new Map<number, number>();
  return scored.map(s => {
    const pos = (seen.get(s.stars) || 0) + 1;
    seen.set(s.stars, pos);
    return { ...s, position: pos, positionOf: totals.get(s.stars) || 0 };
  });
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

// "Prioridade 66 = GUT 8 (G2 · U2 · T2) + 58 pela espera (63 dias úteis na fila)"
export function explainPriority(r: RankScore & { gut: GutScores | null; businessDays: number; estimated?: boolean }, cfg: GutConfig): string {
  const base = r.gut
    ? `GUT ${fmt(r.baseScore)} (${gutBreakdown(r.gut)})`
    : `nota provisória ${fmt(r.baseScore)} (sem GUT)`;
  const dias = r.businessDays === 1 ? '1 dia útil' : `${r.businessDays} dias úteis`;
  let espera = `${fmt(r.bonus)} pela espera (${dias} na fila`;
  if (r.bonus === 0 && r.businessDays <= cfg.carenciaDias) espera += `, dentro da carência de ${cfg.carenciaDias}`;
  else if (r.bonus >= cfg.tetoBonus) espera += `, no teto de ${fmt(cfg.tetoBonus)}`;
  espera += ')';
  return `Prioridade ${fmt(r.priority)} = ${base} + ${espera}${r.estimated ? ' — idade estimada pela abertura' : ''}`;
}

export function positionLabel(position: number, positionOf: number, stars: number): string {
  return `${position}º de ${positionOf} em ${starsLabel(stars)}`;
}

// O que a API devolve sobre a posição de um ticket (lista, quadro e detalhe).
// Datas em ISO para atravessar o JSON.
export interface GutRankingInfo {
  inRanking: boolean;          // está na fila do desenvolvimento agora
  queueId: string | null;
  stars: number;
  gut: GutScores | null;
  gutScore: number | null;
  provisional: boolean;        // sem GUT
  baseScore: number;
  bonus: number;
  priority: number;
  businessDays: number;
  arrivalAt: string | null;
  estimated: boolean;          // idade estimada pela abertura
  position: number | null;     // dentro da mesma estrela, na mesma fila
  positionOf: number | null;
  positionLabel: string | null;
  explanation: string;
  suggestedStars: number | null; // só quando o GUT existe e discorda da estrela
}

// Ordena a lista da tela pela ordem do ranking: quem está no ranking vem
// primeiro, na ordem da fila; o resto mantém a ordem em que veio.
export function compareRankingInfo(a: GutRankingInfo, b: GutRankingInfo, numA: number, numB: number): number {
  if (a.stars !== b.stars) return b.stars - a.stars;
  if (a.priority !== b.priority) return b.priority - a.priority;
  const aa = a.arrivalAt ? Date.parse(a.arrivalAt) : Number.POSITIVE_INFINITY;
  const bb = b.arrivalAt ? Date.parse(b.arrivalAt) : Number.POSITIVE_INFINITY;
  if (aa !== bb) return aa - bb;
  return numA - numB;
}
