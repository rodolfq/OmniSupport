import { RATE_LIMIT_MAX_REQUESTS, type IntegrationScope } from '@/lib/integration-constants';

// Catálogo único dos endpoints da API de integração — fonte de verdade tanto
// para o guia exibido em Configurações > Integrações quanto para os campos
// gerados automaticamente no testador interativo. Manter em sincronia com as
// rotas reais em app/api/integrations/v1/*.

export interface EndpointParam {
  name: string;
  in: 'query' | 'body';
  type: string;
  required?: boolean;
  description: string;
  placeholder?: string;
}

export interface EndpointErrorDoc {
  status: number;
  code: string;
  description: string;
}

// Exemplo pronto de consulta (só parâmetros de query) — vira um curl completo
// e um atalho "usar este exemplo" no testador, pra quem só quer copiar e
// colar num Postman/Insomnia sem descobrir sozinho quais parâmetros combinar.
export interface EndpointExample {
  label: string;
  description: string;
  query: Record<string, string>;
}

export interface EndpointDoc {
  id: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  summary: string;
  description: string;
  scope: IntegrationScope | null; // null = qualquer chave ativa, sem escopo específico
  params: EndpointParam[];
  examples?: EndpointExample[];
  exampleResponse: string;
  errors: EndpointErrorDoc[];
}

const AUTH_ERRORS: EndpointErrorDoc[] = [
  { status: 401, code: 'UNAUTHORIZED', description: 'Chave ausente, inválida ou revogada.' },
  { status: 429, code: 'RATE_LIMITED', description: `Mais de ${RATE_LIMIT_MAX_REQUESTS} requisições/minuto para essa chave.` },
];

function scopeError(scope: IntegrationScope): EndpointErrorDoc {
  return { status: 403, code: 'FORBIDDEN_SCOPE', description: `Chave sem o escopo "${scope}".` };
}

