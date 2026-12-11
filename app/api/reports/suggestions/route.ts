import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { assertCanViewSuggestionsReport, permissionErrorStatus } from '@/lib/server-permissions';
import { SUGGESTION_OPEN_STATUSES, SUGGESTION_REPORT_GROUPS, canUseSuggestions } from '@/lib/suggestions';

/**
 * Relatório "Sugestões e Melhorias" (2026-12-11). Porta para Postgres do
 * adminReports do site externo de sugestões — mesmos grupos e o MESMO formato
 * de JSON (chaves em snake_case de propósito: o modelo da tela e o gerador de
 * PDF, lib/suggestions-report-model.ts e lib/export/suggestions-pdf.js, foram
 * portados 1:1 e esperam esse formato).
 *
 * - Datas no horário de Brasília (AT TIME ZONE 'America/Sao_Paulo'); período
 *   por dia inteiro, `de`/`ate` em AAAA-MM-DD (a tela mostra DD/MM/AAAA).
 * - Intervalo por semana (segunda-feira) até 62 dias; por mês acima disso.
 * - Item oculto não entra em nada.
 * - Descrição de ERRO nunca sai daqui (pode ter dado de cliente) e ideia
 *   anônima vai sem autor.
 *
 * Acesso: reports:suggestions (Administrador sempre). Exportar PDF é na tela,
 * com reports:export e registro em /api/reports/export-log.
 */
export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TZ = 'America/Sao_Paulo';

function todaySp(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}
function addDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}

