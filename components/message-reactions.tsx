'use client';

import React from 'react';
import { cn } from '@/lib/utils';
import type { MessageReaction } from '@/lib/types';

// Reações de uma mensagem, agrupadas por emoji, mostrando QUEM reagiu
// (2026-12-03, pedido do usuário: antes só aparecia o emoji e a quantidade,
// embora o banco já guardasse o autor de cada reação). Usado no chat interno
// e no chat com cliente (widget), para os dois terem o mesmo comportamento.
//
// Os nomes aparecem num balão ao passar o mouse ou ao focar o botão com o
// teclado, e vão no `aria-label` para leitor de tela. Sem `title` de
// propósito: o balão nativo do navegador aparecia por cima do nosso. Clicar continua adicionando/removendo a própria
// reação, como antes.

interface MessageReactionsProps {
  reactions: MessageReaction[];
  currentUserId?: string;
  /** Nome de quem reagiu; devolva null quando não souber (vira "Alguém"). */
  resolveName: (userId: string) => string | null | undefined;
  onToggle: (emoji: string) => void;
  align?: 'start' | 'end';
  className?: string;
}

export function MessageReactions({ reactions, currentUserId, resolveName, onToggle, align = 'start', className }: MessageReactionsProps) {
  if (!reactions?.length) return null;

  // Mantém a ordem em que cada emoji apareceu pela primeira vez.
  const groups: { emoji: string; userIds: string[] }[] = [];
  for (const r of reactions) {
    let g = groups.find(x => x.emoji === r.emoji);
    if (!g) { g = { emoji: r.emoji, userIds: [] }; groups.push(g); }
    if (!g.userIds.includes(r.userId)) g.userIds.push(r.userId);
  }

  const namesFor = (userIds: string[]) => {
    const mine = currentUserId && userIds.includes(currentUserId);
    const others = userIds
      .filter(id => id !== currentUserId)
      .map(id => resolveName(id) || 'Alguém')
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    return mine ? ['Você', ...others] : others;
  };

  return (
    <div className={cn('flex flex-wrap gap-1', align === 'end' ? 'justify-end' : 'justify-start', className)}>
      {groups.map(({ emoji, userIds }) => {
        const reactedByMe = !!currentUserId && userIds.includes(currentUserId);
        const names = namesFor(userIds);
        return (
          <span key={emoji} className="relative group/reaction">
            <button
              type="button"
              onClick={() => onToggle(emoji)}
              aria-label={`Reação ${emoji}: ${names.join(', ')}. ${reactedByMe ? 'Clique para remover a sua.' : 'Clique para reagir também.'}`}
              className={cn(
                'flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border transition-colors',
                reactedByMe
                  ? 'bg-[var(--accent)]/15 border-[var(--accent)]/40 text-[var(--accent-text)]'
                  : 'bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--accent)]/30'
              )}
            >
              <span>{emoji}</span>
              {userIds.length > 1 && <span>{userIds.length}</span>}
            </button>
            <span
              role="tooltip"
              className={cn(
                'pointer-events-none absolute bottom-full mb-1.5 z-30 hidden group-hover/reaction:block group-focus-within/reaction:block',
                'w-max max-w-[240px] rounded-lg px-2.5 py-1.5 text-[11px] leading-snug shadow-lg',
                'bg-[var(--text-primary)] text-[var(--surface-card)]',
                align === 'end' ? 'right-0' : 'left-0'
              )}
            >
              <span className="block font-black mb-0.5">{emoji} {userIds.length === 1 ? '1 reação' : `${userIds.length} reações`}</span>
              {names.map((n, i) => <span key={`${n}-${i}`} className="block truncate">{n}</span>)}
            </span>
          </span>
        );
      })}
    </div>
  );
}
