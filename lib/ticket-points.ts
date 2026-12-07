// Pontuação e metas da avaliação de chamados (aba "Chamado" do Desempenho por Analista).
// Só regra e conta, sem banco: a leitura da configuração e os números vêm de
// lib/services/ticket-points-service.ts e lib/services/ticket-metrics-service.ts.

import { DEFAULT_GUT_CONFIG, GutConfig } from '@/lib/gut';

export interface TicketMetas {
  slaPct: number;                      // % dos chamados dentro do SLA (≥)
  primeiraRespostaMin: number;         // tempo de resposta ao cliente, em minutos (≤) — toda mensagem do cliente, não só a 1ª
  resolucaoPrimeiroContatoPct: number; // % Resolvido no Primeiro Contato (≥)
  backlogMax: number;                  // chamados abertos há mais que o limite (≤)
  reaberturaPct: number;               // % dos chamados fechados que foram reabertos (≤)
}

export interface TicketRegras {
  backlogHorasUteis: number; // a partir de quantas horas úteis aberto um chamado vira backlog
  amostraMinima: number;     // chamados mínimos para entrar no ranking
}

export interface TicketPontos {
  slaCumprido: number;
  slaDescumprido: number;
  primeiraRespostaNoPrazo: number;
  primeiraRespostaForaPrazo: number;
  resolvidoPrimeiroContato: number;
  backlog: number;   // por chamado em backlog
  reabertura: number; // por reabertura
}

export interface TicketInternoRegra {
  estrelasMinimas: number; // a partir de qual prioridade (estrelas) o ticket interno entra na regra
  diasUteis: number;      // dias úteis sem ficar Resolvido antes de sinalizar
  // Dias úteis sem NENHUMA interação (mensagem de uma pessoa, não conta log
  // automático) desde a criação, antes de alertar o responsável — pedido do
  // usuário, 2026-10-14. Independente de estrelas/prioridade (todo ticket com
  // responsável entra nesta regra), diferente de `diasUteis` acima (que é
  // sobre NÃO estar Resolvido, não sobre ausência de interação).
  diasSemInteracao: number;
}

export interface TicketConfigValues {
  metas: TicketMetas;
  regras: TicketRegras;
  pontos: TicketPontos;
  interno: TicketInternoRegra;
  // Matriz GUT do ticket interno (2026-12-04): carência, fator e teto do bônus
  // de espera, nota provisória de quem não tem GUT e faixas de sugestão de
  // estrelas. Mesma permissão da regra de 2 dias (internal:rules_config).
  gut: GutConfig;
}

export const DEFAULT_TICKET_CONFIG: TicketConfigValues = {
  // Valores de exemplo, com base em referências de mercado (ver docs no PR): SLA 90% (só 32% das equipes
  // cumprem o próprio SLA de forma consistente), 1ª resposta 60 min (mediana de mercado ~1 h), resolução no
  // 1º contato 70% (média do setor), reabertura 5% (estimativa), backlog 20 (depende do tamanho da equipe).
  metas: { slaPct: 90, primeiraRespostaMin: 60, resolucaoPrimeiroContatoPct: 70, backlogMax: 20, reaberturaPct: 5 },
  regras: { backlogHorasUteis: 48, amostraMinima: 10 },
  pontos: { slaCumprido: 10, slaDescumprido: -15, primeiraRespostaNoPrazo: 5, primeiraRespostaForaPrazo: -5, resolvidoPrimeiroContato: 10, backlog: -2, reabertura: -10 },
  interno: { estrelasMinimas: 2, diasUteis: 2, diasSemInteracao: 2 },
  gut: { ...DEFAULT_GUT_CONFIG },
};

