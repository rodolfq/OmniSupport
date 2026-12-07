import { test, expect, APIRequestContext } from '@playwright/test';
import { TEST_USERS, TEST_PASSWORD } from '../fixtures/users';

// Matriz GUT (2026-12-04): só quem tem internal:gut_manage (perfis Suporte e
// Supervisão da equipe Suporte, e o Administrador) define, altera ou remove o
// GUT. A checagem vem ANTES de qualquer outra validação da ação set-gut, então
// basta um id qualquer para provar a recusa.

async function loginAs(request: APIRequestContext, email: string) {
  const res = await request.post('/api/auth/login', { data: { email, password: TEST_PASSWORD } });
  expect(res.ok(), `login falhou para ${email}: ${await res.text()}`).toBeTruthy();
}

for (const key of ['equipe', 'timeInterno'] as const) {
  test(`${TEST_USERS[key].role} sem a permissão do GUT recebe 403 ao definir GUT`, async ({ request }) => {
    await loginAs(request, TEST_USERS[key].email);
    const res = await request.post('/api/internal-tickets', {
      data: { action: 'set-gut', id: '00000000-0000-4000-8000-000000000000', gut: { g: 3, u: 3, t: 3 } },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).code).toBe('gut_forbidden');
  });

  test(`${TEST_USERS[key].role} sem a permissão do GUT recebe 403 ao remover GUT`, async ({ request }) => {
    await loginAs(request, TEST_USERS[key].email);
    const res = await request.post('/api/internal-tickets', {
      data: { action: 'set-gut', id: '00000000-0000-4000-8000-000000000000', gut: null, reason: 'teste' },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).code).toBe('gut_forbidden');
  });
}

test('sem sessão retorna 401', async ({ request }) => {
  const res = await request.post('/api/internal-tickets', {
    data: { action: 'set-gut', id: 'x', gut: { g: 1, u: 1, t: 1 } },
    headers: { cookie: '' },
  });
  expect(res.status()).toBe(401);
});
