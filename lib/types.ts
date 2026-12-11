export enum TicketStatus {
  NEW = 'Novo',
  IN_PROGRESS = 'Em Atendimento',
  AWAITING_INTERNAL = 'Aguardando Equipe interna',
  AWAITING_CUSTOMER = 'Aguardando Cliente',
  // Era 'Fechado' — removido em 2026-09-29 (pedido do usuário: redundante
  // com 'Concluído', os dois fechavam o chamado). Migration
  // merge_fechado_into_concluido.sql reescreveu tickets.status/
  // automation_settings.trigger_status e apagou o cadastro em
  // config_statuses; nenhum código deve voltar a gravar 'Fechado'.
  CLOSED = 'Concluído'
}

/* eslint-disable @typescript-eslint/no-duplicate-enum-values */
export enum UserRole {
  ADMIN = 'Administrador',
  SUPPORT = 'Equipe', 
  CUSTOMER = 'Cliente',
  EMPLOYEE = 'Funcionário',
  INTERNAL = 'Time Interno'
}

export enum Permission {
  TICKETS_READ = 'tickets:read',
  TICKETS_WRITE = 'tickets:write',
  TICKETS_ASSIGN = 'tickets:assign',
  // Separada de TICKETS_WRITE (mesmo raciocínio de TICKETS_ASSIGN acima):
  // quem tem TICKETS_WRITE já pode alterar status, isso não muda — esta
  // permissão existe pra dar SÓ a troca de status, sem liberar editar os
  // demais campos do chamado (título, descrição, categoria, etc.).
  TICKETS_STATUS_CHANGE = 'tickets:status_change',
  // "Central de Atendimento": fila de chats do WhatsApp (widget + /chat-management).
  OUTSIDE_QUEUE_VIEW = 'tickets:outside_queue',
  // Mesclar/duplicar chamado — achado em 2026-09-23 (varredura de permissões):
  // as duas ações só passavam por checagem de sessão válida no servidor,
  // qualquer papel conseguia chamar a rota direto.
  TICKETS_MERGE = 'tickets:merge',
  TICKETS_DUPLICATE = 'tickets:duplicate',
  // Botão "Vincular conversa" DENTRO do chamado (aba Conversa): associa ao
  // chamado uma conversa do chat que não o gerou (chamado aberto fora de uma
  // conversa, mas relacionado a uma). Sensível porque quem acompanha o chamado
  // passa a poder ler a conversa (sem as notas internas) — ver
  // canReadChatSessionFromTicket em app/api/chats/route.ts. No servidor
  // ('link-ticket', app/api/chat-sessions/route.ts) vale também
  // tickets:outside_queue, que é quem já vinculava pelo chat.
  TICKETS_LINK_CHAT = 'tickets:link_chat',
  // /chat-history — antes travado por role (Administrador/Equipe) direto no
  // componente, sem nenhuma permissão correspondente (achado em 2026-09-17):
  // um perfil de Time Interno customizado não tinha como ganhar acesso, por
  // mais permissões que o admin marcasse nele.
  CHAT_HISTORY_VIEW = 'chat:history',
  // Botão "Vincular contato" no detalhe da conversa em /chat-history: associa
  // uma conversa já encerrada (contato sem cadastro, ou cadastro errado) a um
  // cliente/funcionário — muda a que empresa a conversa é atribuída nos
  // relatórios e no histórico da empresa, por isso é separada de só ver o
  // histórico. Exige também CHAT_HISTORY_VIEW no servidor (ver
  // action 'set-history-contact' em app/api/chats/route.ts).
  CHAT_HISTORY_LINK_CONTACT = 'chat:history_link_contact',
  // Botão "Fechar como Spam" no encerramento da Central de Atendimento —
  // separado de OUTSIDE_QUEUE_VIEW porque é uma ação mais sensível (some com
  // a mensagem de encerramento/pesquisa, sem avisar o cliente).
  CHAT_MARK_SPAM = 'chat:mark_spam',
  INTERNAL_TICKETS_VIEW = 'internal:view',
  INTERNAL_TICKETS_EDIT = 'internal:edit',
  // Sem isto, quem tem internal:view só enxerga tickets internos da(s)
  // própria(s) equipe(s) (internalTeamIds) — ver internal-tickets/page.tsx.
  INTERNAL_TICKETS_VIEW_ALL = 'internal:view_all',
  // Qualquer um com internal:edit pode MARCAR "Reprovação de QA"/"Ambiente
  // reprovado" no ticket interno — DESMARCAR (true → false) depois de
  // marcado exige esta permissão além de internal:edit (pedido do usuário,
  // 2026-10-08: só responsáveis da equipe desfazem a reprovação, não quem
  // só abriu/editou o ticket). Ver app/api/internal-tickets/route.ts
  // (action=update) e app/(portal)/internal-tickets/[id]/page.tsx.
  INTERNAL_QA_OVERRIDE = 'internal:qa_override',
  CUSTOMERS_READ = 'customers:read',
  CUSTOMERS_WRITE = 'customers:write',
  // Criar a avaliação interna de uma empresa-cliente (modal disparado ao
  // encerrar um chat, pelo sino de notificação ou em /activities) — achado em
  // 2026-09-23: o servidor só excluía Cliente/Funcionário, qualquer papel
  // interno (Administrador/Equipe/Time Interno) sempre podia avaliar, sem
  // permissão própria pra restringir.
  // Sem uso desde 2026-11-24 (avaliação interna do cliente removida); mantido
  // só para não invalidar perfis de acesso que já tinham o valor gravado.
  CUSTOMERS_EVALUATE = 'customers:evaluate',
  // Adicionar E remover o status "Em treinamento" de uma empresa (uma só
  // permissão pros dois sentidos, pedido do usuário 2026-09-28). O status entra
  // sozinho pela importação da planilha de CS (entrada de 2026 em diante) e, uma
  // vez removido, a importação nunca o devolve — só volta por quem tem esta
  // permissão. Antes o toggle era de customers:write; a migration
  // company_training_auto.sql concede esta a quem já tinha aquela.
  CUSTOMERS_TRAINING = 'customers:training',
  // Redefinir a senha de outro usuário (equipe OU cliente/funcionário) — a
  // ação mais sensível do sistema (equivale a assumir a conta). Antes ficava
  // sob CUSTOMERS_WRITE no servidor mesmo pra redefinir senha de ANALISTA,
  // descasado da tela (que liberava por TEAM_WRITE) — permissão própria pra
  // não depender de nenhuma das duas.
  USERS_RESET_PASSWORD = 'users:reset_password',
  CHAT_INTERNAL_VIEW = 'chat:internal',
  // Conectar/desconectar canais (QR code, Meta API) — mais sensível que só
  // atender (OUTSIDE_QUEUE_VIEW), por isso é uma permissão separada.
  WHATSAPP_MANAGE = 'whatsapp:manage',
  TEAM_READ = 'team:read',
  TEAM_WRITE = 'team:write',
  // Ver/gerenciar status e histórico de ausência de OUTROS analistas
  // (Configurações > Ausência/Histórico) — não é o próprio status de cada um.
  TEAM_STATUS_MANAGE = 'team:status',
  SETTINGS_WRITE = 'settings:write',
  SETTINGS_SYSTEM = 'settings:system',
  // Divisão de Configurações > Geral do Sistema por domínio (2026-09-30,
  // pedido do usuário: "Tipos de Solicitação não existe no ticket interno").
  // ADITIVAS a SETTINGS_SYSTEM, não uma substituição — quem já tem
  // settings:system continua vendo os dois grupos (é a permissão "cheia"),
  // sem precisar de backfill. Servem pra conceder só UM dos dois grupos
  // (ex.: alguém que só deve mexer no cadastro de ticket interno, sem
  // ganhar de bônus a aba de Integrações/Log de Auditoria que settings:system
  // também libera em outras telas).
  // "Chamados": Categorias, Tipos de Solicitação, Produtos, Prioridades,
  // Pesquisa de Satisfação, Marcadores, e o escopo "Chamados" de Status.
  SETTINGS_SYSTEM_TICKETS = 'settings:system_tickets',
  // "Tickets Internos": Esforço, Desfecho, e o escopo "Tickets Internos" de Status.
  SETTINGS_SYSTEM_INTERNAL = 'settings:system_internal',
  // Mensagens Automáticas e Integrações eram cobertas pela mesma permissão
  // de SETTINGS_SYSTEM — separadas pra dar controle fino de verdade.
  SETTINGS_AUTOMATION = 'settings:automation',
  SETTINGS_INTEGRATIONS = 'settings:integrations',
  SETTINGS_EMAIL = 'settings:email',
  // Configurações > Sistema > Inteligência Artificial (Detector de
  // Insatisfação + chave do Groq dos resumos) — separada de SETTINGS_SYSTEM
  // pelo mesmo motivo de SETTINGS_AUTOMATION/SETTINGS_EMAIL acima.
  SETTINGS_AI = 'settings:ai',
  QUEUES_MANAGE = 'queues:manage',
  DASHBOARD_VIEW = 'dashboard:view',
  REPORTS_READ = 'reports:read',
  // Log de Auditoria (/reports, aba própria) — dado mais sensível que o
  // resto de Relatórios (mostra toda ação de todo mundo), por isso não é
  // coberto por REPORTS_READ. Antes ficava sob SETTINGS_SYSTEM (mexer em
  // config do sistema e ver o log de auditoria são capacidades sem relação).
  REPORTS_AUDIT_LOG = 'reports:audit_log',
  HOTFIXES_MANAGE = 'hotfixes:manage',
  // Ver a timeline de publicações sem poder editar nada (arrastar data,
  // linkar chamado, gerenciar modelo). hotfixes:manage continua liberando os
  // dois — quem só tem esta vê em modo somente-leitura. 2026-10-19.
  HOTFIXES_VIEW = 'hotfixes:view',
  // Nível gerencial, separado do dashboard/relatórios de time acima —
  // roadmap "Time x Gerencial", etapa 1: só a fundação de acesso, as telas
  // que consomem essas permissões vêm nas etapas seguintes.
  DASHBOARD_MANAGEMENT = 'dashboard:management',
  // Dados nominais por analista (nome + números) — REPORTS_READ continua
  // liberando só o agregado/time; isto aqui é o que hoje some numa reforma
  // futura da granularidade de /reports.
  REPORTS_INDIVIDUAL = 'reports:individual',
  REPORTS_EXPORT = 'reports:export',
  // Configurar a pontuação do ranking de analistas (pesos por item, peso por tag). Mudar
  // isso altera o ranking de todo o time, por isso é permissão própria, separada de ver
  // relatórios. Administrador tem sempre.
  REPORTS_RANKING_CONFIG = 'reports:ranking_config',
  // Relatório completo de tickets internos (Desempenho > Ticket interno).
  REPORTS_INTERNAL = 'reports:internal',
  // Regras do ticket interno (estrelas e dias para a regra de 2 dias), em Configurações > Pontuação do Ranking.
  INTERNAL_RULES_CONFIG = 'internal:rules_config',
  // Configurar as Filas de ticket interno (nome, membros, ativa) — tela em
  // Configurações > Atendimento > Filas de Ticket Interno (2026-11-13).
  // Backfill: quem tinha settings:system_internal ou settings:system.
  INTERNAL_QUEUES_MANAGE = 'internal:queues_manage',
  // Marcar/desmarcar "Prioridade máxima na fila" no ticket interno
  // (2026-11-23). SEM USO desde 2026-12-04: a matriz GUT substituiu a marcação
  // (decisão do usuário). Fica no enum só para não invalidar perfis que a têm.
  INTERNAL_QUEUE_PRIORITY = 'internal:queue_priority',
  // Definir, alterar e remover a matriz GUT (Gravidade × Urgência × Tendência)
  // do ticket interno (2026-12-04). Decisão do usuário: só os perfis Suporte e
  // Supervisão da equipe Suporte (backfill em migrations/internal_ticket_gut.sql).
  // Checada no servidor em toda escrita de GUT (action=set-gut e criação).
  INTERNAL_GUT_MANAGE = 'internal:gut_manage',
  // Criar, renomear, recolorir, excluir e reordenar STATUS de ticket interno
  // (Configurações > Geral > Ticket interno > Gestão de Status), 2026-11-30.
  // Antes a tela liberava isso só para o PAPEL Administrador, ignorando o
  // perfil — o gestor do Desenvolvimento escolhia os status de cada fila, mas
  // não conseguia criar status novo. Não vale para status de chamado. Sem
  // backfill: é concedida a quem precisar.
  INTERNAL_STATUSES_MANAGE = 'internal:statuses_manage',
  // Aba "Chamados Vinculados" dentro do ticket interno: ver, vincular e
  // desvincular chamados por ali (2026-11-30). A aba tinha sido removida em
  // 2026-11-24 e voltou só para quem tiver esta permissão. SEM backfill de
  // propósito (pedido do usuário): nasce desmarcada em todo perfil, e é
  // concedida depois a quem precisar. Administrador recebe automaticamente.
  INTERNAL_LINKED_TICKETS = 'internal:linked_tickets',
  // SEM USO desde 2026-12-04: o Agente de IA (Sasha) foi removido. Fica no
  // enum só para não invalidar os perfis que já a têm gravada; não aparece
  // mais na tela de permissões.
  AI_ASSISTANT_USE = 'ai:assistant',
  // Giro de Atendimento (rodízio diário da equipe). Duas permissões porque as
  // duas coisas são bem diferentes: VIEW é o uso do dia a dia — abrir a tela,
  // o botão de status, registrar e concluir o próprio atendimento; MANAGE é
  // quem entra no rodízio, posição fixa, ausência, ordem manual e reprocessar.
  // Quem não tem nenhuma das duas não vê nem o item de menu nem o botão.
  GIRO_VIEW = 'giro:view',
  GIRO_MANAGE = 'giro:manage',
  // Sugestões (aba de /novidades, 2026-12-11). ENVIAR, votar e ver as próprias
  // NÃO tem permissão: vale para quem vê a tela Novidades (equipe), decisão do
  // usuário — a regra única é canUseSuggestions (lib/suggestions.ts).
  // MANAGE = Triagem: status, prioridade, resposta pública, nota interna,
  // ocultar, duplicada. Vê também os relatos de Erro de todos. Sem backfill.
  SUGGESTIONS_MANAGE = 'suggestions:manage',
  // Relatório "Sugestões e Melhorias" (/reports/suggestions). Exportar PDF
  // exige também reports:export. Sem backfill.
  REPORTS_SUGGESTIONS = 'reports:suggestions'
}