// Campos da configuração, na ordem da tela. A chave "grupo.campo" é usada no histórico.
export const TICKET_CONFIG_FIELDS: { grupo: keyof TicketConfigValues; campo: string; label: string; tipo: 'meta' | 'regra' | 'ponto'; referencia: string }[] = [
  { grupo: 'metas', campo: 'slaPct', label: 'Chamados dentro do SLA (%)', tipo: 'meta', referencia: 'Valor de exemplo: 90%. Só cerca de um terço das equipes cumpre o SLA de forma consistente.' },
  { grupo: 'metas', campo: 'primeiraRespostaMin', label: 'Tempo de resposta ao cliente (min)', tipo: 'meta', referencia: 'Valor de exemplo: 60 min. Vale para TODA mensagem do cliente, não só a 1ª (2026-10-08).' },
  { grupo: 'metas', campo: 'resolucaoPrimeiroContatoPct', label: '% Resolvido no Primeiro Contato', tipo: 'meta', referencia: 'Valor de exemplo: 70%. Média do setor de suporte; 80% é padrão de excelência.' },
  { grupo: 'metas', campo: 'backlogMax', label: 'Backlog máximo (chamados)', tipo: 'meta', referencia: 'Valor de exemplo: 20. Ajuste ao tamanho da equipe.' },
  { grupo: 'metas', campo: 'reaberturaPct', label: 'Reabertura máxima (%)', tipo: 'meta', referencia: 'Valor de exemplo: 5%. Estimativa; não encontrei benchmark confiável.' },
  { grupo: 'regras', campo: 'backlogHorasUteis', label: 'Backlog a partir de (horas úteis)', tipo: 'regra', referencia: 'Regra de negócio: 48 horas úteis (seg a sex, 8h às 18h).' },
  { grupo: 'regras', campo: 'amostraMinima', label: 'Chamados mínimos para o ranking', tipo: 'regra', referencia: 'Abaixo disso, o analista aparece fora do ranking.' },
  { grupo: 'pontos', campo: 'slaCumprido', label: 'SLA cumprido (por chamado)', tipo: 'ponto', referencia: 'Chamado concluído dentro do prazo do SLA da prioridade.' },
  { grupo: 'pontos', campo: 'slaDescumprido', label: 'SLA descumprido (por chamado)', tipo: 'ponto', referencia: 'Chamado concluído depois do prazo, ou ainda aberto com o prazo vencido.' },
  { grupo: 'pontos', campo: 'primeiraRespostaNoPrazo', label: '1ª resposta dentro da meta (por chamado)', tipo: 'ponto', referencia: 'Primeira resposta da equipe até a meta, depois de um comentário do cliente.' },
  { grupo: 'pontos', campo: 'primeiraRespostaForaPrazo', label: '1ª resposta fora da meta (por chamado)', tipo: 'ponto', referencia: 'Primeira resposta da equipe depois da meta.' },
  { grupo: 'pontos', campo: 'resolvidoPrimeiroContato', label: 'Nasce resolvido (por chamado)', tipo: 'ponto', referencia: 'Chamado que nasce já resolvido.' },
  { grupo: 'pontos', campo: 'backlog', label: 'Em backlog (por chamado)', tipo: 'ponto', referencia: 'Por chamado aberto além do limite de horas úteis. Valor de exemplo: −2.' },
  { grupo: 'pontos', campo: 'reabertura', label: 'Reaberto (por reabertura)', tipo: 'ponto', referencia: 'Por reabertura de chamado já concluído.' },
  { grupo: 'interno', campo: 'estrelasMinimas', label: 'Prioridade mínima para a regra de 2 dias (1 Baixa a 4 Urgente)', tipo: 'regra', referencia: 'Ticket com prioridade a partir deste nível entra na regra (na tela: Baixa = 0 estrelas, Média = 1, Alta = 2, Urgente = 3). Padrão: 2 (Média).' },
  { grupo: 'interno', campo: 'diasUteis', label: 'Dias úteis até ser marcado Resolvido', tipo: 'regra', referencia: 'Dias úteis sem Resolvido antes de sinalizar o ticket. Padrão: 2 dias (horário comercial, 8h às 18h).' },
  { grupo: 'gut', campo: 'carenciaDias', label: 'GUT: carência (dias úteis sem bônus)', tipo: 'regra', referencia: 'Enquanto o ticket está há até este número de dias úteis no desenvolvimento, a espera não soma pontos. Padrão: 5.' },
  { grupo: 'gut', campo: 'fatorPorDia', label: 'GUT: pontos por dia útil depois da carência', tipo: 'regra', referencia: 'Quanto a espera soma por dia útil depois da carência. Padrão: 1.' },
  { grupo: 'gut', campo: 'tetoBonus', label: 'GUT: teto do bônus de espera', tipo: 'regra', referencia: 'Máximo que a espera pode somar. Impede que a idade sozinha passe um ticket trivial à frente de uma emergência. Padrão: 75.' },
  { grupo: 'gut', campo: 'notaProvisoria', label: 'GUT: nota provisória de ticket sem GUT', tipo: 'regra', referencia: 'Nota usada na fila para ticket ainda sem GUT (marcado como "sem GUT"). Padrão: 27 (3 × 3 × 3).' },
  { grupo: 'gut', campo: 'faixa3Estrelas', label: 'GUT: sugere 3 estrelas a partir de', tipo: 'regra', referencia: 'Só sugestão na tela; a estrela nunca muda sozinha. Padrão: 64.' },
  { grupo: 'gut', campo: 'faixa2Estrelas', label: 'GUT: sugere 2 estrelas a partir de', tipo: 'regra', referencia: 'Padrão: 27.' },
  { grupo: 'gut', campo: 'faixa1Estrela', label: 'GUT: sugere 1 estrela a partir de', tipo: 'regra', referencia: 'Abaixo deste valor, sugere 0 estrelas. Padrão: 8.' },
  { grupo: 'interno', campo: 'diasSemInteracao', label: 'Dias úteis sem interação inicial', tipo: 'regra', referencia: 'Dias úteis sem nenhuma mensagem no ticket antes de alertar o responsável e sinalizar no Dashboard. Padrão: 2 dias (horário comercial, 8h às 18h). Vale para qualquer prioridade.' },
];

