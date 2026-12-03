// Estrelas de prioridade (2026-12-03, pedido do usuário): 3 estrelas, não 4.
// Os NÍVEIS continuam os mesmos 4 de sempre — Baixa, Média, Alta, Urgente
// (chamado grava o rótulo; ticket interno grava 1-4) —, só o desenho mudou:
// Baixa = 0 estrelas, Média = 1, Alta = 2, Urgente = 3. Por isso nenhum dado
// gravado precisou mudar, e SLA, filtros e API seguem lendo o nível.

export const PRIORITY_LEVEL_LABELS = ['Baixa', 'Média', 'Alta', 'Urgente'] as const;

/** As 3 posições de estrela desenhadas na tela. */
export const PRIORITY_STAR_SLOTS = [1, 2, 3] as const;

/** Nível 1-4 → estrelas acesas 0-3. */
export function starsForPriorityLevel(level: number | null | undefined): number {
  const n = Number(level) || 1;
  return Math.min(3, Math.max(0, n - 1));
}

/** Rótulo do chamado (Baixa..Urgente) → estrelas acesas 0-3. */
export function starsForPriorityLabel(label: string | null | undefined): number {
  return starsForPriorityLevel(PRIORITY_LEVEL_LABELS.indexOf(label as any) + 1);
}

/**
 * Clique na estrela `star` (1-3) → novo nível 1-4. Clicar na estrela que já é
 * a última acesa apaga essa estrela — é o único jeito de chegar a 0 estrelas
 * (Baixa) com o mouse.
 */
export function priorityLevelAfterStarClick(currentLevel: number | null | undefined, star: number): number {
  return starsForPriorityLevel(currentLevel) === star ? star : star + 1;
}

/** Texto para leitor de tela / dica: "Média (1 de 3 estrelas)". */
export function priorityStarsTitle(level: number | null | undefined): string {
  const stars = starsForPriorityLevel(level);
  return `${PRIORITY_LEVEL_LABELS[stars]} (${stars} de 3 estrelas)`;
}
