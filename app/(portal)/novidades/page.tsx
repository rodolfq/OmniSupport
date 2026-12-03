'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Sparkles, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { RELEASE_NOTE_KIND_LABEL, LATEST_RELEASE_NOTE_SEQ, type ReleaseNoteKind } from '@/lib/release-notes';
import {
  ReleaseNotesList,
  fetchReleaseNotesSeen,
  markReleaseNotesSeen,
  useVisibleReleaseNotes,
} from '@/components/release-notes-list';

// Tela "Novidades" (2026-12-03, pedido do usuário): tudo o que mudou no
// sistema, lido de lib/release-notes.ts — atualiza sozinha a cada publicação.
// Só a equipe. Abrir a tela conta como "já vi" (o aviso do primeiro acesso
// não volta), mas as entradas novas ficam marcadas "Novo" enquanto ela estiver
// aberta.

export default function ReleaseNotesPage() {
  const { isTeam, notes } = useVisibleReleaseNotes();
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
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-3 text-3xl font-black uppercase tracking-tight text-[var(--text-primary)]">
          <Sparkles size={26} className="text-[var(--accent)]" /> Novidades
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">O que mudou no sistema a cada publicação, das mais recentes para as mais antigas.</p>
      </div>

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
        <ReleaseNotesList notes={filtered} newAfterSeq={seenBefore} />
      )}
    </div>
  );
}
