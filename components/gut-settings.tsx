'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Check, AlertTriangle, Grid3x3, Flag } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEFAULT_TICKET_CONFIG, TicketConfigValues, normalizeTicketConfig, TICKET_CONFIG_FIELDS } from '@/lib/ticket-points';
import { ageBonus, GutConfig } from '@/lib/gut';

// Configurações > Pontuação do Ranking > Ticket interno: parâmetros da matriz
// GUT (2026-12-04). Gravados junto da regra de 2 dias (ticket_points_config,
// grupo "gut"), com a mesma permissão (internal:rules_config) e o mesmo
// histórico. Nada é recalculado nem migrado ao salvar: prioridade e bônus são
// calculados na consulta, então a fila já se reordena na próxima vez que abrir.

interface HistoryEntry {
  id: string;
  quando: string;
  quem: string;
  alteracoes: { campo: string; rotulo: string; de: number | null; para: number | null }[];
}

const CAMPOS = TICKET_CONFIG_FIELDS.filter(f => f.grupo === 'gut');
const formatarQuando = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

export function GutSettings({ podeEditar }: { podeEditar: boolean }) {
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [salvo, setSalvo] = useState<TicketConfigValues>(DEFAULT_TICKET_CONFIG);
  const [valores, setValores] = useState<Record<string, string>>({});
  const [salvando, setSalvando] = useState(false);
  const [mensagem, setMensagem] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);
  const [historico, setHistorico] = useState<HistoryEntry[]>([]);

  const preencher = (c: TicketConfigValues) => {
    setSalvo(c);
    setValores(Object.fromEntries(CAMPOS.map(f => [f.campo, String((c.gut as unknown as Record<string, number>)[f.campo])])));
  };

  useEffect(() => {
    let cancelado = false;
    (async () => {
      try {
        const res = await fetch('/api/ticket-points-config', { cache: 'no-store' });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Falha ao carregar (HTTP ${res.status}).`);
        if (cancelado) return;
        preencher(normalizeTicketConfig(body.config));
        const h = await fetch('/api/ticket-points-config?history=1', { cache: 'no-store' });
        const hb = await h.json().catch(() => ({}));
        if (!cancelado && h.ok) {
          setHistorico((hb.entries ?? []).filter((e: any) => e.alteracoes.some((a: any) => a.campo.startsWith('gut.'))));
        }
      } catch (err: any) {
        if (!cancelado) setErro(err?.message || 'Não foi possível carregar os parâmetros do GUT.');
      } finally {
        if (!cancelado) setCarregando(false);
      }
    })();
    return () => { cancelado = true; };
  }, []);

  const numeros = useMemo(() => {
    const out: Record<string, number> = {};
    for (const f of CAMPOS) out[f.campo] = Number(String(valores[f.campo] ?? '').replace(',', '.'));
    return out;
  }, [valores]);
  const invalidos = CAMPOS.filter(f => (valores[f.campo] ?? '').trim() === '' || !Number.isFinite(numeros[f.campo]) || numeros[f.campo] < 0).map(f => f.campo);
  const alterado = CAMPOS.some(f => numeros[f.campo] !== (salvo.gut as unknown as Record<string, number>)[f.campo]);
  const previa = invalidos.length === 0 ? (numeros as unknown as GutConfig) : null;

  async function salvar() {
    if (invalidos.length > 0) return;
    setSalvando(true);
    setMensagem(null);
    try {
      const proposta = { ...salvo, gut: numeros };
      const res = await fetch('/api/ticket-points-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: proposta }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Não foi possível salvar (HTTP ${res.status}).`);
      preencher(normalizeTicketConfig(body.config));
      setMensagem({ tipo: 'ok', texto: 'Parâmetros salvos. A fila já se reordena na próxima consulta.' });
    } catch (err: any) {
      setMensagem({ tipo: 'erro', texto: err?.message || 'Não foi possível salvar.' });
    } finally {
      setSalvando(false);
    }
  }

  if (carregando) {
    return <div className="h-48 animate-pulse rounded-2xl bg-[var(--surface-card)] border border-[var(--border-default)]" aria-busy="true" />;
  }
  if (erro) {
    return <div className="rounded-2xl border border-[var(--border-alert)] bg-[var(--surface-warning)] p-5 text-sm text-[var(--text-secondary)]">{erro}</div>;
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="gut-settings-title" className="rounded-2xl bg-[var(--surface-card)] border border-[var(--border-default)] shadow-sm p-5 space-y-5">
        <header className="flex items-start gap-3">
          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-[var(--accent)]/10 text-[var(--accent-text)]"><Grid3x3 size={18} aria-hidden /></span>
          <div className="min-w-0">
            <h2 id="gut-settings-title" className="text-base font-bold text-[var(--text-primary)]">Matriz GUT da fila do desenvolvimento</h2>
            <p className="mt-0.5 text-xs text-[var(--text-tertiary)]">
              Dentro de cada nível de estrela, a fila segue a <strong>prioridade = GUT + bônus de espera</strong>. O bônus é zero na carência, cresce por dia útil e para no teto. As estrelas nunca mudam sozinhas.
            </p>
          </div>
        </header>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CAMPOS.map(f => {
            const invalido = invalidos.includes(f.campo);
            return (
              <label key={f.campo} className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">{f.label.replace(/^GUT: /, '')}</span>
                <span className="text-[11px] text-[var(--text-tertiary)]">{f.referencia}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={valores[f.campo] ?? ''}
                  onChange={e => setValores(v => ({ ...v, [f.campo]: e.target.value }))}
                  disabled={!podeEditar}
                  aria-invalid={invalido}
                  className={cn(
                    'mt-auto rounded-lg border bg-[var(--surface-card)] px-3 py-2 text-sm tabular-nums text-[var(--text-primary)] disabled:opacity-60',
                    invalido ? 'border-[var(--border-alert)]' : 'border-[var(--border-default)]'
                  )}
                />
              </label>
            );
          })}
        </div>

        {previa && (
          <p className="text-xs text-[var(--text-tertiary)] tabular-nums">
            Com estes valores, a espera soma: 5 dias úteis → {ageBonus(5, previa)} · 21 dias úteis → {ageBonus(21, previa)} · 63 dias úteis → {ageBonus(63, previa)} · 120 dias úteis → {ageBonus(120, previa)} pontos.
          </p>
        )}

        <footer className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-xs text-[var(--text-tertiary)]">
            {!podeEditar && 'Você pode ver estes parâmetros, mas não alterá-los.'}
            {podeEditar && alterado && <span className="font-semibold text-[var(--accent-text)]">alterações não salvas</span>}
          </p>
          {mensagem && (
            <p className={cn('text-xs font-semibold flex items-center gap-1', mensagem.tipo === 'ok' ? 'text-[var(--text-success)]' : 'text-[var(--text-danger)]')} role="status">
              {mensagem.tipo === 'erro' && <AlertTriangle size={13} aria-hidden />}{mensagem.texto}
            </p>
          )}
          {podeEditar && (
            <button type="button" onClick={salvar} disabled={!alterado || invalidos.length > 0 || salvando}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50">
              <Check size={14} aria-hidden /> {salvando ? 'Salvando…' : 'Salvar'}
            </button>
          )}
        </footer>
      </section>

      <section aria-labelledby="gut-history-title" className="rounded-2xl bg-[var(--surface-card)] border border-[var(--border-default)] shadow-sm p-5">
        <h3 id="gut-history-title" className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]"><Flag size={14} aria-hidden /> Histórico dos parâmetros do GUT</h3>
        {historico.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--text-tertiary)]">Nenhuma alteração registrada ainda.</p>
        ) : (
          <ol className="mt-3 divide-y divide-[var(--border-default)]">
            {historico.map(e => (
              <li key={e.id} className="py-2 text-sm">
                <p className="text-xs text-[var(--text-tertiary)]">{formatarQuando(e.quando)} · <span className="font-semibold text-[var(--text-secondary)]">{e.quem}</span></p>
                {e.alteracoes.filter(a => a.campo.startsWith('gut.')).map(a => (
                  <p key={a.campo} className="text-[var(--text-secondary)] tabular-nums">
                    <span className="font-semibold text-[var(--text-primary)]">{a.rotulo.replace(/^GUT: /, '')}:</span> {a.de ?? 'padrão'} → {a.para ?? 'sem valor'}
                  </p>
                ))}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