export interface StatusConfig {
  id: string;
  label: string;
  color: string;
  scope?: 'ticket' | 'internal_ticket';
  isClosed?: boolean;
  sortOrder?: number;
  parentStatusId?: string | null;
  // Só tem efeito em sub-status (parentStatusId preenchido) — marcado, chamado
  // nesse sub-status nunca conta como SLA vencido (Dashboard, chip "Atrasadas").
  slaExempt?: boolean;
  // Só ticket interno (2026-12-04): como o status trata o relógio da espera no
  // desenvolvimento (GUT). null = conta; 'pause' = para o relógio e o ticket
  // continua na fila; 'exclude' = para o relógio e sai da fila. Sub-status herda do pai.
  devWaitMode?: 'pause' | 'exclude' | null;
}

export interface RolePermission {
  id: string;
  name: string;
  role: string;
  permissions: Permission[];
  // NULL/undefined = perfil global (do sistema); preenchido = perfil criado
  // por/para uma equipe interna específica (ver internal_teams.admin_ids).
  internalTeamId?: string | null;
  isSystem?: boolean;
}

export interface User {
  id: string;
  name: string;
  // Opcional: contato criado a partir de uma conversa costuma ter só nome e
  // telefone. Ver migrations/profiles_email_opcional.sql — antes o código
  // inventava um endereço fictício para satisfazer a coluna obrigatória, e
  // como ele nunca se repetia, nunca avisava que a pessoa já existia.
  // Quem não tem e-mail não faz login (a consulta de login casa por e-mail) e
  // não recebe resposta de chamado por e-mail — a tela avisa nesse caso.
  email?: string | null;
  role: string;
  permissions?: Permission[];
  companyId?: string;
  avatarUrl?: string;
  // Miniatura de avatarUrl (ver lib/services/avatar-thumb-service.ts) —
  // usada em listas com muitos avatares ao mesmo tempo (Chamados, Tickets
  // Internos) pra não pagar o peso da foto original de cada um.
  avatarThumbUrl?: string;
  phone?: string;
  phones?: string[];
  password?: string;
  mustChangePassword?: boolean;
  viewAllCompanyTickets?: boolean;
  livesInSquad?: boolean;
  isActive?: boolean;
  internalTeamIds?: string[];
  accessProfileId?: string;
  // Equipes que este usuário administra (internal_teams.admin_ids contém o
  // id dele) — pode criar/editar usuários e perfis de acesso escopados a
  // elas. Vazio/undefined para quem não administra nenhuma equipe.
  adminOfTeamIds?: string[];
  // Logo da empresa do usuário (Cliente/Funcionário) — só pra exibir na
  // sidebar/header do portal sem precisar buscar a empresa inteira à parte.
  // Ver Company.logoThumbUrl e migrations/companies_logo.sql.
  companyLogoThumbUrl?: string | null;
  status?: 'online' | 'away' | 'offline';
  statusReason?: string;
  isAdmin?: boolean;
  chatPreferences?: {
    bubbleColor?: string;
    avatarSize?: 'xs' | 'sm' | 'md' | 'lg' | 'none';
    fontSize?: 'sm' | 'md' | 'lg';
    personalStickers?: string[];
  };
}

