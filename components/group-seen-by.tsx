'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { cn } from '@/lib/utils';
import { UserAvatar } from '@/components/user-avatar';

// "Visto por" da sua última mensagem num grupo do chat interno (2026-12-03,
// pedido do usuário). Só aparece quando a mensagem é a ÚLTIMA da conversa:
// em mensagens antigas o leitor pode ter visto a conversa depois, então a
// lista dizia pouco e poluía a tela.
//
// Vem de internal_chat_messages.read_by, que o servidor grava quando a pessoa
// ABRE a sala (GET internal-messages) e avisa por SSE ("receipt") — então a
// lista atualiza sozinha enquanto a conversa está aberta. O banco não guarda
// o horário da leitura, só quem leu, por isso não mostramos hora.
//
// Abre com clique (não só passar o mouse) para funcionar no celular.

export interface SeenByMember {
  id: string;
  name: string;
  avatarThumbUrl?: string | null;
  avatarUrl?: string | null;
}

interface GroupSeenByProps {
  /** Membros do grupo, sem quem enviou a mensagem. */
  members: SeenByMember[];
  readBy: string[];
  className?: string;
}

const MAX_AVATARS = 5;

export function GroupSeenBy({ members, readBy, className }: GroupSeenByProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  if (members.length === 0) return null;

  const byName = (a: SeenByMember, b: SeenByMember) => a.name.localeCompare(b.name, 'pt-BR');
  const seen = members.filter(m => readBy.includes(m.id)).sort(byName);
  const notSeen = members.filter(m => !readBy.includes(m.id)).sort(byName);
  const everyone = notSeen.length === 0;

  const label = seen.length === 0
    ? 'Ninguém visualizou ainda'
    : everyone
      ? 'Visto por todos'
      : `Visto por ${seen.length} de ${members.length}`;

  return (
    <div ref={rootRef} className={cn('relative flex justify-end', className)}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        aria-label={`${label}. Ver quem visualizou.`}
        className={cn(
          'flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold transition-colors',
          'text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] hover:text-[var(--text-secondary)]',
          everyone && 'text-[var(--text-info)]'
        )}
      >
        {seen.length > 0 ? (
          <span className="flex -space-x-1.5">
            {seen.slice(0, MAX_AVATARS).map(m => (
              <UserAvatar
                key={m.id}
                name={m.name}
                thumbUrl={m.avatarThumbUrl}
                url={m.avatarUrl}
                size={16}
                className="ring-2 ring-[var(--surface-card)]"
              />
            ))}
            {seen.length > MAX_AVATARS && (
              <span className="w-4 h-4 rounded-full bg-[var(--surface-pill)] ring-2 ring-[var(--surface-card)] text-[8px] font-black flex items-center justify-center text-[var(--text-secondary)]">
                +{seen.length - MAX_AVATARS}
              </span>
            )}
          </span>
        ) : (
          <Eye size={12} />
        )}
        <span>{label}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Quem visualizou a mensagem"
          className="absolute bottom-full right-0 mb-1.5 z-30 w-60 max-h-72 overflow-y-auto rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-3 shadow-xl text-left"
        >
          <p className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-info)] mb-1.5">
            Visualizaram ({seen.length})
          </p>
          {seen.length === 0 ? (
            <p className="text-xs text-[var(--text-tertiary)] mb-2">Ninguém ainda.</p>
          ) : (
            <ul className="space-y-1.5 mb-3">
              {seen.map(m => (
                <li key={m.id} className="flex items-center gap-2 text-xs font-bold text-[var(--text-secondary)]">
                  <UserAvatar name={m.name} thumbUrl={m.avatarThumbUrl} url={m.avatarUrl} size={20} />
                  <span className="truncate">{m.name}</span>
                </li>
              ))}
            </ul>
          )}
          {notSeen.length > 0 && (
            <>
              <p className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] mb-1.5">
                Ainda não viram ({notSeen.length})
              </p>
              <ul className="space-y-1.5">
                {notSeen.map(m => (
                  <li key={m.id} className="flex items-center gap-2 text-xs font-medium text-[var(--text-tertiary)]">
                    <UserAvatar name={m.name} thumbUrl={m.avatarThumbUrl} url={m.avatarUrl} size={20} className="opacity-60" />
                    <span className="truncate">{m.name}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
