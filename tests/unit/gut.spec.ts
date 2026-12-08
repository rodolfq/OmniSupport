import { test, expect } from '@playwright/test';
import {
  DEFAULT_GUT_CONFIG, GutConfig, parseGutInput, gutScore, ageBonus, suggestedStarsForGut,
  weekdayMsBetween, weekdayMidnightsBetween, DAY_MS, computeDevWait, DevWaitInput, parseQueueMoveNote,
  rankTickets, RankInput, scoreTicket, explainPriority, positionLabel,
} from '../../lib/gut';

// Testes de lógica pura da matriz GUT (lib/gut.ts) — sem servidor nem banco.
// Rodar: npm run test:unit (playwright.unit.config.ts).

const cfg: GutConfig = { ...DEFAULT_GUT_CONFIG };

// Datas em horário de Brasília (UTC-3 fixo). 2026-11-02 é uma segunda-feira.
const brt = (iso: string) => new Date(`${iso}-03:00`);

test.describe('nota GUT', () => {
  test('nota = G × U × T', () => {
    expect(gutScore({ g: 2, u: 2, t: 2 })).toBe(8);
    expect(gutScore({ g: 5, u: 5, t: 5 })).toBe(125);
    expect(gutScore({ g: 1, u: 1, t: 1 })).toBe(1);
  });

  test('três notas juntas ou nenhuma, inteiras de 1 a 5', () => {
    expect(parseGutInput(null)).toEqual({ ok: true, value: null });
    expect(parseGutInput({})).toEqual({ ok: true, value: null });
    expect(parseGutInput({ g: 3, u: 4, t: 5 })).toEqual({ ok: true, value: { g: 3, u: 4, t: 5 } });
    expect(parseGutInput({ g: '3', u: '4', t: '5' })).toEqual({ ok: true, value: { g: 3, u: 4, t: 5 } });
    expect(parseGutInput({ g: 3, u: 4 }).ok).toBe(false);
    expect(parseGutInput({ g: 0, u: 4, t: 5 }).ok).toBe(false);
    expect(parseGutInput({ g: 6, u: 4, t: 5 }).ok).toBe(false);
    expect(parseGutInput({ g: 2.5, u: 4, t: 5 }).ok).toBe(false);
    expect(parseGutInput('8').ok).toBe(false);
  });

  test('sugestão de estrelas pelas faixas padrão', () => {
    expect(suggestedStarsForGut(125, cfg)).toBe(3);
    expect(suggestedStarsForGut(64, cfg)).toBe(3);
    expect(suggestedStarsForGut(63, cfg)).toBe(2);
    expect(suggestedStarsForGut(27, cfg)).toBe(2);
    expect(suggestedStarsForGut(26, cfg)).toBe(1);
    expect(suggestedStarsForGut(8, cfg)).toBe(1);
    expect(suggestedStarsForGut(7, cfg)).toBe(0);
  });
});

test.describe('bônus de espera', () => {
  test('zero dentro da carência, linear depois, para no teto', () => {
    expect(ageBonus(0, cfg)).toBe(0);
    expect(ageBonus(5, cfg)).toBe(0);
    expect(ageBonus(6, cfg)).toBe(1);
    expect(ageBonus(63, cfg)).toBe(58);
    expect(ageBonus(80, cfg)).toBe(75);
    expect(ageBonus(500, cfg)).toBe(75);
  });

  test('respeita fator e teto configurados', () => {
    const c = { ...cfg, carenciaDias: 2, fatorPorDia: 0.5, tetoBonus: 10 };
    expect(ageBonus(2, c)).toBe(0);
    expect(ageBonus(4, c)).toBe(1);
    expect(ageBonus(7, c)).toBe(2.5);
    expect(ageBonus(100, c)).toBe(10);
  });
});

test.describe('dias úteis', () => {
  test('conta só segunda a sexta no horário de Brasília', () => {
    // Segunda 00h → segunda seguinte 00h = 5 dias úteis.
    expect(weekdayMsBetween(brt('2026-11-02T00:00:00'), brt('2026-11-09T00:00:00'))).toBe(5 * DAY_MS);
    // Sexta 18h → segunda 09h: 6h de sexta + 9h de segunda.
    expect(weekdayMsBetween(brt('2026-11-06T18:00:00'), brt('2026-11-09T09:00:00'))).toBe(15 * 60 * 60 * 1000);
    // Só fim de semana.
    expect(weekdayMsBetween(brt('2026-11-07T00:00:00'), brt('2026-11-09T00:00:00'))).toBe(0);
  });
});