// Classificação rápida e opcional atribuída pelo analista numa avaliação —
// mostrada no cadastro como a mais recente registrada para o cliente.
export type CustomerProfileTag = 'technical' | 'beginner' | 'challenging';

// null = "não se aplica" nesse critério — não entra na média (nem da
// avaliação em si, nem no cálculo agregado por empresa).
export interface CustomerEvaluationScores {
  knowledgeScore: number | null;
  autonomyScore: number | null;
  learningScore: number | null;
  engagementScore: number | null;
  organizationScore: number | null;
  communicationScore: number | null;
}

// 'chat_close': gerada pela pesquisa automática ao encerrar um chat.
// 'manual': preenchida direto no cadastro da empresa, sem atendimento associado.
export type CustomerEvaluationOrigin = 'chat_close' | 'manual';

// Abaixo desse número de avaliações, a média não é confiável o bastante pra
// guiar decisão — usado só pra decidir quando mostrar o aviso de amostra
// pequena (não trava nada, é sempre visual/informativo).
export const MIN_RELIABLE_EVALUATION_COUNT = 3;

// Uma avaliação pontual da empresa-cliente feita por um analista (ex: ao
// encerrar um chat) — nunca visível para o cliente. Vinculada à empresa
// (companies), não a um contato/funcionário específico, já que descreve o
// relacionamento com a conta como um todo. O cadastro da empresa mostra a
// média de todas as avaliações; o relatório lista o histórico completo.
export interface CustomerEvaluation extends CustomerEvaluationScores {
  id: string;
  companyId: string;
  analystId?: string;
  analystName?: string;
  chatSessionId?: string;
  // Contato (profiles.id) que gerou o atendimento por trás da avaliação —
  // opcional, só pra contexto/rastreabilidade; não entra na média da empresa.
  contactId?: string | null;
  contactName?: string | null;
  origin: CustomerEvaluationOrigin;
  profileTag?: CustomerProfileTag | null;
  createdAt: string;
}

export interface CustomerEvaluationSummary {
  count: number;
  averages: CustomerEvaluationScores;
  overallAverage: number;
  latestTag: CustomerProfileTag | null;
  // Notas da avaliação mais recente (não a média) — usado como ponto de
  // partida quando o cadastro do cliente permite editar direto por cima da
  // última avaliação em vez de partir do zero.
  latestScores: CustomerEvaluationScores | null;
  // Quantas avaliações vieram de atendimento real (chat_close) vs. ajuste
  // manual no cadastro — dá pra ver de cara se a média reflete interações
  // de verdade ou é maioria edição manual.
  countByOrigin: { chatClose: number; manual: number };
}

export type CompanyTrainingStatus = 'em_treinamento' | 'treinamento_concluido' | null;

export interface Company {
  id: string;
  name: string;
  industry?: string;
  phone?: string;
  // Perfil interno da empresa-cliente (nunca exposto a ela): status de
  // treinamento — mostra um indicador no chat visível só pra equipe interna
  // (ver components/chat-widget.tsx). Ver CustomerEvaluation acima para o
  // histórico de avaliações por trás da média mostrada no cadastro.
  //
  // 3 estados (2026-11-19, substituiu o campo booleano isInTraining a pedido
  // do usuário): null = nenhum status, 'em_treinamento', ou
  // 'treinamento_concluido'.
  trainingStatus?: CompanyTrainingStatus;
  // Como o status ATUAL começou ('planilha' = importação automática, 'manual',
  // 'integracao'), quando começou (só quando entrou em "em_treinamento") e
  // quando saiu de "em_treinamento" pela última vez (pra qualquer dos outros
  // dois estados) — trainingRemovedAt preenchido significa que a importação
  // nunca mais marca esta empresa sozinha (só manualmente). Só pra equipe interna.
  trainingOrigin?: 'planilha' | 'manual' | 'integracao' | null;
  trainingStartedAt?: string | null;
  trainingRemovedAt?: string | null;
  // CS e Comercial responsáveis pela empresa — hoje atribuídos manualmente a
  // um usuário da equipe interna (Administrador/Equipe/Time Interno);
  // pensados para vir de uma API externa no futuro.
  csResponsavelId?: string;
  comercialResponsavelId?: string;
  // Id do cliente no sistema "Central" (rastreamento/telemetria) — importado
  // da planilha de CS (ver lib/services/customer-sheet-service.ts), nunca
  // editado à mão aqui. Não é único: duas empresas podem compartilhar o
  // mesmo id_central quando são marcas/CNPJs na mesma conta central.
  idCentral?: string;
  // Contato decisor na empresa-cliente e telefone dele — importados da
  // planilha de CS junto com CS/Comercial Responsável (mesma fonte, mesma
  // regra de sincronização: ver lib/services/customer-sheet-service.ts).
  // Editáveis à mão aqui, mas uma sincronização nova sempre reescreve com o
  // valor da planilha quando a célula não estiver vazia.
  decisorNome?: string;
  decisorTelefone?: string;
  // Empresa desativada continua existindo, com pessoas e histórico intactos —
  // só sai do uso corrente. Substitui a exclusão, que era destrutiva de um
  // jeito silencioso: apagar a empresa deixava as pessoas dela SEM empresa
  // (FK ON DELETE SET NULL) e, por consequência, invisíveis na tela, embora
  // com todos os chamados e conversas ainda no banco.
  // Ver migrations/companies_desativar.sql.
  isActive?: boolean;
  // Endereço de /api/companies/[id]/logo (não o base64) — mesmo padrão de
  // User.avatarUrl, pra não trafegar a imagem inteira em toda listagem de
  // empresas. Ver migrations/companies_logo.sql.
  logoUrl?: string;
  // Miniatura pequena o bastante pra ir embutida (data: URL) direto na
  // listagem/sidebar, sem outra requisição — mesmo padrão de
  // User.avatarThumbUrl.
  logoThumbUrl?: string;
}

export interface PriorityConfig {
  id: string;
  label: string;
  slaHours: number;
  // A API/compat layer do Supabase retorna a coluna do Postgres sem
  // transformação (sla_hours); alguns consumidores leem esse nome direto.
  sla_hours?: number;
  slaDays?: number;
  color: string;
}

// Campos comuns às listas de configuração referenciadas por id no chamado.
// Arquivar aposenta a opção sem apagá-la: ela some dos seletores de chamado
// NOVO, mas o chamado antigo continua apontando pra ela e exibindo o rótulo.
// Existe porque a FK dessas colunas é ON DELETE SET NULL — excluir um item em
// uso esvaziava o campo do chamado em silêncio, sem recuperação
// (ver migrations/config_lists_archive.sql).
export interface ArchivableConfig {
  isArchived?: boolean;
  archivedAt?: string | null;
  // Quantos registros usam este item. Só vem quando a tela pede (`usage=1`) —
  // é o que decide entre oferecer "arquivar" ou "excluir".
  usageCount?: number;
}

