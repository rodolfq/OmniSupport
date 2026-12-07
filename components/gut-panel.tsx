'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Grid3x3, History, Lightbulb, Loader2, Trash2, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  GUT_DIMENSIONS, GUT_LEVELS, GUT_SCALES, GutDimension, GutRankingInfo, GutScores,
  gutBreakdown, gutScore, starsLabel,
} from '@/lib/gut';

// Matriz GUT do ticket interno (2026-12-04). Dois componentes:
//  - GutPicker: as três escolhas de 1 a 5, com o significado de cada número ao
//    lado e a nota GUT ao vivo. Usado na criação e na edição.
//  - GutPanel: o bloco da tela do ticket — posição na fila, pontuação
//    explicada, sugestão de estrela, edição (só para quem tem
//    internal:gut_manage; para os demais o controle NÃO aparece) e histórico.
// Quem decide de verdade é o servidor (action=set-gut); a tela só não oferece
// o que a pessoa não pode fazer.

export type GutDraft = Partial<Record<GutDimension, number>>;

export function gutDraftComplete(d: GutDraft): d is GutScores {
  return GUT_DIMENSIONS.every(k => typeof d[k] === 'number');
}

export function GutPicker({ value, onChange, disabled }: { value: GutDraft; onChange: (v: GutDraft) => void; disabled?: boolean }) {
  const complete = gutDraftComplete(value);
  return (
    <div className="space-y-2.5">
      {GUT_DIMENSIONS.map(dim => {
        const scale = GUT_SCALES[dim];
        const chosen = value[dim];
        return (
          <div key={dim} role="radiogroup" aria-label={`${scale.label}: ${scale.question}`} className="space-y-1">
            <div className="flex items-baseline gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wide text-[var(--text-secondary)]">{scale.label}</span>
              <span className="text-[11px] text-[var(--text-tertiary)]">{scale.question}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex gap-1">
                {GUT_LEVELS.map(level => (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={chosen === level}
                    title={`${level}: ${scale.levels[level]}`}
                    disabled={disabled}
                    onClick={() => onChange({ ...value, [dim]: level })}
                    className={cn(
                      'h-7 w-7 rounded-md border text-xs font-bold tabular-nums transition-colors disabled:opacity-50',
                      chosen === level
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                        : 'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                    )}
                  >
                    {level}
                  </button>
                ))}
              </div>
              <span className={cn('min-w-0 flex-1 text-xs', chosen ? 'text-[var(--text-primary)]' : 'italic text-[var(--text-tertiary)]')}>
                {chosen ? scale.levels[chosen] : 'Escolha de 1 a 5'}
              </span>
            </div>
          </div>
        );
      })}
      <p className="text-xs tabular-nums text-[var(--text-secondary)]" aria-live="polite">
        {complete
          ? <>Nota GUT: <strong className="text-[var(--text-primary)]">{gutScore(value)}</strong> ({value.g} × {value.u} × {value.t})</>
          : 'Nota GUT: escolha as três notas.'}
      </p>
    </div>
  );
}

export interface GutHistoryItem {
  id: string;
  at: string;
  actorName: string | null;
  from: GutScores | null;
  to: GutScores | null;
  reason: string | null;
}

const describeGut = (g: GutScores | null) => (g ? `GUT ${gutScore(g)} (${gutBreakdown(g)})` : 'sem GUT');

export function GutPanel({ ticketUuid, info, history, available, canEdit, onSaved }: {
  ticketUuid: string;
  info: GutRankingInfo | null;
  history: GutHistoryItem[];
  available: boolean;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const current = info?.gut ?? null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<GutDraft>(current ?? {});
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(current ?? {});
  }, [current?.g, current?.u, current?.t, editing]);

  const draftScore = gutDraftComplete(draft) ? gutScore(draft) : null;
  const lowering = useMemo(() => !!current && draftScore !== null && draftScore < gutScore(current), [current, draftScore]);
  // Motivo obrigatório ao baixar de um ticket que já está no desenvolvimento
  // (o servidor confere igual; aqui é só para avisar antes de enviar).
  const reasonRequired = lowering && !!info?.inRanking;

  async function send(gut: GutScores | null) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/internal-tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-gut', id: ticketUuid, gut, reason: reason.trim() || undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Não foi possível salvar o GUT.');
      setEditing(false);
      setReason('');
      onSaved();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar o GUT.');
    } finally {
      setSaving(false);
    }
  }

  if (!available) {
    return (
      <p className="text-xs text-[var(--text-tertiary)]">A matriz GUT ainda não está ativa neste banco (migração pendente).</p>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Grid3x3 size={14} className="text-[var(--text-tertiary)]" aria-hidden />
        {current ? (
          <span className="text-sm font-bold tabular-nums text-[var(--text-primary)]" title={GUT_DIMENSIONS.map(d => `${GUT_SCALES[d].label} ${current[d]}: ${GUT_SCALES[d].levels[current[d]]}`).join('\n')}>
            GUT {gutScore(current)} <span className="font-medium text-[var(--text-tertiary)]">({gutBreakdown(current)})</span>
          </span>
        ) : (
          <span className="rounded-full border border-dashed border-[var(--border-default)] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--text-tertiary)]">sem GUT</span>
        )}
        {canEdit && !editing && (
          <button type="button" onClick={() => { setDraft(current ?? {}); setEditing(true); setError(null); }}
            className="text-xs font-bold text-[var(--accent-text)] hover:underline">
            {current ? 'Alterar' : 'Definir GUT'}
          </button>
        )}
      </div>

      {info?.inRanking && info.positionLabel && (
        <div className="rounded-lg bg-[var(--surface-pill)] px-3 py-2 text-xs text-[var(--text-secondary)]">
          <p className="font-bold text-[var(--text-primary)]">{info.positionLabel} nesta fila</p>
          <p className="mt-0.5 tabular-nums">{info.explanation}</p>
        </div>
      )}
      {info && !info.inRanking && (
        <p className="text-[11px] text-[var(--text-tertiary)]">Fora da fila do desenvolvimento agora: não entra no ranking.</p>
      )}

      {info?.suggestedStars !== null && info?.suggestedStars !== undefined && current && (
        <p className="flex items-start gap-1.5 text-[11px] text-[var(--note-text)]">
          <Lightbulb size={12} className="mt-0.5 flex-shrink-0" aria-hidden />
          GUT {gutScore(current)}: pela nota, seria {starsLabel(info.suggestedStars)}. A estrela só muda se alguém do suporte trocar.
        </p>
      )}

      {editing && canEdit && (
        <div className="space-y-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3">
          <GutPicker value={draft} onChange={setDraft} disabled={saving} />
          {current && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                Motivo {reasonRequired ? '(obrigatório ao baixar a nota de um ticket que já está no desenvolvimento)' : info?.inRanking ? '(opcional ao subir; obrigatório para baixar ou remover)' : '(opcional)'}
              </span>
              <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} maxLength={1000}
                className="rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-1.5 text-xs text-[var(--text-primary)]" />
            </label>
          )}
          {error && <p className="text-xs font-semibold text-[var(--text-danger)]" role="alert">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {current ? (
              <button type="button" disabled={saving || (!!info?.inRanking && !reason.trim())}
                title={info?.inRanking && !reason.trim() ? 'Informe o motivo para remover o GUT de um ticket que está no desenvolvimento' : undefined}
                onClick={() => send(null)}
                className="inline-flex items-center gap-1 text-xs font-bold text-[var(--text-danger)] hover:underline disabled:opacity-50">
                <Trash2 size={12} aria-hidden /> Remover GUT
              </button>
            ) : <span />}
            <div className="flex gap-2">
              <button type="button" disabled={saving} onClick={() => { setEditing(false); setError(null); setReason(''); }}
                className="rounded-lg px-3 py-1.5 text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]">
                Cancelar
              </button>
              <button type="button" disabled={saving || !gutDraftComplete(draft) || (reasonRequired && !reason.trim())}
                onClick={() => gutDraftComplete(draft) && send(draft)}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
                {saving ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Check size={12} aria-hidden />} Salvar GUT
              </button>
            </div>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowHistory(v => !v)} aria-expanded={showHistory}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]">
            <History size={12} aria-hidden /> Histórico do GUT ({history.length})
          </button>
          {showHistory && (
            <ol className="mt-1.5 space-y-1.5 border-l border-[var(--border-default)] pl-3">
              {history.map(h => (
                <li key={h.id} className="text-[11px] text-[var(--text-secondary)]">
                  <p className="text-[var(--text-tertiary)]">
                    {new Date(h.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {' · '}<span className="font-semibold">{h.actorName || 'Usuário removido'}</span>
                  </p>
                  <p className="tabular-nums text-[var(--text-primary)]">{describeGut(h.from)} → {describeGut(h.to)}</p>
                  {h.reason && <p className="italic">Motivo: {h.reason}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

// Selo das listas (cards, linhas e Kanban de Todos os Chamados, Dashboard e
// Meus Chamados). Mostra o que o desenvolvimento precisa para decidir quem
// passa na frente entre tickets da MESMA estrela (2026-12-07, pedido do
// usuário — antes era "2º · P66" em letra de 9px, que ninguém entendia):
//   [2º] posição na fila, dentro da estrela — só na fila do desenvolvimento;
//   [GUT 45 +12] nota GUT e o bônus de espera (a ordem usa os dois somados);
//   [sem GUT] na fila sem nota (usa a provisória).
// Explicação completa no título. Ticket fora do desenvolvimento e sem GUT não
// recebe `gut_ranking` do servidor, então não mostra nada.
export function GutRankBadge({ info, compact = false, className }: { info?: GutRankingInfo | null; compact?: boolean; className?: string }) {
  if (!info) return null;
  const showPosition = info.inRanking && info.position !== null;
  const showScore = info.gutScore !== null;
  const showNoGut = info.provisional && info.inRanking;
  if (!showPosition && !showScore && !showNoGut) return null;

  const lines: string[] = [];
  if (showPosition && info.positionLabel) lines.push(`${info.positionLabel} nesta fila`);
  if (info.gut) lines.push(`GUT ${info.gutScore} = G${info.gut.g} × U${info.gut.u} × T${info.gut.t}`);
  else if (showNoGut) lines.push(`Sem GUT: entra na fila com a nota provisória ${info.baseScore}`);
  if (info.inRanking) lines.push(info.explanation);
  else if (showScore) lines.push('Fora da fila do desenvolvimento agora — sem posição.');
  const title = lines.join('\n');

  const size = compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]';
  const bonus = Math.round(info.bonus);
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1', className)} title={title}>
      {showPosition && (
        <span className={cn('inline-flex items-center rounded-full bg-[var(--accent)] font-bold tabular-nums text-white', size)}>
          {info.position}º
        </span>
      )}
      {showScore && (
        <span className={cn('inline-flex items-center gap-0.5 rounded-full border border-[var(--border-brand-soft)] bg-[var(--tint-brand)] font-bold tabular-nums text-[var(--text-primary)]', size)}>
          <span className="font-semibold text-[var(--text-tertiary)]">GUT</span> {info.gutScore}
          {info.inRanking && bonus > 0 && <span className="font-semibold text-[var(--text-tertiary)]">+{bonus}</span>}
        </span>
      )}
      {showNoGut && (
        <span className={cn('inline-flex items-center rounded-full border border-dashed border-[var(--border-default)] font-bold uppercase tracking-wide text-[var(--text-tertiary)]', compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]')}>
          sem GUT
        </span>
      )}
    </span>
  );
}