export async function GET(request: NextRequest) {
  const check = await assertCanViewSuggestionsReport();
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: permissionErrorStatus(check.error) });
  if (!canUseSuggestions(check.actor.role)) return NextResponse.json({ error: 'Disponível só para a equipe.' }, { status: 403 });

  const sp = request.nextUrl.searchParams;
  const today = todaySp();
  let to = sp.get('ate') || today;
  let from = sp.get('de') || '';
  if (!DATE_RE.test(to)) return NextResponse.json({ error: 'Data final inválida.' }, { status: 400 });

  try {
    if (!from) {
      const first = await query(`SELECT to_char(MIN(created_at) AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS d FROM public.suggestions WHERE NOT hidden`);
      from = first.rows[0]?.d || addDays(today, -29);
    }
    if (!DATE_RE.test(from)) return NextResponse.json({ error: 'Data inicial inválida.' }, { status: 400 });
    if (from > to) [from, to] = [to, from];
    const toExclusive = addDays(to, 1);
    const days = Math.round((Date.parse(`${toExclusive}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
    const unit = days <= 62 ? 'semana' : 'mes';

    // Limites do período como instantes: meia-noite de Brasília.
    const A = `($1::date::timestamp AT TIME ZONE '${TZ}')`;
    const B = `($2::date::timestamp AT TIME ZONE '${TZ}')`;
    const bucket = (col: string) => unit === 'mes'
      ? `to_char(${col} AT TIME ZONE '${TZ}', 'YYYY-MM')`
      : `to_char(date_trunc('week', ${col} AT TIME ZONE '${TZ}'), 'YYYY-MM-DD')`;
    const P = [from, toExclusive];
    const OPEN = SUGGESTION_OPEN_STATUSES;
    const ageDays = `EXTRACT(EPOCH FROM (now() - created_at)) / 86400`;

    const [
      snapshot, received, transitionsRes, leadRes, firstReviewRes, modules, topIdeas,
      delivered, participation, openBugs, cohort,
    ] = await Promise.all([
      // 0. retrato atual (todos os itens visíveis)
      query(`SELECT type, status, COUNT(*)::int AS n, COALESCE(SUM(votes_count), 0)::int AS votes
               FROM public.suggestions WHERE NOT hidden GROUP BY type, status`),
      // 1. recebidos no período, por intervalo
      query(`SELECT ${bucket('created_at')} AS k, type, COUNT(*)::int AS n
               FROM public.suggestions
              WHERE NOT hidden AND created_at >= ${A} AND created_at < ${B}
              GROUP BY 1, type`, P),
      // 2. mudanças de status no período (cada item conta uma vez por intervalo)
      query(`SELECT ${bucket('h.changed_at')} AS k, h.to_status AS status, s.type, COUNT(DISTINCT h.suggestion_id)::int AS n
               FROM public.suggestion_status_history h
               JOIN public.suggestions s ON s.id = h.suggestion_id
              WHERE NOT s.hidden AND h.to_status <> 'nova' AND h.changed_at >= ${A} AND h.changed_at < ${B}
              GROUP BY 1, h.to_status, s.type`, P),
      // 3. do pedido à entrega (dias), entregas do período que passaram pelo fluxo
      query(`WITH d AS (
               SELECT s.type, EXTRACT(EPOCH FROM (MAX(h.changed_at) - s.created_at)) / 86400 AS d
                 FROM public.suggestion_status_history h
                 JOIN public.suggestions s ON s.id = h.suggestion_id
                WHERE NOT s.hidden AND h.to_status = 'concluida' AND h.from_status IS NOT NULL
                  AND h.changed_at >= ${A} AND h.changed_at < ${B}
                GROUP BY s.id, s.type
             )
             SELECT
               percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE d >= 0) AS median,
               COUNT(*) FILTER (WHERE d >= 0)::int AS count,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE type = 'ideia') AS ideia,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE type = 'erro') AS erro
             FROM d`, P),
      // 4. até a primeira análise (dias), itens criados no período
      query(`WITH d AS (
               SELECT EXTRACT(EPOCH FROM (MIN(h.changed_at) - s.created_at)) / 86400 AS d
                 FROM public.suggestions s
                 JOIN public.suggestion_status_history h ON h.suggestion_id = s.id AND h.from_status IS NOT NULL
                WHERE NOT s.hidden AND s.created_at >= ${A} AND s.created_at < ${B}
                GROUP BY s.id
             )
             SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE d >= 0) AS median,
                    COUNT(*) FILTER (WHERE d >= 0)::int AS count
               FROM d`, P),
      // 5. por módulo
      query(`SELECT COALESCE(module, '') AS module, type,
                    COUNT(*) FILTER (WHERE created_at >= ${A} AND created_at < ${B})::int AS recebidos,
                    COUNT(*) FILTER (WHERE status = 'concluida' AND done_at >= ${A} AND done_at < ${B})::int AS entregues,
                    COUNT(*) FILTER (WHERE status = ANY($3::text[]))::int AS abertos,
                    COALESCE(SUM(votes_count) FILTER (WHERE status = ANY($3::text[])), 0)::int AS votos_abertos
               FROM public.suggestions WHERE NOT hidden GROUP BY 1, type`, [...P, OPEN]),
      // 6. ideias abertas mais votadas (independe do período)
      query(`SELECT id, number, title, COALESCE(module, '') AS module, votes_count AS votes, status, created_at
               FROM public.suggestions
              WHERE NOT hidden AND type = 'ideia' AND status = ANY($1::text[])
              ORDER BY votes_count DESC, created_at
              LIMIT 10`, [OPEN]),
      // 7. entregues no período (base do PDF de novidades). Descrição só de
      //    ideia; autor vazio quando anônima.
      query(`SELECT s.id, s.number, s.type, s.title, COALESCE(s.module, '') AS module, s.votes_count AS votes, s.done_at, s.created_at,
                    COALESCE(s.public_reply, '') AS public_reply,
                    CASE WHEN s.type = 'ideia' THEN s.description ELSE '' END AS description,
                    CASE WHEN s.anonymous THEN '' ELSE COALESCE(p.name, '') END AS author_name,
                    '' AS author_area
               FROM public.suggestions s
               LEFT JOIN public.profiles p ON p.id = s.author_id
              WHERE NOT s.hidden AND s.status = 'concluida' AND s.done_at >= ${A} AND s.done_at < ${B}
              ORDER BY (s.type = 'erro'), s.votes_count DESC, s.done_at DESC
              LIMIT 200`, P),
      // 8. participação no período. "Contas novas" = pessoas da equipe
      //    cadastradas no período (no site antigo era conta criada no site).
      query(`SELECT
               (SELECT COUNT(*) FROM public.suggestion_votes v JOIN public.suggestions s ON s.id = v.suggestion_id
                 WHERE NOT s.hidden AND v.created_at >= ${A} AND v.created_at < ${B})::int AS votos,
               (SELECT COUNT(DISTINCT v.user_id) FROM public.suggestion_votes v JOIN public.suggestions s ON s.id = v.suggestion_id
                 WHERE NOT s.hidden AND v.created_at >= ${A} AND v.created_at < ${B})::int AS votantes,
               (SELECT COUNT(DISTINCT COALESCE(author_id::text, 'i:' || id::text)) FROM public.suggestions
                 WHERE NOT hidden AND created_at >= ${A} AND created_at < ${B})::int AS autores,
               (SELECT COUNT(*) FROM public.profiles
                 WHERE role IN ('Administrador', 'Equipe', 'Time Interno') AND created_at >= ${A} AND created_at < ${B})::int AS contas_novas`, P),
      // 9. erros abertos por idade e impacto (situação de hoje)
      query(`SELECT CASE WHEN ${ageDays} < 7 THEN 'ate7'
                         WHEN ${ageDays} < 30 THEN 'ate30'
                         WHEN ${ageDays} < 90 THEN 'ate90' ELSE 'mais90' END AS faixa,
                    COALESCE(impact, '') AS impact, COUNT(*)::int AS n
               FROM public.suggestions
              WHERE NOT hidden AND type = 'erro' AND status = ANY($1::text[])
              GROUP BY 1, 2`, [OPEN]),
      // 10. coorte: recebido no período, pela situação atual de cada item
      query(`SELECT type, status, COUNT(*)::int AS n FROM public.suggestions
              WHERE NOT hidden AND created_at >= ${A} AND created_at < ${B}
              GROUP BY type, status`, P),
    ]);

    // Intervalos contínuos (inclui os vazios) para o gráfico não pular datas.
    const keys: string[] = [];
    if (unit === 'mes') {
      let [y, m] = from.split('-').map(Number);
      const [ty, tm] = to.split('-').map(Number);
      while (y < ty || (y === ty && m <= tm)) { keys.push(`${y}-${String(m).padStart(2, '0')}`); if (++m > 12) { m = 1; y++; } }
    } else {
      const dow = new Date(`${from}T12:00:00Z`).getUTCDay();
      for (let d = addDays(from, -((dow + 6) % 7)); d <= to; d = addDays(d, 7)) keys.push(d);
    }
    const series = keys.map(k => ({ k, recebidas_ideia: 0, recebidas_erro: 0, aprovadas: 0, entregues: 0, recusadas: 0, sem_acao: 0, analise: 0 }));
    const byKey = new Map(series.map(x => [x.k, x as any]));
    for (const row of received.rows) {
      const x = byKey.get(row.k);
      if (x) x[`recebidas_${row.type}`] += row.n;
    }
    const transitions: Record<string, number> = {};
    for (const row of transitionsRes.rows) {
      transitions[row.status] = (transitions[row.status] || 0) + row.n;
      const group = Object.keys(SUGGESTION_REPORT_GROUPS).find(g => SUGGESTION_REPORT_GROUPS[g].includes(row.status));
      const x = byKey.get(row.k);
      if (x && group && group in x) x[group] += row.n;
    }
    const num = (v: any) => (v === null || v === undefined ? null : Number(v));
    const lead = leadRes.rows[0] || {};
    const fr = firstReviewRes.rows[0] || {};
    const p = participation.rows[0] || {};

    return NextResponse.json({
      period: { from, to, unit, days },
      generated_at: new Date().toISOString(),
      groups: SUGGESTION_REPORT_GROUPS,
      snapshot: snapshot.rows,
      series,
      transitions,
      lead_time: { median: num(lead.median), count: Number(lead.count || 0), ideia: num(lead.ideia), erro: num(lead.erro) },
      first_review: { median: num(fr.median), count: Number(fr.count || 0) },
      modules: modules.rows,
      top_ideas: topIdeas.rows.map(r => ({ ...r, votes: Number(r.votes) })),
      delivered: delivered.rows.map(r => ({ ...r, votes: Number(r.votes) })),
      participation: { votos: p.votos || 0, votantes: p.votantes || 0, autores: p.autores || 0, contas_novas: p.contas_novas || 0 },
      open_bugs: openBugs.rows,
      cohort: cohort.rows,
    });
  } catch (err: any) {
    if (err?.code === '42P01') {
      return NextResponse.json({ error: 'Sugestões ainda não estão ativas neste ambiente (falta aplicar a migration).', code: 'not_available' }, { status: 503 });
    }
    console.error('[reports/suggestions]', err);
    return NextResponse.json({ error: 'Erro ao gerar o relatório.' }, { status: 500 });
  }
}
