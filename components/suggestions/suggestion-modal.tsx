'use client';

import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

// Modal das telas de Sugestões (2026-12-11). Segue a convenção do app
// (CLAUDE.md global): Esc fecha, o foco fica preso dentro enquanto aberto e
// volta para quem abriu ao fechar. `blocked` = há outro modal por cima (o Esc
// e o Tab ficam com o de cima). Portal no body para não ser cortado pelo
// overflow do <main>.

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function SuggestionModal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = 'md',
  blocked = false,
  zIndex = 300,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  blocked?: boolean;
  zIndex?: number;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Guarda quem abriu e devolve o foco ao fechar.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel || panel.contains(document.activeElement)) return;
      const first = panel.querySelector<HTMLElement>('[data-autofocus]') || panel.querySelector<HTMLElement>(FOCUSABLE);
      (first || panel).focus();
    }, 30);
    return () => {
      window.clearTimeout(t);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open || blocked) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.offsetParent !== null);
      if (items.length === 0) { e.preventDefault(); panel.focus(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus();
      }
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, blocked]);

  if (!open || typeof document === 'undefined') return null;

  const width = size === 'sm' ? 'max-w-md' : size === 'lg' ? 'max-w-3xl' : size === 'xl' ? 'max-w-5xl' : 'max-w-xl';

  return createPortal(
    <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6" style={{ zIndex }}>
      <div className="absolute inset-0 bg-slate-900/60" onClick={() => { if (!blocked) onClose(); }} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn('relative flex max-h-[92dvh] w-full flex-col rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-2xl outline-none', width)}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-black text-[var(--text-primary)]">{title}</h2>
            {subtitle && <div className="mt-0.5 text-xs text-[var(--text-tertiary)]">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="rounded-lg p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] hover:text-[var(--text-primary)]">
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-default)] px-4 py-3 sm:px-5">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export const btnPrimary = 'inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';
export const btnSecondary = 'inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border-default)] px-4 py-2 text-sm font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] disabled:cursor-not-allowed disabled:opacity-50';
export const inputClass = 'w-full rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)]';
export const labelClass = 'mb-1 block text-xs font-bold uppercase tracking-wide text-[var(--text-tertiary)]';