export interface CategoryConfig extends ArchivableConfig {
  id: string;
  label: string;
}

export interface RequestTypeConfig extends ArchivableConfig {
  id: string;
  label: string;
}

export interface ProductConfig extends ArchivableConfig {
  id: string;
  label: string;
}

// Classificação da solução do TICKET INTERNO, preenchida na conclusão. Duas
// listas editáveis em Configurações — ver
// migrations/internal_ticket_effort_outcome.sql para o porquê de serem dois
// campos e não um.
export interface EffortConfig extends ArchivableConfig {
  id: string;
  label: string;
  // Peso na carga ponderada dos relatórios (Imediato 1 … Crítico 8).
  weight: number;
  color: string;
  sortOrder: number;
}

export interface OutcomeConfig extends ArchivableConfig {
  id: string;
  label: string;
  // Desfecho que representa defeito de produto — base da taxa de "bug que
  // escapou ao cliente", independente do rótulo escolhido.
  countsAsDefect: boolean;
  color: string;
  sortOrder: number;
}

export interface TagConfig {
  id: string;
  label: string;
  color: string;
  domain: 'chat' | 'ticket';
  // Tag principal desta subtag — null/undefined = esta já É uma tag
  // principal (2026-10-21, reformulação de tags em hierarquia). Só tags SEM
  // parentTagId podem ser escolhidas como principal de outra (2 níveis só).
  parentTagId?: string | null;
}

export enum TicketPriority {
  LOW = 'Baixa',
  MEDIUM = 'Média',
  HIGH = 'Alta',
  URGENT = 'Urgente'
}

export interface InternalTicket {
  subStatus?: string | null;      // sub-status do status principal (ex.: Resolvido > Aguardando Publicação)
  gut?: import('@/lib/gut').GutScores | null;               // Matriz GUT (G, U, T de 1 a 5), 2026-12-04
  gutRanking?: import('@/lib/gut').GutRankingInfo | null;   // posição/pontuação calculadas pelo servidor (listas)
  resolvedAt?: string | null;     // Entrega Real: primeira vez que virou Resolvido
  qaRejected?: boolean;           // Reprovação de QA (manual, sem pontuação)
  notABug?: boolean;              // "Não é um bug" (manual, sem pontuação; 2026-12-08)
  lateDelivery?: boolean;         // Atraso na entrega: resolvido depois do prazo
  environmentRejected?: boolean;  // Ambiente reprovado (manual, sem pontuacao)
  // Prazo do Desenvolvimento: N dias uteis desde a criacao (regra do ticket interno). So vem no detalhe.
  devDeadline?: { at: string | null; days: number; minStars: number; applies: boolean } | null;
  id?: string; // Formatted ID like "int-0001"
  uuid?: string; // Real UUID from database
  // Chave de idempotência contra duplo clique/retry na CRIAÇÃO (2026-11-16)
  // — um UUID por tentativa, reaproveitado em todo clique duplo/retry dessa
  // mesma tentativa. Servidor ignora em updates. Ver InternalTicketService.saveWithDetails.
  creationRequestId?: string;
  parentTicketId?: string;
  parentTicketIds?: string[];
  internalTicketNumber?: number;
  title: string;
  teamId?: string;
  internalTeamId?: string;
  // Fila do ticket interno (2026-11-13) — substitui a equipe na tela; ticket
  // antigo fica sem fila e mostra a equipe (teamId) só para consulta.
  internalQueueId?: string | null;
  assigneeId?: string;
  priority: number;
  tags: string[];
  creatorId?: string;
  description: string;
  createdAt?: string;
  updatedAt?: string;
  slaLimit?: string | null;
  expectedPublishDate?: string | null;
  // Marcador informativo: hotfix cadastrado ao qual este ticket se refere —
  // ver app/(portal)/hotfixes/page.tsx.
  hotfixId?: string | null;
  // Item (hotfix/publicação) de um ciclo de publicação, quando vinculado
  // por lá — independente do hotfixId acima (fluxo achatado legado). Ver
  // components/release-timeline.tsx.
  releaseItemId?: string | null;
  // Classificação da solução, preenchida na conclusão (ver EffortConfig /
  // OutcomeConfig). Esforço alimenta a carga ponderada e Desfecho a taxa de
  // defeito no relatório de Carga e Complexidade.
  effortId?: string | null;
  outcomeId?: string | null;
  // Lista de valores possíveis passou a ser configurável (Configurações >
  // Geral > Status), não dá mais pra travar num union fixo de strings.
  status?: string;
}

export interface Ticket {
  id: string;
  ticketNumber?: number;
  title: string;
  description: string;
  status: TicketStatus;
  // Detalhe opcional dentro do status principal (ex.: "Aguardando Cliente" ->
  // "Feedback") — ver config_statuses.parent_status_id / StatusManager.
  subStatus?: string | null;
  priority: TicketPriority | string;
  companyId?: string;
  customerId: string;
  customerName?: string;
  assigneeName?: string;
  employeeIds?: string[];
  assigneeId?: string;
  createdAt: string;
  // Autor do chamado (tickets.created_by) — quem preencheu o formulário ou
  // gerou a partir do chat, não confundir com customerId (a favor de quem o
  // chamado é aberto). Sempre gravado no INSERT, nunca editável depois.
  createdBy?: string;
  completedAt?: string;
  updatedAt: string;
  category?: string; // legado: pré-split Fila/Categoria/Tipo de Solicitação, mantido só para compat com integrações externas — código novo não precisa mais preenchê-lo
  queueId?: string;
  categoryId?: string;
  requestTypeId?: string;
  productId?: string;
  tags: string[];
  attachments?: Attachment[];
  relatedTickets?: string[];
  history?: any[];
  internalTicketId?: string;
  slaLimit?: string;
  // Sessão de chat que originou este chamado (ver saveTicketFromChatSession em
  // app/actions.ts) — usada pra buscar o histórico da conversa ao vivo em vez
  // de duplicá-lo em `description`.
  chatSessionId?: string;
  // Preenchido só quando este chamado foi absorvido numa mesclagem (item 12
  // do roadmap) — aponta pro chamado sobrevivente. Ver mergeTickets em
  // app/actions.ts.
  mergedIntoId?: string;
  // Avaliação do chamado pelo cliente (Bom/Ruim + comentário) — presente só
  // quando a rota que buscou o chamado também buscou a avaliação (GET
  // ?action=evaluation em app/api/tickets/route.ts). null = sem avaliação ainda.
  evaluation?: TicketEvaluation | null;
}

// Avaliação do chamado (não confundir com a pesquisa de satisfação da
// CONVERSA de chat, chat_histories.rating) — uma por chamado, gravada pelo
// Cliente/Funcionário depois que o chamado é Concluído, somente-inserção
// (migrations/ticket_evaluations.sql): não pode ser editada nem excluída.
export interface TicketEvaluation {
  id: string;
  ticketId: string;
  rating: 'good' | 'bad';
  comment: string | null;
  createdAt: string;
  customerName?: string | null;
}

export interface Message {
  id: string;
  ticketId?: string;
  senderId: string;
  // Preenchidos pela rota (JOIN com profiles) desde o hotfix 31/08/2026 — só
  // em GET ?action=messages. Existem pra que o nome/avatar de quem mandou a
  // mensagem não dependa de o client já ter uma lista separada de usuários
  // carregada (que Cliente/Funcionário não tem acesso, ver /api/users).
  senderName?: string | null;
  senderAvatarThumbUrl?: string | null;
  // Papel de quem mandou — só pro botão "Ciente" (2026-11-04) saber se a
  // mensagem é do cliente/funcionário (só essas podem ser marcadas).
  senderRole?: string | null;
  text: string;
  timestamp: string;
  isVisibleToCustomer: boolean;
  // 'system_log' é igual a 'system' (evento automático, não digitado por
  // ninguém) mas nunca aparece na conversa/feed visível — só na aba
  // Histórico. Usado pra edição de descrição, que é "gravada" mas não vira
  // mensagem (ver ticket-diff / handleUpdateTicket / saveMainTicketDescription).
  type: 'text' | 'system' | 'internal' | 'system_log';
  attachments?: Attachment[];
  // Cliente leu via WhatsApp (digitou "Prosseguir") — 2026-10-21. Nunca
  // setado localmente; só a resposta real do webhook Pyvon grava isto.
  readByCustomerAt?: string | null;
  // Botão "Ciente" (2026-11-04): equipe marcou a mensagem do cliente como
  // vista sem responder de fato — tira o chamado do card "Sem Resposta".
  acknowledgedAt?: string | null;
  acknowledgedByName?: string | null;
}

