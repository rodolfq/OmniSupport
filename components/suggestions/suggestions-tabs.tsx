'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Search, Loader2, Paperclip, MessageSquareText, Star, EyeOff, SlidersHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SUGGESTION_IMPACTS, SUGGESTION_MODULES, SUGGESTION_PRIORITIES, SUGGESTION_STATUSES } from '@/lib/suggestions';
import { SuggestionsApi, formatDateBr, type SuggestionItem } from './suggestions-client';
import { SuggestionFormModal } from './suggestion-form-modal';
import { SuggestionDetailModal, SuggestionStatusBadge, SuggestionTypeIcon, VoteButton } from './suggestion-detail-modal';
import { btnPrimary, inputClass } from './suggestion-modal';
import { TriageExportButton } from './triage-export-button';

// Abas de Sugestões dentro de /novidades (2026-12-11).

const chip = (active: boolean) => cn(
  'rounded-full border px-3 py-1.5 text-xs font-bold transition-colors',
  active
    ? 'border-[var(--border-accent-soft)] bg-[var(--tint-accent-strong)] text-[var(--accent-text)]'
    : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]'
);

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function useSuggestionList(action: 'list' | 'mine' | 'triage', params: Record<string, string>) {
  const [items, setItems] = useState<SuggestionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const key = JSON.stringify(params);
  const reload = useCallback(() => {
    const my = ++seq.current;
    setLoading(true);
    SuggestionsApi.list(action, params)
      .then(r => { if (my === seq.current) { setItems(r.items); setError(''); } })
      .catch(err => { if (my === seq.current) setError(err?.message || 'Não foi possível carregar.'); })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [action, key]);
  useEffect(() => { reload(); }, [reload]);
  const patch = (next: SuggestionItem) => setItems(prev => prev.map(i => i.id === next.id ? { ...i, ...next } : i));
  return { items, loading, error, reload, patch };
}

function SuggestionCard({ item, onOpen, onVote, showTriage }: {
  item: SuggestionItem;
  onOpen: () => void;
  onVote: (votes: number, voted: boolean) => void;
  showTriage?: boolean;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      className="flex h-full min-w-0 cursor-pointer gap-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 text-left transition-colors hover:border-[var(--border-accent-soft)]"
    >
      {item.type === 'ideia' ? <VoteButton item={item} onChange={onVote} compact /> : (
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-danger)]"><SuggestionTypeIcon type="erro" size={20} /></div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-[var(--text-tertiary)]">#{item.number}</span>
          <SuggestionStatusBadge status={item.status} type={item.type} />
          {item.module && <span className="text-[11px] text-[var(--text-tertiary)]">{item.module}</span>}
          {showTriage && item.priority && <span className="rounded-full bg-[var(--surface-pill)] px-2 py-0.5 text-[11px] font-bold text-[var(--text-secondary)]">{SUGGESTION_PRIORITIES.find(p => p.id === item.priority)?.label}</span>}
          {showTriage && item.favorite && <Star size={13} className="text-[var(--text-warning)]" aria-label="Favorita" />}
          {showTriage && item.hidden && <EyeOff size={13} className="text-[var(--text-tertiary)]" aria-label="Oculta" />}
        </div>
        <h3 className="mt-1 line-clamp-2 text-sm font-bold text-[var(--text-primary)]">{item.title}</h3>
        <p className="mt-0.5 line-clamp-2 text-xs text-[var(--text-secondary)]">{item.description}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-tertiary)]">
          <span>{formatDateBr(item.createdAt)}</span>
          <span>{item.authorName || 'Anônimo'}</span>
          {item.attachments.length > 0 && <span className="inline-flex items-center gap-1"><Paperclip size={11} /> {item.attachments.length}</span>}
          {item.publicReply && <span className="inline-flex items-center gap-1 text-[var(--accent-text)]"><MessageSquareText size={11} /> Respondida</span>}
        </div>
      </div>
    </div>
  );
}

function ListState({ loading, error, empty, emptyText, onRetry }: { loading: boolean; error: string; empty: boolean; emptyText: string; onRetry: () => void }) {
  if (loading && empty) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-[var(--text-tertiary)]" /></div>;
  if (error) return (
    <div className="py-12 text-center text-sm text-[var(--text-secondary)]">
      {error} <button type="button" onClick={onRetry} className="font-bold text-[var(--accent-text)] hover:underline">Tentar de novo</button>
    </div>
  );
  if (empty) return <p className="py-16 text-center text-sm text-[var(--text-tertiary)]">{emptyText}</p>;
  return null;
}

