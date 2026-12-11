// Chamadas do navegador para app/api/suggestions (2026-12-11). Client-safe.
import type { Attachment } from '@/lib/types';
import type { SuggestionType } from '@/lib/suggestions';

export interface SuggestionItem {
  id: string;
  number: number;
  type: SuggestionType;
  title: string;
  description: string;
  module: string;
  impact: string;
  links: string[];
  attachments: Attachment[];
  status: string;
  votes: number;
  voted: boolean;
  authorName: string;
  anonymous: boolean;
  publicReply: string;
  repliedAt: string | null;
  duplicateOfNumber: number | null;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  mine: boolean;
  // Só para a triagem:
  authorEmail?: string;
  priority?: string;
  favorite?: boolean;
  hidden?: boolean;
  internalNote?: string;
}

export interface SuggestionHistoryEntry {
  fromStatus: string | null;
  toStatus: string;
  changedAt: string;
  changedBy?: string;
}

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, { cache: 'no-store', ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err: any = new Error(body?.error || 'Não foi possível concluir. Tente de novo.');
    err.status = res.status;
    err.code = body?.code;
    throw err;
  }
  return body as T;
}

function post<T>(payload: any) {
  return call<T>('/api/suggestions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export const SuggestionsApi = {
  config: () => call<{ canManage: boolean; modules: string[] }>('/api/suggestions?action=config'),
  list: (action: 'list' | 'mine' | 'triage', params: Record<string, string>) => {
    const sp = new URLSearchParams({ action });
    for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
    return call<{ items: SuggestionItem[]; canManage: boolean }>(`/api/suggestions?${sp.toString()}`);
  },
  detail: (id: string) => call<{ item: SuggestionItem; history: SuggestionHistoryEntry[] }>(`/api/suggestions?action=detail&id=${encodeURIComponent(id)}`),
  create: (payload: {
    type: SuggestionType; title: string; description: string; module: string; impact?: string;
    links: string[]; attachments: Attachment[]; anonymous: boolean;
  }) => post<{ item: SuggestionItem }>({ action: 'create', ...payload }),
  vote: (id: string, vote: boolean) => post<{ votes: number; voted: boolean }>({ action: 'vote', id, vote }),
  update: (id: string, changes: Record<string, any>) => post<{ item: SuggestionItem }>({ action: 'update', id, ...changes }),
};

export function formatDateTimeBr(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
}

export function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}