const DEV = 'q-dev';
const SUP = 'q-suporte';
const baseWait = (over: Partial<DevWaitInput>): DevWaitInput => ({
  createdAt: brt('2026-11-02T00:00:00'),
  now: brt('2026-11-23T00:00:00'), // 3 semanas depois
  periods: [],
  queueMoves: [],
  currentQueueId: DEV,
  isDevQueueId: id => id === DEV,
  isDevQueueName: n => n.startsWith('Desenvolvimento'),
  modeFor: s => (s === 'Em Espera' ? 'pause' : s === 'Homologação' ? 'exclude' : 'count'),
  queueHistorySince: brt('2026-11-17T00:00:00'),
  ...over,
});

test.describe('espera no desenvolvimento', () => {
  test('conta da 1ª chegada, sem o tempo em espera e fora do desenvolvimento', () => {
    const r = computeDevWait(baseWait({
      periods: [
        // 1ª semana no suporte (não conta, ainda não chegou)
        { status: 'Novo', subStatus: null, queueId: SUP, startedAt: brt('2026-11-02T00:00:00'), endedAt: brt('2026-11-09T00:00:00') },
        // 2ª semana no desenvolvimento, metade em espera
        { status: 'Em Andamento', subStatus: null, queueId: DEV, startedAt: brt('2026-11-09T00:00:00'), endedAt: brt('2026-11-11T00:00:00') },
        { status: 'Em Espera', subStatus: 'Aguardando Suporte', queueId: DEV, startedAt: brt('2026-11-11T00:00:00'), endedAt: brt('2026-11-16T00:00:00') },
        // 3ª semana: volta ao suporte (não conta) e depois ao desenvolvimento
        { status: 'Em Andamento', subStatus: null, queueId: SUP, startedAt: brt('2026-11-16T00:00:00'), endedAt: brt('2026-11-18T00:00:00') },
        { status: 'Em Andamento', subStatus: null, queueId: DEV, startedAt: brt('2026-11-18T00:00:00'), endedAt: null },
      ],
    }));
    expect(r.arrivalAt?.toISOString()).toBe(brt('2026-11-09T00:00:00').toISOString());
    expect(r.estimated).toBe(false);
    // 2 dias (seg-ter) + 3 dias (qua-sex da 3ª semana) = 5.
    expect(r.businessDays).toBe(5);
  });

  test('sem registro de chegada: usa a abertura e marca como estimada', () => {
    const r = computeDevWait(baseWait({
      periods: [{ status: 'Novo', subStatus: null, queueId: DEV, startedAt: brt('2026-11-24T00:00:00'), endedAt: null }],
      now: brt('2026-11-30T00:00:00'),
    }));
    expect(r.arrivalAt?.toISOString()).toBe(brt('2026-11-02T00:00:00').toISOString());
    expect(r.estimated).toBe(true);
    // 02/11 (seg) a 24/11 (ter) sem registro = 16 dias úteis; 24/11 a 30/11 (seg) = 4.
    expect(r.businessDays).toBe(20);
  });

  test('chegada pelas notas de troca de fila antes do registro de status', () => {
    const r = computeDevWait(baseWait({
      queueMoves: [{ at: brt('2026-11-04T00:00:00'), from: 'Suporte', to: 'Desenvolvimento - Web' }],
      periods: [{ status: 'Novo', subStatus: null, queueId: DEV, startedAt: brt('2026-11-09T00:00:00'), endedAt: null }],
      now: brt('2026-11-16T00:00:00'),
    }));
    expect(r.arrivalAt?.toISOString()).toBe(brt('2026-11-04T00:00:00').toISOString());
    expect(r.estimated).toBe(false);
    expect(r.businessDays).toBe(8);
  });

  test('conta pela virada de dia (00h), não por 24h corridas', () => {
    // seg 15h -> ter 10h: 19h corridas, mas já virou para terça = 1.
    expect(weekdayMidnightsBetween(brt('2026-12-07T15:39:00'), brt('2026-12-08T10:00:00'))).toBe(1);
    // mesmo dia = 0.
    expect(weekdayMidnightsBetween(brt('2026-12-07T08:00:00'), brt('2026-12-07T23:59:00'))).toBe(0);
    // sex 17h -> seg 9h: só a virada para segunda conta.
    expect(weekdayMidnightsBetween(brt('2026-12-04T17:00:00'), brt('2026-12-07T09:00:00'))).toBe(1);
    // fim de semana inteiro sem chegar a segunda = 0.
    expect(weekdayMidnightsBetween(brt('2026-12-05T10:00:00'), brt('2026-12-06T23:00:00'))).toBe(0);
    const r = computeDevWait(baseWait({
      createdAt: brt('2026-12-07T10:50:00'),
      now: brt('2026-12-08T09:40:00'),
      currentQueueId: DEV,
      periods: [
        { status: 'Novo', subStatus: null, queueId: SUP, startedAt: brt('2026-12-07T10:50:00'), endedAt: brt('2026-12-07T15:39:00') },
        { status: 'Em Andamento', subStatus: null, queueId: DEV, startedAt: brt('2026-12-07T15:39:00'), endedAt: null },
      ],
    }));
    expect(r.businessDays).toBe(1);
  });

  test('nunca chegou ao desenvolvimento: sem espera', () => {
    const r = computeDevWait(baseWait({
      currentQueueId: SUP,
      periods: [{ status: 'Novo', subStatus: null, queueId: SUP, startedAt: brt('2026-11-02T00:00:00'), endedAt: null }],
    }));
    expect(r).toEqual({ arrivalAt: null, estimated: false, businessDays: 0 });
  });

  test('lê a nota automática de troca de fila', () => {
    expect(parseQueueMoveNote('Alterações realizadas\nSuporte → Desenvolvimento - Web (Fila)'))
      .toEqual({ from: 'Suporte', to: 'Desenvolvimento - Web' });
    expect(parseQueueMoveNote('Alterações realizadas\nNovo → Em Andamento (Status)')).toBeNull();
  });
});