/** Aba "Sugestões": ideias da equipe + "Minhas" (ideias e erros que eu enviei). */
export function SuggestionsTab({ openId, onOpenId }: { openId: string | null; onOpenId: (id: string | null) => void }) {
  const [view, setView] = useState<'ideias' | 'minhas'>('ideias');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('abertas');
  const [modulo, setModulo] = useState('');
  const [ordem, setOrdem] = useState('votos');
  const [formOpen, setFormOpen] = useState(false);
  const dq = useDebounced(q);
  const ideas = useSuggestionList('list', { q: dq, status, modulo, ordem });
  const mine = useSuggestionList('mine', { ordem: 'recentes' });
  const current = view === 'ideias' ? ideas : mine;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2" role="tablist" aria-label="Lista de sugestões">
          <button type="button" role="tab" aria-selected={view === 'ideias'} className={chip(view === 'ideias')} onClick={() => setView('ideias')}>Ideias da equipe</button>
          <button type="button" role="tab" aria-selected={view === 'minhas'} className={chip(view === 'minhas')} onClick={() => setView('minhas')}>Minhas</button>
        </div>
        <button type="button" className={btnPrimary} onClick={() => setFormOpen(true)}><Plus size={16} /> Enviar sugestão</button>
      </div>

      {view === 'ideias' && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(16rem,1fr)_repeat(3,minmax(11rem,14rem))]">
          <label className="relative sm:col-span-2 lg:col-span-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <input className={cn(inputClass, 'pl-8')} value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar por título, descrição ou #número" aria-label="Buscar ideias" />
          </label>
          <select className={inputClass} value={status} onChange={e => setStatus(e.target.value)} aria-label="Situação">
            <option value="abertas">Abertas para voto</option>
            <option value="andamento">Em andamento</option>
            <option value="incluidas">Incluídas no sistema</option>
            <option value="encerradas">Encerradas</option>
            <option value="">Todas</option>
          </select>
          <select className={inputClass} value={modulo} onChange={e => setModulo(e.target.value)} aria-label="Módulo">
            <option value="">Todos os módulos</option>
            {SUGGESTION_MODULES.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className={inputClass} value={ordem} onChange={e => setOrdem(e.target.value)} aria-label="Ordenar">
            <option value="votos">Mais votadas</option>
            <option value="recentes">Mais recentes</option>
          </select>
        </div>
      )}
      {view === 'minhas' && (
        <p className="text-xs text-[var(--text-tertiary)]">Tudo o que você enviou, inclusive relatos de erro (que só você e a triagem veem).</p>
      )}

      <ListState
        loading={current.loading}
        error={current.error}
        empty={current.items.length === 0}
        emptyText={view === 'ideias' ? 'Nenhuma ideia com esses filtros. Que tal enviar a primeira?' : 'Você ainda não enviou nenhuma sugestão.'}
        onRetry={current.reload}
      />
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,26rem),1fr))]">
        {current.items.map(item => (
          <SuggestionCard
            key={item.id}
            item={item}
            onOpen={() => onOpenId(item.id)}
            onVote={(votes, voted) => { ideas.patch({ ...item, votes, voted }); mine.patch({ ...item, votes, voted }); }}
          />
        ))}
      </div>

      <SuggestionFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onCreated={() => { ideas.reload(); mine.reload(); }}
      />
      <SuggestionDetailModal
        id={openId}
        onClose={() => onOpenId(null)}
        onChanged={next => { ideas.patch(next); mine.patch(next); }}
      />
    </div>
  );
}

// Texto dos filtros ativos, no cabeçalho do PDF e no resumo da planilha.
const TRIAGE_STATUS_GROUP_LABELS: Record<string, string> = {
  abertas: 'Abertas (novas e em andamento)', andamento: 'Em andamento', encerradas: 'Encerradas',
};
const TRIAGE_ORDER_LABELS: Record<string, string> = {
  recentes: 'mais recentes', antigas: 'mais antigas', votos: 'mais votadas', prioridade: 'prioridade', atualizadas: 'atualizadas recentemente',
};
function triageFilterSummary(f: { q: string; tipo: string; status: string; prioridade: string; modulo: string; impacto: string; ocultas: string; favoritos: boolean; ordem: string }): string {
  const parts: string[] = [];
  if (f.q.trim()) parts.push(`Busca: "${f.q.trim()}"`);
  if (f.tipo) parts.push(f.tipo === 'erro' ? 'Só erros' : 'Só ideias');
  if (f.status) {
    const st = SUGGESTION_STATUSES.find(x => x.id === f.status);
    parts.push(`Situação: ${TRIAGE_STATUS_GROUP_LABELS[f.status] || (st ? (st.labelErro ? `${st.label} / ${st.labelErro}` : st.label) : f.status)}`);
  }
  if (f.prioridade) parts.push(`Prioridade: ${f.prioridade === 'sem' ? 'sem prioridade' : SUGGESTION_PRIORITIES.find(p => p.id === f.prioridade)?.label || f.prioridade}`);
  if (f.modulo) parts.push(`Módulo: ${f.modulo}`);
  if (f.impacto) parts.push(`Impacto: ${SUGGESTION_IMPACTS.find(i => i.id === f.impacto)?.label || f.impacto}`);
  if (f.ocultas) parts.push(f.ocultas === '1' ? 'Só ocultas' : 'Só visíveis');
  if (f.favoritos) parts.push('Só favoritas');
  parts.push(`Ordem: ${TRIAGE_ORDER_LABELS[f.ordem] || f.ordem}`);
  return parts.join(' · ');
}

