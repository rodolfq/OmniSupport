'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Sparkles, Lock, Lightbulb, ClipboardCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RELEASE_NOTE_KIND_LABEL, LATEST_RELEASE_NOTE_SEQ, type ReleaseNoteKind } from '@/lib/release-notes';
import {
  ReleaseNotesList,
  fetchReleaseNotesSeen,
  markReleaseNotesSeen,
  useVisibleReleaseNotes,
} from '@/components/release-notes-list';
import { SuggestionsTab, TriageTab } from '@/components/suggestions/suggestions-tabs';
import { SuggestionsApi } from '@/components/suggestions/suggestions-client';

// Tela "Novidades" (2026-12-03, pedido do usuário): tudo o que mudou no
// sistema, lido de lib/release-notes.ts — atualiza sozinha a cada publicação.
// Só a equipe. Abrir a tela conta como "já vi" (o aviso do primeiro acesso
// não volta), mas as entradas novas ficam marcadas "Novo" enquanto ela estiver
// aberta.
//
// Abas (2026-12-11): Novidades | Sugestões | Triagem (só com
// suggestions:manage). A aba fica na URL (?aba=sugestoes) e a sugestão aberta
// também (?sugestao=<id>), para o link do aviso do sininho abrir direto.

type Tab = 'novidades' | 'sugestoes' | 'triagem';

export default function ReleaseNotesPage() {
  return (
    <Suspense fallback={null}>
      <ReleaseNotesPageInner />
    </Suspense>
  );
}

function ReleaseNotesPageInner() {
  const { isTeam, notes } = useVisibleReleaseNotes();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [canManage, setCanManage] = useState(false);
  const rawTab = searchParams?.get('aba');
  const tab: Tab = rawTab === 'sugestoes' ? 'sugestoes' : rawTab === 'triagem' && canManage ? 'triagem' : 'novidades';
  const openId = searchParams?.get('sugestao') || null;

  useEffect(() => {
    if (!isTeam) return;
    SuggestionsApi.config().then(r => setCanManage(r.canManage)).catch(() => setCanManage(false));
  }, [isTeam]);

  const setParams = useCallback((changes: Record<string, string | null>) => {
    const sp = new URLSearchParams(searchParams?.toString() || '');
    for (const [k, v] of Object.entries(changes)) { if (v) sp.set(k, v); else sp.delete(k); }
    const qs = sp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams]);
  const [seenBefore, setSeenBefore] = useState<number | undefined>(undefined);
  const [area, setArea] = useState<string>('');
  const [kind, setKind] = useState<ReleaseNoteKind | ''>('');

  useEffect(() => {
    if (!isTeam) return;
    let cancelled = false;
    fetchReleaseNotesSeen().then(seq => {
      if (cancelled) return;
      setSeenBefore(seq ?? undefined);
      if (seq !== null && seq < LATEST_RELEASE_NOTE_SEQ) markReleaseNotesSeen(LATEST_RELEASE_NOTE_SEQ);
    });
    return () => { cancelled = true; };
  }, [isTeam]);

  const areas = useMemo(() => Array.from(new Set(notes.map(n => n.area))).sort((a, b) => a.localeCompare(b, 'pt-BR')), [notes]);
  const filtered = notes.filter(n => (!area || n.area === area) && (!kind || n.kind === kind));

  if (!isTeam) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <Lock size={32} className="mb-3 text-[var(--text-tertiary)]" />
        <p className="text-sm font-semibold text-[var(--text-secondary)]">Esta tela é só para a equipe.</p>
      </div>
    );
  }

  const chip = (active: boolean) => cn(
    'rounded-full border px-3 py-1.5 text-xs font-bold transition-colors',
    active
      ? 'border-[var(--border-accent-soft)] bg-[var(--tint-accent-strong)] text-[var(--accent-text)]'
      : 'border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]'
  );

  return (
    <div className="mx-auto w-full max-w-[1680px] space-y-6">
      <div>
        <h1 className="flex items-center gap-3 text-2xl font-black uppercase tracking-tight text-[var(--text-primary)] sm:text-3xl">
          <Sparkles size={26} className="text-[var(--accent)]" /> Novidades
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          {tab === 'novidades' && 'O que mudou no sistema a cada publicação, das mais recentes para as mais antigas.'}
          {tab === 'sugestoes' && 'Envie ideias e relate erros. Vote nas ideias dos colegas que você também quer ver no sistema.'}
          {tab === 'triagem' && 'Analise, priorize e responda o que a equipe enviou.'}
        </p>
      </div>

      <div className="-mx-1 flex gap-1 overflow-x-auto border-b border-[var(--border-default)] px-1" role="tablist" aria-label="Seções">
        {([
          ['novidades', 'Novidades', Sparkles],
          ['sugestoes', 'Sugestões', Lightbulb],
          ...(canManage ? [['triagem', 'Triagem', ClipboardCheck]] : []),
        ] as [Tab, string, any][]).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setParams({ aba: id === 'novidades' ? null : id, sugestao: null })}
            className={cn(
              '-mb-px inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-bold transition-colors',
              tab === id ? 'border-[var(--accent)] text-[var(--text-primary)]' : 'border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]'
            )}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </div>

      {tab === 'sugestoes' && <SuggestionsTab openId={openId} onOpenId={id => setParams({ sugestao: id })} />}
      {tab === 'triagem' && <TriageTab openId={openId} onOpenId={id => setParams({ sugestao: id })} />}
      {tab === 'novidades' && (<>

      <div className="space-y-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por área">
          <button type="button" aria-pressed={!area} onClick={() => setArea('')} className={chip(!area)}>Todas as áreas</button>
          {areas.map(a => (
            <button key={a} type="button" aria-pressed={area === a} onClick={() => setArea(area === a ? '' : a)} className={chip(area === a)}>{a}</button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por tipo">
          <button type="button" aria-pressed={!kind} onClick={() => setKind('')} className={chip(!kind)}>Todos os tipos</button>
          {(Object.keys(RELEASE_NOTE_KIND_LABEL) as ReleaseNoteKind[]).map(k => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(kind === k ? '' : k)} className={chip(kind === k)}>{RELEASE_NOTE_KIND_LABEL[k]}</button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="py-16 text-center text-sm text-[var(--text-tertiary)]">
          {notes.length === 0 ? 'Ainda não há novidades registradas.' : 'Nenhuma novidade com esses filtros.'}
        </p>
      ) : (
        <ReleaseNotesList notes={filtered} newAfterSeq={seenBefore} columns />
      )}
      </>)}
    </div>
  );
}