const item = (over: Partial<RankInput> & { id: string; number: number }): RankInput => ({
  priorityLevel: 3, gut: null, businessDays: 0, arrivalAt: brt('2026-11-02T00:00:00'), ...over,
});

test.describe('ordem da fila', () => {
  test('exemplo da especificação: GUT 8 + 58 pela espera = 66', () => {
    const s = scoreTicket(item({ id: 'a', number: 1, gut: { g: 2, u: 2, t: 2 }, businessDays: 63 }), cfg);
    expect(s.priority).toBe(66);
    expect(explainPriority({ ...s, gut: { g: 2, u: 2, t: 2 }, businessDays: 63 }, cfg))
      .toBe('Prioridade 66 = GUT 8 (G2 · U2 · T2) + 58 pela espera (63 dias úteis na fila)');
    expect(positionLabel(2, 10, 2)).toBe('2º de 10 em 2 estrelas');
  });

  test('sem GUT entra com a nota provisória', () => {
    const s = scoreTicket(item({ id: 'a', number: 1 }), cfg);
    expect(s.provisional).toBe(true);
    expect(s.baseScore).toBe(27);
  });

  test('estrelas primeiro: GUT alto nunca passa uma estrela a mais', () => {
    const r = rankTickets([
      item({ id: 'baixo', number: 1, priorityLevel: 2, gut: { g: 5, u: 5, t: 5 }, businessDays: 200 }),
      item({ id: 'alto', number: 2, priorityLevel: 3, gut: { g: 1, u: 1, t: 1 } }),
    ], cfg);
    expect(r.map(x => x.id)).toEqual(['alto', 'baixo']);
    expect(r.map(x => `${x.position}/${x.positionOf}`)).toEqual(['1/1', '1/1']);
  });

  test('mesma estrela: maior prioridade primeiro', () => {
    const r = rankTickets([
      item({ id: 'a', number: 1, gut: { g: 2, u: 2, t: 2 } }),
      item({ id: 'b', number: 2, gut: { g: 4, u: 4, t: 4 } }),
      item({ id: 'c', number: 3, gut: { g: 2, u: 2, t: 2 }, businessDays: 63 }),
    ], cfg);
    expect(r.map(x => x.id)).toEqual(['c', 'b', 'a']); // 66, 64, 8
    expect(r.map(x => x.position)).toEqual([1, 2, 3]);
  });

  test('empate de prioridade: chegou antes primeiro, depois o menor número', () => {
    const r = rankTickets([
      item({ id: 'tarde', number: 1, gut: { g: 3, u: 3, t: 3 }, arrivalAt: brt('2026-11-05T00:00:00') }),
      item({ id: 'cedo-num-alto', number: 9, gut: { g: 3, u: 3, t: 3 }, arrivalAt: brt('2026-11-03T00:00:00') }),
      item({ id: 'cedo-num-baixo', number: 4, gut: { g: 3, u: 3, t: 3 }, arrivalAt: brt('2026-11-03T00:00:00') }),
    ], cfg);
    expect(r.map(x => x.id)).toEqual(['cedo-num-baixo', 'cedo-num-alto', 'tarde']);
  });
});