/** Aba "Triagem" (suggestions:manage): tudo, inclusive erros e ocultas. */
export function TriageTab({ openId, onOpenId }: { openId: string | null; onOpenId: (id: string | null) => void }) {
  const [q, setQ] = useState('');
  const [tipo, setTipo] = useState('');
  const [status, setStatus] = useState('nova');
  const [prioridade, setPrioridade] = useState('');
  const [modulo, setModulo] = useState('');
  const [impacto, setImpacto] = useState('');
  const [ocultas, setOcultas] = useState('');
  const [favoritos, setFavoritos] = useState(false);
  const [ordem, setOrdem] = useState('recentes');
  // Celular: os 8 filtros empilhados empurravam a lista para fora da tela —
  // abaixo de `sm` ficam recolhidos atrás do botão "Filtros" (a busca fica).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = [tipo, status, prioridade, modulo, impacto, ocultas].filter(Boolean).length + (favoritos ? 1 : 0);
  const dq = useDebounced(q);
  const list = useSuggestionList('triage', { q: dq, tipo, status, prioridade, modulo, impacto, ocultas, favoritos: favoritos ? '1' : '', ordem });

  return (
    <div className="space-y-4">
      <div className={cn(
        'grid items-center gap-2 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6',
        !filtersOpen && 'max-sm:[&>label:not(:first-child)]:hidden max-sm:[&>select]:hidden'
      )}>
        <label className="relative sm:col-span-2">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
          <input className={cn(inputClass, 'pl-8')} value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar por título, descrição ou #número" aria-label="Buscar" />
        </label>
        <select className={inputClass} value={tipo} onChange={e => setTipo(e.target.value)} aria-label="Tipo">
          <option value="">Ideias e erros</option>
          <option value="ideia">Só ideias</option>
          <option value="erro">Só erros</option>
        </select>
        <select className={inputClass} value={status} onChange={e => setStatus(e.target.value)} aria-label="Status">
          <option value="">Todos os status</option>
          <option value="abertas">Abertas (novas e em andamento)</option>
          <option value="andamento">Em andamento</option>
          <option value="encerradas">Encerradas</option>
          {SUGGESTION_STATUSES.map(s => <option key={s.id} value={s.id}>{s.labelErro ? `${s.label} / ${s.labelErro}` : s.label}</option>)}
        </select>
        <select className={inputClass} value={prioridade} onChange={e => setPrioridade(e.target.value)} aria-label="Prioridade">
          <option value="">Qualquer prioridade</option>
          <option value="sem">Sem prioridade</option>
          {SUGGESTION_PRIORITIES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <select className={inputClass} value={modulo} onChange={e => setModulo(e.target.value)} aria-label="Módulo">
          <option value="">Todos os módulos</option>
          {SUGGESTION_MODULES.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
        <select className={inputClass} value={impacto} onChange={e => setImpacto(e.target.value)} aria-label="Impacto">
          <option value="">Qualquer impacto</option>
          {SUGGESTION_IMPACTS.map(i => <option key={i.id} value={i.id}>{i.label}</option>)}
        </select>
        <select className={inputClass} value={ocultas} onChange={e => setOcultas(e.target.value)} aria-label="Ocultas">
          <option value="">Visíveis e ocultas</option>
          <option value="0">Só visíveis</option>
          <option value="1">Só ocultas</option>
        </select>
        <select className={inputClass} value={ordem} onChange={e => setOrdem(e.target.value)} aria-label="Ordenar">
          <option value="recentes">Mais recentes</option>
          <option value="antigas">Mais antigas</option>
          <option value="votos">Mais votadas</option>
          <option value="prioridade">Prioridade</option>
          <option value="atualizadas">Atualizadas recentemente</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input type="checkbox" checked={favoritos} onChange={e => setFavoritos(e.target.checked)} /> <Star size={14} /> Só favoritas
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--text-tertiary)]">
          {list.loading ? 'Carregando...' : `${list.items.length} ${list.items.length === 1 ? 'item' : 'itens'}`}
          {status === 'nova' && ' · aguardando a primeira análise'}
        </p>
        <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setFiltersOpen(o => !o)}
          aria-expanded={filtersOpen}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-bold text-[var(--text-secondary)] sm:hidden"
        >
          <SlidersHorizontal size={15} /> {filtersOpen ? 'Ocultar filtros' : 'Filtros'}
          {activeFilters > 0 && <span className="rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-bold text-white">{activeFilters}</span>}
        </button>
        <TriageExportButton
          items={list.items}
          disabled={list.loading || list.items.length === 0}
          filterSummary={triageFilterSummary({ q: dq, tipo, status, prioridade, modulo, impacto, ocultas, favoritos, ordem })}
        />
        </div>
      </div>
      <ListState loading={list.loading} error={list.error} empty={list.items.length === 0} emptyText="Nada para triar com esses filtros." onRetry={list.reload} />
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,26rem),1fr))]">
        {list.items.map(item => (
          <SuggestionCard key={item.id} item={item} showTriage onOpen={() => onOpenId(item.id)} onVote={(votes, voted) => list.patch({ ...item, votes, voted })} />
        ))}
      </div>
      <SuggestionDetailModal id={openId} onClose={() => onOpenId(null)} onChanged={next => list.patch(next)} />
    </div>
  );
}

