'use client';

import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ThumbsUp, Loader2, Lightbulb, Bug, Link2, Star, EyeOff, MessageSquareText, Lock, History } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  SUGGESTION_IMPACTS,
  SUGGESTION_MODULES,
  SUGGESTION_OPEN_STATUSES,
  SUGGESTION_PRIORITIES,
  SUGGESTION_STATUSES,
  SUGGESTION_LIMITS,
  suggestionStatusLabel,
  suggestionStatusOptions,
} from '@/lib/suggestions';
import { ChatAttachmentList } from '@/components/chat-attachment-list';
import { SuggestionModal, btnPrimary, btnSecondary, inputClass, labelClass } from './suggestion-modal';
import { SuggestionsApi, formatDateTimeBr, type SuggestionHistoryEntry, type SuggestionItem } from './suggestions-client';

export function SuggestionStatusBadge({ status, type }: { status: string; type: string }) {
  const group = SUGGESTION_STATUSES.find(s => s.id === status)?.group;
  const cls = group === 'aberta'
    ? 'bg-[var(--surface-info)] text-[var(--text-info)]'
    : group === 'andamento'
      ? 'bg-[var(--surface-warning)] text-[var(--text-warning-strong)]'
      : group === 'incluida'
        ? 'bg-[var(--surface-success)] text-[var(--text-success)]'
        : 'bg-[var(--surface-pill)] text-[var(--text-secondary)]';
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold', cls)}>{suggestionStatusLabel(status, type)}</span>;
}

export function SuggestionTypeIcon({ type, size = 16 }: { type: string; size?: number }) {
  return type === 'erro'
    ? <Bug size={size} className="shrink-0 text-[var(--text-danger)]" aria-label="Erro" />
    : <Lightbulb size={size} className="shrink-0 text-[var(--text-warning)]" aria-label="Ideia" />;
}

export function VoteButton({ item, onChange, compact = false }: { item: SuggestionItem; onChange: (votes: number, voted: boolean) => void; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  if (item.type !== 'ideia') return null;
  const open = SUGGESTION_OPEN_STATUSES.includes(item.status);
  async function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || !open) return;
    setBusy(true);
    try {
      const r = await SuggestionsApi.vote(item.id, !item.voted);
      onChange(r.votes, r.voted);
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível registrar o voto.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      onClick={toggle}
      disabled={!open || busy}
      aria-pressed={item.voted}
      title={!open ? 'Esta ideia foi encerrada e não recebe mais votos' : item.voted ? 'Tirar meu voto' : 'Votar nesta ideia'}
      className={cn(
        'inline-flex shrink-0 flex-col items-center justify-center rounded-xl border font-black transition-colors disabled:cursor-not-allowed',
        compact ? 'h-14 w-14 text-sm' : 'h-16 w-16 text-base',
        item.voted
          ? 'border-[var(--border-accent-soft)] bg-[var(--tint-accent-strong)] text-[var(--accent-text)]'
          : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]',
        !open && 'opacity-60'
      )}
    >
      {busy ? <Loader2 size={16} className="animate-spin" /> : <ThumbsUp size={16} />}
      <span>{item.votes}</span>
      <span className="sr-only">{item.votes === 1 ? 'voto' : 'votos'}</span>
    </button>
  );
}

