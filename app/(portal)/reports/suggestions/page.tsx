'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell } from 'recharts';
import { toast } from 'sonner';
import { Lock, Loader2, FileDown, Megaphone, Inbox, Sparkles, CheckCircle2, Clock, Search, Users, Table2, BarChart3, AlertTriangle } from 'lucide-react';
import { useApp } from '@/app/app-context';
import { useTheme } from '@/app/theme-provider';
import { Permission } from '@/lib/types';
import { cn } from '@/lib/utils';
import { ReportBackLink } from '@/components/reports/report-back-link';
import {
  VIZ_GROUPS, buildReportModel, brToIso, countBy, fmtDateTime, fmtDays, fmtNum, isoToBr, pctFmt, periodPresets, plural,
  type SuggestionsReportModel,
} from '@/lib/suggestions-report-model';
import { SuggestionModal, btnPrimary, btnSecondary, inputClass, labelClass } from '@/components/suggestions/suggestion-modal';

// Relatório "Sugestões e Melhorias" (2026-12-11). Dados de
// /api/reports/suggestions (reports:suggestions). PDFs gerados no navegador
// (lib/export/suggestions-pdf.js, porta do site antigo) — exigem
// reports:export e ficam registrados em /api/reports/export-log.

const VIZ_KEYS = ['novas', 'analise', 'aprovadas', 'entregues', 'recusadas', 'sem_acao', 'recebidas', 'grid', 'axis'] as const;
type Palette = Record<typeof VIZ_KEYS[number], string>;

// recharts desenha com atributos SVG, que não leem var(--x) de forma
// confiável: a cor é lida do CSS a cada troca de tema.
function usePalette(): Palette {
  const { theme } = useTheme();
  const [p, setP] = useState<Palette>(() => ({
    novas: '#f2a600', analise: '#ee7fac', aprovadas: '#6a4ce2', entregues: '#00b894', recusadas: '#ec4647',
    sem_acao: '#257de0', recebidas: '#f47230', grid: '#E7EBF0', axis: '#C2CAD4',
  }));
  useEffect(() => {
    const cs = getComputedStyle(document.documentElement);
    const next = {} as Palette;
    for (const k of VIZ_KEYS) next[k] = cs.getPropertyValue(`--viz-${k}`).trim() || (p as any)[k];
    setP(next);
  }, [theme]);
  return p;
}

function DateMaskInput({ value, onChange, label, id }: { value: string; onChange: (v: string) => void; label: string; id: string }) {
  return (
    <div>
      <label className={labelClass} htmlFor={id}>{label}</label>
      <input
        id={id}
        inputMode="numeric"
        placeholder="DD/MM/AAAA"
        maxLength={10}
        className={cn(inputClass, 'w-36', value.length === 10 && !brToIso(value) && 'border-[var(--text-danger)]')}
        value={value}
        onChange={e => {
          const d = e.target.value.replace(/\D/g, '').slice(0, 8);
          onChange(d.length > 4 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d);
        }}
      />
    </div>
  );
}

