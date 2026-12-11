'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useEscapeToClose } from '@/hooks/use-escape-to-close';
import { cn } from '@/lib/utils';
import { downloadBlob } from '@/lib/export/table-export';
import type { SuggestionItem } from './suggestions-client';

// Botão "Exportar" da aba Triagem (2026-12-11). Exporta a lista que a tela
// mostra (mesmos filtros e ordem) — ver lib/export/suggestions-triage-export.ts.
// Sem permissão própria: a aba já exige suggestions:manage e o arquivo não
// traz nada que a triagem não veja na tela.

type Format = 'xlsx' | 'pdf';
const MENU_WIDTH = 300;

const OPTIONS: { id: Format; title: string; desc: string; icon: React.ReactNode }[] = [
  {
    id: 'xlsx',
    title: 'Planilha Excel (.xlsx)',
    desc: 'Todas as colunas, com filtro, cabeçalho fixo e uma aba de resumo.',
    icon: <FileSpreadsheet size={18} />,
  },
  {
    id: 'pdf',
    title: 'Documento PDF',
    desc: 'Capa com indicadores, distribuições e uma ficha por item.',
    icon: <FileText size={18} />,
  },
];

export function TriageExportButton({ items, filterSummary, disabled }: {
  items: SuggestionItem[];
  filterSummary: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [busy, setBusy] = useState<Format | null>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const firstOptionRef = useRef<HTMLButtonElement>(null);

  useEffect(() => setMounted(true), []);
  useEscapeToClose(open, () => { setOpen(false); buttonRef.current?.focus(); });

  useEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPosition({
        top: rect.bottom + 6,
        left: Math.min(Math.max(8, rect.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8),
      });
    };
    update();
    requestAnimationFrame(() => firstOptionRef.current?.focus());
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  const run = async (format: Format) => {
    setOpen(false);
    if (!items.length) { toast.info('Nada para exportar com esses filtros.'); return; }
    setBusy(format);
    try {
      const mod = await import('@/lib/export/suggestions-triage-export');
      const rows = mod.toTriageExportRows(items);
      const now = new Date();
      const base = `triagem-sugestoes-${mod.exportDateSlug(now)}`;
      if (format === 'xlsx') {
        downloadBlob(await mod.buildTriageXlsx(rows, filterSummary, now), `${base}.xlsx`);
      } else {
        const pdf = await import('@/lib/export/suggestions-pdf');
        await pdf.triagem({ rows, summary: mod.triageSummary(rows), filterSummary, generatedAt: now.toISOString(), fileName: `${base}.pdf` });
      }
      toast.success(`${format === 'xlsx' ? 'Planilha' : 'PDF'} gerado com ${rows.length} ${rows.length === 1 ? 'item' : 'itens'}.`);
    } catch (err: any) {
      console.error('Erro ao exportar a triagem:', err);
      toast.error(err?.message || 'Não foi possível gerar o arquivo. Tente de novo.');
    } finally {
      setBusy(null);
    }
  };

  const isDisabled = !!disabled || busy !== null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={isDisabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={disabled ? 'Nada para exportar com esses filtros' : 'Exportar a lista filtrada'}
        className={cn(
          'inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors',
          'border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)]',
          'hover:border-[var(--border-accent-soft)] hover:text-[var(--accent-text)]',
          open && 'border-[var(--border-accent-soft)] text-[var(--accent-text)]',
          isDisabled && 'opacity-50'
        )}
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
        {busy ? 'Gerando...' : 'Exportar'}
        {!busy && <ChevronDown size={14} className={cn('transition-transform', open && 'rotate-180')} />}
      </button>

      {mounted && createPortal(
        <AnimatePresence>
          {open && (
            <>
              <div className="fixed inset-0" style={{ zIndex: 2147483000 }} onMouseDown={() => setOpen(false)} />
              <motion.div
                role="menu"
                aria-label="Exportar a triagem"
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="fixed overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-2xl"
                style={{ top: position.top, left: position.left, width: MENU_WIDTH, zIndex: 2147483001 }}
                onKeyDown={e => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  e.preventDefault();
                  const opts = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
                  const i = opts.indexOf(document.activeElement as HTMLButtonElement);
                  opts[(i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus();
                }}
              >
                <div className="border-b border-[var(--border-default)] px-4 py-3">
                  <p className="text-xs font-bold text-[var(--text-primary)]">Exportar a triagem</p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                    {items.length} {items.length === 1 ? 'item' : 'itens'}, com os filtros e a ordem atuais
                  </p>
                </div>
                <div className="p-1.5">
                  {OPTIONS.map((o, i) => (
                    <button
                      key={o.id}
                      ref={i === 0 ? firstOptionRef : undefined}
                      type="button"
                      role="menuitem"
                      onClick={() => run(o.id)}
                      className="flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--tint-accent)] focus-visible:bg-[var(--tint-accent)] focus-visible:outline-none"
                    >
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--tint-accent-strong)] text-[var(--accent-text)]">
                        {o.icon}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-bold text-[var(--text-primary)]">{o.title}</span>
                        <span className="block text-[11px] leading-snug text-[var(--text-secondary)]">{o.desc}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