export function SuggestionDetailModal({ id, onClose, onChanged }: {
  id: string | null;
  onClose: () => void;
  onChanged?: (item: SuggestionItem) => void;
}) {
  const [item, setItem] = useState<SuggestionItem | null>(null);
  const [history, setHistory] = useState<SuggestionHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true); setNotFound(false); setItem(null); setHistory([]);
    SuggestionsApi.detail(id)
      .then(r => {
        if (cancelled) return;
        setItem(r.item); setHistory(r.history);
        const manager = r.item.priority !== undefined;
        setCanManage(manager);
        if (manager) resetDraft(r.item);
      })
      .catch(() => { if (!cancelled) setNotFound(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  function resetDraft(it: SuggestionItem) {
    setDraft({
      type: it.type,
      status: it.status,
      priority: it.priority || '',
      module: it.module || '',
      impact: it.impact || '',
      favorite: !!it.favorite,
      hidden: !!it.hidden,
      publicReply: it.publicReply || '',
      internalNote: it.internalNote || '',
      duplicateOfNumber: it.duplicateOfNumber ? String(it.duplicateOfNumber) : '',
    });
  }

  function applyChange(next: SuggestionItem) {
    setItem(next);
    onChanged?.(next);
  }

  async function saveTriage() {
    if (!item || saving) return;
    const changes: Record<string, any> = {};
    const orig: Record<string, any> = {
      type: item.type, status: item.status, priority: item.priority || '', module: item.module || '',
      impact: item.impact || '', favorite: !!item.favorite, hidden: !!item.hidden,
      publicReply: item.publicReply || '', internalNote: item.internalNote || '',
      duplicateOfNumber: item.duplicateOfNumber ? String(item.duplicateOfNumber) : '',
    };
    for (const k of Object.keys(draft)) if (draft[k] !== orig[k]) changes[k] = draft[k];
    if (draft.status === 'duplicada' && !String(draft.duplicateOfNumber || '').trim()) {
      toast.error('Informe o número da sugestão original (duplicada de #N).');
      return;
    }
    if (draft.status === 'duplicada' && changes.status) changes.duplicateOfNumber = draft.duplicateOfNumber;
    if (Object.keys(changes).length === 0) { toast.info('Nada mudou.'); return; }
    setSaving(true);
    try {
      const r = await SuggestionsApi.update(item.id, changes);
      applyChange(r.item);
      resetDraft(r.item);
      if (changes.status) {
        const h = await SuggestionsApi.detail(item.id).catch(() => null);
        if (h) setHistory(h.history);
      }
      toast.success('Triagem salva.');
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  }

  const statusOptions = suggestionStatusOptions(draft.type || item?.type || 'ideia');

  return (
    <SuggestionModal
      open={!!id}
      onClose={onClose}
      size="lg"
      zIndex={320}
      title={item ? <span className="flex items-center gap-2"><SuggestionTypeIcon type={item.type} size={18} /> #{item.number} · {item.title}</span> : 'Sugestão'}
      subtitle={item ? (
        <span className="flex flex-wrap items-center gap-2">
          <SuggestionStatusBadge status={item.status} type={item.type} />
          <span>{item.type === 'erro' ? 'Erro' : 'Ideia'}{item.module ? ` · ${item.module}` : ''}</span>
          <span>· enviado em {formatDateTimeBr(item.createdAt)}</span>
          <span>· {item.authorName ? `por ${item.authorName}` : 'autor não identificado'}{item.anonymous && canManage ? ' (anônimo para os colegas)' : ''}</span>
        </span>
      ) : undefined}
      footer={canManage && item ? (
        <>
          <button type="button" className={btnSecondary} onClick={() => resetDraft(item)} disabled={saving}>Desfazer alterações</button>
          <button type="button" className={btnPrimary} onClick={saveTriage} disabled={saving}>
            {saving && <Loader2 size={16} className="animate-spin" />} Salvar triagem
          </button>
        </>
      ) : undefined}
    >
      {loading && <div className="flex justify-center py-12"><Loader2 className="animate-spin text-[var(--text-tertiary)]" /></div>}
      {notFound && <p className="py-12 text-center text-sm text-[var(--text-tertiary)]">Sugestão não encontrada ou sem acesso.</p>}
      {item && (
        <div className="space-y-5">
          <div className="flex items-start gap-4">
            <VoteButton item={item} onChange={(votes, voted) => applyChange({ ...item, votes, voted })} />
            <div className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm text-[var(--text-primary)]">{item.description}</div>
          </div>

          {item.type === 'erro' && item.impact && (
            <p className="text-xs text-[var(--text-secondary)]">
              <strong>Impacto:</strong> {SUGGESTION_IMPACTS.find(i => i.id === item.impact)?.label} — {SUGGESTION_IMPACTS.find(i => i.id === item.impact)?.hint}
            </p>
          )}
          {item.duplicateOfNumber && (
            <p className="text-xs text-[var(--text-secondary)]">Duplicada de <strong>#{item.duplicateOfNumber}</strong>.</p>
          )}

          {item.links.length > 0 && (
            <div>
              <span className={labelClass}>Links</span>
              <ul className="space-y-1">
                {item.links.map(l => (
                  <li key={l} className="flex items-center gap-2 text-sm">
                    <Link2 size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                    <a href={l} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-[var(--accent-text)] hover:underline">{l}</a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {item.attachments.length > 0 && (
            <div>
              <span className={labelClass}>Anexos</span>
              <ChatAttachmentList attachments={item.attachments} />
            </div>
          )}

          {item.publicReply && (
            <div className="rounded-xl border border-[var(--border-accent-soft)] bg-[var(--tint-accent)] p-3">
              <div className="mb-1 flex items-center gap-2 text-xs font-bold text-[var(--accent-text)]">
                <MessageSquareText size={14} /> Resposta da equipe {item.repliedAt ? `· ${formatDateTimeBr(item.repliedAt)}` : ''}
              </div>
              <p className="whitespace-pre-wrap break-words text-sm text-[var(--text-primary)]">{item.publicReply}</p>
            </div>
          )}

          {history.length > 0 && (
            <div>
              <span className={cn(labelClass, 'flex items-center gap-1')}><History size={12} /> Histórico de status</span>
              <ol className="space-y-1 border-l border-[var(--border-default)] pl-3">
                {history.map((h, i) => (
                  <li key={i} className="text-xs text-[var(--text-secondary)]">
                    <span className="text-[var(--text-tertiary)]">{formatDateTimeBr(h.changedAt)}</span>{' · '}
                    {h.fromStatus ? <>{suggestionStatusLabel(h.fromStatus, item.type)} → <strong>{suggestionStatusLabel(h.toStatus, item.type)}</strong></> : <>Enviada como <strong>{suggestionStatusLabel(h.toStatus, item.type)}</strong></>}
                    {h.changedBy ? ` · ${h.changedBy}` : ''}
                  </li>
                ))}
              </ol>
            </div>
          )}

          {canManage && (
            <div className="space-y-4 rounded-2xl border border-[var(--note-border)] bg-[var(--note-surface)] p-4">
              <div className="flex items-center gap-2 text-sm font-black text-[var(--note-text)]"><Lock size={14} /> Triagem</div>
              {item.authorEmail && <p className="text-xs text-[var(--text-secondary)]">Autor: {item.authorName} · {item.authorEmail}</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass} htmlFor="tri-type">Tipo</label>
                  <select id="tri-type" className={inputClass} value={draft.type} onChange={e => setDraft(d => ({ ...d, type: e.target.value, status: e.target.value !== 'erro' && d.status === 'nao_era_erro' ? 'nova' : d.status }))}>
                    <option value="ideia">Ideia</option>
                    <option value="erro">Erro</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="tri-status">Status</label>
                  <select id="tri-status" className={inputClass} value={draft.status} onChange={e => setDraft(d => ({ ...d, status: e.target.value }))}>
                    {statusOptions.map(s => <option key={s.id} value={s.id}>{draft.type === 'erro' && s.labelErro ? s.labelErro : s.label}</option>)}
                  </select>
                </div>
                {draft.status === 'duplicada' && (
                  <div>
                    <label className={labelClass} htmlFor="tri-dup">Duplicada de #</label>
                    <input id="tri-dup" inputMode="numeric" className={inputClass} value={draft.duplicateOfNumber} placeholder="Número da original" onChange={e => setDraft(d => ({ ...d, duplicateOfNumber: e.target.value.replace(/[^\d]/g, '') }))} />
                  </div>
                )}
                <div>
                  <label className={labelClass} htmlFor="tri-prio">Prioridade</label>
                  <select id="tri-prio" className={inputClass} value={draft.priority} onChange={e => setDraft(d => ({ ...d, priority: e.target.value }))}>
                    <option value="">Sem prioridade</option>
                    {SUGGESTION_PRIORITIES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="tri-mod">Módulo</label>
                  <select id="tri-mod" className={inputClass} value={draft.module} onChange={e => setDraft(d => ({ ...d, module: e.target.value }))}>
                    <option value="">Não informado</option>
                    {item.module && !(SUGGESTION_MODULES as readonly string[]).includes(item.module) && <option value={item.module}>{item.module}</option>}
                    {SUGGESTION_MODULES.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
                {draft.type === 'erro' && (
                  <div>
                    <label className={labelClass} htmlFor="tri-imp">Impacto</label>
                    <select id="tri-imp" className={inputClass} value={draft.impact} onChange={e => setDraft(d => ({ ...d, impact: e.target.value }))}>
                      <option value="">Não informado</option>
                      {SUGGESTION_IMPACTS.map(i => <option key={i.id} value={i.id}>{i.label}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-4 text-sm text-[var(--text-secondary)]">
                <label className="flex items-center gap-2"><input type="checkbox" checked={draft.favorite} onChange={e => setDraft(d => ({ ...d, favorite: e.target.checked }))} /> <Star size={14} /> Favorita</label>
                <label className="flex items-center gap-2"><input type="checkbox" checked={draft.hidden} onChange={e => setDraft(d => ({ ...d, hidden: e.target.checked }))} /> <EyeOff size={14} /> Ocultar da lista pública</label>
              </div>
              <div>
                <label className={labelClass} htmlFor="tri-reply">Resposta pública (o autor é avisado)</label>
                <textarea id="tri-reply" className={cn(inputClass, 'min-h-[90px]')} maxLength={SUGGESTION_LIMITS.publicReply} value={draft.publicReply} onChange={e => setDraft(d => ({ ...d, publicReply: e.target.value }))} placeholder="Visível para quem pode ver esta sugestão." />
              </div>
              <div>
                <label className={labelClass} htmlFor="tri-note">Nota interna (só a triagem vê)</label>
                <textarea id="tri-note" className={cn(inputClass, 'min-h-[70px]')} maxLength={SUGGESTION_LIMITS.internalNote} value={draft.internalNote} onChange={e => setDraft(d => ({ ...d, internalNote: e.target.value }))} />
              </div>
            </div>
          )}
        </div>
      )}
    </SuggestionModal>
  );
}
