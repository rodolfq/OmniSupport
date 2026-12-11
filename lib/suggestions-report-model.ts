// Modelo do relatório de Sugestões (2026-12-11): transforma o JSON de
// /api/reports/suggestions nos números prontos para a tela e para os PDFs
// (lib/export/suggestions-pdf.js). Porta 1:1 do buildReportModel do site
// externo de sugestões — os nomes de campo seguem o que o gerador de PDF lê.
// Client-safe.

import { suggestionStatusLabel } from './suggestions';

export const VIZ_GROUPS = [
  { id: 'novas', label: 'Novas', hint: 'ainda sem análise' },
  { id: 'analise', label: 'Em análise', hint: 'sendo avaliadas' },
  { id: 'aprovadas', label: 'Aprovadas', hint: 'planejadas ou em desenvolvimento' },
  { id: 'entregues', label: 'Entregues', hint: 'incluídas no sistema ou corrigidas' },
  { id: 'recusadas', label: 'Recusadas', hint: 'não será feito ou cancelado' },
  { id: 'sem_acao', label: 'Sem ação necessária', hint: 'já existia, duplicada ou não era erro' },
] as const;
export type VizGroupId = typeof VIZ_GROUPS[number]['id'];

const DECISIONS: [string, string, VizGroupId][] = [
  ['concluida', 'Entregues', 'entregues'], ['planejada', 'Planejadas', 'aprovadas'], ['em_desenvolvimento', 'Em desenvolvimento', 'aprovadas'],
  ['em_analise', 'Entraram em análise', 'analise'], ['ja_existia', 'Já existia', 'sem_acao'], ['duplicada', 'Duplicadas', 'sem_acao'],
  ['nao_era_erro', 'Não era erro', 'sem_acao'], ['nao_sera_feito', 'Não será feito', 'recusadas'], ['cancelado', 'Canceladas', 'recusadas'],
];
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const TZ = 'America/Sao_Paulo';

export const pctFmt = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 });
export const fmtNum = (n: number | null | undefined) => Number(n || 0).toLocaleString('pt-BR');
export const plural = (n: number, one: string, many: string) => `${fmtNum(n)} ${n === 1 ? one : many}`;
export const fmtDays = (d: number | null | undefined) =>
  d == null ? '—' : `${Number(d).toLocaleString('pt-BR', { maximumFractionDigits: d < 10 ? 1 : 0 })} ${Number(d) === 1 ? 'dia' : 'dias'}`;
export const todaySp = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
export const isoAdd = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const isoToBr = (iso: string) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
export function brToIso(br: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(br.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}
export const fmtDateTime = (iso: string) =>
  iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '') : '';

/** Atalhos de período pedidos para o relatório (o "Tudo" fica de fora de propósito). */
export function periodPresets(): { id: string; label: string; de: string; ate: string }[] {
  const t = todaySp();
  const [y, m] = t.split('-').map(Number);
  const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
  const prevEnd = isoAdd(monthStart, -1);
  const monthsBack = (n: number) => {
    let yy = y; let mm = m - (n - 1);
    while (mm <= 0) { mm += 12; yy -= 1; }
    return `${yy}-${String(mm).padStart(2, '0')}-01`;
  };
  return [
    { id: 'mes', label: 'Este mês', de: monthStart, ate: t },
    { id: 'mes_passado', label: 'Mês passado', de: `${prevEnd.slice(0, 7)}-01`, ate: prevEnd },
    { id: '3m', label: 'Últimos 3 meses', de: monthsBack(3), ate: t },
    { id: '6m', label: 'Últimos 6 meses', de: monthsBack(6), ate: t },
    { id: '12m', label: 'Últimos 12 meses', de: monthsBack(12), ate: t },
    { id: 'ano', label: 'Este ano', de: `${y}-01-01`, ate: t },
  ];
}

