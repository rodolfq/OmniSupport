// Sugestões e relatos de erro dentro do SSX Desk (2026-12-11). Regras portadas
// do site externo de Sugestões (implementação de referência em src/worker.js),
// agora nativas: Postgres, sessão e anexos do próprio Desk.
//
// Client-safe (sem 'pg'): usado pelas telas e pelas rotas.

export type SuggestionType = 'ideia' | 'erro';

// Módulos do Desk. Lista da referência adaptada aos nomes daqui ("Tickets
// Internos", "Chat Interno", "Giro de Atendimento") e sem "Agente de IA"
// (removido em 2026-12-04). Gravado como texto, sem CHECK no banco: dá para
// mudar a lista sem migration — item antigo com módulo que saiu da lista
// continua aparecendo com o nome gravado.
export const SUGGESTION_MODULES = [
  'Chamados',
  'Tickets Internos',
  'Chat e WhatsApp',
  'Chat Interno',
  'Portal do cliente',
  'Painel e relatórios',
  'Equipe e filas',
  'Giro de Atendimento',
  'Automações',
  'Notificações',
  'Configurações',
  'Outro',
] as const;

// group: aberta → recebe votos | andamento → em processo | incluida → entrou
// no sistema (vira "novidade") | encerrada → resultado final sem entrega.
export const SUGGESTION_STATUSES: { id: string; label: string; labelErro?: string; group: 'aberta' | 'andamento' | 'incluida' | 'encerrada'; only?: SuggestionType }[] = [
  { id: 'nova', label: 'Nova', group: 'aberta' },
  { id: 'em_analise', label: 'Em análise', group: 'andamento' },
  { id: 'planejada', label: 'Planejada', group: 'andamento' },
  { id: 'em_desenvolvimento', label: 'Em desenvolvimento', group: 'andamento' },
  { id: 'concluida', label: 'Incluído no sistema', labelErro: 'Corrigido', group: 'incluida' },
  { id: 'ja_existia', label: 'Já existe no sistema', group: 'encerrada' },
  { id: 'nao_era_erro', label: 'Não era um erro', group: 'encerrada', only: 'erro' },
  { id: 'nao_sera_feito', label: 'Não será feito', group: 'encerrada' },
  { id: 'cancelado', label: 'Cancelado', group: 'encerrada' },
  { id: 'duplicada', label: 'Duplicada', group: 'encerrada' },
];
export const SUGGESTION_STATUS_IDS = SUGGESTION_STATUSES.map(s => s.id);
// Só estes recebem voto (409 nos demais).
export const SUGGESTION_OPEN_STATUSES = SUGGESTION_STATUSES.filter(s => s.group === 'aberta' || s.group === 'andamento').map(s => s.id);
export const SUGGESTION_STATUS_GROUPS: Record<string, string[]> = {
  abertas: SUGGESTION_OPEN_STATUSES,
  andamento: SUGGESTION_STATUSES.filter(s => s.group === 'andamento').map(s => s.id),
  incluidas: ['concluida'],
  encerradas: SUGGESTION_STATUSES.filter(s => s.group === 'encerrada').map(s => s.id),
};

export const SUGGESTION_PRIORITIES = [
  { id: 'baixa', label: 'Baixa' },
  { id: 'media', label: 'Média' },
  { id: 'alta', label: 'Alta' },
  { id: 'critica', label: 'Crítica' },
];
export const SUGGESTION_PRIORITY_IDS = SUGGESTION_PRIORITIES.map(p => p.id);

export const SUGGESTION_IMPACTS = [
  { id: 'baixo', label: 'Baixo', hint: 'Incomoda, mas dá para trabalhar' },
  { id: 'medio', label: 'Médio', hint: 'Atrapalha o trabalho' },
  { id: 'alto', label: 'Alto', hint: 'Impede o trabalho' },
];
export const SUGGESTION_IMPACT_IDS = SUGGESTION_IMPACTS.map(i => i.id);

export const SUGGESTION_LIMITS = {
  title: 140,
  description: 8000,
  links: 10,
  attachments: 10,
  publicReply: 4000,
  internalNote: 8000,
} as const;

// Grupos de resultado dos relatórios. "Sem ação" separa o que não é recusa
// (já existia, duplicada, não era erro) para não inflar as recusas.
export const SUGGESTION_REPORT_GROUPS: Record<string, string[]> = {
  novas: ['nova'],
  analise: ['em_analise'],
  aprovadas: ['planejada', 'em_desenvolvimento'],
  entregues: ['concluida'],
  recusadas: ['nao_sera_feito', 'cancelado'],
  sem_acao: ['ja_existia', 'duplicada', 'nao_era_erro'],
};

export function suggestionStatusLabel(status: string, type?: SuggestionType | string): string {
  const s = SUGGESTION_STATUSES.find(x => x.id === status);
  if (!s) return status;
  return type === 'erro' && s.labelErro ? s.labelErro : s.label;
}

// Status oferecidos para um tipo ("Não era um erro" só para Erro).
export function suggestionStatusOptions(type: SuggestionType | string) {
  return SUGGESTION_STATUSES.filter(s => !s.only || s.only === type);
}

const TEAM_ROLES = ['Administrador', 'Equipe', 'Time Interno'];

/**
 * ÚNICA regra de quem usa a aba Sugestões (enviar, votar, ver "Minhas"):
 * quem enxerga a tela Novidades — hoje, a equipe interna (decisão do usuário,
 * 2026-12-11). Usada pela tela e por todas as rotas. Para abrir a clientes no
 * futuro, é esta função que muda.
 */
export function canUseSuggestions(role: string | null | undefined): boolean {
  return !!role && TEAM_ROLES.includes(role);
}

export function suggestionNumberLabel(n: number | string | null | undefined): string {
  return `#${n ?? ''}`;
}