export interface Attachment {
  id: string;
  name: string;
  type: string;
  url: string;
  size: number;
  // Cópia só para TOCAR no navegador (vídeo H.265 convertido, áudio de voz
  // reencodado), gravada ao lado do original desde 2026-12-04. Players usam
  // playbackUrl ?? url; download e envio usam sempre `url` (o original).
  playbackUrl?: string;
  // Preenchido de forma assíncrona depois do envio, quando a transcrição
  // local de áudio está habilitada (ver lib/services/transcription-service.ts).
  transcription?: string;
}

export type WhatsappProvider = 'baileys' | 'pyvon';

export interface WhatsappInstance {
  id: string;
  name: string;
  phone: string;
  status: 'connected' | 'disconnected' | 'connecting' | 'error';
  qrCode?: string;
  // 'baileys' (QR Code, WhatsApp Web não-oficial) ou 'pyvon' (BSP/CRM que
  // cuida da conexão oficial). Integração com a Meta Cloud API direta existiu
  // aqui antes e foi removida (2026-09-17, pedido do usuário).
  provider: WhatsappProvider;
  // Nunca inclui o access_token de verdade pro client — só se já está
  // configurado ou não (ver getWhatsappInstances em app/actions.ts).
  hasAccessToken?: boolean;
  // Só para 'pyvon': 'prod' (api.pyvon.io) ou 'dev' (api-dev.pyvon.io).
  pyvonEnvironment?: 'prod' | 'dev';
  // Só para 'pyvon': canal padrão a usar quando o tenant tem mais de um canal
  // oficial ativo (Suporte, Comercial...) — sem isso, bot-response/bot-template
  // recusam com 422 "Mais de um canal oficial ativo: informe channel_id".
  pyvonChannelId?: number;
}

export interface Queue {
  id: string;
  name: string;
  description?: string;
  whatsappInstanceId?: string;
  memberIds: string[];
  includeInternalChats: boolean;
  // 'round_robin' (padrão) ou 'daily_balance' — item 14 do roadmap.
  routingStrategy: string;
  createdAt: string;
}