/** "Dezembro de 2026" quando o período é um mês; senão "01/11/2026 a 30/11/2026". `long=false` = trecho de nome de arquivo. */
export function periodLabel(p: { from: string; to: string }, long = true): string {
  const [fy, fm, fd] = p.from.split('-').map(Number);
  const [ty, tm] = p.to.split('-').map(Number);
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const toDay = Number(p.to.slice(8));
  if (fd === 1 && fy === ty && fm === tm && (toDay === lastDay || p.to === todaySp())) {
    const name = MESES_LONGOS[fm - 1];
    return long ? `${name[0].toUpperCase()}${name.slice(1)} de ${fy}` : `${name}-${fy}`;
  }
  if (p.from === p.to) return long ? isoToBr(p.from) : isoToBr(p.from).replace(/\//g, '-');
  return long ? `${isoToBr(p.from)} a ${isoToBr(p.to)}` : `${isoToBr(p.from).replace(/\//g, '-')}-a-${isoToBr(p.to).replace(/\//g, '-')}`;
}

const bucketLabel = (k: string, unit: string) => (unit === 'mes' ? `${MESES[Number(k.slice(5, 7)) - 1]}/${k.slice(2, 4)}` : `${k.slice(8, 10)}/${k.slice(5, 7)}`);

export type SuggestionsReportModel = ReturnType<typeof buildReportModel>;

export function buildReportModel(d: any, siteUrl: string) {
  const groupOf = (status: string) => Object.keys(d.groups).find(g => d.groups[g].includes(status)) as VizGroupId | undefined;
  const cohort: Record<'ideia' | 'erro', Record<VizGroupId, number>> = { ideia: {} as any, erro: {} as any };
  for (const g of VIZ_GROUPS) { cohort.ideia[g.id] = 0; cohort.erro[g.id] = 0; }
  for (const r of d.cohort) { const g = groupOf(r.status); if (g && (cohort as any)[r.type]) (cohort as any)[r.type][g] += r.n; }
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const received = { ideia: sum(cohort.ideia), erro: sum(cohort.erro) };
  const deliveredIdeas = d.delivered.filter((x: any) => x.type === 'ideia');
  const deliveredBugs = d.delivered.filter((x: any) => x.type === 'erro');
  const ci = cohort.ideia;
  const decided = ci.aprovadas + ci.entregues + ci.recusadas;
  const approval = decided ? (ci.aprovadas + ci.entregues) / decided : null;

  const modules = new Map<string, { module: string; recebidos: number; entregues: number; abertos: number; votos_abertos: number }>();
  for (const r of d.modules) {
    const key = r.module || 'Sem módulo';
    const m = modules.get(key) || { module: key, recebidos: 0, entregues: 0, abertos: 0, votos_abertos: 0 };
    m.recebidos += r.recebidos; m.entregues += r.entregues; m.abertos += r.abertos; m.votos_abertos += r.votos_abertos;
    modules.set(key, m);
  }
  const moduleRows = [...modules.values()].filter(m => m.recebidos || m.entregues)
    .sort((a, b) => b.recebidos - a.recebidos || b.entregues - a.entregues).slice(0, 8);
  const demand = [...modules.values()].sort((a, b) => b.votos_abertos - a.votos_abertos || b.abertos - a.abertos)[0];

  const aging: Record<'ate7' | 'ate30' | 'ate90' | 'mais90', number> = { ate7: 0, ate30: 0, ate90: 0, mais90: 0 };
  let urgentOld = 0;
  for (const r of d.open_bugs) {
    (aging as any)[r.faixa] += r.n;
    if (r.impact === 'alto' && r.faixa !== 'ate7') urgentOld += r.n;
  }
  const decisions = DECISIONS.map(([id, label, group]) => ({ id, label, group, value: d.transitions[id] || 0 }));

  const summary: string[] = [];
  const rec = received.ideia + received.erro;
  if (rec) summary.push(`Chegaram ${plural(received.ideia, 'ideia', 'ideias')} e ${plural(received.erro, 'relato de erro', 'relatos de erro')}, enviados por ${plural(d.participation.autores, 'pessoa', 'pessoas')}.`);
  else summary.push('Nenhuma ideia ou erro foi enviado neste período.');
  if (d.delivered.length) {
    summary.push(`Entregamos ${plural(deliveredIdeas.length, 'melhoria', 'melhorias')} e ${deliveredBugs.length === 1 ? 'corrigimos 1 erro' : `corrigimos ${fmtNum(deliveredBugs.length)} erros`}${d.lead_time.median != null ? `; do pedido à entrega, a mediana foi de ${fmtDays(d.lead_time.median)}` : ''}.`);
  }
  if (approval != null) summary.push(`Das ideias recebidas que já tiveram decisão, ${pctFmt.format(approval)} foram aprovadas.`);
  if (demand && demand.votos_abertos) summary.push(`O módulo com mais demanda em aberto é ${demand.module}: ${plural(demand.abertos, 'item', 'itens')} e ${plural(demand.votos_abertos, 'voto', 'votos')}.`);
  if (aging.ate90 + aging.mais90 + aging.ate30) summary.push(`Atenção: ${plural(aging.ate30 + aging.ate90 + aging.mais90, 'erro está aberto', 'erros estão abertos')} há mais de 7 dias${urgentOld ? `, ${fmtNum(urgentOld)} com impacto alto` : ''}.`);

  return {
    period: d.period as { from: string; to: string; unit: 'semana' | 'mes'; days: number },
    periodLabel: periodLabel(d.period),
    periodSlug: periodLabel(d.period, false),
    generatedAt: d.generated_at as string,
    groups: VIZ_GROUPS,
    cohort,
    received,
    approval,
    delivered: { ideia: deliveredIdeas, erro: deliveredBugs, votes: deliveredIdeas.reduce((a: number, x: any) => a + x.votes, 0) },
    lead: d.lead_time,
    firstReview: d.first_review,
    participation: d.participation,
    series: d.series.map((x: any) => ({ ...x, label: bucketLabel(x.k, d.period.unit), recebidas: x.recebidas_ideia + x.recebidas_erro })),
    decisions,
    modules: moduleRows,
    topIdeas: d.top_ideas.map((x: any) => ({ ...x, statusLabel: suggestionStatusLabel(x.status, 'ideia') })),
    aging,
    urgentOld,
    summary,
    siteUrl,
  };
}

/** Contagem por chave, da maior para a menor — formato que o PDF de novidades lê (bugs.byModule). */
export function countBy<T>(arr: T[], fn: (x: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const x of arr) { const k = fn(x); m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}