export const INTEGRATION_ENDPOINTS: EndpointDoc[] = [
  {
    id: 'ping',
    method: 'GET',
    path: '/api/integrations/v1/ping',
    summary: 'Testar credenciais',
    description: 'Confirma que a chave é válida e devolve seu nome e escopos. Use este endpoint primeiro para validar a configuração antes de integrar de verdade — não lê nenhum dado de negócio.',
    scope: null,
    params: [],
    exampleResponse: JSON.stringify(
      { data: { ok: true, keyName: 'CRM Comercial', scopes: ['employees:read', 'tickets:read'] } },
      null,
      2
    ),
    errors: AUTH_ERRORS,
  },
  {
    id: 'employees-list',
    method: 'GET',
    path: '/api/integrations/v1/employees',
    summary: 'Listar ou consultar funcionários',
    description: 'Sem parâmetros, retorna uma página de funcionários ATIVOS (papéis Funcionário/Cliente). Informando "id", ignora os demais filtros e retorna um único registro (ativo ou não). Quem foi desativado (ver DELETE) só aparece pedindo includeInactive=1.',
    scope: 'employees:read',
    params: [
      { name: 'id', in: 'query', type: 'uuid', description: 'Retorna só esse funcionário.' },
      { name: 'companyId', in: 'query', type: 'uuid', description: 'Filtra por empresa (ver GET /companies).' },
      { name: 'email', in: 'query', type: 'string', description: 'Filtra por e-mail exato.' },
      { name: 'includeInactive', in: 'query', type: '"1"', description: 'Inclui quem foi desativado na listagem. Padrão: só ativos.' },
      { name: 'limit', in: 'query', type: 'number', description: 'Itens por página. Padrão 100, máximo 500.', placeholder: '100' },
      { name: 'offset', in: 'query', type: 'number', description: 'Deslocamento para paginação. Padrão 0.', placeholder: '0' },
    ],
    exampleResponse: JSON.stringify(
      {
        data: [
          { id: 'b7e1...', name: 'Jean Silva', email: 'jean@empresa.com', role: 'Funcionário', companyId: '56f9...', phone: '11999990000', isActive: true, createdAt: '2026-07-20T12:00:00.000Z' },
        ],
        meta: { limit: 100, offset: 0, total: 1, hasMore: false },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('employees:read'), { status: 404, code: 'NOT_FOUND', description: 'Nenhum funcionário com o id informado.' }],
  },
  {
    id: 'employees-create',
    method: 'POST',
    path: '/api/integrations/v1/employees',
    summary: 'Cadastrar funcionário',
    description: 'Cria um novo registro (papel Funcionário ou Cliente). O registro não recebe senha nem acesso de login ao portal — é só sincronismo de dados.',
    scope: 'employees:write',
    params: [
      { name: 'name', in: 'body', type: 'string', required: true, description: 'Nome completo.', placeholder: 'Jean Silva' },
      { name: 'email', in: 'body', type: 'string', required: true, description: 'E-mail único no sistema.', placeholder: 'jean@empresa.com' },
      { name: 'phone', in: 'body', type: 'string', description: 'Telefone com DDI/DDD.', placeholder: '11999990000' },
      { name: 'companyId', in: 'body', type: 'uuid', description: 'Empresa vinculada (ver GET /companies).' },
      { name: 'role', in: 'body', type: '"Funcionário" | "Cliente"', description: 'Papel do registro. Padrão: Funcionário.' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 'b7e1...', name: 'Jean Silva', email: 'jean@empresa.com', role: 'Funcionário', companyId: '56f9...', phone: '11999990000', createdAt: '2026-07-20T12:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('employees:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Campo obrigatório ausente, e-mail inválido, role fora da whitelist ou companyId inexistente.' },
      { status: 409, code: 'CONFLICT', description: 'Já existe um funcionário com esse e-mail.' },
    ],
  },
  {
    id: 'employees-update',
    method: 'PUT',
    path: '/api/integrations/v1/employees',
    summary: 'Atualizar funcionário',
    description: 'Atualização parcial: envie só os campos que deseja alterar. O "id" vai na query string; os demais campos vão no corpo. Também serve para REATIVAR alguém desativado — envie isActive: true.',
    scope: 'employees:write',
    params: [
      { name: 'id', in: 'query', type: 'uuid', required: true, description: 'Id do funcionário a atualizar.' },
      { name: 'name', in: 'body', type: 'string', description: 'Novo nome.' },
      { name: 'phone', in: 'body', type: 'string', description: 'Novo telefone.' },
      { name: 'companyId', in: 'body', type: 'uuid', description: 'Nova empresa vinculada.' },
      { name: 'role', in: 'body', type: '"Funcionário" | "Cliente"', description: 'Novo papel (nunca Administrador/Equipe/Time Interno).' },
      { name: 'isActive', in: 'body', type: 'boolean', description: 'true reativa um funcionário desativado (ver DELETE).' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 'b7e1...', name: 'Jean Silva', email: 'jean@empresa.com', role: 'Funcionário', companyId: '56f9...', phone: '11888887777', isActive: true, createdAt: '2026-07-20T12:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('employees:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'id ausente, role fora da whitelist, isActive não-boolean ou companyId inexistente.' },
      { status: 404, code: 'NOT_FOUND', description: 'Funcionário não encontrado.' },
    ],
  },
  {
    id: 'employees-delete',
    method: 'DELETE',
    path: '/api/integrations/v1/employees',
    summary: 'Desativar funcionário',
    description: 'Desativação SUAVE (is_active = false) — nunca apaga o registro de verdade, porque chamados e conversas antigas continuam apontando pra ele. Some das listagens padrão a partir de agora. Para reverter, use PUT com isActive: true.',
    scope: 'employees:write',
    params: [
      { name: 'id', in: 'query', type: 'uuid', required: true, description: 'Id do funcionário a desativar.' },
    ],
    exampleResponse: JSON.stringify({ data: { id: 'b7e1...', isActive: false } }, null, 2),
    errors: [
      ...AUTH_ERRORS,
      scopeError('employees:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Parâmetro id ausente.' },
      { status: 404, code: 'NOT_FOUND', description: 'Funcionário não encontrado.' },
    ],
  },
  {
    id: 'companies-list',
    method: 'GET',
    path: '/api/integrations/v1/companies',
    summary: 'Listar ou consultar empresas',
    description: 'Use para resolver o companyId antes de cadastrar/atualizar um funcionário, ou para consultar o perfil de relacionamento (trainingStatus + trilha de treinamento + resumo das avaliações do analista). Sem "id" retorna todas; com "id" retorna uma só. Aceita companies:read, companies:write (que já inclui leitura) ou, por compatibilidade com chaves antigas, employees:read. Cada empresa traz "idCentral", o id do cliente no sistema Central (rastreamento/telemetria) vindo da Planilha de CS — pode ser null e NÃO é único (duas empresas podem compartilhar o mesmo id_central quando são marcas/CNPJs diferentes na mesma conta central). "trainingStages" traz a trilha de treinamento (ver /training-stages) já embutida, com "hasStages" deixando explícito quando não há nenhuma etapa cadastrada.',
    scope: 'companies:read',
    params: [{ name: 'id', in: 'query', type: 'uuid', description: 'Retorna só essa empresa.' }],
    exampleResponse: JSON.stringify(
      {
        data: [
          {
            id: '56f9...',
            name: 'Empresa Matriz Ltda',
            industry: 'Tecnologia',
            phone: '1140040000',
            trainingStatus: 'em_treinamento',
            idCentral: '1042',
            trainingStages: {
              hasStages: true,
              items: [
                { id: 'd4a1...', name: 'Treinamento inicial', status: 'Concluído', sortOrder: 0, notes: null, createdAt: '2026-10-01T12:00:00.000Z', updatedAt: '2026-10-15T09:30:00.000Z' },
                { id: 'e5b2...', name: 'Configuração do sistema', status: 'Em andamento', sortOrder: 1, notes: null, createdAt: '2026-10-01T12:00:00.000Z', updatedAt: '2026-10-20T14:00:00.000Z' },
              ],
            },
            evaluation: {
              count: 3,
              overallAverage: 4.2,
              averages: { knowledgeScore: 4, autonomyScore: 4.5, learningScore: 4, engagementScore: 4.5, organizationScore: 3.8, communicationScore: 4.2 },
              latestTag: 'technical',
              countByOrigin: { chatClose: 2, manual: 1 },
            },
          },
        ],
        meta: { total: 1 },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('companies:read'), { status: 404, code: 'NOT_FOUND', description: 'Empresa não encontrada.' }],
  },
  {
    id: 'companies-update',
    method: 'PUT',
    path: '/api/integrations/v1/companies',
    summary: 'Atualizar empresa',
    description: 'Atualização parcial: envie só os campos que deseja alterar. Inclui o status de treinamento (trainingStatus), visível só internamente no chat. "isInTraining" foi REMOVIDO (2026-11-19) — enviá-lo agora devolve 400. As avaliações do analista não são editáveis por esta API — só pelo portal. "idCentral" não é aceito aqui (sempre volta na resposta, mas é só leitura): é dado de sincronização da Planilha de CS, que o reescreve por fora.',
    scope: 'companies:write',
    params: [
      { name: 'id', in: 'query', type: 'uuid', required: true, description: 'Id da empresa a atualizar.' },
      { name: 'name', in: 'body', type: 'string', description: 'Novo nome.' },
      { name: 'industry', in: 'body', type: 'string', description: 'Novo ramo/indústria.' },
      { name: 'phone', in: 'body', type: 'string', description: 'Novo telefone.' },
      { name: 'trainingStatus', in: 'body', type: '"em_treinamento" | "treinamento_concluido" | null', description: 'Status de treinamento da empresa — mostra um aviso pra equipe interna no chat. Enviar null limpa o status e conta como saída de "em treinamento": a importação da planilha de CS não marca a empresa de novo sozinha.', placeholder: 'em_treinamento' },
    ],
    exampleResponse: JSON.stringify(
      {
        data: {
          id: '56f9...',
          name: 'Empresa Matriz Ltda',
          industry: 'Tecnologia',
          phone: '1140040000',
          trainingStatus: 'treinamento_concluido',
          idCentral: '1042',
          trainingStages: { hasStages: false, items: [] },
          evaluation: {
            count: 3,
            overallAverage: 4.2,
            averages: { knowledgeScore: 4, autonomyScore: 4.5, learningScore: 4, engagementScore: 4.5, organizationScore: 3.8, communicationScore: 4.2 },
            latestTag: 'technical',
            countByOrigin: { chatClose: 2, manual: 1 },
          },
        },
      },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('companies:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'id ausente, nenhum campo informado para atualizar, trainingStatus fora da lista, ou isInTraining informado (removido — ver descrição).' },
      { status: 404, code: 'NOT_FOUND', description: 'Empresa não encontrada.' },
    ],
  },
  {
    id: 'tickets-list',
    method: 'GET',
    path: '/api/integrations/v1/tickets',
    summary: 'Listar ou consultar chamados',
    description: 'Sem "id" retorna uma página de chamados de todos os clientes, filtrável por qualquer um dos parâmetros abaixo (todos combináveis entre si). Com "id" retorna o chamado com as mensagens visíveis ao cliente — mensagens internas entre atendentes não são expostas por esta API.',
    scope: 'tickets:read',
    params: [
      { name: 'id', in: 'query', type: 'string', description: 'Retorna esse chamado + mensagens (ignora os demais filtros).' },
      { name: 'companyId', in: 'query', type: 'uuid', description: 'Filtra por empresa (ver GET /companies).' },
      { name: 'customerId', in: 'query', type: 'uuid', description: 'Filtra pelo contato que abriu o chamado (ver GET /employees).' },
      { name: 'assigneeId', in: 'query', type: 'uuid', description: 'Filtra pelo analista responsável.' },
      { name: 'queueId', in: 'query', type: 'string', description: 'Filtra pela fila do chamado.' },
      { name: 'status', in: 'query', type: 'string', description: 'Ex.: "Novo", "Em Atendimento", "Aguardando Cliente", "Concluído".', placeholder: 'Novo' },
      { name: 'subStatus', in: 'query', type: 'string', description: 'Sub-status dentro do status principal, quando cadastrado.' },
      { name: 'priority', in: 'query', type: '"Baixa" | "Média" | "Alta" | "Urgente"', description: 'Prioridade exata.', placeholder: 'Urgente' },
      { name: 'category', in: 'query', type: 'string', description: 'Nome da categoria (não diferencia maiúsc./minúsc.) — use este em vez de categoryId se não souber o UUID.', placeholder: 'Hardware' },
      { name: 'categoryId', in: 'query', type: 'uuid', description: 'Id exato da categoria, se você já souber.' },
      { name: 'requestType', in: 'query', type: 'string', description: 'Nome do tipo de solicitação (não diferencia maiúsc./minúsc.).' },
      { name: 'requestTypeId', in: 'query', type: 'uuid', description: 'Id exato do tipo de solicitação.' },
      { name: 'product', in: 'query', type: 'string', description: 'Nome do produto (não diferencia maiúsc./minúsc.).' },
      { name: 'productId', in: 'query', type: 'uuid', description: 'Id exato do produto.' },
      { name: 'tags', in: 'query', type: 'string (separado por vírgula)', description: 'Chamados que tenham QUALQUER uma das tags informadas.', placeholder: 'vip,retido' },
      { name: 'search', in: 'query', type: 'string', description: 'Trecho do título (não diferencia maiúsc./minúsc.).' },
      { name: 'contentSearch', in: 'query', type: 'string', description: 'Trecho da descrição (não diferencia maiúsc./minúsc.).' },
      { name: 'createdFrom', in: 'query', type: 'ISO 8601', description: 'Só chamados criados a partir desta data/hora.', placeholder: '2026-08-01T00:00:00Z' },
      { name: 'createdTo', in: 'query', type: 'ISO 8601', description: 'Só chamados criados até esta data/hora.' },
      { name: 'updatedSince', in: 'query', type: 'ISO 8601', description: 'Só chamados alterados a partir desta data/hora — para sincronizar incrementalmente sem reler tudo a cada chamada.', placeholder: '2026-08-01T00:00:00Z' },
      { name: 'limit', in: 'query', type: 'number', description: 'Itens por página. Padrão 100, máximo 500.', placeholder: '100' },
      { name: 'offset', in: 'query', type: 'number', description: 'Deslocamento para paginação. Padrão 0.', placeholder: '0' },
    ],
    examples: [
      {
        label: 'Só chamados de uma categoria',
        description: 'Filtra pelo nome da categoria — não precisa saber o UUID.',
        query: { category: 'Hardware' },
      },
      {
        label: 'Abertos e urgentes',
        description: 'Combina status + prioridade — os filtros sempre funcionam em conjunto (E lógico).',
        query: { status: 'Novo', priority: 'Urgente' },
      },
      {
        label: 'Por responsável e fila',
        description: 'Chamados de um analista específico dentro de uma fila.',
        query: { assigneeId: '<uuid-do-analista>', queueId: '<id-da-fila>' },
      },
      {
        label: 'Por tag',
        description: 'Chamados marcados com "vip" OU "retido".',
        query: { tags: 'vip,retido' },
      },
      {
        label: 'Sincronização incremental',
        description: 'Só o que mudou desde a última vez que você sincronizou — ideal para rodar periodicamente.',
        query: { updatedSince: '2026-08-01T00:00:00Z' },
      },
    ],
    exampleResponse: JSON.stringify(
      {
        data: [
          { id: '294803172edd...', ticketNumber: 23, title: 'Impressora não liga', description: 'Não liga mesmo trocando a tomada.', status: 'Novo', subStatus: null, priority: 'Média', category: 'Hardware', categoryId: 'a1b2...', requestTypeId: null, productId: null, tags: ['hardware'], queueId: 'suporte-n1', companyId: '56f9...', customerId: null, assigneeId: null, employeeIds: [], createdAt: '2026-07-20T12:00:00.000Z', updatedAt: '2026-07-20T12:00:00.000Z' },
        ],
        meta: { limit: 100, offset: 0, total: 1, hasMore: false },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('tickets:read'), { status: 400, code: 'VALIDATION_ERROR', description: 'updatedSince/createdFrom/createdTo não é uma data ISO 8601 válida.' }, { status: 404, code: 'NOT_FOUND', description: 'Chamado não encontrado.' }],
  },
  {
    id: 'tickets-create',
    method: 'POST',
    path: '/api/integrations/v1/tickets',
    summary: 'Abrir chamado',
    description: 'Cria um chamado novo, com status "Novo", em nome de uma empresa (e opcionalmente de um contato específico). Dispara a mesma automação de "novo chamado" configurada em Configurações — a equipe é notificada igual a um chamado aberto pelo portal.',
    scope: 'tickets:write',
    params: [
      { name: 'title', in: 'body', type: 'string', required: true, description: 'Título do chamado.', placeholder: 'Impressora não liga' },
      { name: 'description', in: 'body', type: 'string', required: true, description: 'Descrição do problema.', placeholder: 'Não liga mesmo trocando a tomada.' },
      { name: 'companyId', in: 'body', type: 'uuid', required: true, description: 'Empresa dona do chamado (ver GET /companies).' },
      { name: 'customerId', in: 'body', type: 'uuid', description: 'Contato específico que abriu o chamado (ver GET /employees).' },
      { name: 'priority', in: 'body', type: '"Baixa" | "Média" | "Alta" | "Urgente"', description: 'Padrão: Baixa.' },
      { name: 'categoryId', in: 'body', type: 'uuid', description: 'Categoria (lista configurável em Configurações).' },
      { name: 'requestTypeId', in: 'body', type: 'uuid', description: 'Tipo de solicitação (lista configurável).' },
      { name: 'productId', in: 'body', type: 'uuid', description: 'Produto (lista configurável).' },
      { name: 'tags', in: 'body', type: 'string[]', description: 'Marcadores livres.' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: '294803172edd...', ticketNumber: 24, title: 'Impressora não liga', description: 'Não liga mesmo trocando a tomada.', status: 'Novo', subStatus: null, priority: 'Baixa', category: 'Geral', categoryId: null, requestTypeId: null, productId: null, tags: [], companyId: '56f9...', customerId: null, assigneeId: null, employeeIds: [], createdAt: '2026-08-17T12:00:00.000Z', updatedAt: '2026-08-17T12:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('tickets:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Campo obrigatório ausente, priority fora da lista, ou companyId/customerId/categoryId/requestTypeId/productId inexistente.' },
    ],
  },
  {
    id: 'tickets-update',
    method: 'PATCH',
    path: '/api/integrations/v1/tickets',
    summary: 'Atualizar chamado',
    description: 'Atualização parcial: envie só os campos que deseja alterar. O "id" vai na query string. Dispara a mesma automação do portal (troca de status, prioridade, responsável) — inclusive e-mail/WhatsApp configurados para o status novo.',
    scope: 'tickets:write',
    params: [
      { name: 'id', in: 'query', type: 'string', required: true, description: 'Id do chamado a atualizar.' },
      { name: 'status', in: 'body', type: 'string', description: 'Precisa ser um status cadastrado em Configurações.', placeholder: 'Em Atendimento' },
      { name: 'priority', in: 'body', type: '"Baixa" | "Média" | "Alta" | "Urgente"', description: 'Nova prioridade.' },
      { name: 'categoryId', in: 'body', type: 'uuid', description: 'Nova categoria.' },
      { name: 'requestTypeId', in: 'body', type: 'uuid', description: 'Novo tipo de solicitação.' },
      { name: 'productId', in: 'body', type: 'uuid', description: 'Novo produto.' },
      { name: 'tags', in: 'body', type: 'string[]', description: 'Substitui os marcadores.' },
      { name: 'assigneeId', in: 'body', type: 'uuid', description: 'Novo responsável (precisa ser alguém da equipe).' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: '294803172edd...', ticketNumber: 23, title: 'Impressora não liga', description: 'Não liga mesmo trocando a tomada.', status: 'Em Atendimento', subStatus: null, priority: 'Média', category: 'Hardware', categoryId: 'a1b2...', requestTypeId: null, productId: null, tags: ['hardware'], companyId: '56f9...', customerId: null, assigneeId: 'c3d4...', employeeIds: [], createdAt: '2026-07-20T12:00:00.000Z', updatedAt: '2026-08-17T12:05:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('tickets:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'id ausente, nenhum campo informado, status não cadastrado, priority fora da lista, ou categoryId/requestTypeId/productId/assigneeId inexistente.' },
      { status: 404, code: 'NOT_FOUND', description: 'Chamado não encontrado.' },
    ],
  },
  {
    id: 'conversations-list',
    method: 'GET',
    path: '/api/integrations/v1/conversations',
    summary: 'Listar ou consultar conversas',
    description: 'Sem "id" retorna uma página de conversas (chat/WhatsApp) de todos os clientes, filtrável por qualquer um dos parâmetros abaixo (todos combináveis entre si). Com "id" retorna a conversa com todas as mensagens visíveis ao cliente — anotações internas entre atendentes não são expostas por esta API. Cada conversa já vem com o nome de quem atendeu (assigneeName) e a empresa do cliente (company) — "company" vem null quando o contato ainda não está vinculado a um cadastro com empresa.',
    scope: 'conversations:read',
    params: [
      { name: 'id', in: 'query', type: 'uuid', description: 'Retorna essa conversa + mensagens (ignora os demais filtros).' },
      { name: 'companyId', in: 'query', type: 'uuid', description: 'Filtra pela empresa do cliente.' },
      { name: 'customerId', in: 'query', type: 'uuid', description: 'Filtra por cliente.' },
      { name: 'customerPhone', in: 'query', type: 'string', description: 'Filtra por telefone (aceita com ou sem DDI/pontuação — compara só os dígitos).', placeholder: '11999990000' },
      { name: 'assigneeId', in: 'query', type: 'uuid', description: 'Filtra pelo analista responsável pela conversa.' },
      { name: 'queueId', in: 'query', type: 'string', description: 'Filtra pela fila da conversa.' },
      { name: 'ticketId', in: 'query', type: 'string', description: 'Conversa vinculada a este chamado.' },
      { name: 'tags', in: 'query', type: 'string (separado por vírgula)', description: 'Conversas que tenham QUALQUER uma das tags informadas, pelo NOME (não diferencia maiúscula/acento). Nome que não existe no cadastro devolve erro 400 com a lista de tags válidas.', placeholder: 'vip' },
      { name: 'status', in: 'query', type: 'string', description: 'Ex.: "waiting", "active", "closed".', placeholder: 'active' },
      { name: 'updatedSince', in: 'query', type: 'ISO 8601', description: 'Só conversas alteradas a partir desta data/hora — para sincronização incremental.', placeholder: '2026-08-01T00:00:00Z' },
      { name: 'limit', in: 'query', type: 'number', description: 'Itens por página. Padrão 100, máximo 500.', placeholder: '100' },
      { name: 'offset', in: 'query', type: 'number', description: 'Deslocamento para paginação. Padrão 0.', placeholder: '0' },
    ],
    examples: [
      {
        label: 'Conversas ativas de um analista',
        description: 'Combina responsável + status — os filtros sempre funcionam em conjunto (E lógico).',
        query: { assigneeId: '<uuid-do-analista>', status: 'active' },
      },
      {
        label: 'Por telefone do cliente',
        description: 'Não precisa formatar — só os dígitos são comparados.',
        query: { customerPhone: '11999990000' },
      },
      {
        label: 'Por tag',
        description: 'Conversas marcadas com "vip".',
        query: { tags: 'vip' },
      },
      {
        label: 'Conversa de um chamado específico',
        description: 'Encontra a conversa que deu origem a um chamado já conhecido.',
        query: { ticketId: '<id-do-chamado>' },
      },
      {
        label: 'Sincronização incremental',
        description: 'Só o que mudou desde a última vez que você sincronizou — ideal para rodar periodicamente.',
        query: { updatedSince: '2026-08-01T00:00:00Z' },
      },
    ],
    exampleResponse: JSON.stringify(
      {
        data: [
          { id: '7188...', type: 'support', customerId: '48bf...', customerName: 'Jean', customerPhone: '11999990000', assigneeId: 'a881...', assigneeName: 'Rodolfo Quintanilha', queueId: 'suporte-n1', status: 'active', ticketId: null, ticketNumber: null, tags: [{ id: '2604...', label: 'vip' }], createdAt: '2026-07-20T12:00:00.000Z', updatedAt: '2026-07-20T12:00:00.000Z', lastMessageAt: null, company: { id: 'c111...', name: 'APOVEL PRIME' } },
        ],
        meta: { limit: 100, offset: 0, total: 1, hasMore: false },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('conversations:read'), { status: 400, code: 'VALIDATION_ERROR', description: 'updatedSince não é uma data ISO 8601 válida, ou nome desconhecido no parâmetro "tags".' }, { status: 404, code: 'NOT_FOUND', description: 'Conversa não encontrada.' }],
  },
  {
    id: 'training-conversations-list',
    method: 'GET',
    path: '/api/integrations/v1/training-conversations',
    summary: 'Conversas de clientes em treinamento',
    description: 'Lista as conversas já encerradas com clientes de empresas cujo status de treinamento é "em_treinamento" (ver trainingStatus em GET /companies — empresas com "treinamento_concluido" NÃO entram aqui), com o dia em que ocorreram e o motivo (as tags da conversa: Problema, Dúvida, Solicitação, etc.). Devolve quando e por quê, com o nome ("customerName") e o telefone ("customerPhone", só dígitos, com DDI quando gravado assim; pode vir null) do contato — sem mensagens. Cada item traz o status da empresa em "company.isInTraining" (hoje sempre true, pois só empresas em treinamento entram na lista) e o id do cliente no sistema Central em "company.idCentral" (pode ser null; não é único — duas empresas podem compartilhar o mesmo id). "summary" traz o resumo da conversa gerado por IA, quando já processado (pode vir null — é um job assíncrono). "Em treinamento" é a situação ATUAL da empresa. A data ("date", "from", "to") é o dia em que a conversa começou, no horário de Brasília; a conversa só aparece depois de encerrada. Uma conversa pode ter mais de uma tag, ou nenhuma (tags: []).',
    scope: 'training-conversations:read',
    params: [
      { name: 'from', in: 'query', type: 'AAAA-MM-DD', description: 'Só conversas que começaram neste dia ou depois (horário de Brasília).', placeholder: '2026-09-01' },
      { name: 'to', in: 'query', type: 'AAAA-MM-DD', description: 'Só conversas que começaram neste dia ou antes (inclusive).', placeholder: '2026-09-30' },
      { name: 'tag', in: 'query', type: 'string (separado por vírgula)', description: 'Só conversas que tenham QUALQUER uma destas tags. Não diferencia maiúscula nem acento. Nome que não existe no cadastro devolve erro 400 com a lista de tags válidas.', placeholder: 'Problema,Dúvida,Solicitação' },
      { name: 'companyId', in: 'query', type: 'uuid', description: 'Só conversas dessa empresa (o id vem em "company.id" ou da API de empresas).' },
      { name: 'limit', in: 'query', type: 'number', description: 'Itens por página. Padrão 100, máximo 500.', placeholder: '100' },
      { name: 'offset', in: 'query', type: 'number', description: 'Deslocamento para paginação. Padrão 0.', placeholder: '0' },
    ],
    examples: [
      {
        label: 'Todas as conversas de clientes em treinamento',
        description: 'Sem filtro: a mais recente primeiro, 100 por página.',
        query: {},
      },
      {
        label: 'Conversas de setembro',
        description: 'Período fechado, com os dois extremos incluídos.',
        query: { from: '2026-09-01', to: '2026-09-30' },
      },
      {
        label: 'Só problemas, dúvidas e solicitações',
        description: 'Combina com o período: os filtros sempre funcionam em conjunto (E lógico).',
        query: { tag: 'Problema,Dúvida,Solicitação', from: '2026-09-01' },
      },
    ],
    exampleResponse: JSON.stringify(
      {
        data: [
          {
            id: 'c5e0...',
            sessionId: '9a41...',
            date: '2026-09-28',
            startedAt: '2026-09-28T17:04:11.000Z',
            finishedAt: '2026-09-28T17:31:40.000Z',
            company: { id: 'f302...', name: 'Transportadora Exemplo', isInTraining: true, idCentral: '1042' },
            customerName: 'Maria Souza',
            customerPhone: '5511999990000',
            summary: 'O cliente relatou instabilidade no rastreador e o agente orientou a reiniciar o equipamento.',
            summaryGeneratedAt: '2026-09-28T18:13:19.988Z',
            tags: [{ id: '2604...', label: 'Problema' }],
          },
        ],
        meta: { limit: 100, offset: 0, total: 1, hasMore: false },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('training-conversations:read'), { status: 400, code: 'VALIDATION_ERROR', description: 'from/to fora do formato AAAA-MM-DD, from depois de to, ou tag que não existe no cadastro.' }],
  },
  {
    id: 'training-stages-list',
    method: 'GET',
    path: '/api/integrations/v1/training-stages',
    summary: 'Listar ou consultar etapas de treinamento',
    description: 'Lista a trilha de treinamento (itens e status) de uma empresa. Informe "companyId" para listar os itens dessa empresa (ordenados por sortOrder), ou "id" para retornar um único item (ignora companyId). Esta trilha é independente do "trainingStatus" da empresa — pode existir mesmo que ele mude depois.',
    scope: 'training-stages:read',
    params: [
      { name: 'id', in: 'query', type: 'uuid', description: 'Retorna só esse item (ignora companyId).' },
      { name: 'companyId', in: 'query', type: 'uuid', description: 'Lista os itens dessa empresa (ver GET /companies). Obrigatório quando "id" não é informado.' },
    ],
    examples: [
      {
        label: 'Trilha de uma empresa',
        description: 'Todos os itens cadastrados para a empresa, na ordem de exibição.',
        query: { companyId: '<uuid-da-empresa>' },
      },
    ],
    exampleResponse: JSON.stringify(
      {
        data: [
          { id: 'd4a1...', companyId: '56f9...', name: 'Treinamento inicial', status: 'Concluído', sortOrder: 0, notes: null, createdAt: '2026-10-01T12:00:00.000Z', updatedAt: '2026-10-15T09:30:00.000Z' },
          { id: 'e5b2...', companyId: '56f9...', name: 'Configuração do sistema', status: 'Em andamento', sortOrder: 1, notes: null, createdAt: '2026-10-01T12:00:00.000Z', updatedAt: '2026-10-20T14:00:00.000Z' },
        ],
        meta: { total: 2 },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('training-stages:read'), { status: 400, code: 'VALIDATION_ERROR', description: 'companyId ausente quando "id" não é informado.' }, { status: 404, code: 'NOT_FOUND', description: 'Item não encontrado.' }],
  },
  {
    id: 'training-stages-create',
    method: 'POST',
    path: '/api/integrations/v1/training-stages',
    summary: 'Cadastrar etapa de treinamento',
    description: 'Cria um novo item na trilha de treinamento de uma empresa. Guarde o "id" devolvido — é ele que você usa depois para atualizar o status deste item (PUT).',
    scope: 'training-stages:write',
    params: [
      { name: 'companyId', in: 'body', type: 'uuid', required: true, description: 'Empresa dona do item (ver GET /companies).' },
      { name: 'name', in: 'body', type: 'string', required: true, description: 'Nome da etapa.', placeholder: 'Treinamento inicial' },
      { name: 'status', in: 'body', type: '"Em andamento" | "Concluído" | "Não concluído"', description: 'Padrão: "Não concluído".' },
      { name: 'sortOrder', in: 'body', type: 'number', description: 'Posição na trilha (ordem de exibição). Padrão: 0.' },
      { name: 'notes', in: 'body', type: 'string', description: 'Observação livre, opcional.' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 'd4a1...', companyId: '56f9...', name: 'Treinamento inicial', status: 'Não concluído', sortOrder: 0, notes: null, createdAt: '2026-10-28T12:00:00.000Z', updatedAt: '2026-10-28T12:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('training-stages:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Campo obrigatório ausente, status fora da lista, sortOrder não é inteiro, ou companyId inexistente.' },
    ],
  },
  {
    id: 'training-stages-update',
    method: 'PUT',
    path: '/api/integrations/v1/training-stages',
    summary: 'Atualizar etapa de treinamento',
    description: 'Atualização parcial: envie só os campos que deseja alterar. O "id" vai na query string. É assim que o status de um item avança (ex.: de "Em andamento" para "Concluído") conforme o treinamento progride no sistema de origem.',
    scope: 'training-stages:write',
    params: [
      { name: 'id', in: 'query', type: 'uuid', required: true, description: 'Id do item a atualizar (devolvido pelo POST).' },
      { name: 'name', in: 'body', type: 'string', description: 'Novo nome.' },
      { name: 'status', in: 'body', type: '"Em andamento" | "Concluído" | "Não concluído"', description: 'Novo status.', placeholder: 'Concluído' },
      { name: 'sortOrder', in: 'body', type: 'number', description: 'Nova posição na trilha.' },
      { name: 'notes', in: 'body', type: 'string', description: 'Nova observação (envie "" para limpar).' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 'd4a1...', companyId: '56f9...', name: 'Treinamento inicial', status: 'Concluído', sortOrder: 0, notes: null, createdAt: '2026-10-28T12:00:00.000Z', updatedAt: '2026-10-28T15:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('training-stages:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'id ausente, nenhum campo informado, status fora da lista ou sortOrder não é inteiro.' },
      { status: 404, code: 'NOT_FOUND', description: 'Item não encontrado.' },
    ],
  },
  {
    id: 'training-stages-delete',
    method: 'DELETE',
    path: '/api/integrations/v1/training-stages',
    summary: 'Excluir etapa de treinamento',
    description: 'Remove um item cadastrado por engano. Diferente de funcionários/chamados, aqui é exclusão de verdade (sem soft-delete) — nada no sistema referencia este item por fora desta tabela.',
    scope: 'training-stages:write',
    params: [
      { name: 'id', in: 'query', type: 'uuid', required: true, description: 'Id do item a excluir.' },
    ],
    exampleResponse: JSON.stringify({ data: { id: 'd4a1...' } }, null, 2),
    errors: [
      ...AUTH_ERRORS,
      scopeError('training-stages:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Parâmetro id ausente.' },
      { status: 404, code: 'NOT_FOUND', description: 'Item não encontrado.' },
    ],
  },
  {
    id: 'internal-tickets-list',
    method: 'GET',
    path: '/api/integrations/v1/internal-tickets',
    summary: 'Listar ou consultar tickets internos',
    description: 'Tickets internos são o backlog de dev/infra/QA/produto do próprio SSX Desk — não são dados de cliente, são a operação interna. Sem "id" retorna uma página filtrável por qualquer parâmetro abaixo (combináveis entre si). Com "id" retorna o ticket com TODAS as notas (não existe nota "só interna" aqui — ao contrário de /tickets, não há conceito de visibilidade para o cliente, então nenhuma nota é filtrada). Campos de QA (qaRejected, environmentRejected, lateDelivery, resolvedAt) só aparecem para leitura — não são aceitos em POST/PATCH, pois têm fluxo e permissão própria dentro do portal.',
    scope: 'internal-tickets:read',
    params: [
      { name: 'id', in: 'query', type: 'string', description: 'Retorna esse ticket interno + todas as notas (ignora os demais filtros).' },
      { name: 'queueId', in: 'query', type: 'uuid', description: 'Filtra pela fila do ticket interno (ver Configurações > Filas de Ticket Interno).' },
      { name: 'status', in: 'query', type: 'string', description: 'Ex.: "Novo", "Em Andamento", "Resolvido".', placeholder: 'Novo' },
      { name: 'subStatus', in: 'query', type: 'string', description: 'Sub-status dentro do status principal, quando cadastrado.' },
      { name: 'priority', in: 'query', type: '1 | 2 | 3 | 4', description: 'Nível de prioridade: 1 = Baixa, 2 = Média, 3 = Alta, 4 = Urgente (na tela aparecem de 0 a 3 estrelas).', placeholder: '4' },
      { name: 'assigneeId', in: 'query', type: 'uuid', description: 'Filtra pelo responsável.' },
      { name: 'creatorId', in: 'query', type: 'uuid', description: 'Filtra por quem abriu o ticket.' },
      { name: 'internalTeamId', in: 'query', type: 'uuid', description: 'Filtra pela equipe interna (campo legado — a maioria dos tickets hoje usa queueId).' },
      { name: 'hotfixId', in: 'query', type: 'uuid', description: 'Filtra pelo Hotfix vinculado (fluxo achatado legado).' },
      { name: 'releaseItemId', in: 'query', type: 'uuid', description: 'Filtra pelo item de Ciclo de Publicação vinculado.' },
      { name: 'tags', in: 'query', type: 'string (separado por vírgula)', description: 'Tickets que tenham QUALQUER uma das tags informadas.', placeholder: 'bug,urgente' },
      { name: 'search', in: 'query', type: 'string', description: 'Trecho do título (não diferencia maiúsc./minúsc.).' },
      { name: 'contentSearch', in: 'query', type: 'string', description: 'Trecho da descrição (não diferencia maiúsc./minúsc.).' },
      { name: 'createdFrom', in: 'query', type: 'ISO 8601', description: 'Só tickets criados a partir desta data/hora.', placeholder: '2026-08-01T00:00:00Z' },
      { name: 'createdTo', in: 'query', type: 'ISO 8601', description: 'Só tickets criados até esta data/hora.' },
      { name: 'updatedSince', in: 'query', type: 'ISO 8601', description: 'Só tickets alterados a partir desta data/hora — para sincronização incremental.', placeholder: '2026-08-01T00:00:00Z' },
      { name: 'limit', in: 'query', type: 'number', description: 'Itens por página. Padrão 100, máximo 500.', placeholder: '100' },
      { name: 'offset', in: 'query', type: 'number', description: 'Deslocamento para paginação. Padrão 0.', placeholder: '0' },
    ],
    examples: [
      {
        label: 'Ticket com as notas',
        description: 'Detalhe completo, incluindo todas as notas internas (sem filtro de visibilidade).',
        query: { id: '<id-do-ticket-interno>' },
      },
      {
        label: 'Abertos de uma fila',
        description: 'Combina status + fila — os filtros sempre funcionam em conjunto (E lógico).',
        query: { queueId: '<id-da-fila>', status: 'Novo' },
      },
      {
        label: 'Sincronização incremental',
        description: 'Só o que mudou desde a última vez que você sincronizou — ideal para rodar periodicamente.',
        query: { updatedSince: '2026-08-01T00:00:00Z' },
      },
    ],
    exampleResponse: JSON.stringify(
      {
        data: {
          id: 'a93f1c...',
          ticketNumber: 1532,
          title: 'Erro ao gerar relatório de SLA',
          description: 'Relatório trava em "Carregando" para período acima de 90 dias.',
          status: 'Em Andamento',
          subStatus: null,
          priority: 3,
          tags: ['bug'],
          queueId: 'f0a1...',
          internalTeamId: null,
          assigneeId: 'c3d4...',
          creatorId: 'b7e1...',
          slaLimit: '2026-11-21T18:00:00.000Z',
          expectedPublishDate: null,
          hotfixId: null,
          releaseItemId: null,
          effortId: null,
          outcomeId: null,
          resolvedAt: null,
          qaRejected: false,
          lateDelivery: false,
          environmentRejected: false,
          createdAt: '2026-11-19T12:00:00.000Z',
          updatedAt: '2026-11-19T14:30:00.000Z',
          messages: [
            { id: 7421, internalTicketId: 'a93f1c...', authorId: 'c3d4...', content: 'Reproduzido em homologação, investigando a query.', type: 'text', attachments: [], createdAt: '2026-11-19T14:30:00.000Z' },
          ],
        },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('internal-tickets:read'), { status: 400, code: 'VALIDATION_ERROR', description: 'priority fora de 1-4, ou updatedSince/createdFrom/createdTo não é uma data ISO 8601 válida.' }, { status: 404, code: 'NOT_FOUND', description: 'Ticket interno não encontrado.' }],
  },
  {
    id: 'internal-tickets-create',
    method: 'POST',
    path: '/api/integrations/v1/internal-tickets',
    summary: 'Abrir ticket interno',
    description: 'Cria um ticket interno novo, com status "Novo". A fila (queueId) é obrigatória — mesma regra do portal: todo ticket interno nasce em uma fila ATIVA. O prazo (slaLimit) é calculado automaticamente a partir da prioridade e da configuração de SLA de Configurações. Aceita "creationRequestId" (um UUID por tentativa de criação) para chamadas idempotentes: reenviar a mesma requisição (retry de rede) nunca cria um segundo ticket.',
    scope: 'internal-tickets:write',
    params: [
      { name: 'title', in: 'body', type: 'string', required: true, description: 'Título do ticket.', placeholder: 'Erro ao gerar relatório de SLA' },
      { name: 'description', in: 'body', type: 'string', required: true, description: 'Descrição do problema/tarefa.', placeholder: 'Relatório trava em "Carregando" para período acima de 90 dias.' },
      { name: 'queueId', in: 'body', type: 'uuid', required: true, description: 'Fila do ticket interno (ver Configurações > Filas de Ticket Interno). Precisa estar ativa.' },
      { name: 'priority', in: 'body', type: '1 | 2 | 3 | 4', description: 'Nível de prioridade: 1 = Baixa, 2 = Média, 3 = Alta, 4 = Urgente (na tela aparecem de 0 a 3 estrelas). Padrão: 1.' },
      { name: 'assigneeId', in: 'body', type: 'uuid', description: 'Responsável, se já for conhecido.' },
      { name: 'creatorId', in: 'body', type: 'uuid', description: 'Quem abriu o ticket (um usuário de equipe no SSX Desk), se aplicável.' },
      { name: 'tags', in: 'body', type: 'string[]', description: 'Marcadores livres.' },
      { name: 'expectedPublishDate', in: 'body', type: 'ISO 8601', description: 'Data prevista de publicação/entrega (estimativa própria, independente do prazo de SLA).' },
      { name: 'creationRequestId', in: 'body', type: 'uuid', description: 'Chave de idempotência — opcional, mas recomendada se você reenvia em caso de timeout.' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 'a93f1c...', ticketNumber: 1533, title: 'Erro ao gerar relatório de SLA', description: 'Relatório trava em "Carregando" para período acima de 90 dias.', status: 'Novo', subStatus: null, priority: 1, tags: [], queueId: 'f0a1...', internalTeamId: null, assigneeId: null, creatorId: null, slaLimit: '2026-11-22T12:00:00.000Z', expectedPublishDate: null, hotfixId: null, releaseItemId: null, effortId: null, outcomeId: null, resolvedAt: null, qaRejected: false, lateDelivery: false, environmentRejected: false, createdAt: '2026-11-19T12:00:00.000Z', updatedAt: '2026-11-19T12:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('internal-tickets:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Campo obrigatório ausente, queueId inválido/inexistente/desativado, priority fora de 1-4, ou assigneeId/creatorId inexistente.' },
    ],
  },
  {
    id: 'internal-tickets-update',
    method: 'PATCH',
    path: '/api/integrations/v1/internal-tickets',
    summary: 'Atualizar ticket interno',
    description: 'Atualização parcial: envie só os campos que deseja alterar. O "id" vai na query string. Mudar a prioridade recalcula o prazo (slaLimit), ancorado na data de criação do ticket — nunca em "agora". A fila (queueId) pode ser REATRIBUÍDA, mas nunca removida (um ticket que já tem fila não pode voltar a "sem fila").',
    scope: 'internal-tickets:write',
    params: [
      { name: 'id', in: 'query', type: 'string', required: true, description: 'Id do ticket interno a atualizar.' },
      { name: 'title', in: 'body', type: 'string', description: 'Novo título.' },
      { name: 'description', in: 'body', type: 'string', description: 'Nova descrição.' },
      { name: 'status', in: 'body', type: 'string', description: 'Precisa ser um status cadastrado em Configurações (escopo "Tickets Internos").', placeholder: 'Resolvido' },
      { name: 'subStatus', in: 'body', type: 'string', description: 'Sub-status — precisa ser filho do status ATUAL do ticket (envie "status" junto se for trocar os dois).' },
      { name: 'priority', in: 'body', type: '1 | 2 | 3 | 4', description: 'Nova prioridade — recalcula o prazo automaticamente.' },
      { name: 'tags', in: 'body', type: 'string[]', description: 'Substitui os marcadores.' },
      { name: 'assigneeId', in: 'body', type: 'uuid', description: 'Novo responsável.' },
      { name: 'queueId', in: 'body', type: 'uuid', description: 'Reatribui para outra fila ativa (nunca remove a fila atual).' },
      { name: 'expectedPublishDate', in: 'body', type: 'ISO 8601', description: 'Nova data prevista de publicação (envie null para limpar).' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 'a93f1c...', ticketNumber: 1532, title: 'Erro ao gerar relatório de SLA', description: 'Relatório trava em "Carregando" para período acima de 90 dias.', status: 'Resolvido', subStatus: null, priority: 3, tags: ['bug'], queueId: 'f0a1...', internalTeamId: null, assigneeId: 'c3d4...', creatorId: 'b7e1...', slaLimit: '2026-11-21T18:00:00.000Z', expectedPublishDate: null, hotfixId: null, releaseItemId: null, effortId: null, outcomeId: null, resolvedAt: null, qaRejected: false, lateDelivery: false, environmentRejected: false, createdAt: '2026-11-19T12:00:00.000Z', updatedAt: '2026-11-19T16:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('internal-tickets:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'id ausente, nenhum campo informado, status/subStatus não cadastrado ou incompatível, priority fora de 1-4, queueId inválido/inexistente/desativado, ou assigneeId inexistente.' },
      { status: 404, code: 'NOT_FOUND', description: 'Ticket interno não encontrado.' },
    ],
  },
  {
    id: 'internal-ticket-messages-list',
    method: 'GET',
    path: '/api/integrations/v1/internal-tickets/messages',
    summary: 'Listar notas de um ticket interno',
    description: 'Lista TODAS as notas de um ticket interno, na ordem em que foram escritas — não há filtro de visibilidade aqui (diferente de /tickets, ticket interno não tem conceito de "nota interna" separado de "resposta ao cliente": tudo é interno). Equivalente a pedir /internal-tickets?id=, mas sem reler os dados do ticket.',
    scope: 'internal-tickets:read',
    params: [
      { name: 'internalTicketId', in: 'query', type: 'string', required: true, description: 'Id do ticket interno.' },
    ],
    exampleResponse: JSON.stringify(
      {
        data: [
          { id: 7420, internalTicketId: 'a93f1c...', authorId: 'b7e1...', content: 'Abri este ticket a partir do chamado #4821.', type: 'text', attachments: [], createdAt: '2026-11-19T12:00:00.000Z' },
          { id: 7421, internalTicketId: 'a93f1c...', authorId: 'c3d4...', content: 'Reproduzido em homologação, investigando a query.', type: 'text', attachments: [], createdAt: '2026-11-19T14:30:00.000Z' },
        ],
        meta: { total: 2 },
      },
      null,
      2
    ),
    errors: [...AUTH_ERRORS, scopeError('internal-tickets:read'), { status: 400, code: 'VALIDATION_ERROR', description: 'Parâmetro internalTicketId ausente.' }, { status: 404, code: 'NOT_FOUND', description: 'Ticket interno não encontrado.' }],
  },
  {
    id: 'internal-ticket-messages-create',
    method: 'POST',
    path: '/api/integrations/v1/internal-tickets/messages',
    summary: 'Adicionar nota a um ticket interno',
    description: 'Adiciona uma nova nota de texto ao ticket interno. O criador e o responsável do ticket recebem o mesmo aviso por e-mail que já recebem quando uma nota é escrita pelo portal. Imagem colada em base64 dentro do HTML é extraída e salva como arquivo automaticamente. Não aceita anexo binário nesta versão — para anexar um arquivo, referencie uma URL já hospedada dentro do próprio texto da nota.',
    scope: 'internal-tickets:write',
    params: [
      { name: 'internalTicketId', in: 'body', type: 'string', required: true, description: 'Id do ticket interno.' },
      { name: 'content', in: 'body', type: 'string', required: true, description: 'Texto da nota (aceita HTML simples).', placeholder: 'Reproduzido em homologação, investigando a query.' },
      { name: 'authorId', in: 'body', type: 'uuid', description: 'Autor da nota (um usuário de equipe no SSX Desk), se aplicável. Sem isso, a nota aparece sem autor atribuído.' },
    ],
    exampleResponse: JSON.stringify(
      { data: { id: 7422, internalTicketId: 'a93f1c...', authorId: 'c3d4...', content: 'Correção aplicada, aguardando deploy.', type: 'text', attachments: [], createdAt: '2026-11-19T17:00:00.000Z' } },
      null,
      2
    ),
    errors: [
      ...AUTH_ERRORS,
      scopeError('internal-tickets:write'),
      { status: 400, code: 'VALIDATION_ERROR', description: 'Campo obrigatório ausente, ou authorId informado não existe.' },
      { status: 404, code: 'NOT_FOUND', description: 'Ticket interno não encontrado.' },
    ],
  },
];
