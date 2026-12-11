'use client';

import React from 'react';
import { useApp } from '@/app/app-context';
import { UserRole, Permission } from '@/lib/types';
import { cn } from '@/lib/utils';
import { RELEASE_NOTES, RELEASE_NOTE_KIND_LABEL, type ReleaseNote, type ReleaseNoteKind } from '@/lib/release-notes';

// Peças compartilhadas pela tela /novidades e pelo aviso do primeiro acesso
// (components/release-notes-announcement.tsx) — uma regra só de quem vê o quê.

const TEAM_ROLES = [UserRole.ADMIN, UserRole.SUPPORT, UserRole.INTERNAL];

/** Novidades que a pessoa logada pode ver, mais recentes primeiro. Cliente/Funcionário: nenhuma. */
export function useVisibleReleaseNotes(): { isTeam: boolean; notes: ReleaseNote[] } {
  const { currentUser, hasPermission } = useApp();
  const isTeam = !!currentUser && TEAM_ROLES.includes(currentUser.role as UserRole);
  const notes = React.useMemo(() => {
    if (!isTeam) return [];
    const allowed = (p?: Permission | Permission[]) =>
      !p || (Array.isArray(p) ? p.some(hasPermission) : hasPermission(p));
    return RELEASE_NOTES.filter(n => allowed(n.permission)).sort((a, b) => b.seq - a.seq);
  }, [isTeam, hasPermission]);
  return { isTeam, notes };
}

// Cores por significado fixo dos tokens (CLAUDE.md, seção 9): verde-água =
// ação principal/novidade; azul = estrutura (melhoria); vermelho = correção.
const KIND_CLASS: Record<ReleaseNoteKind, string> = {
  novidade: 'bg-[var(--tint-accent-strong)] text-[var(--accent-text)] border-[var(--border-accent-soft)]',
  melhoria: 'bg-[var(--tint-brand-strong)] text-[var(--text-info)] border-[var(--border-brand-soft)]',
  correcao: 'bg-[var(--surface-danger)] text-[var(--text-danger)] border-transparent',
};

function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
}

export function ReleaseNoteItem({ note, isNew }: { note: ReleaseNote; isNew?: boolean }) {
  return (
    <li className="flex h-full gap-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 mb-1.5">
          <span className={cn('rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider', KIND_CLASS[note.kind])}>
            {RELEASE_NOTE_KIND_LABEL[note.kind]}
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">{note.area}</span>
          {isNew && (
            <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">Novo</span>
          )}
        </div>
        <p className="text-sm font-bold text-[var(--text-primary)]">{note.title}</p>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-secondary)]">{note.description}</p>
      </div>
    </li>
  );
}

/** Lista agrupada pelo dia da mudança. `newAfterSeq`: marca "Novo" o que a pessoa ainda não tinha visto. */
// `columns`: na tela cheia (/novidades) as entradas de cada dia viram uma grade
// que se ajusta à largura; no aviso (modal estreito) continua uma coluna só.
export function ReleaseNotesList({ notes, newAfterSeq, columns }: { notes: ReleaseNote[]; newAfterSeq?: number; columns?: boolean }) {
  const groups = React.useMemo(() => {
    const map = new Map<string, ReleaseNote[]>();
    for (const n of notes) {
      if (!map.has(n.date)) map.set(n.date, []);
      map.get(n.date)!.push(n);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [notes]);

  return (
    <div className="space-y-6">
      {groups.map(([day, items]) => (
        <section key={day}>
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)]">{formatDay(day)}</h3>
          <ul className={columns ? 'grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,24rem),1fr))]' : 'space-y-2'}>
            {items.map(n => (
              <ReleaseNoteItem key={n.seq} note={n} isNew={newAfterSeq !== undefined && n.seq > newAfterSeq} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export async function fetchReleaseNotesSeen(): Promise<number | null> {
  try {
    const res = await fetch('/api/release-notes', { credentials: 'include' });
    if (!res.ok) return null;
    const data = await res.json();
    return Number.isFinite(data?.seenSeq) ? data.seenSeq : null;
  } catch {
    return null;
  }
}

export async function markReleaseNotesSeen(seq: number): Promise<void> {
  try {
    await fetch('/api/release-notes', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seq }),
    });
  } catch {
    // Sem rede: o aviso volta no próximo acesso, o que é aceitável.
  }
}