function numeroOu(v: unknown, padrao: number): number {
  // Campo ausente vira o padrão. Antes, undefined virava '' e depois 0 (Number('') === 0),
  // e uma configuração sem o grupo interno ficava com 0 dias e 0 estrelas em silêncio.
  if (v === undefined || v === null || v === '') return padrao;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : padrao;
}

// Preenche o que faltar com o padrão: uma configuração antiga ou parcial nunca quebra o cálculo.
export function normalizeTicketConfig(raw: unknown): TicketConfigValues {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown>>;
  const out = {} as TicketConfigValues;
  for (const grupo of ['metas', 'regras', 'pontos', 'interno', 'gut'] as const) {
    const padroes = DEFAULT_TICKET_CONFIG[grupo] as unknown as Record<string, number>;
    const atual = (src[grupo] ?? {}) as Record<string, unknown>;
    const linha: Record<string, number> = {};
    for (const campo of Object.keys(padroes)) linha[campo] = numeroOu(atual[campo], padroes[campo]);
    (out as unknown as Record<string, unknown>)[grupo] = linha;
  }
  return out;
}

// Valida antes de gravar. Nada de valor inválido caindo silenciosamente no padrão.
export function validateTicketConfigInput(input: unknown): { ok: true; value: TicketConfigValues } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Configuração inválida.' };
  const src = input as Record<string, Record<string, unknown>>;
  for (const f of TICKET_CONFIG_FIELDS) {
    const raw = src[f.grupo]?.[f.campo];
    const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(',', '.'));
    if (raw === undefined || raw === null || raw === '' || !Number.isFinite(n)) {
      return { ok: false, error: `Valor inválido em "${f.label}".` };
    }
    if (f.tipo === 'meta' && (n < 0 || (f.campo.endsWith('Pct') && n > 100))) {
      return { ok: false, error: `"${f.label}" precisa estar entre 0 e 100.` };
    }
    if (f.campo === 'estrelasMinimas' && (!Number.isInteger(n) || n < 1 || n > 4)) {
      return { ok: false, error: `"${f.label}" precisa ser um número inteiro de 1 a 4.` };
    }
    if ((f.campo === 'diasUteis' || f.campo === 'diasSemInteracao') && (!Number.isInteger(n) || n < 0)) {
      return { ok: false, error: `"${f.label}" precisa ser um número inteiro, sem negativo.` };
    }
    if (f.grupo === 'gut') {
      if (n < 0) return { ok: false, error: `"${f.label}" não pode ser negativo.` };
      if (f.campo === 'carenciaDias' && !Number.isInteger(n)) return { ok: false, error: `"${f.label}" precisa ser um número inteiro.` };
      if ((f.campo === 'notaProvisoria' || f.campo.startsWith('faixa')) && (!Number.isInteger(n) || n < 1 || n > 125)) {
        return { ok: false, error: `"${f.label}" precisa ser um número inteiro de 1 a 125.` };
      }
    }
    if (f.campo === 'primeiraRespostaMin' || f.campo === 'backlogMax' || f.campo === 'backlogHorasUteis' || f.campo === 'amostraMinima') {
      if (n < 0) return { ok: false, error: `"${f.label}" não pode ser negativo.` };
    }
  }
  const gut = (src.gut ?? {}) as Record<string, unknown>;
  const f3 = Number(gut.faixa3Estrelas), f2 = Number(gut.faixa2Estrelas), f1 = Number(gut.faixa1Estrela);
  if (!(f3 > f2 && f2 > f1)) {
    return { ok: false, error: 'As faixas de sugestão do GUT precisam ser decrescentes: 3 estrelas > 2 estrelas > 1 estrela.' };
  }
  return { ok: true, value: normalizeTicketConfig(input) };
}