// Item 17 do roadmap — cadastro de hotfix / janela de release (fluxo
// ACHATADO, sem ciclo nenhum — 1 nome, 1 data, publishedAt trava o
// registro). Nada a ver com o ciclo de publicação abaixo — EXCETO pelo
// vínculo opcional releaseCycleId/releaseItemId (2026-10-21): ligar um
// hotfix solto a um ciclo cria um release_item "espelho" (snapshot, não
// sincronizado depois) e marca o hotfix como vinculado. ⚠️ Depende de
// migration ainda NÃO aplicada em produção (moratória de banco) — ver
// CLAUDE.md seção 15, "Vincular hotfix solto a um ciclo".
export interface Hotfix {
  id: string;
  name: string;
  description?: string;
  responsibleId?: string;
  productId?: string;
  expectedDate: string; // YYYY-MM-DD
  publishedAt?: string;
  releaseCycleId?: string | null;
  releaseItemId?: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------
// Ciclo de publicação (2026-10-19, reestruturado no mesmo dia a pedido do
// usuário). Um CICLO é um intervalo de tempo com UMA timeline
// compartilhada (release_cycles/ReleaseCycleStage); Hotfix e Publicação
// (Emergencial/Prevista) deixaram de ser "a categoria de 1 registro só" e
// passaram a ser ITENS independentes — vários de cada — dentro do mesmo
// ciclo (release_items), cada item na sua posição (currentStageId) na
// timeline compartilhada. Ver components/release-timeline.tsx.

export type ReleaseItemType = 'hotfix' | 'emergencial' | 'prevista';
export type ReleaseStageStatus = 'pendente' | 'em_andamento' | 'concluida' | 'atrasada' | 'em_risco';

export interface ReleaseCycleStage {
  id: string;
  cycleId: string;
  templateStageId?: string | null;
  stageOrder: number;
  name: string;
  description?: string | null;
  color: string;
  icon?: string | null;
  startDate: string; // YYYY-MM-DD, pode ter sido arrastada/editada
  endDate: string;
  plannedStartDate: string; // congelada na criação — nunca muda depois
  plannedEndDate: string;
  teamId?: string | null;
  responsibleIds: string[];
  notes?: string | null;
  completedAt?: string | null;
}

export interface ReleaseItem {
  id: string;
  cycleId: string;
  itemType: ReleaseItemType;
  name: string;
  description?: string | null;
  responsibleId?: string | null;
  currentStageId?: string | null;
  completedAt?: string | null;
  internalTicketCount: number;
  clientTicketCount: number;
  /** Veio de "vincular hotfix solto" — snapshot, não sincronizado com o hotfix depois. */
  sourceHotfixId?: string | null;
  createdAt: string;
}

export interface ReleaseCycle {
  id: string;
  name: string;
  description?: string | null;
  templateId?: string | null;
  anchorDate?: string | null; // YYYY-MM-DD, base dos deslocamentos do modelo
  responsibleId?: string | null;
  publishedAt?: string | null; // setado quando a ÚLTIMA etapa é concluída — trava o ciclo inteiro
  createdAt: string;
  stages: ReleaseCycleStage[];
  items: ReleaseItem[];
}

export interface ReleaseTemplateStage {
  id: string;
  templateId: string;
  stageOrder: number;
  name: string;
  description?: string | null;
  color: string;
  icon?: string | null;
  offsetStartDays: number;
  offsetEndDays: number;
  defaultTeamId?: string | null;
  defaultResponsibleIds: string[];
}

export interface ReleaseTemplate {
  id: string;
  name: string;
  description?: string | null;
  isActive: boolean;
  createdAt: string;
  stages: ReleaseTemplateStage[];
}

export interface QuickNote {
  id: string;
  shortcut: string;
  content: string;
  category: string;
}

export interface MessageReaction {
  userId: string;
  emoji: string;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: string;
  // 'internal': aviso de bastidores (ex: transferência entre analistas/fila)
  // que nunca deve aparecer pra quem está do lado do cliente (role Cliente/
  // Funcionário) — ver filtro em chat-widget.tsx (selectedChatMessageRows).
  // 'image': preview inline no Chat Interno (chat com cliente já detecta
  // imagem por mime-type mesmo com type: 'file', ver lib/attachment-kind.ts).
  type: 'text' | 'system' | 'internal' | 'file' | 'image' | 'gif' | 'sticker';
  // Soft-delete: texto original nunca é apagado da linha (ver deletedAt),
  // isDeleted só controla a exibição ("mensagem apagada").
  isDeleted?: boolean;
  deletedAt?: string | null;
  isEdited?: boolean;
  editedAt?: string | null;
  replyToId?: string;
  // 2o check (cinza, "entregue"): cliente do destinatário sincronizou.
  deliveredBy?: string[];
  // 3o check (colorido, "lido"): destinatário abriu essa conversa de fato —
  // sempre subconjunto de deliveredBy.
  readBy?: string[];
  // Encaminhamento pro WhatsApp (Baileys/Meta/Pyvon), independente do
  // deliveredBy/readBy acima (aquilo é sincronização dentro do portal).
  // 'sending' só existe otimista no client, nunca persistido — o servidor só
  // grava 'sent'/'failed'. Sem 'delivered'/'read': o Pyvon não fornece
  // confirmação de entrega hoje ("hoje o contrato não a fornece"), então não
  // inventamos esse estado — mostrar ticks de entrega/leitura seria dado
  // falso. undefined = mensagem sem canal WhatsApp associado.
  whatsappStatus?: 'sending' | 'sent' | 'failed';
  whatsappError?: string;
  // true = a mensagem tem um id do Pyvon (inbound do cliente, ou envio nosso já
  // confirmado por ele) e portanto PODE ser citada — o Pyvon só cita mensagem
  // que ele conhece. Calculado no servidor; só existe em conversas do Pyvon.
  pyvonQuotable?: boolean;
  reactions?: MessageReaction[];
  metadata?: {
    fileUrl?: string;
    fileName?: string;
    fileSize?: number;
    gifUrl?: string;
    stickerUrl?: string;
    attachments?: Attachment[];
    // Citações @nome no chat interno em grupo (components/(portal)/chat-internal).
    // Nome vem "congelado" no momento do envio pra destacar certo mesmo se o
    // usuário for renomeado depois.
    mentions?: { id: string; name: string }[];
    // Só ENTRADA (o widget informa qual mensagem quer citar): o servidor troca
    // isto por replyTo, montado a partir do banco (push-message).
    replyToMessageId?: string;
    // Mensagem citada ("responder" do WhatsApp) — canal Pyvon.
    replyTo?: ChatReplyQuote;
    // Mensagem de encerramento com a pesquisa — o servidor grava só uma por
    // conversa (push-message, app/api/chats/route.ts).
    closingSurvey?: boolean;
  };
  attachments?: Attachment[];
}

// Trecho da mensagem citada, guardado junto da resposta: fica fixo mesmo que a
// original seja editada/apagada depois, como no WhatsApp.
export interface ChatReplyQuote {
  // Ausente quando a citação não aponta pra uma mensagem que temos no banco
  // (ex.: cliente citou uma mensagem de template) — aí só mostra o trecho.
  messageId?: string;
  senderName?: string | null;
  text?: string;
  kind?: 'text' | 'image' | 'audio' | 'video' | 'file';
}

export interface ChatSession {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone?: string;
  assigneeId?: string;
  queueId?: string;
  status: 'pending' | 'active' | 'closed';
  ticketId?: string;
  ticketNumber?: number;
  messages: ChatMessage[];
  startedAt: string;
  lastMessageAt: string;
  awaitingSurveyUntil?: string;
  // Ids de config_tags (domain='chat') vinculados pelo atendente em tempo real.
  tags?: string[];
  // Canal de origem — decide se a resposta deve ser espelhada pro WhatsApp
  // (forwardMessageToWhatsApp, chat-widget.tsx). undefined = sessão anterior a
  // este campo, cai no comportamento antigo (baseado em customerPhone).
  channel?: 'whatsapp_baileys' | 'pyvon' | 'widget';
}

export interface SurveySettings {
  enabled: boolean;
  message: string;
  responseWindowHours: number;
}

export interface EmailSettings {
  enabled: boolean;
  smtpHost: string;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  fromName: string;
  fromEmail: string;
}

export interface AutomationSetting {
  event_key: string;
  enabled: boolean;
  message: string;
  delay_minutes: number;
  first_occurrence_only: boolean;
  trigger_status: string | null;
  // Canal de e-mail — independente do WhatsApp acima, mesmo evento/atraso.
  email_enabled: boolean;
  email_subject: string | null;
  // Template Pyvon usado como fallback quando o canal resolvido for Pyvon e
  // a janela de 24h estiver fechada (bot-response não entrega texto livre
  // fora dela) — null = sem fallback, o disparo falha e fica registrado.
  pyvon_template_id: string | null;
  updated_at: string;
}

export interface InternalGroup {
  id: string;
  name: string;
  imageUrl?: string;
  type: 'direct' | 'group';
  memberIds: string[];
  messages: ChatMessage[];
  lastMessage?: Pick<ChatMessage, 'id' | 'senderId' | 'senderName' | 'text' | 'timestamp' | 'type' | 'isDeleted'> | null;
  lastMessageAt: string;
  // Mensagens de outros membros ainda não lidas por MIM (a API já resolve
  // "por mim" pela sessão) — badge da lista, mesmo padrão do WhatsApp.
  unreadCount?: number;
  pinnedBy?: string[];
  pinnedMessageIds?: string[];
  mutedBy?: string[];
  readLaterBy?: string[];
  hiddenBy?: string[];
}

export interface AnalystStatus {
  userId: string;
  isOnline: boolean;
  lastActive: string;
  currentLoad: number;
  currentReason?: string;
  // 'online' | 'away' | 'offline' — granularidade extra sobre isOnline,
  // usado pra distinguir "Ausente" (away, mas tecnicamente is_online=true
  // em alguns fluxos) de "Online" de fato na presença exibida no chat.
  status?: string;
  // Quantas trocas de status reais hoje (heartbeat repetido não conta) —
  // visibilidade admin pra sinalizar padrão estranho na fila, ver
  // app/(portal)/queues/page.tsx.
  statusChangesToday?: number;
  // Quando ficou online pela primeira vez hoje — define a posição no
  // rodízio (lib/services/queue-routing.ts). Sair/voltar no mesmo dia não
  // muda este valor, só a virada do dia.
  queueAnchorAt?: string;
}

export interface UserStatusHistory {
  id: string;
  userId: string;
  status: 'online' | 'away' | 'offline';
  reason?: string;
  timestamp: string;
  duration?: number; // em segundos
}

export interface AbsenceReason {
  id: string;
  label: string;
}

export interface SavedFilter {
  id: string;
  name: string;
  filters: any;
}

// lib/services/metrics-service.ts — fonte única de cálculo das métricas de
// chat (dashboard/relatórios consomem daqui, nunca recalculam por conta
// própria). Ver comentário no topo daquele arquivo para as convenções de
// mediana/fuso/transferência/"resposta automática".
export interface MetricsFilter {
  startDate: string; // 'YYYY-MM-DD', calendário America/Sao_Paulo
  endDate: string;   // 'YYYY-MM-DD', inclusive, mesmo calendário
  queueId?: string;
  instanceId?: string; // resolvido via queues.whatsapp_instance_id — sessões sem fila ficam de fora
  companyId?: string;  // via profiles.company_id do customer_id — sessões só-por-telefone ficam de fora
  analystId?: string;  // chat_sessions.assignee_id (último respondente, ver convenção de transferência)
}

export interface MetricsPeriodInfo {
  // true quando endDate ainda não fechou (é hoje ou está no futuro, no
  // calendário America/Sao_Paulo) — UI deve marcar o número como parcial.
  parcial: boolean;
}

export interface CountResult extends MetricsPeriodInfo {
  count: number;
}

export interface MedianP90Result extends MetricsPeriodInfo {
  medianSeconds: number | null;
  p90Seconds: number | null;
  sampleSize: number;
}

export interface PercentageResult extends MetricsPeriodInfo {
  percentage: number | null;
  numerator: number;
  denominator: number;
}

export interface MedianMinutesResult extends MetricsPeriodInfo {
  medianMinutes: number | null;
  sampleSize: number;
}

export interface AverageResult extends MetricsPeriodInfo {
  average: number | null;
  sampleSize: number;
}

export interface HourlyBucket {
  bucketStart: string; // ISO, início da hora já em America/Sao_Paulo
  count: number;
  // Só preenchido por getCargaSimultanea/getAnalistasOnline (perfil por
  // hora do dia, 0-23) — usado como chave de join estável entre as duas
  // séries, já que bucketStart chega como objeto Date do driver `pg` e
  // comparar Dates por igualdade de referência nunca bate.
  hourOfDay?: number;
}

export interface SatisfactionResult extends MetricsPeriodInfo {
  positiveRate: number | null; // positivos / avaliados
  responseRate: number | null; // avaliados / fechados no período
  // positivos / TOTAL de chats fechados no período (avaliado ou não) — pedido
  // do usuário em 2026-10-08: o "% satisfação" de sempre (positiveRate) soa
  // mais alto que a realidade quando pouca gente responde a pesquisa, porque
  // só conta quem avaliou. Esta é a mesma positividade, mas sobre o universo
  // inteiro de chats do período.
  positiveRateOfTotal: number | null;
  evaluated: number;
  totalClosed: number;
}

export interface AnalystPeak {
  analystId: string;
  analystName: string;
  peakConcurrent: number;
}

// Snapshot ao vivo — sem período, não faz parte das 11 métricas históricas
// acima (ver getChatsEmEsperaAgora/getCargaAtualPorAnalista em
// metrics-service.ts).
export interface AnalystLoadNow {
  analystId: string;
  analystName: string;
  activeChats: number;
}

// Dashboard Gerencial (Etapa 3 do roadmap "Time x Gerencial") — limites de
// faixa verde/âmbar/vermelho dos KPIs, configuráveis no banco
// (config_metric_thresholds), nunca hardcoded no componente.
export interface MetricThresholds {
  firstResponseGoodSeconds: number;
  firstResponseWarningSeconds: number;
  pct2minGoodPercentage: number;
  pct2minWarningPercentage: number;
  durationGoodMinutes: number;
  durationWarningMinutes: number;
  satisfactionGoodPercentage: number;
  satisfactionWarningPercentage: number;
  individualPeakGood: number;
  individualPeakWarning: number;
  waitingNowGood: number;
  waitingNowWarning: number;
  volumeMinExpected: number;
  // R3 "Carga e Capacidade" — chats simultâneos por analista online.
  capacityRatioGood: number;
  capacityRatioWarning: number;
  // R5 "Conta/Cliente" — sinal de risco: queda de satisfação (pontos
  // percentuais) combinada com recorrência de contato acima do limiar.
  riskSatisfactionDropPoints: number;
  riskRecurrenceRateWarning: number;
}

export type KpiStatus = 'good' | 'warning' | 'danger';

export interface ManagementAlert {
  id: string;
  severity: 'warning' | 'danger';
  message: string;
}

// Relatório "Atendimento — visão geral" (R1) e o padrão que os relatórios
// seguintes reaproveitam — ver lib/services/metrics-service.ts.
export interface HourOfDayBucket {
  hour: number; // 0-23, America/Sao_Paulo
  count: number;
}

export interface WeekdayBucket {
  weekday: number; // 0=domingo..6=sábado (EXTRACT(DOW), mesma convenção de getUTCDay() já usada no projeto)
  count: number;
}

export type ReportDimension = 'queue' | 'instance' | 'channel' | 'company' | 'analyst';

export interface DimensionBreakdownRow {
  segmentId: string | null; // null = sem esse dado (ex.: sessão sem fila/empresa)
  segmentLabel: string;
  volume: number;
  firstResponseMedianSeconds: number | null;
  firstResponseP90Seconds: number | null;
  pct2min: number | null;
  durationMedianMinutes: number | null;
  msgsPorChat: number | null;
  abandonoPercentage: number | null;
}

// Relatório "Desempenho por Analista" (R2) — abaixo de MIN_ANALYST_SAMPLE
// chats atendidos no período, a linha do analista marca amostraInsuficiente
// (a UI troca os números por aviso, mas o analista nunca some da lista).
export const MIN_ANALYST_SAMPLE = 10;

export interface AnalystPerformanceRow {
  analystId: string;
  analystName: string; // já vem anonimizado ("Analista N") pelo route quando o ator não tem reports:individual
  isSelf: boolean; // o próprio ator logado — sempre nome real, mesmo anonimizado pros outros
  amostraInsuficiente: boolean;
  chatsAtendidos: number;
  firstResponseMedianSeconds: number | null;
  durationMedianMinutes: number | null;
  msgsEnviadas: number | null;
  satisfactionPositiveRate: number | null;
  simultaneidadeMedia: number | null;
  simultaneidadePico: number | null;
  horasOnline: number | null;
  chatsPorHoraOnline: number | null; // indicador principal do relatório — null quando horasOnline = 0
  // Goods/Bads (pesquisa de satisfação): avaliacoes = respostas recebidas no período,
  // positivas = rating 1 (bom), negativas = rating -1 (ruim). Opcionais: só o R2 preenche.
  avaliacoes?: number;
  positivas?: number;
  negativas?: number;
  // Miniatura do perfil (data URL). null = sem foto; a tela mostra as iniciais.
  analystAvatarUrl?: string | null;
  // Intervalo entre a mensagem do cliente e a resposta da equipe (mediana, em segundos). Só
  // informativo: não entra na pontuação. null = nenhum turno do cliente respondido no período.
  intervaloRespostaMedianSeconds?: number | null;
  intervaloRespostaTurnos?: number;
  // Contagens para o ranking por pontos (lib/analyst-points.ts). Os pesos não entram aqui.
  points?: { volume: number; volumePoints: number; good: number; bad: number; lt1: number; lt3: number; gt3: number };
}

export interface TeamMedians {
  chatsAtendidos: number | null;
  firstResponseMedianSeconds: number | null;
  durationMedianMinutes: number | null;
  msgsEnviadas: number | null;
  satisfactionPositiveRate: number | null;
  simultaneidadeMedia: number | null;
  simultaneidadePico: number | null;
  horasOnline: number | null;
  chatsPorHoraOnline: number | null;
}

export interface AnalystAbsenceBreakdown {
  analystId: string;
  analystName: string;
  reason: string;
  hours: number;
}

// Relatório "Carga e Capacidade" (R3) — 1 linha por hora-calendário do
// período (o "dado bruto", drill-down por faixa) e o resumo por hora-do-dia
// (0-23) que agrega essas linhas. Ver lib/services/metrics-service.ts.
export interface CapacityRawBucket {
  bucketStart: string;
  dateSp: string; // dia-calendário America/Sao_Paulo, 'YYYY-MM-DD'
  hour: number; // 0-23
  cargaSimultanea: number;
  analistasOnline: number;
  picoIndividual: number;
  cargaPorAnalista: number | null; // null quando analistasOnline = 0
  critico: boolean;
}

export interface CapacityHourSummary {
  hour: number;
  cargaSimultaneaMediana: number | null;
  analistasOnlineMediana: number | null;
  picoIndividualMediana: number | null;
  cargaPorAnalistaMediana: number | null;
  diasCriticos: number;
  diasAmostrados: number;
  status: KpiStatus;
}

// Relatório "Satisfação e Qualidade" (R4) — evolui app/api/reports/survey/
// route.ts. chat_histories.rating é -1/0/1 (nunca convertido pra escala
// 1-5 de fonte externa — decisão em aberto, fora deste relatório).
export interface SatisfactionTrendBucket {
  bucketStart: string;
  evaluated: number;
  positive: number;
  positiveRate: number | null;
}

export interface SatisfactionDimensionRow {
  segmentId: string | null;
  segmentLabel: string;
  evaluated: number;
  positive: number;
  negative: number;
  positiveRate: number | null;
  responseRate: number | null;
  amostraInsuficiente: boolean;
}

export interface SatisfactionTimeRangeRow {
  rangeLabel: string;
  evaluated: number;
  positive: number;
  positiveRate: number | null;
}

export interface NegativeEvaluationRow {
  historyId: string;
  sessionId: string | null;
  customerName: string;
  analystName: string | null;
  finishedAt: string;
  firstResponseSeconds: number | null;
  durationSeconds: number | null;
  ticketNumber: number | null;
}

// Relatório "Conta/Cliente" (R5) — único dos cinco que responde pergunta
// comercial (diretoria/CS), não operacional.
export interface AccountSummaryRow {
  companyId: string;
  companyName: string;
  volume: number;
  minutosConsumidos: number;
  recorrenciaRate: number | null; // % de chats que são recontato do mesmo cliente em até 72h
  positiveRate: number | null;
  responseRate: number | null;
  avaliacaoInternaMedia: number | null; // customer_evaluations, critério em branco não entra na média
  sinalRisco: boolean; // queda de satisfação vs. período anterior + recorrência alta — calculado na rota
  risco: AccountRiskCriteria; // valores de cada critério, para explicar o sinal ao expandir a conta
}

// Critérios do sinal de risco. Os dois precisam ser atendidos para o sinal aparecer.
export interface AccountRiskCriteria {
  queda: {
    satisfacaoAnterior: number | null;
    satisfacaoAtual: number | null;
    quedaPontos: number | null; // anterior − atual, em pontos percentuais
    limitePontos: number;
    atende: boolean | null;     // null = sem dado para comparar (empresa sem avaliação no período anterior)
  };
  recorrencia: {
    atual: number | null;
    limite: number;
    atende: boolean | null;
  };
  criteriosAtendidos: number; // de 2
}

export interface AccountTopContact {
  customerId: string;
  customerName: string;
  volume: number;
  minutosConsumidos: number;
}

export interface AccountMonthlyBucket {
  monthStart: string;
  volume: number;
  minutosConsumidos: number;
  positiveRate: number | null;
  recorrenciaRate: number | null;
}

// ==========================================================================
// GIRO DE ATENDIMENTO
// ==========================================================================
// Rodízio diário da equipe de suporte — não confundir com Fila (Queue), que
// distribui a conversa que chega. Aqui a pergunta respondida é "de quem é a
// vez de pegar o próximo atendimento hoje".

/** Tipos de atendimento de uma linha do Giro. Chamado é o padrão. */
export const GIRO_SERVICE_TYPES = ['Chamado', 'Telefone', 'Almoço', 'Ausente'] as const;
export type GiroServiceType = typeof GIRO_SERVICE_TYPES[number];

/**
 * Vagas de almoço do dia: cada horário tem um número fixo de vagas — 1 vaga
 * às 11:00 e 14:00, 4 vagas às 12:00 e 13:00 (10 vagas no total, pedido do
 * time). Zera sozinho todo dia porque é contado em cima de
 * `giro_day_rows.lunch_time`, que nasce vazio a cada novo dia de Giro — não
 * precisa de reset explícito em lugar nenhum.
 */
/**
 * Horário de almoço configurável em Configuração > Horários de almoço
 * (lib/services/giro-service.ts:listLunchCapacity, tabela
 * giro_lunch_slots — uma linha por vaga, `capacity` é quantas linhas
 * existem com aquele horário). Não é mais uma lista fixa em código.
 */
export interface GiroLunchCapacity {
  time: string;
  capacity: number;
}

/** Quantas pessoas já ocupam cada horário — conta só linhas com almoço
 * marcado; o resto (checklist, tipo de atendimento etc.) não entra aqui. */
export function countLunchOccupancy(rows: { lunchTime: string | null }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    if (!r.lunchTime) continue;
    counts[r.lunchTime] = (counts[r.lunchTime] ?? 0) + 1;
  }
  return counts;
}

