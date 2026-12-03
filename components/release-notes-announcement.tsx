'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { motion } from 'motion/react';
import { Sparkles, X } from 'lucide-react';
import { useApp } from '@/app/app-context';
import { useEscapeToClose } from '@/hooks/use-escape-to-close';
import {
  ReleaseNotesList,
  fetchReleaseNotesSeen,
  markReleaseNotesSeen,
  useVisibleReleaseNotes,
} from '@/components/release-notes-list';
import { LATEST_RELEASE_NOTE_SEQ } from '@/lib/release-notes';

// Aviso de novidades no primeiro acesso depois de uma publicação (2026-12-03,
// pedido do usuário). Aparece só para a equipe, quando existe entrada de
// lib/release-notes.ts visível para a pessoa com seq maior que o "já vi" dela
// (profiles.release_notes_seen_seq). Fechar de qualquer jeito (Entendi, X, Esc,
// "Ver todas") conta como visto — não volta a cada tela.
// Não abre por cima da troca obrigatória de senha, nem dentro de /novidades
// (a própria tela já marca como visto).

const MAX_IN_POPUP = 8;

export function ReleaseNotesAnnouncement() {
  const { currentUser } = useApp();
  const { isTeam, notes } = useVisibleReleaseNotes();
  const pathname = usePathname();
  const router = useRouter();
  const [seenSeq, setSeenSeq] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const blockedByPassword = !!currentUser?.mustChangePassword;
  const onNotesPage = pathname?.startsWith('/novidades');

  useEffect(() => {
    if (!isTeam || blockedByPassword) return;
    let cancelled = false;
    fetchReleaseNotesSeen().then(seq => { if (!cancelled) setSeenSeq(seq); });
    return () => { cancelled = true; };
  }, [isTeam, blockedByPassword, currentUser?.id]);

  // Espera a vez: os outros avisos de tela cheia do portal (Giro de Hoje,
  // lembrete de agenda, avaliação de chamado...) usam a mesma camada z-[1000]
  // e abrem sozinhos, às vezes depois deste. Abertos juntos, um cobria o outro
  // e o Esc fechava o de baixo (visto no teste de 2026-12-03). Enquanto houver
  // outro na tela, este some (sem contar como visto) e volta quando ele fechar.
  const [otherOverlayOpen, setOtherOverlayOpen] = useState(false);
  useEffect(() => {
    const check = () => setOtherOverlayOpen(
      !!document.querySelector('div.fixed.inset-0.z-\\[1000\\]:not([data-release-notes-overlay])')
    );
    check();
    // O portal muda o DOM o tempo todo (chat, contadores): uma checagem por
    // quadro no máximo, não uma por mutação.
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; check(); });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, []);

  const unseen = seenSeq === null ? [] : notes.filter(n => n.seq > seenSeq);
  const isOpen = isTeam && !blockedByPassword && !onNotesPage && !dismissed && !otherOverlayOpen && unseen.length > 0;

  const close = useCallback(() => {
    setDismissed(true);
    // Grava o maior seq do BUILD (não só o visível): entrada que a pessoa não
    // pode ver também não deve fazer o aviso voltar depois.
    markReleaseNotesSeen(LATEST_RELEASE_NOTE_SEQ);
  }, []);

  useEscapeToClose(isOpen, close);

  useEffect(() => {
    if (isOpen) dialogRef.current?.focus();
  }, [isOpen]);

  if (!isOpen) return null;

  const shown = unseen.slice(0, MAX_IN_POPUP);
  const hidden = unseen.length - shown.length;

  return (
    <div data-release-notes-overlay className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/60 p-4" onClick={close}>
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="release-notes-title"
        tabIndex={-1}
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        onClick={e => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-[2rem] bg-[var(--surface-page)] shadow-2xl outline-none"
      >
        <div className="relative shrink-0 bg-[var(--accent)] px-8 py-6 text-white">
          <button
            type="button"
            onClick={close}
            className="absolute right-5 top-5 rounded-xl bg-white/10 p-2 transition-all hover:bg-white/20"
            aria-label="Fechar"
          >
            <X size={16} />
          </button>
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-white/20">
            <Sparkles size={24} />
          </div>
          <h2 id="release-notes-title" className="text-xl font-black uppercase tracking-tight">Novidades no sistema</h2>
          <p className="mt-1 text-sm font-medium opacity-80">
            {unseen.length === 1 ? '1 mudança desde o seu último acesso.' : `${unseen.length} mudanças desde o seu último acesso.`}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <ReleaseNotesList notes={shown} />
          {hidden > 0 && (
            <p className="mt-4 text-center text-xs font-semibold text-[var(--text-tertiary)]">
              E mais {hidden} {hidden === 1 ? 'mudança' : 'mudanças'} na tela de Novidades.
            </p>
          )}
        </div>

        <div className="flex shrink-0 gap-3 border-t border-[var(--border-default)] bg-[var(--surface-card)] p-5">
          <button
            type="button"
            onClick={() => { close(); router.push('/novidades'); }}
            className="flex-1 rounded-2xl border border-[var(--border-default)] py-3 text-xs font-black uppercase tracking-widest text-[var(--text-secondary)] transition-all hover:bg-[var(--surface-pill)]"
          >
            Ver todas
          </button>
          <button
            type="button"
            onClick={close}
            className="flex-1 rounded-2xl bg-[var(--accent)] py-3 text-xs font-black uppercase tracking-widest text-white transition-all hover:bg-[var(--accent-hover)]"
          >
            Entendi
          </button>
        </div>
      </motion.div>
    </div>
  );
}
