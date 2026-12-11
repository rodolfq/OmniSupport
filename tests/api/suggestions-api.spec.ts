import { test, expect, APIRequestContext, request as playwrightRequest } from '@playwright/test';
import { TEST_USERS, TEST_PASSWORD, type TestUserKey } from '../fixtures/users';

// Sugestões (2026-12-11) e correções da auditoria de permissões do mesmo dia.
// Regras: só a equipe usa Sugestões; relato de Erro só o autor e a triagem
// veem; ideia encerrada não recebe voto (409); nota interna nunca sai para
// quem não faz triagem; exportar exige reports:export; ticket interno não é
// lido por Cliente.

async function session(key: TestUserKey): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({ baseURL: test.info().project.use.baseURL });
  const res = await ctx.post('/api/auth/login', { data: { email: TEST_USERS[key].email, password: TEST_PASSWORD } });
  expect(res.ok(), `login falhou para ${key}: ${await res.text()}`).toBeTruthy();
  return ctx;
}

test.describe.serial('Sugestões', () => {
  let admin: APIRequestContext;
  let equipe: APIRequestContext;
  let interno: APIRequestContext;
  let cliente: APIRequestContext;
  let ideiaId = '';
  let erroId = '';

  test.beforeAll(async () => {
    admin = await session('administrador');
    equipe = await session('equipe');
    interno = await session('timeInterno');
    cliente = await session('clienteA');
  });
  test.afterAll(async () => {
    for (const c of [admin, equipe, interno, cliente]) await c?.dispose();
  });

  test('Cliente não usa Sugestões nem vê o relatório', async () => {
    expect((await cliente.get('/api/suggestions?action=list')).status()).toBe(403);
    const create = await cliente.post('/api/suggestions', {
      data: { action: 'create', type: 'ideia', title: 'Ideia do cliente', description: 'Descrição longa o bastante' },
    });
    expect(create.status()).toBe(403);
    expect((await cliente.get('/api/reports/suggestions')).status()).toBe(403);
  });

  test('equipe envia ideia (conta o 1º voto) e erro', async () => {
    const ideia = await interno.post('/api/suggestions', {
      data: { action: 'create', type: 'ideia', title: 'Ideia de teste automatizado', description: 'Descrição da ideia de teste', anonymous: true },
    });
    expect(ideia.status()).toBe(201);
    const ideiaBody = await ideia.json();
    expect(ideiaBody.item.votes).toBe(1);
    ideiaId = ideiaBody.item.id;

    const erro = await interno.post('/api/suggestions', {
      data: { action: 'create', type: 'erro', title: 'Erro de teste automatizado', description: 'Descrição do erro com dado de cliente', impact: 'alto' },
    });
    expect(erro.status()).toBe(201);
    erroId = (await erro.json()).item.id;
  });

  test('anexo em base64 é recusado', async () => {
    const res = await interno.post('/api/suggestions', {
      data: { action: 'create', type: 'ideia', title: 'Título válido', description: 'Descrição válida', attachments: [{ url: 'data:image/png;base64,AAA', name: 'x.png' }] },
    });
    expect(res.status()).toBe(400);
  });

  test('erro é privado: colega não lista nem abre', async () => {
    const list = await (await equipe.get('/api/suggestions?action=list&status=')).json();
    expect(list.items.some((x: any) => x.id === erroId)).toBe(false);
    expect((await equipe.get(`/api/suggestions?action=detail&id=${erroId}`)).status()).toBe(404);
    expect((await interno.get(`/api/suggestions?action=detail&id=${erroId}`)).status()).toBe(200);
  });

  test('ideia anônima esconde o autor dos colegas', async () => {
    const res = await (await equipe.get(`/api/suggestions?action=detail&id=${ideiaId}`)).json();
    expect(res.item.authorName).toBe('');
  });

  test('sem suggestions:manage não faz triagem', async () => {
    expect((await equipe.get('/api/suggestions?action=triage')).status()).toBe(403);
    const upd = await equipe.post('/api/suggestions', { data: { action: 'update', id: ideiaId, status: 'planejada' } });
    expect(upd.status()).toBe(403);
  });

  test('nota interna não sai para quem não faz triagem', async () => {
    const upd = await admin.post('/api/suggestions', {
      data: { action: 'update', id: ideiaId, status: 'em_analise', internalNote: 'nota secreta da triagem', publicReply: 'Em análise' },
    });
    expect(upd.status()).toBe(200);
    const asAuthor = await (await interno.get(`/api/suggestions?action=detail&id=${ideiaId}`)).json();
    expect(asAuthor.item.internalNote).toBeUndefined();
    expect(asAuthor.item.publicReply).toBe('Em análise');
    expect(JSON.stringify(asAuthor)).not.toContain('nota secreta');
  });

  test('ideia encerrada não recebe voto (409)', async () => {
    expect((await equipe.post('/api/suggestions', { data: { action: 'vote', id: ideiaId, vote: true } })).status()).toBe(200);
    await admin.post('/api/suggestions', { data: { action: 'update', id: ideiaId, status: 'concluida' } });
    const vote = await equipe.post('/api/suggestions', { data: { action: 'vote', id: ideiaId, vote: false } });
    expect(vote.status()).toBe(409);
  });

  test('relatório não traz descrição de erro nem autor de ideia anônima', async () => {
    await admin.post('/api/suggestions', { data: { action: 'update', id: erroId, status: 'concluida' } });
    const res = await admin.get('/api/reports/suggestions');
    expect(res.status()).toBe(200);
    const body = await res.json();
    const erro = body.delivered.find((x: any) => x.id === erroId);
    const ideia = body.delivered.find((x: any) => x.id === ideiaId);
    expect(erro.description).toBe('');
    expect(ideia.author_name).toBe('');
  });

  test('exportar sem reports:export é recusado', async () => {
    const res = await cliente.post('/api/reports/export-log', {
      data: { reportId: 'suggestions', reportLabel: 'Sugestões e Melhorias', format: 'pdf', filter: '' },
    });
    expect(res.status()).toBe(403);
  });
});

test.describe('Auditoria de permissões', () => {
  test('Cliente não lê tickets internos', async () => {
    const cliente = await session('clienteA');
    expect((await cliente.get('/api/internal-tickets?action=list')).status()).toBe(403);
    expect((await cliente.get('/api/internal-tickets?action=board')).status()).toBe(403);
    // O detalhe do chamado do cliente chama by-parent: lista vazia, sem erro.
    const byParent = await cliente.get('/api/internal-tickets?action=by-parent&ticketId=x');
    expect(byParent.status()).toBe(200);
    expect(await byParent.json()).toEqual([]);
    await cliente.dispose();
  });

  test('Cliente não envia e-mail nem WhatsApp pela empresa', async () => {
    const cliente = await session('clienteA');
    expect((await cliente.post('/api/email/send', { data: { to: 'x@exemplo.com', subject: 'x', html: 'x' } })).status()).toBe(403);
    expect((await cliente.post('/api/whatsapp/send', { data: { instanceId: 'x', to: '1', message: 'x' } })).status()).toBe(403);
    await cliente.dispose();
  });
});