/**
 * Vagas restantes num horário PARA QUEM ESTÁ EDITANDO — desconta a própria
 * linha da contagem, senão a pessoa ficaria travada no horário que ela mesma
 * já ocupa (a vaga dela não é "de outro", é dela).
 */
export function lunchSlotsRemaining(
  time: string,
  occupancy: Record<string, number>,
  ownCurrentLunchTime: string | null,
  capacity: GiroLunchCapacity[]
): number {
  const slot = capacity.find(s => s.time === time);
  if (!slot) return 0;
  const occupied = (occupancy[time] ?? 0) - (ownCurrentLunchTime === time ? 1 : 0);
  return Math.max(0, slot.capacity - occupied);
}

export interface GiroChecklistItem {
  id: string;
  label: string;
  sortOrder: number;
  isActive: boolean;
}

export interface GiroParticipant {
  userId: string;
  name: string;
  avatarUrl?: string | null;
  avatarThumbUrl?: string | null;
  workSchedule: string | null;
  positionType: 'free' | 'fixed';
  fixedPosition: number | null;
  /**
   * Ordem "programada" entre os livres — o que o admin define arrastando a
   * lista em Configuração. Base da rotação quando não há giro anterior pra
   * herdar (participante novo, ou giro sendo montado pela primeira vez).
   */
  baseOrder: number;
  outOfRotation: boolean;
  absentUntil: string | null;
  absenceNote: string | null;
  /** Derivado no servidor: absentUntil ainda no futuro. */
  isAbsent: boolean;
}