function ChartCard({ title, sub, table, children, className, legend }: {
  title: string; sub?: string; table: { headers: string[]; rows: (string | number)[][] }; children: React.ReactNode; className?: string;
  legend?: { color: string; label: string }[];
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    <section className={cn('rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5', className)}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-black uppercase tracking-tight text-[var(--text-primary)]">{title}</h3>
          {sub && <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">{sub}</p>}
        </div>
        <button type="button" onClick={() => setShowTable(v => !v)} aria-pressed={showTable}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-default)] px-2 py-1 text-[11px] font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]">
          {showTable ? <><BarChart3 size={12} /> Ver gráfico</> : <><Table2 size={12} /> Ver tabela</>}
        </button>
      </div>
      {showTable ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr>{table.headers.map((h, j) => <th key={h} className={cn('border-b border-[var(--border-default)] px-2 py-1.5 font-bold text-[var(--text-tertiary)]', j > 0 && typeof table.rows[0]?.[j] === 'number' ? 'text-right' : 'text-left')}>{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((r, i) => (
              <tr key={i}>{r.map((c, j) => <td key={j} className={cn('border-b border-[var(--border-default)] px-2 py-1.5 text-[var(--text-secondary)]', j > 0 && typeof c === 'number' && 'text-right tabular-nums')}>{typeof c === 'number' ? fmtNum(c) : c}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          {children}
          {legend && legend.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
              {legend.map(l => <span key={l.label} className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: l.color }} />{l.label}</span>)}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-xs shadow-lg">
      {label && <div className="mb-1 font-bold text-[var(--text-primary)]">{label}</div>}
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-[var(--text-secondary)]">
          <i className="inline-block h-2 w-2 rounded-sm" style={{ background: p.color || p.fill }} />
          {p.name}: <strong className="text-[var(--text-primary)]">{fmtNum(p.value)}</strong>
        </div>
      ))}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="py-10 text-center text-xs text-[var(--text-tertiary)]">{text}</p>;
}

function Kpi({ icon: Icon, label, value, sub }: { icon: any; label: string; value: string; sub: string }) {
  return (
    <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4">
      <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[var(--text-tertiary)]"><Icon size={13} /> {label}</span>
      <strong className="mt-1 block text-2xl font-black tabular-nums text-[var(--text-primary)]">{value}</strong>
      <span className="text-[11px] text-[var(--text-tertiary)]">{sub}</span>
    </div>
  );
}

export default function SuggestionsReportPage() {
  const { hasPermission, currentUser } = useApp();
  const canView = hasPermission(Permission.REPORTS_SUGGESTIONS);
  const canExport = hasPermission(Permission.REPORTS_EXPORT);
  const palette = usePalette();
  const presets = useMemo(() => periodPresets(), []);
  const [preset, setPreset] = useState<string>('mes');
  const [range, setRange] = useState<{ de: string; ate: string }>(() => ({ de: presets[0].de, ate: presets[0].ate }));
  const [customDe, setCustomDe] = useState(isoToBr(presets[0].de));
  const [customAte, setCustomAte] = useState(isoToBr(presets[0].ate));
  const [model, setModel] = useState<SuggestionsReportModel | null>(null);
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [error, setError] = useState('');
  const [pdfBusy, setPdfBusy] = useState<'' | 'relatorio' | 'novidades'>('');
  const [newsOpen, setNewsOpen] = useState(false);
  const seq = useRef(0);

  const load = useCallback(() => {
    const my = ++seq.current;
    setStatus('loading');
    const sp = new URLSearchParams({ de: range.de, ate: range.ate });
    fetch(`/api/reports/suggestions?${sp}`, { cache: 'no-store' })
      .then(async r => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || 'Não foi possível carregar o relatório.');
        return body;
      })
      .then(d => { if (my === seq.current) { setModel(buildReportModel(d, `${window.location.origin}/novidades?aba=sugestoes`)); setStatus('ok'); } })
      .catch(err => { if (my === seq.current) { setError(err.message); setStatus('error'); } });
  }, [range]);

  useEffect(() => { if (canView) load(); }, [canView, load]);

  function choosePreset(id: string) {
    const p = presets.find(x => x.id === id);
    if (!p) return;
    setPreset(id);
    setRange({ de: p.de, ate: p.ate });
    setCustomDe(isoToBr(p.de)); setCustomAte(isoToBr(p.ate));
  }

  function applyCustom() {
    const de = brToIso(customDe);
    const ate = brToIso(customAte);
    if (!de || !ate) { toast.error('Use datas no formato DD/MM/AAAA.'); return; }
    if (de > ate) { toast.error('A data inicial é depois da final.'); return; }
    setPreset('custom');
    setRange({ de, ate });
  }

  async function logExport(kind: 'relatorio' | 'novidades'): Promise<boolean> {
    const res = await fetch('/api/reports/export-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reportId: kind === 'relatorio' ? 'suggestions' : 'suggestions-news',
        reportLabel: kind === 'relatorio' ? 'Sugestões e Melhorias' : 'Novidades para divulgar',
        format: 'pdf',
        filter: model?.periodLabel || '',
      }),
    }).catch(() => null);
    if (res && res.status === 403) { toast.error('Você não tem permissão para exportar relatórios.'); return false; }
    return true;
  }

  async function runPdf(kind: 'relatorio' | 'novidades', extra?: any) {
    if (!model || pdfBusy) return;
    setPdfBusy(kind);
    try {
      if (!(await logExport(kind))) return;
      const lib: any = await import('@/lib/export/suggestions-pdf.js');
      await (kind === 'relatorio' ? lib.relatorio(model) : lib.novidades({ ...model, ...extra }));
      if (kind === 'novidades') setNewsOpen(false);
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível gerar o PDF.');
    } finally {
      setPdfBusy('');
    }
  }

  if (!canView) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <Lock size={32} className="mb-3 text-[var(--text-tertiary)]" />
        <p className="text-sm font-semibold text-[var(--text-secondary)]">Você não tem acesso ao relatório de sugestões.</p>
      </div>
    );
  }

  const chip = (active: boolean) => cn(
    'rounded-full border px-3 py-1.5 text-xs font-bold transition-colors',
    active ? 'border-[var(--border-accent-soft)] bg-[var(--tint-accent-strong)] text-[var(--accent-text)]' : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]'
  );
  const groupColor = (id: string) => (palette as any)[id] || palette.axis;
  const axisProps = { stroke: palette.axis, tick: { fill: 'var(--text-tertiary)', fontSize: 11 }, tickLine: false };

  return (
    <div className="mx-auto w-full max-w-[1680px] space-y-5">
      <div>
        <ReportBackLink />
        <h1 className="text-2xl font-black uppercase tracking-tight text-[var(--text-primary)]">Sugestões e Melhorias</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">O que a equipe enviou, o que foi decidido e o que virou novidade no sistema.</p>
      </div>

      <div className="space-y-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Período">
          {presets.map(p => <button key={p.id} type="button" aria-pressed={preset === p.id} className={chip(preset === p.id)} onClick={() => choosePreset(p.id)}>{p.label}</button>)}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <DateMaskInput id="rep-de" label="De" value={customDe} onChange={setCustomDe} />
          <DateMaskInput id="rep-ate" label="Até" value={customAte} onChange={setCustomAte} />
          <button type="button" className={btnSecondary} onClick={applyCustom}>Aplicar período</button>
          <div className="ml-auto flex flex-wrap gap-2">
            {canExport ? (
              <>
                <button type="button" className={btnSecondary} disabled={!model || !!pdfBusy} onClick={() => runPdf('relatorio')}>
                  {pdfBusy === 'relatorio' ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />} Relatório em PDF
                </button>
                <button type="button" className={btnPrimary} disabled={!model || !!pdfBusy} onClick={() => setNewsOpen(true)}>
                  <Megaphone size={15} /> Novidades para divulgar
                </button>
              </>
            ) : (
              <span className="text-[11px] text-[var(--text-tertiary)]">Exportar PDF exige a permissão “Exportar relatórios”.</span>
            )}
          </div>
        </div>
      </div>

      {status === 'loading' && !model && <div className="flex justify-center py-20"><Loader2 className="animate-spin text-[var(--text-tertiary)]" /></div>}
      {status === 'error' && (
        <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-8 text-center text-sm text-[var(--text-secondary)]">
          {error} <button type="button" className="font-bold text-[var(--accent-text)] hover:underline" onClick={load}>Tentar de novo</button>
        </div>
      )}

      {model && (
        <div className={cn('space-y-5', status === 'loading' && 'opacity-60')}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-black text-[var(--text-primary)]">{model.periodLabel}</h2>
            <span className="text-[11px] text-[var(--text-tertiary)]">Atualizado em {fmtDateTime(model.generatedAt)}</span>
          </div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6 [&>*]:min-w-0">
            <Kpi icon={Inbox} label="Recebidas" value={fmtNum(model.received.ideia + model.received.erro)} sub={`${plural(model.received.ideia, 'ideia', 'ideias')} · ${plural(model.received.erro, 'erro', 'erros')}`} />
            <Kpi icon={Sparkles} label="Entregues" value={fmtNum(model.delivered.ideia.length + model.delivered.erro.length)} sub={`${plural(model.delivered.ideia.length, 'melhoria', 'melhorias')} · ${plural(model.delivered.erro.length, 'correção', 'correções')}`} />
            <Kpi icon={CheckCircle2} label="Aprovação das ideias" value={model.approval == null ? '—' : pctFmt.format(model.approval)} sub="das que já tiveram decisão" />
            <Kpi icon={Clock} label="Do pedido à entrega" value={fmtDays(model.lead.median)} sub={model.lead.count ? `mediana de ${plural(model.lead.count, 'entrega', 'entregas')}` : 'sem entregas no período'} />
            <Kpi icon={Search} label="Até a 1ª análise" value={fmtDays(model.firstReview.median)} sub="mediana" />
            <Kpi icon={Users} label="Participação" value={fmtNum(model.participation.votos)} sub={`votos de ${plural(model.participation.votantes, 'pessoa', 'pessoas')}`} />
          </div>

          <section className="rounded-2xl border border-[var(--border-accent-soft)] bg-[var(--tint-accent)] p-5">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-black uppercase tracking-tight text-[var(--text-primary)]"><Sparkles size={14} /> Resumo do período</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--text-secondary)]">{model.summary.map(s => <li key={s}>{s}</li>)}</ul>
          </section>

          {/* Situação do que chegou (coorte) */}
          <ChartCard
            title="Situação do que chegou no período"
            sub="Cada item recebido, pela situação em que está hoje"
            legend={VIZ_GROUPS.map(g => ({ color: groupColor(g.id), label: g.label }))}
            table={{ headers: ['Situação', 'Ideias', 'Erros'], rows: VIZ_GROUPS.map(g => [g.label, model.cohort.ideia[g.id], model.cohort.erro[g.id]]) }}
          >
            {model.received.ideia + model.received.erro === 0 ? <Empty text="Nada recebido no período." /> : (
              <ResponsiveContainer width="100%" height={130}>
                <BarChart layout="vertical" data={[{ name: 'Ideias', ...model.cohort.ideia }, { name: 'Erros', ...model.cohort.erro }]} margin={{ left: 8, right: 16 }}>
                  <XAxis type="number" allowDecimals={false} {...axisProps} />
                  <YAxis type="category" dataKey="name" width={60} {...axisProps} />
                  <Tooltip content={<ChartTooltip />} cursor={{ fill: 'transparent' }} />
                  {VIZ_GROUPS.map(g => <Bar isAnimationActive={false} maxBarSize={36} key={g.id} dataKey={g.id} name={g.label} stackId="a" fill={groupColor(g.id)} />)}
                </BarChart>
              </ResponsiveContainer>
            )}
          </ChartCard>

          {/* Fluxo por intervalo */}
          <ChartCard
            title={`Recebidas e entregues por ${model.period.unit === 'mes' ? 'mês' : 'semana'}`}
            sub="Ideias e erros somados"
            legend={[{ color: palette.recebidas, label: 'Recebidas' }, { color: palette.entregues, label: 'Entregues' }]}
            table={{ headers: [model.period.unit === 'mes' ? 'Mês' : 'Semana de', 'Recebidas', 'Entregues'], rows: model.series.map((x: any) => [x.label, x.recebidas, x.entregues]) }}
          >
            {model.series.every((x: any) => !x.recebidas && !x.entregues) ? <Empty text="Sem movimento no período." /> : (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={model.series} margin={{ left: -16, right: 8 }}>
                  <CartesianGrid vertical={false} stroke={palette.grid} />
                  <XAxis dataKey="label" {...axisProps} />
                  <YAxis allowDecimals={false} {...axisProps} />
                  <Tooltip content={<ChartTooltip />} cursor={{ fill: palette.grid, opacity: 0.4 }} />
                  <Bar isAnimationActive={false} maxBarSize={36} dataKey="recebidas" name="Recebidas" fill={palette.recebidas} radius={[4, 4, 0, 0]} />
                  <Bar isAnimationActive={false} maxBarSize={36} dataKey="entregues" name="Entregues" fill={palette.entregues} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </ChartCard>

          <div className="grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
            <ChartCard
              title="Decisões tomadas no período"
              sub="Mudanças de situação registradas pela triagem"
              legend={VIZ_GROUPS.filter(g => model.decisions.some(d => d.group === g.id)).map(g => ({ color: groupColor(g.id), label: g.label }))}
              table={{ headers: ['Decisão', 'Itens'], rows: model.decisions.map(d => [d.label, d.value]) }}
            >
              {model.decisions.every(d => !d.value) ? <Empty text="Nenhuma decisão registrada no período." /> : (
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart layout="vertical" data={model.decisions} margin={{ left: 8, right: 16 }}>
                    <XAxis type="number" allowDecimals={false} {...axisProps} />
                    <YAxis type="category" dataKey="label" width={130} {...axisProps} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: 'transparent' }} />
                    <Bar isAnimationActive={false} maxBarSize={36} dataKey="value" name="Itens" radius={[0, 4, 4, 0]}>
                      {model.decisions.map(d => <Cell key={d.id} fill={groupColor(d.group)} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </ChartCard>

            <ChartCard
              title="Por módulo"
              sub="Recebidas e entregues no período (8 com mais movimento)"
              legend={[{ color: palette.recebidas, label: 'Recebidas' }, { color: palette.entregues, label: 'Entregues' }]}
              table={{ headers: ['Módulo', 'Recebidas', 'Entregues', 'Em aberto', 'Votos em aberto'], rows: model.modules.map(m => [m.module, m.recebidos, m.entregues, m.abertos, m.votos_abertos]) }}
            >
              {model.modules.length === 0 ? <Empty text="Sem movimento no período." /> : (
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart layout="vertical" data={model.modules} margin={{ left: 8, right: 16 }}>
                    <XAxis type="number" allowDecimals={false} {...axisProps} />
                    <YAxis type="category" dataKey="module" width={130} {...axisProps} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: 'transparent' }} />
                    <Bar isAnimationActive={false} maxBarSize={36} dataKey="recebidos" name="Recebidas" fill={palette.recebidas} radius={[0, 4, 4, 0]} />
                    <Bar isAnimationActive={false} maxBarSize={36} dataKey="entregues" name="Entregues" fill={palette.entregues} radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </ChartCard>
          </div>

          <div className="grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
            <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-5">
              <h3 className="text-sm font-black uppercase tracking-tight text-[var(--text-primary)]">Ideias em aberto mais votadas</h3>
              <p className="mb-3 mt-0.5 text-[11px] text-[var(--text-tertiary)]">Onde está a maior demanda agora, independente do período</p>
              {model.topIdeas.length === 0 ? <Empty text="Nenhuma ideia em aberto." /> : (
                <ol className="space-y-2">
                  {model.topIdeas.map((x: any, i: number) => (
                    <li key={x.id} className="flex items-start gap-3 text-sm">
                      <span className="w-5 shrink-0 text-right font-black tabular-nums text-[var(--text-tertiary)]">{i + 1}</span>
                      <a href={`/novidades?aba=sugestoes&sugestao=${x.id}`} className="min-w-0 flex-1 hover:underline">
                        <span className="block truncate font-bold text-[var(--text-primary)]">{x.title}</span>
                        <span className="text-[11px] text-[var(--text-tertiary)]">{x.module || 'Sem módulo'} · {x.statusLabel}</span>
                      </a>
                      <span className="shrink-0 text-xs font-bold tabular-nums text-[var(--text-secondary)]">{plural(x.votes, 'voto', 'votos')}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <ChartCard
              title="Erros em aberto por tempo de espera"
              sub={model.urgentOld ? `${plural(model.urgentOld, 'erro', 'erros')} de impacto alto há mais de 7 dias` : 'Situação de hoje'}
              table={{ headers: ['Aberto há', 'Erros'], rows: [['Até 7 dias', model.aging.ate7], ['8 a 30 dias', model.aging.ate30], ['31 a 90 dias', model.aging.ate90], ['Mais de 90 dias', model.aging.mais90]] }}
            >
              {model.aging.ate7 + model.aging.ate30 + model.aging.ate90 + model.aging.mais90 === 0 ? <Empty text="Nenhum erro em aberto." /> : (
                <>
                  {model.urgentOld > 0 && <p className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[var(--text-danger)]"><AlertTriangle size={13} /> Erros de impacto alto esperando há mais de 7 dias.</p>}
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={[
                      { label: 'Até 7 dias', n: model.aging.ate7 }, { label: '8 a 30 dias', n: model.aging.ate30 },
                      { label: '31 a 90 dias', n: model.aging.ate90 }, { label: 'Mais de 90', n: model.aging.mais90 },
                    ]} margin={{ left: -16, right: 8 }}>
                      <CartesianGrid vertical={false} stroke={palette.grid} />
                      <XAxis dataKey="label" {...axisProps} />
                      <YAxis allowDecimals={false} {...axisProps} />
                      <Tooltip content={<ChartTooltip />} cursor={{ fill: palette.grid, opacity: 0.4 }} />
                      <Bar isAnimationActive={false} maxBarSize={36} dataKey="n" name="Erros" radius={[4, 4, 0, 0]}>
                        {[palette.entregues, palette.novas, palette.recebidas, palette.recusadas].map((c, i) => <Cell key={i} fill={c} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </>
              )}
            </ChartCard>
          </div>
        </div>
      )}

      {model && (
        <NewsDialog
          open={newsOpen}
          model={model}
          busy={pdfBusy === 'novidades'}
          onClose={() => setNewsOpen(false)}
          onGenerate={extra => runPdf('novidades', extra)}
          viewerName={currentUser?.name}
        />
      )}
    </div>
  );
}

function NewsDialog({ open, model, busy, onClose, onGenerate }: {
  open: boolean; model: SuggestionsReportModel; busy: boolean; onClose: () => void; onGenerate: (extra: any) => void; viewerName?: string;
}) {
  const ideas: any[] = model.delivered.ideia;
  const bugs: any[] = model.delivered.erro;
  const [intro, setIntro] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [bugTitles, setBugTitles] = useState(false);

  useEffect(() => {
    if (!open) return;
    setChosen(new Set(ideas.map(x => x.id)));
    setBugTitles(false);
    setIntro(ideas.length
      ? `Neste período, ${ideas.length === 1 ? 'uma ideia enviada por vocês virou' : `${fmtNum(ideas.length)} ideias enviadas por vocês viraram`} melhoria no SSX desk. Obrigado a quem sugeriu e votou: é assim que decidimos o que vem a seguir.`
      : 'Neste período, trabalhamos em correções e na base para as próximas melhorias. Continue enviando ideias e votando.');
  }, [open]);

  return (
    <SuggestionModal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      size="lg"
      title={`Novidades · ${model.periodLabel}`}
      subtitle="Um PDF para divulgação interna, com as melhorias entregues e quem as sugeriu. Escolha o que entra e revise o texto de abertura."
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={() => onGenerate({
            intro: intro.trim(),
            items: ideas.filter(x => chosen.has(x.id)),
            bugs: { total: bugs.length, byModule: countBy(bugs, x => x.module || 'Outros'), titles: bugTitles ? bugs.map(x => ({ title: x.title, module: x.module })) : null },
          })}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <FileDown size={15} />} Gerar PDF de novidades
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className={labelClass} htmlFor="news-intro">Texto de abertura</label>
          <textarea id="news-intro" data-autofocus maxLength={600} rows={4} className={inputClass} value={intro} onChange={e => setIntro(e.target.value)} />
          <div className="mt-1 text-right text-[11px] text-[var(--text-tertiary)]">{intro.length}/600</div>
        </div>
        <div>
          <h4 className="mb-2 text-sm font-black text-[var(--text-primary)]">Melhorias entregues ({fmtNum(ideas.length)})</h4>
          {ideas.length === 0 ? <p className="text-xs text-[var(--text-tertiary)]">Nenhuma ideia foi entregue neste período. O PDF mostrará só as correções.</p> : (
            <ul className="space-y-2">
              {ideas.map(x => (
                <li key={x.id} className="rounded-xl border border-[var(--border-default)] p-3">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={chosen.has(x.id)} aria-label={`Incluir ${x.title}`}
                      onChange={e => setChosen(prev => { const n = new Set(prev); if (e.target.checked) n.add(x.id); else n.delete(x.id); return n; })} />
                    <span className="min-w-0">
                      <strong className="block text-sm text-[var(--text-primary)]">{x.title}</strong>
                      <span className="block text-[11px] text-[var(--text-tertiary)]">{[x.module || 'Sem módulo', plural(x.votes, 'voto', 'votos'), x.author_name ? `sugerida por ${x.author_name}` : 'autor anônimo'].join(' · ')}</span>
                      {x.public_reply
                        ? <span className="mt-1 block text-xs text-[var(--text-secondary)]">{x.public_reply}</span>
                        : <span className="mt-1 flex items-center gap-1 text-xs text-[var(--note-text)]"><AlertTriangle size={12} /> Sem resposta pública: o PDF usará a descrição de quem sugeriu. Para um texto melhor, responda o item antes.</span>}
                    </span>
                  </label>
                  <a href={`/novidades?aba=triagem&sugestao=${x.id}`} target="_blank" rel="noopener" className="mt-1 inline-block text-[11px] font-bold text-[var(--accent-text)] hover:underline">Abrir</a>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h4 className="mb-1 text-sm font-black text-[var(--text-primary)]">Erros corrigidos ({fmtNum(bugs.length)})</h4>
          <p className="mb-2 text-xs text-[var(--text-tertiary)]">Por padrão o PDF mostra só o total por módulo: relatos de erro podem ter dados de clientes.</p>
          <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
            <input type="checkbox" checked={bugTitles} onChange={e => setBugTitles(e.target.checked)} /> Listar também os títulos dos erros corrigidos
          </label>
        </div>
      </div>
    </SuggestionModal>
  );
}