export interface TicketConfigChange { campo: string; de: number | null; para: number | null }

// Diferença campo a campo. Só o que mudou entra no histórico.
export function diffTicketConfig(antes: TicketConfigValues, depois: TicketConfigValues): TicketConfigChange[] {
  const out: TicketConfigChange[] = [];
  for (const f of TICKET_CONFIG_FIELDS) {
    const de = (antes[f.grupo] as unknown as Record<string, number>)[f.campo];
    const para = (depois[f.grupo] as unknown as Record<string, number>)[f.campo];
    if (de !== para) out.push({ campo: `${f.grupo}.${f.campo}`, de, para });
  }
  return out;
}

export function labelDoCampo(chave: string): string {
  const f = TICKET_CONFIG_FIELDS.find(x => `${x.grupo}.${x.campo}` === chave);
  return f ? f.label : chave;
}

// Contagens por analista, como vêm do banco (ver ticket-metrics-service).
export interface TicketCounts {
  slaOk: number;
  slaMiss: number;
  frNoPrazo: number;
  frForaPrazo: number;
  nasceramResolvidos: number;
  backlog: number;
  reaberturas: number;
}

export interface TicketPointsBreakdown {
  sla: number;
  primeiraResposta: number;
  resolvidoPrimeiroContato: number;
  backlog: number;
  reabertura: number;
  total: number;
}

export function computeTicketPoints(c: TicketCounts, p: TicketPontos): TicketPointsBreakdown {
  // SLA removido do TOTAL por enquanto (pedido do usuário, 2026-11-16, logo
  // depois de mudar o próprio cálculo de vencimento do SLA de chamado pra
  // dias úteis — ver lib/sla.ts): chamado com SLA vencido (aberto ou
  // fechado) não deve mais impactar a pontuação do analista, até reavaliar
  // com a nova régua. Continua CALCULADO (nada se perde) — só não entra na
  // soma. Pra reativar: somar `sla` de volta no `total` abaixo.
  const sla = c.slaOk * p.slaCumprido + c.slaMiss * p.slaDescumprido;
  const primeiraResposta = c.frNoPrazo * p.primeiraRespostaNoPrazo + c.frForaPrazo * p.primeiraRespostaForaPrazo;
  const resolvidoPrimeiroContato = c.nasceramResolvidos * p.resolvidoPrimeiroContato;
  const backlog = c.backlog * p.backlog;
  const reabertura = c.reaberturas * p.reabertura;
  return { sla, primeiraResposta, resolvidoPrimeiroContato, backlog, reabertura, total: primeiraResposta + resolvidoPrimeiroContato + backlog + reabertura };
}