export interface GiroRow {
  id: string;
  userId: string;
  userName: string;
  avatarUrl?: string | null;
  avatarThumbUrl?: string | null;
  position: number;
  serviceType: GiroServiceType;
  serviceTime: string | null;
  note: string | null;
  lunchTime: string | null;
  /** Mapa itemId -> marcado. Item removido do cadastro simplesmente some da tela. */
  checklist: Record<string, boolean>;
  workSchedule: string | null;
  isFixed: boolean;
  isHandoff: boolean;
  /** Quantos atendimentos esta pessoa já concluiu hoje — quem tem menos vai na frente. */
  completedCount: number;
  /**
   * Presença ATUAL (analyst_status) é "Ausente" com motivo "Almoço" — não é o
   * `serviceType` manual da própria linha do Giro (que é outro campo, opcional
   * e não relacionado). Pedido do usuário (2026-09-28): quem está na vez e
   * entra em almoço não deve continuar marcado como "na vez" — ver `isCurrent`.
   */
  isAwayForLunch: boolean;
  /**
   * Primeiro da ordem (por `position`) que NÃO está em almoço agora
   * (`isAwayForLunch`) — "pular pro próximo até ele voltar": não mexe em
   * `position` nem em nada gravado, é recalculado a cada leitura a partir da
   * presença ao vivo. Se todo mundo estiver em almoço, cai de volta pra
   * `position === 1` (alguém precisa estar marcado; melhor um em almoço do
   * que ninguém). Único no dia — sempre exatamente uma linha com `true`.
   */
  isCurrent: boolean;
}

export interface GiroHistoryEntry {
  id: string;
  userId: string | null;
  userName: string;
  serviceType: GiroServiceType;
  serviceTime: string | null;
  note: string | null;
  createdAt: string;
}

export interface GiroDay {
  id: string;
  date: string; // AAAA-MM-DD — chave de ordenação/consulta, exibida como DD/MM/AAAA
  handoffMode: 'auto' | 'pinned' | 'none';
  handoffUserId: string | null;
  rows: GiroRow[];
  history: GiroHistoryEntry[];
  /** Data passada: abre somente leitura, nunca gera nem regera. */
  isReadOnly: boolean;
  /** `false` quando a data é passada e nunca teve giro — a tela mostra vazio. */
  exists: boolean;
}

// Visão de CHAMADO do Desempenho por Analista (app/api/reports/analysts action=tickets).
export interface TicketPointsBreakdownRow {
  sla: number;
  primeiraResposta: number;
  resolvidoPrimeiroContato: number;
  backlog: number;
  reabertura: number;
  total: number;
}

export interface TicketAnalystRow {
  analystId: string;
  analystName: string;
  avatarUrl: string | null;
  isSelf?: boolean;
  chamados: number;
  amostraInsuficiente: boolean;
  slaPct: number | null;       // % dos chamados medidos dentro do SLA
  slaMiss: number;
  slaPendentes: number;
  frMedianaMin: number | null; // mediana da 1ª resposta com interação do cliente, em minutos
  frAmostra: number;
  nasceramPct: number | null;  // % dos chamados com histórico que nasceram resolvidos
  reaberturaPct: number | null;
  backlog: number;
  reaberturas: number;
  points: TicketPointsBreakdownRow;
  // Contagens que embasam os percentuais (para os cards de detalhe).
  slaOk: number;
  frNoPrazo: number;
  frForaPrazo: number;
  nasceram: number;
  comHistorico: number;
  fechados: number;
  reabertos: number;
}

export interface TicketObjetivo {
  id: string;
  objetivo: string;
  kpi: string;
  unidade: '%' | 'min' | 'chamados';
  sentido: '>=' | '<=';
  meta: number;
  atual: number | null; // null = sem dado ou amostra insuficiente
  amostra: number;
  dono: string;
  freq: string;
  gap: number | null;
  atingiu: boolean | null;
}

export interface TicketTimeTotals {
  chamados: number;
  slaOk: number;
  slaMiss: number;
  frNoPrazo: number;
  frForaPrazo: number;
  nasceram: number;
  comHistorico: number;
  fechados: number;
  reabertos: number;
  frAmostra: number;
  semInteracaoCliente: number;
  slaSemHistorico: number;
  slaPendentes: number;
  backlog: number;
}

// Fila de ticket interno (public.internal_ticket_queues, 2026-11-13). Não é a
// fila de atendimento de chat (Queue / public.queues).
export interface InternalTicketQueue {
  id: string;
  name: string;
  memberIds: string[];
  isActive: boolean;
  sortOrder: number;
  // Fila do desenvolvimento: a espera dela conta no bônus do GUT e os tickets
  // dela entram na posição da fila (2026-12-04).
  isDevelopment?: boolean;
  // Status que a fila usa (config_statuses, escopo internal_ticket), na ordem
  // da fila — topo e sub-status. Vazio = usa todos (2026-11-24).
  statusIds?: string[];
}
