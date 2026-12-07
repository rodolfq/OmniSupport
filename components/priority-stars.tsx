"use client";

import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PRIORITY_STAR_SLOTS, priorityStarsTitle, starsForPriorityLevel } from '@/lib/priority-stars';

// Estrelas de prioridade SÓ LEITURA para cards e linhas de ticket interno
// (2026-12-07, pedido do usuário: no lugar das barrinhas de "sinal", o mesmo
// desenho de estrelas dos chamados). Recebe o NÍVEL gravado (1-4); a regra
// nível → estrelas é a de lib/priority-stars.ts (Baixa = 0 … Urgente = 3).
export function PriorityStars({ level, size = 12, className }: { level: number | null | undefined; size?: number; className?: string }) {
  const lit = starsForPriorityLevel(level);
  const title = priorityStarsTitle(level);
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-0.5', className)} title={title} aria-label={title} role="img">
      {PRIORITY_STAR_SLOTS.map((star) => (
        <Star
          key={star}
          size={size}
          aria-hidden="true"
          className={star <= lit ? 'fill-amber-400 text-amber-400' : 'text-[var(--border-default)]'}
        />
      ))}
    </span>
  );
}
