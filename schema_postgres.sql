-- schema_postgres.sql - Pure PostgreSQL schema for OmniSupport

-- Drop existing tables/sequences if they exist
DROP TABLE IF EXISTS public.ticket_attachments CASCADE;
DROP TABLE IF EXISTS public.ticket_messages CASCADE;
DROP TABLE IF EXISTS public.ticket_tags_map CASCADE;
DROP TABLE IF EXISTS public.ticket_access CASCADE;
DROP TABLE IF EXISTS public.tickets CASCADE;
DROP TABLE IF EXISTS public.chat_messages CASCADE;
DROP TABLE IF EXISTS public.chat_participants CASCADE;
DROP TABLE IF EXISTS public.chat_sessions CASCADE;
DROP TABLE IF EXISTS public.chat_histories CASCADE;
DROP TABLE IF EXISTS public.chat_assignments CASCADE;
DROP TABLE IF EXISTS public.analyst_points_config CASCADE;
DROP TABLE IF EXISTS public.ticket_points_config CASCADE;
DROP TABLE IF EXISTS public.internal_ticket_status_periods CASCADE;
DROP TABLE IF EXISTS public.suggestion_status_history CASCADE;
DROP TABLE IF EXISTS public.suggestion_votes CASCADE;
DROP TABLE IF EXISTS public.suggestions CASCADE;
DROP TABLE IF EXISTS public.internal_ticket_gut_history CASCADE;
DROP TABLE IF EXISTS public.ticket_status_history CASCADE;
DROP TABLE IF EXISTS public.analyst_status CASCADE;
DROP TABLE IF EXISTS public.user_status_history CASCADE;
DROP TABLE IF EXISTS public.absence_reasons CASCADE;
DROP TABLE IF EXISTS public.whatsapp_instances CASCADE;
DROP TABLE IF EXISTS public.config_categories CASCADE;
DROP TABLE IF EXISTS public.config_priorities CASCADE;
DROP TABLE IF EXISTS public.config_tags CASCADE;
DROP TABLE IF EXISTS public.config_survey_settings CASCADE;
DROP TABLE IF EXISTS public.config_email_settings CASCADE;
DROP TABLE IF EXISTS public.automation_dispatches CASCADE;
DROP TABLE IF EXISTS public.automation_settings CASCADE;
DROP TABLE IF EXISTS public.config_statuses CASCADE;
DROP TABLE IF EXISTS public.quick_notes CASCADE;
DROP TABLE IF EXISTS public.queues CASCADE;
DROP TABLE IF EXISTS public.profiles CASCADE;
DROP TABLE IF EXISTS public.companies CASCADE;
DROP TABLE IF EXISTS public.internal_tickets CASCADE;
DROP TABLE IF EXISTS public.internal_ticket_queue_statuses CASCADE;
DROP TABLE IF EXISTS public.internal_ticket_queues CASCADE;
DROP TABLE IF EXISTS public.internal_teams CASCADE;
DROP TABLE IF EXISTS public.ticket_internal_links CASCADE;
DROP TABLE IF EXISTS public.internal_ticket_messages CASCADE;
DROP TABLE IF EXISTS public.internal_chats CASCADE;
DROP TABLE IF EXISTS public.internal_chat_messages CASCADE;
DROP TABLE IF EXISTS public.user_search_history CASCADE;
DROP TABLE IF EXISTS public.saved_views CASCADE;
DROP TABLE IF EXISTS public.role_permissions CASCADE;
DROP TABLE IF EXISTS public.hotfixes CASCADE;

DROP SEQUENCE IF EXISTS public.ticket_seq CASCADE;
DROP SEQUENCE IF EXISTS public.internal_ticket_seq CASCADE;
DROP SEQUENCE IF EXISTS public.chat_session_seq CASCADE;
DROP SEQUENCE IF EXISTS public.suggestion_seq CASCADE;

-- Create Public Sequences
CREATE SEQUENCE IF NOT EXISTS public.ticket_seq START 1000;
CREATE SEQUENCE IF NOT EXISTS public.internal_ticket_seq START 1;
-- Número público do atendimento (chat_sessions.public_session_number) — nasce
-- com a sessão, mesmo quando ainda não existe chamado (ex.: ligação proativa
-- via template saudacao_nova). Mesmo padrão de ticket_seq/internal_ticket_seq.
CREATE SEQUENCE IF NOT EXISTS public.chat_session_seq START 1;

-- Companies Table
CREATE TABLE public.companies (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  name TEXT NOT NULL,
  industry TEXT,
  phone TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Profiles (Users) Table (Pure PostgreSQL)
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  company_id UUID REFERENCES public.companies(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT UNIQUE, -- opcional (migrations/profiles_email_opcional.sql): contato de conversa quase nunca tem e-mail; vazio = NULL, nunca ''
  role TEXT NOT NULL DEFAULT 'Funcionário', -- 'Funcionário', 'Equipe', 'Administrador', 'Cliente', 'Time Interno' — tipo estrutural (portal, FKs), não decide mais permissões
  is_admin BOOLEAN DEFAULT FALSE,
  lives_in_squad BOOLEAN DEFAULT FALSE,
  internal_team_ids UUID[] DEFAULT '{}',
  avatar_url TEXT,
  avatar_medium_url TEXT, -- miniatura de 192px só para o Desempenho por Analista (migrations/profiles_avatar_medium.sql)
  avatar_thumb_url TEXT, -- versão minúscula (ver migrations/profiles_avatar_thumb.sql) da avatar_url, pra listas que mostram muitos avatares de uma vez sem pagar o peso da foto original
  phone TEXT,
  password TEXT, -- PBKDF2 hashed password
  must_change_password BOOLEAN DEFAULT TRUE,
  view_all_company_tickets BOOLEAN DEFAULT FALSE,
  -- Preferências de notificação por e-mail { chave: boolean }; chave ausente = ligada
  -- (migrations/profile_email_notification_prefs.sql, lib/email-notification-prefs.ts).
  email_notification_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Maior "seq" de lib/release-notes.ts que a pessoa já viu (tela Novidades)
  -- (migrations/profile_release_notes_seen.sql).
  release_notes_seen_seq INTEGER NOT NULL DEFAULT 0,
  -- Preferência pessoal do board de chamados do Dashboard: ordem das
  -- colunas, quais ficam ocultas, e modo kanban/lista. Blob de UI só do
  -- dono, sem necessidade de consulta/índice.
  dashboard_kanban_prefs JSONB,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- CS Responsável / Comercial Responsável da empresa-cliente (usuário da
-- equipe interna) — coluna adicionada aqui, depois de public.profiles
-- existir, porque companies é criada antes de profiles (profiles.company_id
-- referencia companies.id).
ALTER TABLE public.companies ADD COLUMN cs_responsavel_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.companies ADD COLUMN comercial_responsavel_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Id do cliente no sistema "Central" (rastreamento/telemetria), vindo da
-- planilha de CS (ver lib/services/customer-sheet-service.ts) — não é um
-- identificador único por empresa aqui: um mesmo id_central pode aparecer em
-- mais de uma linha da planilha quando duas marcas/CNPJs compartilham a
-- mesma conta central. TEXT porque é só referência externa, nunca usado em
-- cálculo.
ALTER TABLE public.companies ADD COLUMN id_central TEXT;

-- Decisor (nome do contato decisor na empresa-cliente) e telefone dele,
-- importados da planilha de CS (colunas AE/AF) — ver
-- lib/services/customer-sheet-service.ts. TEXT simples: é um contato externo,
-- não um usuário do sistema (diferente de cs_responsavel_id/comercial_responsavel_id).
ALTER TABLE public.companies ADD COLUMN decisor_nome TEXT;
ALTER TABLE public.companies ADD COLUMN decisor_telefone TEXT;

-- Hotfixes Table (item 17 do roadmap — cadastro de hotfix / janela de release)
CREATE TABLE public.hotfixes (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  name TEXT NOT NULL,
  description TEXT,
  responsible_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  expected_date DATE NOT NULL,
  published_at TIMESTAMP WITH TIME ZONE,
  alerted_at TIMESTAMP WITH TIME ZONE,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hotfixes_expected_date ON public.hotfixes(expected_date);

-- Internal Teams Table
CREATE TABLE public.internal_teams (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  admin_ids UUID[] DEFAULT '{}', -- usuários que administram esta equipe: podem criar/editar usuários e perfis de acesso escopados a ela
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_profiles_internal_teams ON public.profiles USING gin (internal_team_ids);
-- GET /api/integrations/v1/employees filtra sempre por role IN (...) e
-- ordena por created_at DESC, e opcionalmente por company_id — ver
-- migrations/integration_v1_indexes.sql.
CREATE INDEX IF NOT EXISTS idx_profiles_role_created_at ON public.profiles(role, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_company_id ON public.profiles(company_id);

-- Tokens de "Esqueci minha senha" (self-service, via e-mail) — uso único,
-- curta duração, nunca em texto puro (token_hash = SHA-256 do token do
-- link) — ver lib/services/password-reset-service.ts.
CREATE TABLE public.password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
  used_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_profile ON public.password_reset_tokens(profile_id);

-- Role Permissions Table ("Perfil de Acesso" na UI) — fonte única de quais
-- telas/ações um usuário tem. profiles.access_profile_id aponta pra cá; o
-- antigo join por profiles.role = role_permissions.role foi descontinuado
-- (role continua existindo em profiles só pro tipo estrutural do usuário).
CREATE TABLE public.role_permissions (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  permissions TEXT[] DEFAULT '{}',
  internal_team_id UUID REFERENCES public.internal_teams(id) ON DELETE CASCADE, -- NULL = perfil global/sistema; preenchido = perfil criado por/para uma equipe interna específica
  is_system BOOLEAN DEFAULT FALSE, -- protege os perfis padrão (Administrador etc) de edição/exclusão por admins de equipe
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- Nome só precisa ser único DENTRO do mesmo escopo — duas equipes diferentes
-- (ou uma equipe e o nível global) podem ter cada uma o seu "Acesso" sem
-- colidir. Dois índices parciais em vez de um UNIQUE(name, internal_team_id)
-- porque NULL != NULL pro Postgres — sem isso, perfis globais (internal_team_id
-- nulo) poderiam duplicar nome entre si.
CREATE UNIQUE INDEX role_permissions_name_global_idx ON public.role_permissions (name) WHERE internal_team_id IS NULL;
CREATE UNIQUE INDEX role_permissions_name_team_idx ON public.role_permissions (name, internal_team_id) WHERE internal_team_id IS NOT NULL;

-- "Perfil de Acesso" do usuário — única fonte de permissões/telas. Fica como
-- ALTER (não como coluna inline lá em cima) porque profiles é criada antes
-- de role_permissions existir neste script.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS access_profile_id UUID REFERENCES public.role_permissions(id) ON DELETE SET NULL;

-- Analyst Status
-- Nota: coluna "status" (online/away/offline) é gravada em produção por
-- updateUserStatus/log-status-change mas não existe aqui nem em nenhuma
-- migration rastreável — drift pré-existente, fora do escopo desta mudança.
CREATE TABLE public.analyst_status (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_online BOOLEAN DEFAULT FALSE,
  last_active TIMESTAMP WITH TIME ZONE DEFAULT now(),
  current_load INTEGER DEFAULT 0,
  current_reason TEXT,
  status TEXT DEFAULT 'online',
  -- Início do status/motivo ATUAL (só muda quando status ou current_reason
  -- realmente mudam) — diferente de last_active, que o heartbeat de presença
  -- recarrega a cada ~60s mesmo sem o status mudar. O cronômetro de almoço
  -- (app-context.tsx) depende de status_since, não de last_active, pra
  -- sobreviver a fechar/reabrir o sistema no meio do almoço.
  status_since TIMESTAMP WITH TIME ZONE,
  -- Ordem do rodízio de atendimento (ver migrations/queue_daily_anchor.sql e
  -- lib/services/queue-routing.ts): gravada só na primeira vez que o analista
  -- fica online no dia, pra não perder a posição ao ficar ausente/reconectar.
  queue_anchor_at TIMESTAMP WITH TIME ZONE,
  queue_anchor_date DATE
);

-- User Status History
CREATE TABLE public.user_status_history (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  reason TEXT,
  duration INTEGER DEFAULT 0,
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);
CREATE INDEX idx_user_status_history_user_time ON public.user_status_history(user_id, timestamp);

-- Absence Reasons
CREATE TABLE public.absence_reasons (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Config Statuses
CREATE TABLE public.config_statuses (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL,
  color TEXT,
  -- 'ticket' (Chamados) ou 'internal_ticket' (Tickets Internos) — cada um com
  -- sua própria lista configurável; label só precisa ser único dentro do escopo.
  scope TEXT NOT NULL DEFAULT 'ticket',
  is_closed BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  parent_status_id UUID REFERENCES public.config_statuses(id) ON DELETE CASCADE,
  -- "Não conta como SLA vencido" — só tem efeito em sub-status (parent_status_id
  -- preenchido); gravado sempre false num status de topo. Ver migrations/config_statuses_sla_exempt.sql.
  sla_exempt BOOLEAN NOT NULL DEFAULT false,
  -- Relógio da espera no desenvolvimento (GUT, migrations/internal_ticket_gut.sql):
  -- NULL = conta, 'pause' = para e fica no ranking, 'exclude' = para e sai do
  -- ranking. Sub-status sem valor herda do pai.
  dev_wait_mode TEXT CHECK (dev_wait_mode IS NULL OR dev_wait_mode IN ('pause', 'exclude')),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  UNIQUE (label, scope)
);
CREATE INDEX idx_config_statuses_scope ON public.config_statuses(scope);
CREATE INDEX idx_config_statuses_parent ON public.config_statuses(parent_status_id);

-- Config Categories
CREATE TABLE public.config_categories (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Config Request Types ("Tipo de Solicitação" do chamado)
CREATE TABLE public.config_request_types (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Config Products ("Produto" do chamado)
CREATE TABLE public.config_products (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Indicador de produto no Hotfix — mesma lista usada no campo "Produto" do
-- chamado. ALTER porque hotfixes é criada antes de config_products neste
-- script.
ALTER TABLE public.hotfixes
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.config_products(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_hotfixes_product_id ON public.hotfixes(product_id);

-- Classificação de solução do TICKET INTERNO (ver
-- migrations/internal_ticket_effort_outcome.sql). Dois campos preenchidos na
-- conclusão: Esforço responde "quanto custou" e Desfecho responde "qual foi a
-- natureza da solução". São dimensões independentes — um ticket trivial pode
-- exigir ação e um complexo pode terminar sem alteração nenhuma.
CREATE TABLE public.config_effort_levels (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  -- Peso da carga ponderada nos relatórios: contar chamado por cabeça premia
  -- quem pega os fáceis.
  weight NUMERIC(5,2) NOT NULL DEFAULT 1,
  color TEXT NOT NULL DEFAULT '#64748b',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE TABLE public.config_outcomes (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  -- Marca o que é defeito de produto, para a taxa de "bug que escapou ao
  -- cliente" não depender do rótulo literal continuar se chamando "Bug".
  counts_as_defect BOOLEAN NOT NULL DEFAULT false,
  color TEXT NOT NULL DEFAULT '#64748b',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

INSERT INTO public.config_effort_levels (label, weight, color, sort_order) VALUES
  ('Imediato', 1, '#22c55e', 1),
  ('Rotina', 2, '#3b82f6', 2),
  ('Complexo', 5, '#f59e0b', 3),
  ('Crítico', 8, '#ef4444', 4)
ON CONFLICT (label) DO NOTHING;

INSERT INTO public.config_outcomes (label, counts_as_defect, color, sort_order) VALUES
  ('Orientação/dúvida', false, '#3b82f6', 1),
  ('Configuração', false, '#8b5cf6', 2),
  ('Correção de dado', false, '#06b6d4', 3),
  ('Bug (virou ticket interno)', true, '#ef4444', 4),
  ('Melhoria/pedido novo', false, '#f59e0b', 5),
  ('Não reproduzido', false, '#64748b', 6),
  ('Duplicado', false, '#94a3b8', 7)
ON CONFLICT (label) DO NOTHING;

-- Config Priorities
CREATE TABLE public.config_priorities (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  sla_hours INTEGER NOT NULL,
  color TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Config Tags
CREATE TABLE public.config_tags (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL,
  color TEXT NOT NULL,
  domain TEXT DEFAULT 'ticket',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Hierarquia tag principal -> subtag (migrations/config_tags_parent.sql,
-- 2026-10-21), com NO MÁXIMO uma tag principal (a tela só oferece tags SEM
-- pai como opção de "principal", travando em 2 níveis). Apagar a principal
-- não apaga as subtags: elas só voltam a ser top-level.
ALTER TABLE public.config_tags
  ADD COLUMN IF NOT EXISTS parent_tag_id UUID REFERENCES public.config_tags(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_config_tags_parent_tag_id ON public.config_tags(parent_tag_id) WHERE parent_tag_id IS NOT NULL;

-- label NÃO é mais UNIQUE globalmente (reorganização de tags, 2026-10-28) —
-- a mesma subtag (ex.: "SSX Web") pode existir sob mais de uma principal
-- diferente. O que continua garantido: nenhuma tag principal repete nome
-- entre si, e nenhuma subtag repete nome dentro da MESMA principal.
CREATE UNIQUE INDEX IF NOT EXISTS config_tags_label_principal_uq ON public.config_tags (label) WHERE parent_tag_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS config_tags_label_parent_uq ON public.config_tags (parent_tag_id, label) WHERE parent_tag_id IS NOT NULL;

-- Config Survey Settings (linha única) - pesquisa de satisfação enviada ao finalizar conversa
CREATE TABLE public.config_survey_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT true,
  message TEXT NOT NULL DEFAULT 'Diga-nos como nos saímos.

Basta enviar 1, se você estiver satisfeito, ou 0, se poderíamos fazer melhor.',
  response_window_hours INTEGER NOT NULL DEFAULT 24,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT config_survey_settings_single_row CHECK (id = 1)
);

-- Config Modo de Crise (linha única) — quando enabled=true, toda sessão de
-- chat NOVA (qualquer canal: Baileys, Meta, Pyvon, widget do portal) recebe
-- automaticamente o aviso de instabilidade assim que nasce/cai na fila,
-- além da atribuição normal ao próximo analista (ver
-- lib/services/crisis-mode-service.ts). `message` editável em
-- Configurações > Sistema (2026-09-22) — NULL/vazio cai no texto padrão
-- (lib/crisis-mode-message.ts), nunca manda mensagem em branco. Liga/
-- desliga e mensagem restritos a Administrador de verdade (não basta a
-- permissão settings:system).
CREATE TABLE public.config_crisis_mode (
  id INTEGER PRIMARY KEY DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT false,
  message TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT config_crisis_mode_single_row CHECK (id = 1)
);

-- Config E-mail (SMTP, linha única) — resposta ao cliente e notificação de
-- atribuição de chamado por e-mail (Configurações > E-mail).
CREATE TABLE public.config_email_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT false,
  smtp_host TEXT,
  smtp_port INTEGER,
  smtp_secure BOOLEAN NOT NULL DEFAULT true,
  smtp_user TEXT,
  smtp_password TEXT,
  from_name TEXT,
  from_email TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT config_email_settings_single_row CHECK (id = 1)
);

-- Controle do Agente de IA em Configurações (prompt/modelo/busca semântica
-- editáveis em runtime) — ver lib/services/ai-assistant-config-service.ts.
-- Todos os campos NULL = usa o padrão hardcoded/env de sempre.
CREATE TABLE public.ai_assistant_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  system_prompt TEXT,
  model TEXT,
  semantic_search_enabled BOOLEAN,
  dissatisfaction_detector_enabled BOOLEAN,
  dissatisfaction_extra_instructions TEXT,
  avatar_source TEXT,
  avatar_crop_overrides JSONB,
  -- Chave Groq trocável por aqui (Configurações > Agente de IA), sem editar
  -- o .env — NULL = usa GROQ_API_KEY do ambiente (ver lib/groq-client.ts).
  groq_api_key TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT ai_assistant_settings_singleton CHECK (id = 1)
);
INSERT INTO public.ai_assistant_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Link da planilha do Google publicada como "Escala Fim de Semana" (ver
-- migrations/weekend_schedule_settings.sql), trocável em Configurações sem
-- deploy. NULL = usa o link padrão embutido em weekend-schedule-service.ts.
CREATE TABLE public.weekend_schedule_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  published_sheet_id TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT weekend_schedule_settings_singleton CHECK (id = 1)
);
INSERT INTO public.weekend_schedule_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Mensagens Automáticas: notificações por WhatsApp para ações do analista no chamado.
-- Seed dos 11 eventos (textos padrão) vive em migrations/add_automated_messages.sql;
-- novos eventos futuros só precisam de uma entrada no catálogo TS
-- (lib/automation-events.ts) + auto-seed on-read, sem alterar esta tabela.
CREATE TABLE public.automation_settings (
  event_key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT true,
  message TEXT NOT NULL,
  delay_minutes INTEGER NOT NULL DEFAULT 0,
  first_occurrence_only BOOLEAN NOT NULL DEFAULT false,
  trigger_status TEXT,
  -- Canal de e-mail, independente do WhatsApp acima (enabled/message) —
  -- mesmo evento, atraso e "só primeira ocorrência" compartilhados.
  email_enabled BOOLEAN NOT NULL DEFAULT false,
  email_subject TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Tickets Table
CREATE TABLE public.tickets (
  id TEXT PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::text),
  public_ticket_number BIGINT DEFAULT nextval('public.ticket_seq') NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Novo',
  -- Sub-status opcional (config_statuses.parent_status_id) — só um detalhe
  -- dentro do status principal acima, não substitui nem afeta ele.
  sub_status TEXT,
  priority TEXT NOT NULL DEFAULT 'Baixa',
  category TEXT NOT NULL DEFAULT 'Geral', -- legado: pré-split Fila/Categoria/Tipo de Solicitação, mantido só para compat com integrações externas
  category_id UUID REFERENCES public.config_categories(id) ON DELETE SET NULL,
  request_type_id UUID REFERENCES public.config_request_types(id) ON DELETE SET NULL,
  product_id UUID REFERENCES public.config_products(id) ON DELETE SET NULL,
  tags TEXT[] DEFAULT '{}',
  company_id UUID REFERENCES public.companies(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  assignee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Quem fez a última edição de campo (status, responsável, etc.) — usado só
  -- pra excluir o próprio autor do polling de notificações (ver
  -- app/api/notifications/check/route.ts), não é histórico/auditoria.
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  employee_ids UUID[] DEFAULT '{}',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  -- Full-text search (Agente de IA, search_tickets — ver
  -- lib/services/ai-assistant-service.ts) — gerada sozinha em todo
  -- INSERT/UPDATE, sem trigger manual.
  search_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('portuguese', coalesce(title, '') || ' ' || coalesce(description, ''))) STORED
);

CREATE INDEX IF NOT EXISTS idx_tickets_public_number ON public.tickets(public_ticket_number);
CREATE INDEX IF NOT EXISTS idx_tickets_category_id ON public.tickets(category_id);
CREATE INDEX IF NOT EXISTS idx_tickets_request_type_id ON public.tickets(request_type_id);
CREATE INDEX IF NOT EXISTS idx_tickets_product_id ON public.tickets(product_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON public.tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_assignee_id ON public.tickets(assignee_id);
CREATE INDEX IF NOT EXISTS idx_tickets_company_id ON public.tickets(company_id);
CREATE INDEX IF NOT EXISTS idx_tickets_search_vector ON public.tickets USING GIN (search_vector);
CREATE INDEX IF NOT EXISTS idx_tickets_customer_id ON public.tickets(customer_id);
CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON public.tickets(created_at DESC);
-- Sincronização incremental da API de integração (?updatedSince=) —
-- migrations/integration_v1_indexes.sql.
CREATE INDEX IF NOT EXISTS idx_tickets_updated_at ON public.tickets(updated_at DESC);

-- Ciclo de publicação (migrations/release_cycles_and_items.sql,
-- 2026-10-19) — ver CLAUDE.md seção 15. "Ciclo" é um intervalo de tempo com
-- UMA timeline compartilhada (release_cycles/release_cycle_stages); Hotfix
-- e Publicação (Emergencial/Prevista) são ITENS independentes — vários de
-- cada — dentro do mesmo ciclo (release_items), cada um na sua posição na
-- timeline compartilhada (current_stage_id). A tabela legada `hotfixes`
-- (fluxo achatado, sem ciclo) continua existindo, sem relação com isto.
CREATE TABLE public.release_templates (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  name TEXT NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE TABLE public.release_template_stages (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  template_id UUID NOT NULL REFERENCES public.release_templates(id) ON DELETE CASCADE,
  stage_order INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT NOT NULL DEFAULT '#2563eb',
  icon TEXT,
  offset_start_days INTEGER NOT NULL DEFAULT 0,
  offset_end_days INTEGER NOT NULL DEFAULT 0,
  default_team_id UUID REFERENCES public.internal_teams(id) ON DELETE SET NULL,
  default_responsible_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CHECK (offset_end_days >= offset_start_days)
);
CREATE INDEX IF NOT EXISTS idx_release_template_stages_template_id ON public.release_template_stages(template_id);

CREATE TABLE public.release_cycles (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  name TEXT NOT NULL,
  description TEXT,
  template_id UUID REFERENCES public.release_templates(id) ON DELETE SET NULL,
  anchor_date DATE,
  responsible_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_at TIMESTAMP WITH TIME ZONE,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Etapas do ciclo — timeline COMPARTILHADA por todos os itens dentro dele.
-- planned_start_date/planned_end_date congeladas na criação (referência de
-- "planejado x realizado"), mesmo depois de start_date/end_date arrastados.
CREATE TABLE public.release_cycle_stages (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  cycle_id UUID NOT NULL REFERENCES public.release_cycles(id) ON DELETE CASCADE,
  template_stage_id UUID REFERENCES public.release_template_stages(id) ON DELETE SET NULL,
  stage_order INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT NOT NULL DEFAULT '#2563eb',
  icon TEXT,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  planned_start_date DATE NOT NULL,
  planned_end_date DATE NOT NULL,
  team_id UUID REFERENCES public.internal_teams(id) ON DELETE SET NULL,
  responsible_ids UUID[] NOT NULL DEFAULT '{}',
  notes TEXT,
  completed_at TIMESTAMP WITH TIME ZONE,
  notified_start_at TIMESTAMP WITH TIME ZONE,
  notified_overdue_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CHECK (end_date >= start_date),
  CHECK (planned_end_date >= planned_start_date)
);
CREATE INDEX IF NOT EXISTS idx_release_cycle_stages_cycle_id ON public.release_cycle_stages(cycle_id);
CREATE INDEX IF NOT EXISTS idx_release_cycle_stages_dates ON public.release_cycle_stages(start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_release_cycle_stages_team_id ON public.release_cycle_stages(team_id);

-- Item dentro do ciclo: um Hotfix ou uma Publicação (Emergencial/Prevista)
-- de verdade. current_stage_id é só a posição na timeline compartilhada
-- pra exibição — mover um item de etapa não toca em data de ninguém.
CREATE TABLE public.release_items (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  cycle_id UUID NOT NULL REFERENCES public.release_cycles(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL CHECK (item_type IN ('hotfix', 'emergencial', 'prevista')),
  name TEXT NOT NULL,
  description TEXT,
  responsible_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  current_stage_id UUID REFERENCES public.release_cycle_stages(id) ON DELETE SET NULL,
  completed_at TIMESTAMP WITH TIME ZONE,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_release_items_cycle_id ON public.release_items(cycle_id);
CREATE INDEX IF NOT EXISTS idx_release_items_current_stage_id ON public.release_items(current_stage_id);

-- Chamado de CLIENTE vinculado ao ITEM (ticket interno usa
-- internal_tickets.release_item_id, perto de internal_tickets).
CREATE TABLE public.release_item_tickets (
  release_item_id UUID NOT NULL REFERENCES public.release_items(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  PRIMARY KEY (release_item_id, ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_release_item_tickets_ticket ON public.release_item_tickets(ticket_id);

-- Vincular hotfix solto a um ciclo (migrations/hotfix_cycle_link.sql,
-- 2026-10-21) — ALTER porque hotfixes/release_items já existem antes deste
-- ponto do script. Ligar cria um release_item espelho (snapshot) com o tipo
-- escolhido; source_hotfix_id é o caminho inverso, pra nunca criar dois
-- itens-espelho do mesmo hotfix.
ALTER TABLE public.hotfixes
  ADD COLUMN IF NOT EXISTS release_cycle_id UUID REFERENCES public.release_cycles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS release_item_id UUID REFERENCES public.release_items(id) ON DELETE SET NULL;
ALTER TABLE public.release_items
  ADD COLUMN IF NOT EXISTS source_hotfix_id UUID REFERENCES public.hotfixes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_hotfixes_release_cycle_id ON public.hotfixes(release_cycle_id);
CREATE INDEX IF NOT EXISTS idx_release_items_source_hotfix_id ON public.release_items(source_hotfix_id);

-- Fila de envio atrasado (status='pending') e histórico/auditoria
-- (status='sent'|'failed'|'skipped') na mesma tabela. Movida pra depois de
-- "Tickets Table" (bug corrigido: referenciava public.tickets antes da
-- tabela existir — nunca rodava do zero contra um banco vazio de verdade).
CREATE TABLE public.automation_dispatches (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  event_key TEXT NOT NULL,
  ticket_id TEXT REFERENCES public.tickets(id) ON DELETE CASCADE,
  recipient_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  recipient_name TEXT,
  recipient_phone TEXT,
  -- 'whatsapp' (default, dados acima) ou 'email' (usa recipient_email/subject).
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  recipient_email TEXT,
  subject TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  send_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  sent_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  -- message_id que o Pyvon devolveu no envio (WhatsApp Pyvon): é o elo com o
  -- aviso assíncrono de falha de entrega (migrations/pyvon_delivery_status.sql).
  pyvon_message_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_automation_dispatches_pending ON public.automation_dispatches(status, send_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_automation_dispatches_pyvon_message ON public.automation_dispatches(pyvon_message_id) WHERE pyvon_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_automation_dispatches_ticket_event ON public.automation_dispatches(ticket_id, event_key, status);

-- Ticket Messages Table
CREATE TABLE public.ticket_messages (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  ticket_id TEXT REFERENCES public.tickets(id) ON DELETE CASCADE,
  author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  content TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text',
  is_visible_to_customer BOOLEAN DEFAULT TRUE,
  attachments_data JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- WHERE ticket_id = $1 ORDER BY created_at — toda abertura de chamado bate
-- nisso.
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket_id ON public.ticket_messages(ticket_id, created_at);

-- "Check azul" de leitura pelo cliente, via WhatsApp/"Prosseguir"
-- (migrations/pyvon_prosseguir_no_chat.sql, 2026-10-21) — gravado direto na
-- nota, sobrevive mesmo depois que o pyvon_pending_outbound correspondente
-- for consumido/apagado.
ALTER TABLE public.ticket_messages
  ADD COLUMN IF NOT EXISTS read_by_customer_at TIMESTAMP WITH TIME ZONE;

-- "Ciente" na mensagem do cliente (migrations/ticket_messages_acknowledged.sql,
-- 2026-11-04) — marcado só pela equipe, tira o chamado do card "Chamados sem
-- Resposta" do Dashboard sem precisar responder de fato.
ALTER TABLE public.ticket_messages
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES public.profiles(id);

-- Minutos úteis do SLA/backlog de chamado (migrations/ticket_business_minutes.sql).
CREATE OR REPLACE FUNCTION public.ticket_business_minutes(p_from timestamptz, p_to timestamptz)
RETURNS numeric
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  d date;
  day_start timestamptz;
  day_end timestamptz;
  total numeric := 0;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RETURN 0;
  END IF;
  FOR d IN
    SELECT gs::date
      FROM generate_series(
        (p_from AT TIME ZONE 'America/Sao_Paulo')::date,
        (p_to AT TIME ZONE 'America/Sao_Paulo')::date,
        interval '1 day'
      ) AS gs
  LOOP
    CONTINUE WHEN EXTRACT(ISODOW FROM d) > 5;
    day_start := (d + time '08:00') AT TIME ZONE 'America/Sao_Paulo';
    day_end := (d + time '18:00') AT TIME ZONE 'America/Sao_Paulo';
    total := total + GREATEST(0, EXTRACT(EPOCH FROM (LEAST(day_end, p_to) - GREATEST(day_start, p_from)))) / 60;
  END LOOP;
  RETURN total;
END;
$$;


CREATE OR REPLACE FUNCTION public.ticket_business_deadline(p_from timestamptz, p_days integer)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  restante numeric := COALESCE(p_days, 0) * 600;
  cursor_local timestamp;
  d date;
  janela_ini timestamp;
  janela_fim timestamp;
  inicio timestamp;
  disponivel numeric;
BEGIN
  IF p_from IS NULL THEN
    RETURN NULL;
  END IF;
  IF restante <= 0 THEN
    RETURN p_from;
  END IF;

  cursor_local := p_from AT TIME ZONE 'America/Sao_Paulo';
  LOOP
    d := cursor_local::date;
    IF EXTRACT(ISODOW FROM d) > 5 THEN
      cursor_local := (d + 1) + time '08:00';
      CONTINUE;
    END IF;

    janela_ini := d + time '08:00';
    janela_fim := d + time '18:00';
    inicio := GREATEST(cursor_local, janela_ini);
    IF inicio < janela_fim THEN
      disponivel := EXTRACT(EPOCH FROM (janela_fim - inicio)) / 60;
      IF restante <= disponivel THEN
        RETURN (inicio + restante::double precision * interval '1 minute') AT TIME ZONE 'America/Sao_Paulo';
      END IF;
      restante := restante - disponivel;
    END IF;

    cursor_local := (d + 1) + time '08:00';
  END LOOP;
END;
$$;

-- SLA de chamado (config_priorities.sla_hours) em DIAS ÚTEIS inteiros, não
-- mais em horas úteis corridas (migrations/ticket_sla_business_days.sql,
-- 2026-11-16) — NÃO confundir com ticket_business_deadline/
-- ticket_business_minutes acima, que são de outra regra (backlog/"dias sem
-- interação" de Ticket Interno, migrations/ticket_business_deadline.sql).
-- Mesma fórmula de lib/sla.ts::addBusinessDays/computeTicketSlaLimit,
-- espelhada aqui pro card "SLA Vencido" do Dashboard/filtros rápidos (ver
-- app/api/search/route.ts) não divergir da data mostrada no chamado.
CREATE OR REPLACE FUNCTION public.ticket_sla_deadline_business_hours(
  p_created_at timestamptz,
  p_sla_hours integer
) RETURNS timestamptz AS $$
DECLARE
  v_local timestamp;
  v_remaining_minutes numeric;
  v_end_of_day timestamp;
  v_available_minutes numeric;
BEGIN
  v_local := p_created_at AT TIME ZONE 'America/Sao_Paulo';

  IF EXTRACT(HOUR FROM v_local) >= 18 THEN
    v_local := date_trunc('day', v_local) + interval '1 day' + interval '8 hours';
  ELSIF EXTRACT(HOUR FROM v_local) < 8 THEN
    v_local := date_trunc('day', v_local) + interval '8 hours';
  END IF;
  WHILE EXTRACT(DOW FROM v_local) IN (0, 6) LOOP
    v_local := date_trunc('day', v_local) + interval '1 day' + interval '8 hours';
  END LOOP;

  v_remaining_minutes := p_sla_hours * 60;
  WHILE v_remaining_minutes > 0 LOOP
    v_end_of_day := date_trunc('day', v_local) + interval '18 hours';
    v_available_minutes := EXTRACT(EPOCH FROM (v_end_of_day - v_local)) / 60;

    IF v_remaining_minutes <= v_available_minutes THEN
      v_local := v_local + make_interval(mins => v_remaining_minutes::int);
      v_remaining_minutes := 0;
    ELSE
      v_remaining_minutes := v_remaining_minutes - v_available_minutes;
      v_local := v_end_of_day;
      LOOP
        v_local := date_trunc('day', v_local) + interval '1 day' + interval '8 hours';
        EXIT WHEN EXTRACT(DOW FROM v_local) NOT IN (0, 6);
      END LOOP;
    END IF;
  END LOOP;

  RETURN v_local AT TIME ZONE 'America/Sao_Paulo';
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION public.ticket_sla_deadline_business_days(
  p_created_at timestamptz,
  p_sla_days integer
) RETURNS timestamptz AS $$
DECLARE
  v_cursor date;
  v_remaining integer;
BEGIN
  v_cursor := (p_created_at AT TIME ZONE 'America/Sao_Paulo')::date + 1; -- nunca conta o dia da abertura
  v_remaining := GREATEST(1, p_sla_days);

  LOOP
    IF EXTRACT(DOW FROM v_cursor) NOT IN (0, 6) THEN
      v_remaining := v_remaining - 1;
      EXIT WHEN v_remaining = 0;
    END IF;
    v_cursor := v_cursor + 1;
  END LOOP;

  RETURN (v_cursor::timestamp + interval '8 hours') AT TIME ZONE 'America/Sao_Paulo';
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- "Urgente" fica de fora da contagem por dias inteiros (decisão do usuário) —
-- continua em horas úteis; mesmo rótulo hardcoded de
-- lib/sla.ts::HOURLY_SLA_PRIORITY_LABEL.
CREATE OR REPLACE FUNCTION public.ticket_sla_deadline(
  p_created_at timestamptz,
  p_priority_label text,
  p_sla_hours integer
) RETURNS timestamptz AS $$
BEGIN
  IF p_sla_hours IS NULL OR p_sla_hours <= 0 THEN
    RETURN NULL;
  END IF;

  IF p_priority_label = 'Urgente' THEN
    RETURN public.ticket_sla_deadline_business_hours(p_created_at, p_sla_hours);
  END IF;

  RETURN public.ticket_sla_deadline_business_days(p_created_at, GREATEST(1, ROUND(p_sla_hours / 24.0)::int));
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- Histórico de status de chamado e gatilho (migrations/ticket_status_history.sql).
CREATE TABLE IF NOT EXISTS public.ticket_status_history (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  ticket_id TEXT NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  from_status TEXT,          -- NULL = criação do chamado (from_status vazio quer dizer "nasceu com este status")
  to_status TEXT NOT NULL,
  changed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  changed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ticket_status_history_ticket ON public.ticket_status_history(ticket_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_ticket_status_history_changed_at ON public.ticket_status_history(changed_at);

CREATE OR REPLACE FUNCTION public.track_ticket_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.ticket_status_history (ticket_id, from_status, to_status, changed_at, changed_by)
    VALUES (NEW.id, NULL, NEW.status, NEW.created_at, NEW.created_by);
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.ticket_status_history (ticket_id, from_status, to_status, changed_at, changed_by)
    VALUES (NEW.id, OLD.status, NEW.status, now(), NEW.updated_by);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tickets_status_history ON public.tickets;
CREATE TRIGGER trg_tickets_status_history
  AFTER INSERT OR UPDATE OF status ON public.tickets
  FOR EACH ROW EXECUTE FUNCTION public.track_ticket_status();

-- Configuração de metas e pontos de chamados (migrations/ticket_points_config.sql).
CREATE TABLE IF NOT EXISTS public.ticket_points_config (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  config JSONB NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.ticket_points_config (id, config)
VALUES (1, '{
  "metas": {"slaPct": 95, "primeiraRespostaMin": 10, "resolucaoPrimeiroContatoPct": 80, "backlogMax": 20, "reaberturaPct": 5},
  "regras": {"backlogHorasUteis": 48, "amostraMinima": 10},
  "pontos": {"slaCumprido": 10, "slaDescumprido": -15, "primeiraRespostaNoPrazo": 5, "primeiraRespostaForaPrazo": -5, "resolvidoPrimeiroContato": 10, "backlog": -5, "reabertura": -10}
}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- Valores de exemplo da configuração de chamados (migrations/ticket_points_config_valores_iniciais.sql).
UPDATE public.ticket_points_config
   SET config = '{"metas":{"slaPct":90,"primeiraRespostaMin":60,"resolucaoPrimeiroContatoPct":70,"backlogMax":20,"reaberturaPct":5},"regras":{"backlogHorasUteis":48,"amostraMinima":10},"pontos":{"slaCumprido":10,"slaDescumprido":-15,"primeiraRespostaNoPrazo":5,"primeiraRespostaForaPrazo":-5,"resolvidoPrimeiroContato":10,"backlog":-2,"reabertura":-10}}'::jsonb,
       updated_at = now()
 WHERE id = 1 AND updated_by IS NULL;

-- Chat Sessions
CREATE TABLE public.chat_sessions (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  type TEXT DEFAULT 'support',
  customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  customer_name TEXT,
  customer_phone TEXT,
  assignee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  queue_id TEXT,
  status TEXT DEFAULT 'waiting',
  ticket_id TEXT REFERENCES public.tickets(id) ON DELETE SET NULL,
  ticket_number BIGINT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  last_message_at TIMESTAMP WITH TIME ZONE,
  awaiting_survey_until TIMESTAMP WITH TIME ZONE,
  -- Tags vinculadas em tempo real pelo atendente (ids de config_tags, domain='chat').
  -- Array de texto solto, sem FK — mesmo padrão já usado em tickets.tags.
  tags TEXT[] DEFAULT '{}',
  -- Id do contato no Pyvon ("cadastro_id") — canal WhatsApp via Pyvon, ver
  -- lib/services/pyvon-service.ts. É com ele que se responde/inicia template.
  pyvon_cadastro_id INTEGER,
  -- Canal de origem ('whatsapp_baileys' | 'pyvon' | 'widget') — decide se a
  -- resposta do analista deve ser espelhada pro WhatsApp
  -- (forwardMessageToWhatsApp, chat-widget.tsx). NULL = sessão anterior a esta
  -- coluna, mantém o comportamento antigo (baseado em customer_phone).
  channel TEXT,
  -- Nota do "Histórico Cliente" enviada via template atualizacao_chamado,
  -- aguardando a PRÓXIMA mensagem do cliente pra decidir se sai
  -- automaticamente (só quando ela for exatamente "prosseguir") — ver
  -- PyvonService.handleWebhook. NULL = nenhuma nota pendente.
  pyvon_pending_note_text TEXT,
  pyvon_pending_note_set_at TIMESTAMP WITH TIME ZONE,
  -- Quem escreveu a nota pendente acima — usado só quando ela sai de
  -- verdade (sendAutomaticNoteReply em pyvon-service.ts), pra prefixar o
  -- nome do analista em negrito na mensagem ao cliente e atribuir a
  -- mensagem ao autor certo no nosso próprio chat.
  pyvon_pending_note_author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Número público do atendimento, igual ao {{2}} do template saudacao_nova —
  -- existe desde que a conversa nasce, mesmo sem chamado ainda (diferente de
  -- ticket_number, que só aparece quando um chamado é gerado). Mesmo padrão
  -- de tickets.public_ticket_number (migrations/chat_session_number_and_saudacao_nova.sql).
  public_session_number BIGINT NOT NULL DEFAULT nextval('public.chat_session_seq')
);

-- Poll de 30s (GET /api/chats?action=sessions) e a subquery correlacionada
-- em app/api/tickets/route.ts rodam contra esta tabela o tempo todo.
CREATE INDEX IF NOT EXISTS idx_chat_sessions_status ON public.chat_sessions(status);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_queue_id ON public.chat_sessions(queue_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_assignee_id ON public.chat_sessions(assignee_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_customer_id ON public.chat_sessions(customer_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_ticket_id ON public.chat_sessions(ticket_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_sessions_public_session_number
  ON public.chat_sessions (public_session_number);
-- Uma conversa aberta por telefone (WhatsApp/Pyvon: pyvon-service.ts e
-- whatsapp-service.ts dependem deste índice no ON CONFLICT) e uma por cliente
-- logado no widget. O de customer_id vale SÓ pro canal 'widget': a mesma pessoa
-- pode ter conversas abertas em canais/números diferentes (migrations/
-- chat_sessions_unique_open_phone.sql e chat_sessions_open_customer_widget_only.sql).
--
-- 2026-10-13: `migrations/chat_sessions_open_phone_per_channel.sql` aplicada
-- junto com a publicação do backend que já depende dela — permite conversa
-- do portal e do WhatsApp abertas ao mesmo tempo pro mesmo número (ver seção
-- 15, "Apagão do Pyvon por índice fora de sincronia", pra o histórico de por
-- que isso ficou pendente por quase uma semana).
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_sessions_open_phone
  ON public.chat_sessions (customer_phone, channel)
  WHERE status <> 'closed' AND customer_phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_sessions_open_customer
  ON public.chat_sessions (customer_id)
  WHERE status <> 'closed' AND customer_id IS NOT NULL AND channel = 'widget';
-- Listagem da API de integração ordena por created_at e filtra por
-- updated_at (?updatedSince=) — migrations/integration_v1_indexes.sql.
CREATE INDEX IF NOT EXISTS idx_chat_sessions_created_at ON public.chat_sessions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated_at ON public.chat_sessions(updated_at DESC);

-- Chamado -> conversa de origem (N:1, permite mais de um chamado pra mesma
-- conversa). Fica como ALTER porque chat_sessions é criada depois de tickets
-- neste script.
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS chat_session_id UUID REFERENCES public.chat_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tickets_chat_session_id ON public.tickets(chat_session_id);

-- Item 12 do roadmap: chamado absorvido numa mesclagem aponta para o chamado sobrevivente.
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS merged_into_id TEXT REFERENCES public.tickets(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tickets_merged_into_id ON public.tickets(merged_into_id);

-- Chat Participants
CREATE TABLE public.chat_participants (
  chat_id UUID REFERENCES public.chat_sessions(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  PRIMARY KEY (chat_id, user_id)
);

-- Chat Messages
CREATE TABLE public.chat_messages (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  session_id UUID REFERENCES public.chat_sessions(id) ON DELETE CASCADE,
  sender_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  sender_name TEXT,
  text TEXT,
  type TEXT DEFAULT 'text',
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  -- Full-text search (Agente de IA, search_client_chats) — ver comentário
  -- equivalente em public.tickets.
  search_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('portuguese', coalesce(text, ''))) STORED,
  -- Id da mensagem no Pyvon ("message_id") — chave de idempotência: o mesmo
  -- evento pode chegar duas vezes em retentativa de rede (ver pyvon-service.ts).
  pyvon_message_id TEXT,
  -- Status de encaminhamento pro WhatsApp ('sending'/'sent'/'failed', sem
  -- 'delivered'/'read' — Pyvon não fornece confirmação de entrega hoje) — ver
  -- migrations/chat_messages_whatsapp_status.sql.
  whatsapp_status TEXT,
  whatsapp_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON public.chat_messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_messages_search_vector ON public.chat_messages USING GIN (search_vector);
-- Índice único parcial: outros canais deixam pyvon_message_id NULL, e
-- Postgres permite múltiplos NULLs num índice único.
CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_messages_pyvon_message_id
  ON public.chat_messages(pyvon_message_id) WHERE pyvon_message_id IS NOT NULL;

-- Configuração do ranking de analistas por pontos (migrations/analyst_points_config.sql).
-- Uma linha só (id = 1), com os pesos em jsonb. Não sobrescreve uma configuração já salva.
CREATE TABLE IF NOT EXISTS public.analyst_points_config (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  config JSONB NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.analyst_points_config (id, config)
VALUES (1, '{"volume":0.5,"volumeLimit":0,"good":10,"bad":-150,"lt1":5,"lt3":0.5,"gt3":-1,"tagWeights":{}}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- Histórico de atribuição de conversas e relógio de 1ª resposta (migrations/chat_assignments_clock.sql).
-- Histórico de atribuição de conversas + relógio do analista (plano de avaliação v1.3).
--
-- Até aqui o banco guardava só o responsável ATUAL da conversa (chat_sessions.assignee_id).
-- Quando a conversa muda de analista, o período anterior se perde. Sem esse histórico não
-- dá para medir o tempo do analista só enquanto ele era o responsável e estava online.
--
-- Regra única do relógio (plano v1.3, seção 2.2), aplicada a cada turno do cliente:
--   o relógio anda quando o cliente espera resposta, a conversa está com o analista e o
--   analista está online (user_status_history = 'online'). Para quando ele responde.
--   Fila não conta (começa na atribuição). Transferência: quem saiu para de contar; quem
--   recebeu começa a contar na transferência.
--
-- Peças desta migration:
--   1) chat_assignments: um registro por período em que a conversa esteve com um analista.
--      Preenchida por gatilho em chat_sessions, que cobre TODOS os pontos que mudam
--      assignee_id ou status (pyvon-service, queue-routing, chat-sessions, chats/route,
--      INSERTs com assignee_id), sem depender de cada caminho lembrar de gravar.
--   2) chat_online_seconds(usuário, início, fim): segundos online no intervalo.
--   3) chat_turn_clock(conversa): um registro por turno do cliente, com o analista, o
--      resultado (respondido, sem_resposta ou aberto) e os segundos do relógio.
--   4) chat_first_response_clock_seconds(conversa): 1ª resposta = relógio do primeiro turno
--      respondido. Não substitui chat_first_response_seconds, que continua alimentando o
--      histórico de conversas; trocar é uma etapa própria.
--   5) analyst_turn_metrics(analista, início, fim): mediana, P90, média e % de turnos sem
--      resposta de um analista no período. Base da pontuação.
--
-- Sem backfill de propósito: conversas anteriores a esta migration não têm histórico de
-- atribuição, e reconstruí-lo a partir de texto de transferência não é confiável. As
-- funções devolvem NULL/nenhum turno para elas, e o painel precisa mostrar a data de início.
--
-- Compatível com o Postgres de produção (antigo): sem gen_random_uuid(), e com
-- EXECUTE PROCEDURE em vez de EXECUTE FUNCTION. Idempotente: pode rodar de novo.

-- ---------------------------------------------------------------------------
-- 1) Tabela de períodos de atribuição
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_assignments (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  session_id UUID NOT NULL REFERENCES public.chat_sessions(id) ON DELETE CASCADE,
  assignee_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  assigned_at TIMESTAMP WITH TIME ZONE NOT NULL,
  -- NULL = período ainda aberto (conversa ainda com este analista).
  unassigned_at TIMESTAMP WITH TIME ZONE,
  -- inicial: primeira atribuição da conversa
  -- atribuicao: conversa sem responsável que passou a ter um
  -- transferencia: saiu de um analista e foi para outro
  -- reabertura: conversa encerrada foi reaberta com o mesmo responsável
  reason TEXT NOT NULL CHECK (reason IN ('inicial', 'atribuicao', 'transferencia', 'reabertura')),
  CONSTRAINT chat_assignments_period_check CHECK (unassigned_at IS NULL OR unassigned_at >= assigned_at)
);

-- Sem índice único parcial de "um período aberto por conversa" de propósito: um bug de
-- concorrência nele faria o UPDATE do chat falhar em produção. A garantia fica no gatilho.
CREATE INDEX IF NOT EXISTS idx_chat_assignments_session
  ON public.chat_assignments (session_id, assigned_at);
CREATE INDEX IF NOT EXISTS idx_chat_assignments_assignee
  ON public.chat_assignments (assignee_id, assigned_at);

-- ---------------------------------------------------------------------------
-- 2) Gatilho que mantém o histórico a partir de chat_sessions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chat_assignments_track() RETURNS trigger AS $$
DECLARE
  v_had_history BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.assignee_id IS NOT NULL AND NEW.status IS DISTINCT FROM 'closed' THEN
      INSERT INTO public.chat_assignments (session_id, assignee_id, assigned_at, reason)
      VALUES (NEW.id, NEW.assignee_id, NOW(), 'inicial');
    END IF;
    RETURN NEW;
  END IF;

  -- Encerrar a conversa fecha o período aberto.
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
    UPDATE public.chat_assignments
       SET unassigned_at = NOW()
     WHERE session_id = NEW.id AND unassigned_at IS NULL;
  END IF;

  -- Troca de responsável (inclui atribuir a quem estava vazio e tirar o responsável).
  IF OLD.assignee_id IS DISTINCT FROM NEW.assignee_id THEN
    UPDATE public.chat_assignments
       SET unassigned_at = NOW()
     WHERE session_id = NEW.id AND unassigned_at IS NULL;

    IF NEW.assignee_id IS NOT NULL AND NEW.status IS DISTINCT FROM 'closed' THEN
      SELECT EXISTS (SELECT 1 FROM public.chat_assignments WHERE session_id = NEW.id)
        INTO v_had_history;
      INSERT INTO public.chat_assignments (session_id, assignee_id, assigned_at, reason)
      VALUES (
        NEW.id,
        NEW.assignee_id,
        NOW(),
        CASE
          WHEN OLD.assignee_id IS NOT NULL THEN 'transferencia'
          WHEN v_had_history THEN 'atribuicao'
          ELSE 'inicial'
        END
      );
    END IF;
  END IF;

  -- Reabrir conversa encerrada com responsável abre um novo período. Roda depois do bloco
  -- de troca para não duplicar um período já aberto acima.
  IF OLD.status = 'closed' AND NEW.status IS DISTINCT FROM 'closed' AND NEW.assignee_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.chat_assignments WHERE session_id = NEW.id AND unassigned_at IS NULL
     ) THEN
    INSERT INTO public.chat_assignments (session_id, assignee_id, assigned_at, reason)
    VALUES (NEW.id, NEW.assignee_id, NOW(), 'reabertura');
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_chat_assignments_track ON public.chat_sessions;
CREATE TRIGGER trg_chat_assignments_track
  AFTER INSERT OR UPDATE OF assignee_id, status ON public.chat_sessions
  FOR EACH ROW EXECUTE PROCEDURE public.chat_assignments_track();

-- ---------------------------------------------------------------------------
-- 3) Segundos online de um usuário num intervalo
-- ---------------------------------------------------------------------------
-- Cada linha de user_status_history marca o INÍCIO de um status; o trecho dura até a
-- próxima linha, ou até p_to na última. Devolve NULL quando não há nenhum registro de
-- presença do usuário até p_to: não dá para separar tempo online sem histórico.
CREATE OR REPLACE FUNCTION public.chat_online_seconds(p_user UUID, p_from TIMESTAMP WITH TIME ZONE, p_to TIMESTAMP WITH TIME ZONE)
RETURNS NUMERIC
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_has_presence BOOLEAN;
  v_total NUMERIC;
BEGIN
  IF p_to <= p_from THEN
    RETURN 0;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_status_history h
     WHERE h.user_id = p_user AND h.timestamp <= p_to
  ) INTO v_has_presence;

  IF NOT v_has_presence THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(SUM(
           GREATEST(0, EXTRACT(EPOCH FROM (LEAST(seg.seg_end, p_to) - GREATEST(seg.seg_start, p_from))))
         ), 0)
    INTO v_total
    FROM (
      SELECT h.timestamp AS seg_start,
             COALESCE(LEAD(h.timestamp) OVER (ORDER BY h.timestamp), p_to) AS seg_end,
             h.status
        FROM public.user_status_history h
       WHERE h.user_id = p_user
         AND h.timestamp <= p_to
         -- Começa na linha vigente em p_from, para pegar o status que já valia ali.
         AND h.timestamp >= COALESCE(
               (SELECT MAX(x.timestamp) FROM public.user_status_history x
                 WHERE x.user_id = p_user AND x.timestamp <= p_from),
               '-infinity'::timestamptz)
    ) seg
   WHERE seg.status = 'online'
     AND seg.seg_end > p_from;

  RETURN v_total;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4) Turnos do cliente de uma conversa, com o relógio de cada um
-- ---------------------------------------------------------------------------
-- Classificação das mensagens. Os critérios de cliente e de equipe são os mesmos de
-- chat_first_response_seconds (migrations/chat_first_response_seconds.sql). Ao unificar as
-- definições, extrair esses critérios para uma função só.
--   ignorar: sistema, nota interna, automação, template, resposta de crise, sem conteúdo
--   cliente: veio do canal (pyvon/whatsapp), remetente sem cadastro, ou sem papel de equipe
--   equipe:  remetente com papel de equipe, com texto ou anexo
--
-- Turno = sequência de mensagens do cliente depois da última resposta da equipe.
-- Resultado de cada turno:
--   respondido:   a equipe respondeu. Relógio do analista que respondeu.
--   sem_resposta: conversa encerrada sem resposta. Relógio de quem estava com ela no fim.
--   aberto:       ainda sem resposta e conversa ativa. Relógio até agora. Não entra nas métricas.
-- Quando o turno passou para outro analista antes da resposta, quem saiu não recebe
-- registro: o relógio já tinha parado e quem recebeu conta a partir da transferência.
-- Turno sem nenhum segundo online do analista não conta como sem resposta.
CREATE OR REPLACE FUNCTION public.chat_turn_clock(p_session_id UUID)
RETURNS TABLE (
  out_turn_start TIMESTAMP WITH TIME ZONE,
  out_analyst_id UUID,
  out_reply_at TIMESTAMP WITH TIME ZONE,
  out_outcome TEXT,
  out_clock_seconds INTEGER
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  m RECORD;
  v_status TEXT;
  v_in_turn BOOLEAN := FALSE;
  v_turn_start TIMESTAMP WITH TIME ZONE;
  v_assigned_at TIMESTAMP WITH TIME ZONE;
  v_last_assignee UUID;
  v_last_assigned TIMESTAMP WITH TIME ZONE;
  v_last_unassigned TIMESTAMP WITH TIME ZONE;
  v_start TIMESTAMP WITH TIME ZONE;
  v_end TIMESTAMP WITH TIME ZONE;
  v_secs NUMERIC;
BEGIN
  SELECT s.status INTO v_status FROM public.chat_sessions s WHERE s.id = p_session_id;

  FOR m IN
    SELECT c.created_at, c.sender_id,
           CASE
             WHEN c.type IN ('system', 'internal') THEN 'ignorar'
             WHEN c.metadata ? 'auto_reply' OR c.metadata ? 'template' THEN 'ignorar'
             WHEN c.sender_id IS NULL AND c.sender_name LIKE 'SSX Desk%' THEN 'ignorar'
             WHEN COALESCE(c.metadata->>'source', '') IN ('pyvon', 'whatsapp')
                  OR p.id IS NULL
                  OR p.role NOT IN ('Administrador', 'Equipe', 'Time Interno') THEN 'cliente'
             WHEN COALESCE(c.metadata->>'source', '') = 'crisis_mode' THEN 'ignorar'
             WHEN (c.text IS NOT NULL AND c.text <> '')
                  OR jsonb_array_length(COALESCE(c.metadata->'attachments', '[]'::jsonb)) > 0 THEN 'equipe'
             ELSE 'ignorar'
           END AS kind
      FROM public.chat_messages c
      LEFT JOIN public.profiles p ON p.id = c.sender_id
     WHERE c.session_id = p_session_id
     ORDER BY c.created_at, c.id
  LOOP
    IF m.kind = 'cliente' THEN
      IF NOT v_in_turn THEN
        v_in_turn := TRUE;
        v_turn_start := m.created_at;
      END IF;
    ELSIF m.kind = 'equipe' AND v_in_turn THEN
      -- Quando quem respondeu recebeu a conversa (e ainda estava com ela na resposta).
      SELECT a.assigned_at INTO v_assigned_at
        FROM public.chat_assignments a
       WHERE a.session_id = p_session_id
         AND a.assignee_id = m.sender_id
         AND a.assigned_at <= m.created_at
         AND COALESCE(a.unassigned_at, 'infinity'::timestamptz) > m.created_at
       ORDER BY a.assigned_at DESC
       LIMIT 1;

      IF v_assigned_at IS NOT NULL THEN
        v_secs := public.chat_online_seconds(m.sender_id, GREATEST(v_turn_start, v_assigned_at), m.created_at);
        IF v_secs IS NOT NULL THEN
          out_turn_start := v_turn_start;
          out_analyst_id := m.sender_id;
          out_reply_at := m.created_at;
          out_outcome := 'respondido';
          out_clock_seconds := ROUND(v_secs)::integer;
          RETURN NEXT;
        END IF;
      END IF;

      v_in_turn := FALSE;
    END IF;
  END LOOP;

  -- Turno ainda sem resposta no fim da conversa: vale para quem está com ela agora (ou
  -- estava por último, se a conversa foi encerrada).
  IF v_in_turn THEN
    SELECT a.assignee_id, a.assigned_at, a.unassigned_at
      INTO v_last_assignee, v_last_assigned, v_last_unassigned
      FROM public.chat_assignments a
     WHERE a.session_id = p_session_id
     ORDER BY a.assigned_at DESC
     LIMIT 1;

    IF v_last_assignee IS NOT NULL THEN
      v_start := GREATEST(v_turn_start, v_last_assigned);
      v_end := COALESCE(v_last_unassigned, NOW());

      IF v_end > v_start THEN
        v_secs := public.chat_online_seconds(v_last_assignee, v_start, v_end);
        IF v_secs IS NOT NULL AND (v_status = 'closed' AND v_secs > 0 OR v_status <> 'closed') THEN
          out_turn_start := v_turn_start;
          out_analyst_id := v_last_assignee;
          out_reply_at := NULL;
          out_outcome := CASE WHEN v_status = 'closed' THEN 'sem_resposta' ELSE 'aberto' END;
          out_clock_seconds := ROUND(v_secs)::integer;
          RETURN NEXT;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5) 1ª resposta do analista = relógio do primeiro turno respondido
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chat_first_response_clock_seconds(p_session_id UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
AS $$
  SELECT t.out_clock_seconds
    FROM public.chat_turn_clock(p_session_id) t
   WHERE t.out_outcome = 'respondido'
   ORDER BY t.out_turn_start
   LIMIT 1;
$$;

-- ---------------------------------------------------------------------------
-- 6) Métricas de turnos de um analista no período (base da pontuação)
-- ---------------------------------------------------------------------------
-- Só conta turnos que começaram dentro do período. Turnos 'aberto' ficam de fora até
-- serem resolvidos. Percentuais e medianas são calculados só sobre turnos com resposta ou
-- sem resposta.
CREATE OR REPLACE FUNCTION public.analyst_turn_metrics(p_analyst UUID, p_from TIMESTAMP WITH TIME ZONE, p_to TIMESTAMP WITH TIME ZONE)
RETURNS TABLE (
  turnos_respondidos INTEGER,
  turnos_sem_resposta INTEGER,
  intervalo_mediana NUMERIC,
  intervalo_p90 NUMERIC,
  intervalo_media NUMERIC,
  sem_resposta_pct NUMERIC
)
LANGUAGE sql
STABLE
AS $$
  WITH turnos AS (
    SELECT tc.out_outcome, tc.out_clock_seconds
      FROM (
        SELECT DISTINCT a.session_id
          FROM public.chat_assignments a
         WHERE a.assignee_id = p_analyst
           AND a.assigned_at < p_to
           AND COALESCE(a.unassigned_at, 'infinity'::timestamptz) > p_from
      ) s
      CROSS JOIN LATERAL public.chat_turn_clock(s.session_id) tc
     WHERE tc.out_analyst_id = p_analyst
       AND tc.out_turn_start >= p_from
       AND tc.out_turn_start < p_to
       AND tc.out_outcome IN ('respondido', 'sem_resposta')
  )
  SELECT
    COUNT(*) FILTER (WHERE out_outcome = 'respondido')::integer,
    COUNT(*) FILTER (WHERE out_outcome = 'sem_resposta')::integer,
    -- percentile_cont devolve double precision; o cast explícito é obrigatório no PG 12, que
    -- não converte implicitamente na declaração RETURNS TABLE (o PGlite de teste converte).
    (percentile_cont(0.5) WITHIN GROUP (ORDER BY out_clock_seconds) FILTER (WHERE out_outcome = 'respondido'))::numeric,
    (percentile_cont(0.9) WITHIN GROUP (ORDER BY out_clock_seconds) FILTER (WHERE out_outcome = 'respondido'))::numeric,
    AVG(out_clock_seconds) FILTER (WHERE out_outcome = 'respondido'),
    CASE WHEN COUNT(*) > 0
         THEN 100.0 * COUNT(*) FILTER (WHERE out_outcome = 'sem_resposta') / COUNT(*)
    END
    FROM turnos;
$$;

-- ---------------------------------------------------------------------------
-- 7) 1ª resposta por analista no período (métrica 1 da pontuação)
-- ---------------------------------------------------------------------------
-- Entra, para cada conversa, o tempo do PRIMEIRO turno respondido, desde que quem respondeu
-- seja o analista medido e o turno tenha começado dentro da janela.
CREATE OR REPLACE FUNCTION public.analyst_first_response_metrics(p_analyst UUID, p_from TIMESTAMP WITH TIME ZONE, p_to TIMESTAMP WITH TIME ZONE)
RETURNS TABLE (
  primeira_resposta_mediana NUMERIC,
  primeira_resposta_p90 NUMERIC,
  primeira_resposta_n INTEGER
)
LANGUAGE sql
STABLE
AS $$
  WITH primeiras AS (
    SELECT first_t.out_clock_seconds
      FROM (
        SELECT DISTINCT a.session_id
          FROM public.chat_assignments a
         WHERE a.assignee_id = p_analyst
           AND a.assigned_at < p_to
           AND COALESCE(a.unassigned_at, 'infinity'::timestamptz) > p_from
      ) s
      CROSS JOIN LATERAL (
        SELECT t.out_clock_seconds, t.out_analyst_id, t.out_turn_start
          FROM public.chat_turn_clock(s.session_id) t
         WHERE t.out_outcome = 'respondido'
         ORDER BY t.out_turn_start
         LIMIT 1
      ) first_t
     WHERE first_t.out_analyst_id = p_analyst
       AND first_t.out_turn_start >= p_from
       AND first_t.out_turn_start < p_to
  )
  SELECT
    (percentile_cont(0.5) WITHIN GROUP (ORDER BY out_clock_seconds))::numeric,
    (percentile_cont(0.9) WITHIN GROUP (ORDER BY out_clock_seconds))::numeric,
    COUNT(*)::integer
    FROM primeiras;
$$;

-- ---------------------------------------------------------------------------
-- 8) Valores das métricas por analista e período (base da pontuação)
-- ---------------------------------------------------------------------------
-- Formato longo: uma métrica nova é só uma nova metric_key, sem migração. definition_version
-- faz parte da chave: mudar uma definição não apaga os valores calculados com a anterior.
-- value NULL = sem dado no período (distinto de zero). sample_n = base do cálculo.
CREATE TABLE IF NOT EXISTS public.analyst_metric_values (
  analyst_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  period_start TIMESTAMP WITH TIME ZONE NOT NULL,
  period_end TIMESTAMP WITH TIME ZONE NOT NULL,
  metric_key TEXT NOT NULL,
  value NUMERIC,
  sample_n INTEGER NOT NULL DEFAULT 0,
  definition_version INTEGER NOT NULL DEFAULT 1,
  computed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  PRIMARY KEY (analyst_id, period_start, period_end, metric_key, definition_version),
  CONSTRAINT analyst_metric_values_period_check CHECK (period_end > period_start)
);

-- Calcula e grava (ou regrava) todas as métricas de um analista num período. Idempotente:
-- rodar de novo atualiza os valores, sem duplicar linhas. Devolve quantas linhas gravou.
CREATE OR REPLACE FUNCTION public.record_analyst_metrics(
  p_analyst UUID,
  p_from TIMESTAMP WITH TIME ZONE,
  p_to TIMESTAMP WITH TIME ZONE,
  p_definition_version INTEGER DEFAULT 1
)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  WITH tm AS (
    SELECT * FROM public.analyst_turn_metrics(p_analyst, p_from, p_to)
  ),
  fm AS (
    SELECT * FROM public.analyst_first_response_metrics(p_analyst, p_from, p_to)
  ),
  valores AS (
    SELECT 'primeira_resposta_mediana'::text AS metric_key, fm.primeira_resposta_mediana::numeric AS value, fm.primeira_resposta_n AS sample_n FROM fm
    UNION ALL SELECT 'primeira_resposta_p90', fm.primeira_resposta_p90, fm.primeira_resposta_n FROM fm
    UNION ALL SELECT 'intervalo_mediana', tm.intervalo_mediana, tm.turnos_respondidos FROM tm
    UNION ALL SELECT 'intervalo_p90', tm.intervalo_p90, tm.turnos_respondidos FROM tm
    UNION ALL SELECT 'intervalo_media', tm.intervalo_media, tm.turnos_respondidos FROM tm
    UNION ALL SELECT 'turnos_respondidos', tm.turnos_respondidos::numeric, tm.turnos_respondidos FROM tm
    UNION ALL SELECT 'turnos_sem_resposta', tm.turnos_sem_resposta::numeric, tm.turnos_sem_resposta FROM tm
    UNION ALL SELECT 'sem_resposta_pct', tm.sem_resposta_pct, tm.turnos_respondidos + tm.turnos_sem_resposta FROM tm
  )
  INSERT INTO public.analyst_metric_values
    (analyst_id, period_start, period_end, metric_key, value, sample_n, definition_version, computed_at)
  SELECT p_analyst, p_from, p_to, v.metric_key, v.value, COALESCE(v.sample_n, 0), p_definition_version, now()
    FROM valores v
  ON CONFLICT (analyst_id, period_start, period_end, metric_key, definition_version)
  DO UPDATE SET value = EXCLUDED.value,
                sample_n = EXCLUDED.sample_n,
                computed_at = EXCLUDED.computed_at;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

-- Chat Histories Table
CREATE TABLE public.chat_histories (
    id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
    session_id UUID REFERENCES public.chat_sessions(id) ON DELETE SET NULL,
    customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    customer_name TEXT,
    customer_phone TEXT,
    assignee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    started_at TIMESTAMP WITH TIME ZONE NOT NULL,
    finished_at TIMESTAMP WITH TIME ZONE NOT NULL,
    duration_seconds INTEGER,
    first_response_seconds INTEGER,
    rating INTEGER CHECK (rating IN (-1, 0, 1)),
    -- Quando a avaliação foi de fato registrada (cliente respondeu "1"/"0")
    -- — NULL até lá. Serve de cursor pro polling de notificação no sino (ver
    -- app/api/notifications/check/route.ts), já que created_at é fixado no
    -- fechamento do chamado e não muda quando a nota chega depois.
    rating_at TIMESTAMP WITH TIME ZONE,
    transcript TEXT,
    summary TEXT,
    summary_generated_at TIMESTAMP WITH TIME ZONE,
    -- Detector de insatisfação (ver lib/services/dissatisfaction-service.ts)
    -- — dissatisfaction_processed_at NULL = ainda não processado.
    dissatisfaction_processed_at TIMESTAMP WITH TIME ZONE,
    dissatisfaction_detected BOOLEAN,
    dissatisfaction_department TEXT,
    dissatisfaction_category TEXT,
    dissatisfaction_reason TEXT,
    dissatisfaction_attempts INTEGER NOT NULL DEFAULT 0,
    dissatisfaction_last_error TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_histories_finished_at ON public.chat_histories(finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_histories_customer_id ON public.chat_histories(customer_id);
CREATE INDEX IF NOT EXISTS idx_chat_histories_customer_phone ON public.chat_histories(customer_phone);
CREATE INDEX IF NOT EXISTS idx_chat_histories_dissatisfaction_pending
  ON public.chat_histories (finished_at ASC) WHERE dissatisfaction_processed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_chat_histories_session_id ON public.chat_histories(session_id);
CREATE INDEX IF NOT EXISTS idx_chat_histories_assignee_id ON public.chat_histories(assignee_id);
CREATE INDEX IF NOT EXISTS idx_chat_histories_rating_at ON public.chat_histories(rating_at) WHERE rating_at IS NOT NULL;

-- Quick Notes Table
CREATE TABLE public.quick_notes (
  id TEXT PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::text),
  shortcut TEXT NOT NULL UNIQUE,
  content TEXT NOT NULL,
  category TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Queues Table
CREATE TABLE public.queues (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  whatsapp_instance_id TEXT,
  member_ids UUID[] DEFAULT '{}',
  include_internal_chats BOOLEAN NOT NULL DEFAULT true,
  routing_strategy TEXT NOT NULL DEFAULT 'round_robin',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- "Fila" do chamado: campo de seleção manual/exibição (não dispara
-- distribuição automática). Fica como ALTER porque queues é criada depois de
-- tickets neste script.
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS queue_id TEXT REFERENCES public.queues(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tickets_queue_id ON public.tickets(queue_id);

-- Filas de ticket interno (migrations/internal_ticket_queues.sql, 2026-11-13).
-- Substituem o campo "Equipe" no ticket interno; NÃO são public.queues (filas
-- de atendimento de chat). Uma pessoa pode estar em várias (member_ids).
CREATE TABLE public.internal_ticket_queues (
  id UUID PRIMARY KEY DEFAULT md5(random()::text || clock_timestamp()::text)::uuid,
  name TEXT NOT NULL,
  member_ids UUID[] NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_development BOOLEAN NOT NULL DEFAULT false, -- "Participa do GUT": entra no ranking GUT (migrations/internal_ticket_gut.sql; desde 2026-12-08 todas menos as de suporte, migrations/internal_ticket_gut_all_queues.sql)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_internal_ticket_queues_name ON public.internal_ticket_queues (lower(name));
CREATE INDEX IF NOT EXISTS idx_internal_ticket_queues_members ON public.internal_ticket_queues USING GIN (member_ids);

-- Status que cada fila de ticket interno usa (migrations/internal_ticket_queue_statuses.sql,
-- 2026-11-24). Cadastro de status continua único; fila sem linhas = usa todos.
CREATE TABLE public.internal_ticket_queue_statuses (
  queue_id UUID NOT NULL REFERENCES public.internal_ticket_queues(id) ON DELETE CASCADE,
  status_id UUID NOT NULL REFERENCES public.config_statuses(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (queue_id, status_id)
);
CREATE INDEX IF NOT EXISTS idx_internal_ticket_queue_statuses_status ON public.internal_ticket_queue_statuses (status_id);

-- Internal Tickets Table
CREATE TABLE public.internal_tickets (
  id TEXT PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::text),
  internal_ticket_number BIGINT DEFAULT nextval('public.internal_ticket_seq') NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  team_id TEXT,
  internal_team_id UUID REFERENCES public.internal_teams(id) ON DELETE SET NULL,
  internal_queue_id UUID REFERENCES public.internal_ticket_queues(id) ON DELETE SET NULL, -- Fila (substitui a equipe na tela; tickets antigos ficam sem fila)
  follower_ids UUID[] NOT NULL DEFAULT '{}', -- marcados com @ nas notas: recebem e-mail das atualizações até o ticket fechar (migrations/internal_ticket_followers.sql)
  assignee_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  priority INTEGER DEFAULT 1,
  tags TEXT[] DEFAULT '{}',
  creator_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'Novo',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  sla_limit TIMESTAMP WITH TIME ZONE, -- calculado a partir da prioridade + SLA configurado em Configurações (ver InternalTicketService.saveWithDetails / handleUpdateTicket), não editado manualmente
  expected_publish_date TIMESTAMP WITH TIME ZONE, -- "Publicação prevista": estimativa do dev, independente do SLA
  hotfix_id UUID REFERENCES public.hotfixes(id) ON DELETE SET NULL, -- marcador informativo: hotfix cadastrado ao qual este ticket se refere
  release_item_id UUID REFERENCES public.release_items(id) ON DELETE SET NULL, -- vínculo com um ITEM (hotfix/publicação) de um ciclo (2026-10-19) — independente do hotfix_id acima, que é só do fluxo achatado legado
  -- Classificação da solução, preenchida na conclusão (ver
  -- config_effort_levels / config_outcomes). Esforço = quanto custou resolver;
  -- Desfecho = natureza da solução. Base do relatório de Carga e Complexidade.
  effort_id UUID REFERENCES public.config_effort_levels(id) ON DELETE SET NULL,
  outcome_id UUID REFERENCES public.config_outcomes(id) ON DELETE SET NULL,
  sub_status TEXT, -- sub-status do status principal (migrations/internal_ticket_resolution.sql)
  queue_top_priority BOOLEAN NOT NULL DEFAULT false, -- Prioridade máxima na fila: topo e destaque na fila (migrations/internal_ticket_queue_top_priority.sql)
  resolved_at TIMESTAMP WITH TIME ZONE, -- Entrega Real: gravada na 1ª vez que vira Resolvido
  qa_rejected BOOLEAN NOT NULL DEFAULT false, -- Reprovação de QA (manual, sem pontuação)
  late_delivery BOOLEAN NOT NULL DEFAULT false, -- Atraso na entrega: resolvido depois do prazo (horas úteis)
  environment_rejected BOOLEAN NOT NULL DEFAULT false, -- Ambiente reprovado (manual, sem pontuação; migrations/internal_ticket_environment_rejected.sql)
  not_a_bug BOOLEAN NOT NULL DEFAULT false, -- "Não é um bug" (manual, sem pontuação; migrations/internal_ticket_not_a_bug.sql)
  -- Chave de idempotência contra duplo clique/retry na criação (2026-11-16,
  -- migrations/internal_ticket_creation_request_id.sql) — ver o INSERT em
  -- app/api/internal-tickets/route.ts (action=save). NULL em todo INSERT que
  -- não vem da tela de criação (script, importação).
  creation_request_id UUID,
  -- Matriz GUT (migrations/internal_ticket_gut.sql): três notas 1-5, todas ou
  -- nenhuma. A nota GUT (G×U×T), o bônus de espera e a prioridade NÃO são
  -- gravados — calculados na consulta (lib/gut.ts).
  gut_g SMALLINT, gut_u SMALLINT, gut_t SMALLINT,
  CONSTRAINT internal_tickets_gut_range CHECK (
    (gut_g IS NULL OR gut_g BETWEEN 1 AND 5) AND (gut_u IS NULL OR gut_u BETWEEN 1 AND 5) AND (gut_t IS NULL OR gut_t BETWEEN 1 AND 5)),
  CONSTRAINT internal_tickets_gut_all_or_none CHECK (
    (gut_g IS NULL AND gut_u IS NULL AND gut_t IS NULL) OR (gut_g IS NOT NULL AND gut_u IS NOT NULL AND gut_t IS NOT NULL)),
  -- Full-text search (Agente de IA, search_internal_tickets) — ver
  -- comentário equivalente em public.tickets.
  search_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('portuguese', coalesce(title, '') || ' ' || coalesce(description, ''))) STORED
);

CREATE INDEX IF NOT EXISTS idx_internal_tickets_number ON public.internal_tickets(internal_ticket_number);
CREATE INDEX IF NOT EXISTS idx_internal_tickets_status ON public.internal_tickets(status);
CREATE INDEX IF NOT EXISTS idx_internal_tickets_assignee_id ON public.internal_tickets(assignee_id);
CREATE INDEX IF NOT EXISTS idx_internal_tickets_queue ON public.internal_tickets(internal_queue_id);
CREATE INDEX IF NOT EXISTS idx_internal_tickets_internal_team_id ON public.internal_tickets(internal_team_id);
CREATE INDEX IF NOT EXISTS idx_internal_tickets_search_vector ON public.internal_tickets USING GIN (search_vector);
CREATE UNIQUE INDEX IF NOT EXISTS uq_internal_tickets_creation_request_id
  ON public.internal_tickets(creation_request_id)
  WHERE creation_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_internal_tickets_release_item_id ON public.internal_tickets(release_item_id);

-- Ticket Internal Links Table
CREATE TABLE public.ticket_internal_links (
  ticket_id TEXT REFERENCES public.tickets(id) ON DELETE CASCADE,
  internal_ticket_id TEXT REFERENCES public.internal_tickets(id) ON DELETE CASCADE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  PRIMARY KEY (ticket_id, internal_ticket_id)
);

-- Avaliação do chamado pelo cliente (Bom/Ruim + comentário), uma por chamado,
-- somente-inserção (mesmo padrão de public.user_creation_log, ver
-- migrations/ticket_evaluations.sql).
CREATE TABLE public.ticket_evaluations (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  ticket_id TEXT NOT NULL UNIQUE REFERENCES public.tickets(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  rating TEXT NOT NULL CHECK (rating IN ('good', 'bad')),
  comment TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ticket_evaluations_created_at ON public.ticket_evaluations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ticket_evaluations_customer ON public.ticket_evaluations (customer_id);

CREATE OR REPLACE FUNCTION public.fn_ticket_evaluations_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ticket_evaluations é somente-inserção: % não é permitido', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_ticket_evaluations_no_change ON public.ticket_evaluations;
CREATE TRIGGER trg_ticket_evaluations_no_change
  BEFORE UPDATE OR DELETE ON public.ticket_evaluations
  FOR EACH ROW EXECUTE PROCEDURE public.fn_ticket_evaluations_immutable();

DROP TRIGGER IF EXISTS trg_ticket_evaluations_no_truncate ON public.ticket_evaluations;
CREATE TRIGGER trg_ticket_evaluations_no_truncate
  BEFORE TRUNCATE ON public.ticket_evaluations
  FOR EACH STATEMENT EXECUTE PROCEDURE public.fn_ticket_evaluations_immutable();

-- WhatsApp Instances Table (for UI management) — cada linha é um "canal" de
-- WhatsApp. Só provider 'pyvon' (BSP oficial) existe hoje: o canal Baileys
-- (QR Code, provider 'baileys') foi desativado e removido por completo
-- (2026-10-28, pedido do usuário) — tabelas whatsapp_sessions (credenciais) e
-- whatsapp_contact_photos (cache de foto, nunca funcionou com Pyvon/Meta
-- Cloud API oficial) foram dropadas junto. Integração direta com a Meta
-- Cloud API ('meta') existiu aqui antes e já tinha sido removida
-- (2026-09-17, pedido do usuário) — chegou a ter as colunas
-- phone_number_id/verify_token, nunca usadas em produção (zero linhas com
-- provider='meta'), então foram descartadas junto (ver migrations/
-- remove_meta_whatsapp.sql).
CREATE TABLE public.whatsapp_instances (
  id TEXT PRIMARY KEY,
  name TEXT,
  phone TEXT,
  status TEXT DEFAULT 'disconnected',
  provider TEXT NOT NULL DEFAULT 'pyvon',
  access_token TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  -- provider = 'pyvon': 'prod' (api.pyvon.io) ou 'dev' (api-dev.pyvon.io).
  -- access_token guarda o X-Pyvon-Secret do tenant nesse caso.
  pyvon_environment TEXT,
  -- Canal padrão (Pyvon) a usar quando o tenant tem mais de um canal oficial
  -- ativo — sem isso, bot-response/bot-template recusam com 422 "Mais de um
  -- canal oficial ativo: informe channel_id". NULL = tenant com um canal só.
  pyvon_channel_id INTEGER
);

-- Templates de WhatsApp (HSM) aprovados na Meta, usados pelo Pyvon pra
-- iniciar conversa fora da janela de 24h (POST /api/webhook/bot-template) —
-- ver lib/services/pyvon-service.ts. Cadastro manual: o Pyvon não expõe um
-- jeito de listar templates aprovados por API, só o nome já combinado com
-- quem administra a WABA.
CREATE TABLE public.pyvon_templates (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  template_name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'pt_BR',
  description TEXT,
  -- Array de { key, label }: key é o nome da variável tal como o template
  -- espera (numérica "1"/"2" ou nomeada "nome_unidade"), label é o rótulo
  -- amigável mostrado no formulário de preenchimento.
  variables_schema JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  -- Texto literal aprovado na Meta (com os marcadores {{1}}, {{2}}...), pra
  -- montar um preview fiel da mensagem no nosso chat — ver
  -- lib/services/pyvon-service.ts (renderTemplateBody).
  body_text TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Template ATIVO de primeiro contato proativo (sem chamado ainda) — usado em
-- "Iniciar Conversa"/"+ Novo WhatsApp" fora da janela de 24h. Templates
-- antigos/inativos (ex.: contato_pos_vendas, substituído por este em
-- 2026-10-13) nunca foram semeados aqui — vieram só de migration, e um banco
-- novo não precisa deles (ver migrations/chat_session_number_and_saudacao_nova.sql).
-- pyvon_templates não tem DROP TABLE no topo deste arquivo (fica pelo histórico
-- entre resets) — WHERE NOT EXISTS evita duplicar a linha se este script for
-- rodado de novo contra um banco que já a tem.
INSERT INTO public.pyvon_templates (template_name, language, description, variables_schema, is_active, body_text)
SELECT
  'saudacao_nova',
  'pt_BR',
  'Primeiro contato proativo (sem chamado ainda) — usado em "Iniciar Conversa"/"+ Novo WhatsApp" fora da janela de 24h.',
  '[{"key":"1","label":"Nome do contato"},{"key":"2","label":"Número do atendimento"}]'::jsonb,
  true,
  E'Olá, {{1}}! Tudo bem?\n\nFoi gerado o atendimento nº {{2}} em nosso sistema para tratarmos de um assunto relacionado a você.\n\nEstamos entrando em contato para dar continuidade ao atendimento. Quando possível, responda a esta mensagem.\n\nAtenciosamente,\nEquipe Systemsat'
WHERE NOT EXISTS (SELECT 1 FROM public.pyvon_templates WHERE template_name = 'saudacao_nova');

-- Templates automáticos enviados a contato SEM conversa aberta ficam aqui até o
-- cliente responder (só então nasce a conversa, já com a nota/autor pendentes)
-- — ver migrations/pyvon_pending_outbound.sql e PyvonService.handleWebhook.
CREATE TABLE public.pyvon_pending_outbound (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  cadastro_id INTEGER NOT NULL,
  phone TEXT,
  customer_name TEXT,
  instance_id TEXT NOT NULL,
  template_text TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT 'SSX Desk (automático)',
  note_text TEXT,
  note_author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- message_id que o Pyvon devolveu no bot-template: é o elo com o aviso de
  -- falha de entrega (migrations/pyvon_delivery_status.sql).
  pyvon_message_id TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX idx_pyvon_pending_outbound_cadastro ON public.pyvon_pending_outbound (cadastro_id, created_at);
CREATE INDEX idx_pyvon_pending_outbound_phone ON public.pyvon_pending_outbound (phone);
CREATE INDEX idx_pyvon_pending_outbound_message ON public.pyvon_pending_outbound (pyvon_message_id) WHERE pyvon_message_id IS NOT NULL;

-- "Prosseguir" não cria conversa sozinho (migrations/pyvon_prosseguir_no_chat.sql,
-- 2026-10-21) — ticket_id/ticket_message_id dizem de qual chamado/nota este
-- template veio (pra vincular a conversa e marcar a nota como lida quando o
-- cliente responder de verdade); read_at trava reenvio duplicado da nota em
-- retentativa de webhook.
ALTER TABLE public.pyvon_pending_outbound
  ADD COLUMN IF NOT EXISTS ticket_id TEXT REFERENCES public.tickets(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ticket_message_id UUID REFERENCES public.ticket_messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS read_at TIMESTAMP WITH TIME ZONE;
CREATE INDEX IF NOT EXISTS idx_pyvon_pending_outbound_ticket_message ON public.pyvon_pending_outbound(ticket_message_id) WHERE ticket_message_id IS NOT NULL;

-- Tudo o que o Pyvon avisa em POST /api/whatsapp/pyvon-status (falha/entrega
-- assíncrona de uma mensagem que ele já tinha aceito) — cru + interpretado.
-- Ver migrations/pyvon_delivery_status.sql e PyvonService.handleDeliveryStatus.
CREATE TABLE public.pyvon_delivery_events (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  instance_id TEXT,
  pyvon_message_id TEXT,
  cadastro_id INTEGER,
  status TEXT NOT NULL,
  error_code TEXT,
  error_message TEXT,
  handled TEXT,
  raw JSONB NOT NULL,
  received_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Mensagens recebidas do Pyvon guardadas cruas antes do processamento
-- (migrations/pyvon_inbound_events.sql; reprocessamento em
-- lib/services/pyvon-inbound-events.ts). Nenhum evento se perde por falha ao abrir conversa.
CREATE TABLE IF NOT EXISTS public.pyvon_inbound_events (
  id BIGSERIAL PRIMARY KEY,
  instance_id TEXT,
  pyvon_message_id TEXT,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processed', 'failed', 'ignored', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pyvon_inbound_events_status ON public.pyvon_inbound_events (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_pyvon_inbound_events_message ON public.pyvon_inbound_events (pyvon_message_id);
CREATE INDEX idx_pyvon_delivery_events_message ON public.pyvon_delivery_events (pyvon_message_id);
CREATE INDEX idx_pyvon_delivery_events_received ON public.pyvon_delivery_events (received_at DESC);

-- Template Pyvon usado como fallback quando a automação resolve o canal
-- Pyvon e a janela de 24h está fechada (bot-response não entrega texto livre
-- fora dela) — ver lib/services/automation-service.ts e pyvon-service.ts.
-- ALTER (não coluna direto na criação de automation_settings, lá em cima)
-- porque pyvon_templates só é criada aqui, depois.
ALTER TABLE public.automation_settings
  ADD COLUMN pyvon_template_id UUID REFERENCES public.pyvon_templates(id) ON DELETE SET NULL;

-- Internal Chats for messaging
CREATE TABLE public.internal_chats (
    id TEXT PRIMARY KEY,
    name TEXT,
    image_url TEXT,
    type TEXT DEFAULT 'direct',
    member_ids UUID[] DEFAULT '{}',
    messages JSONB DEFAULT '[]',
    last_message_at TIMESTAMP WITH TIME ZONE,
    pinned_by UUID[] DEFAULT '{}',
    pinned_message_ids TEXT[] DEFAULT '{}',
    muted_by UUID[] DEFAULT '{}',
    read_later_by UUID[] DEFAULT '{}',
    hidden_by UUID[] DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- Internal chat messages table
CREATE TABLE public.internal_chat_messages (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  chat_id TEXT REFERENCES public.internal_chats(id) ON DELETE CASCADE,
  sender_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  sender_name TEXT,
  text TEXT,
  type TEXT DEFAULT 'text',
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  -- Full-text search (Agente de IA, search_internal_chats) — ver comentário
  -- equivalente em public.tickets.
  search_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('portuguese', coalesce(text, ''))) STORED
);

CREATE INDEX IF NOT EXISTS idx_internal_chat_messages_chat_id ON public.internal_chat_messages(chat_id);
CREATE INDEX IF NOT EXISTS idx_internal_chat_messages_created_at ON public.internal_chat_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_internal_chat_messages_search_vector ON public.internal_chat_messages USING GIN (search_vector);

-- Internal ticket messages table
CREATE TABLE public.internal_ticket_messages (
    id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
    internal_ticket_id TEXT REFERENCES public.internal_tickets(id) ON DELETE CASCADE,
    author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    content TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'text',
    attachments_data JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_internal_ticket_messages_internal_ticket_id ON public.internal_ticket_messages(internal_ticket_id, created_at);

-- User search history
CREATE TABLE public.user_search_history (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

-- Saved custom views/filters
CREATE TABLE public.saved_views (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters JSONB NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE INDEX idx_user_search_history_user_id ON public.user_search_history(user_id);
CREATE INDEX idx_saved_views_user_id ON public.saved_views(user_id);

-- Agente de IA (widget flutuante) — log de auditoria de pergunta/resposta e
-- das buscas feitas (chat cliente, chat de grupo interno, chamados, tickets
-- internos). Não é a fonte de verdade da conversa (o client mantém o
-- histórico em memória) — ver migrations/ai_assistant.sql.
CREATE TABLE public.ai_assistant_messages (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  conversation_id UUID NOT NULL,
  role TEXT NOT NULL, -- 'user' | 'model'
  content TEXT NOT NULL,
  tool_calls JSONB,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_assistant_messages_conversation ON public.ai_assistant_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_assistant_messages_user ON public.ai_assistant_messages(user_id, created_at);

-- Busca semântica do Agente de IA (ai_embeddings, ai_embedding_queue e os 4
-- gatilhos trg_ai_embed_*): REMOVIDA em 2026-12-04 junto com o agente —
-- ver migrations/remove_ai_embeddings.sql.

-- =========================================================================
-- ALINHAMENTO COM O BANCO DE PRODUÇÃO
-- =========================================================================
-- Este arquivo é a fonte de verdade do schema, mas tinha ficado para trás do
-- banco real: 9 tabelas e 16 colunas existiam em produção (aplicadas à mão via
-- migrations/) sem nunca terem voltado para cá. Na prática o arquivo NÃO
-- conseguia provisionar um banco novo — o login quebrava logo de cara, porque
-- profiles.is_active não existia.
--
-- O DDL abaixo foi gerado a partir do catálogo do próprio Postgres de
-- produção (information_schema + pg_constraint + pg_indexes), não escrito de
-- memória, para que tipos, defaults, nulidade, chaves e índices batam com o
-- que roda hoje.
--
-- Fica nesta seção, e não junto de cada CREATE TABLE original, por dois
-- motivos: as chaves estrangeiras exigem que profiles/companies/chat_sessions/
-- chat_messages/internal_chat_messages já existam; e manter o bloco separado
-- deixa explícito o que veio de migração posterior — útil na próxima
-- conferência de drift.
--
-- Ao aplicar uma migration nova em produção, acrescente-a aqui também. É o que
-- deixou de ser feito e gerou o descompasso.

-- Log de auditoria (lib/audit-log.ts) --------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_log (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  actor_id uuid,
  actor_name text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  entity_label text,
  changes jsonb,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT audit_log_pkey PRIMARY KEY (id),
  CONSTRAINT audit_log_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON public.audit_log USING btree (entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON public.audit_log USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor_id ON public.audit_log USING btree (actor_id);

-- Notificações "stackadas" do ícone Meus Chamados na sidebar
-- (app/api/notifications/badges/route.ts, migrations/ticket_notification_reads.sql) --
CREATE TABLE IF NOT EXISTS public.ticket_notification_reads (
  ticket_id text NOT NULL,
  user_id uuid NOT NULL,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_notification_reads_pkey PRIMARY KEY (ticket_id, user_id),
  CONSTRAINT ticket_notification_reads_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  CONSTRAINT ticket_notification_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);

-- Mesma ideia, pro TICKET INTERNO (migrations/internal_ticket_notification_reads.sql,
-- 2026-10-21) — critério mais amplo que o de cima: vale pra qualquer ticket
-- interno que o usuário já tenha aberto antes, não só os atribuídos a ele.
CREATE TABLE IF NOT EXISTS public.internal_ticket_notification_reads (
  internal_ticket_id TEXT NOT NULL REFERENCES public.internal_tickets(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_read_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  PRIMARY KEY (internal_ticket_id, user_id)
);

-- Web Push / VAPID (lib/services/push-service.ts) --------------------------
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  user_id uuid NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz DEFAULT now() NOT NULL,
  last_seen_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint),
  CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON public.push_subscriptions USING btree (user_id);

-- Avaliação interna de empresa-cliente (não visível ao cliente) ------------
CREATE TABLE IF NOT EXISTS public.customer_evaluations (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  company_id uuid NOT NULL,
  analyst_id uuid,
  chat_session_id uuid,
  knowledge_score smallint,
  autonomy_score smallint,
  learning_score smallint,
  engagement_score smallint,
  organization_score smallint,
  communication_score smallint,
  profile_tag text,
  created_at timestamptz DEFAULT now() NOT NULL,
  origin text DEFAULT 'manual'::text NOT NULL,
  contact_id uuid,
  CONSTRAINT customer_evaluations_pkey PRIMARY KEY (id),
  CONSTRAINT customer_evaluations_analyst_id_fkey FOREIGN KEY (analyst_id) REFERENCES profiles(id) ON DELETE SET NULL,
  CONSTRAINT customer_evaluations_chat_session_id_fkey FOREIGN KEY (chat_session_id) REFERENCES chat_sessions(id) ON DELETE SET NULL,
  CONSTRAINT customer_evaluations_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT customer_evaluations_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES profiles(id) ON DELETE SET NULL,
  CONSTRAINT customer_evaluations_autonomy_score_check CHECK (((autonomy_score >= 1) AND (autonomy_score <= 5))),
  CONSTRAINT customer_evaluations_communication_score_check CHECK (((communication_score >= 1) AND (communication_score <= 5))),
  CONSTRAINT customer_evaluations_engagement_score_check CHECK (((engagement_score >= 1) AND (engagement_score <= 5))),
  CONSTRAINT customer_evaluations_knowledge_score_check CHECK (((knowledge_score >= 1) AND (knowledge_score <= 5))),
  CONSTRAINT customer_evaluations_learning_score_check CHECK (((learning_score >= 1) AND (learning_score <= 5))),
  CONSTRAINT customer_evaluations_organization_score_check CHECK (((organization_score >= 1) AND (organization_score <= 5))),
  CONSTRAINT customer_evaluations_origin_check CHECK ((origin = ANY (ARRAY['chat_close'::text, 'manual'::text]))),
  CONSTRAINT customer_evaluations_profile_tag_check CHECK ((profile_tag = ANY (ARRAY['technical'::text, 'beginner'::text, 'challenging'::text])))
);
CREATE INDEX IF NOT EXISTS idx_customer_evaluations_company_id ON public.customer_evaluations USING btree (company_id);
CREATE INDEX IF NOT EXISTS idx_customer_evaluations_created_at ON public.customer_evaluations USING btree (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_evaluations_contact_id ON public.customer_evaluations USING btree (contact_id);

-- Etapas de treinamento por empresa (migrations/training_stages.sql,
-- 2026-10-28) — cadastradas/atualizadas por um sistema externo via API de
-- integração (app/api/integrations/v1/training-stages); o analista só
-- visualiza, como lista fixa, dentro do SSX Desk. Independente de
-- companies.training_status: a trilha pode existir mesmo que o status mude.
CREATE TABLE IF NOT EXISTS public.training_stages (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  company_id uuid NOT NULL,
  name text NOT NULL,
  status text DEFAULT 'Não concluído'::text NOT NULL,
  sort_order integer DEFAULT 0 NOT NULL,
  notes text,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT training_stages_pkey PRIMARY KEY (id),
  CONSTRAINT training_stages_company_id_fkey FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
  CONSTRAINT training_stages_status_check CHECK ((status = ANY (ARRAY['Em andamento'::text, 'Concluído'::text, 'Não concluído'::text])))
);
CREATE INDEX IF NOT EXISTS idx_training_stages_company_id ON public.training_stages USING btree (company_id);

-- API de integração externa (lib/integration-auth.ts) ----------------------
CREATE TABLE IF NOT EXISTS public.integration_api_keys (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL,
  scopes text[] DEFAULT '{}'::text[] NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  created_by uuid,
  last_used_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT integration_api_keys_pkey PRIMARY KEY (id),
  CONSTRAINT integration_api_keys_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_integration_api_keys_prefix ON public.integration_api_keys USING btree (key_prefix);

-- Google Agenda (lib/services/google-calendar-service.ts) -------------------
-- Vínculo pessoal por usuário: cada um conecta a própria conta Google, só
-- leitura (calendar.readonly). refresh_token não expira sozinho — só quando a
-- pessoa revoga o acesso pela própria conta Google ou desvincula por aqui.
CREATE TABLE IF NOT EXISTS public.google_calendar_connections (
  user_id uuid NOT NULL,
  google_email text,
  refresh_token text NOT NULL,
  access_token text,
  access_token_expires_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT google_calendar_connections_pkey PRIMARY KEY (user_id),
  CONSTRAINT google_calendar_connections_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);

-- Registro de lembretes já disparados (lib/services/google-calendar-scheduler.ts)
-- — o UNIQUE em (user_id, event_id, event_start) é o que evita avisar duas
-- vezes o mesmo evento: o scheduler faz INSERT ... ON CONFLICT DO NOTHING
-- antes de notificar, e só notifica se a linha for realmente inserida.
-- event_start entra na chave porque um evento reagendado (novo horário) deve
-- gerar um lembrete novo.
CREATE TABLE IF NOT EXISTS public.google_calendar_reminder_log (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  user_id uuid NOT NULL,
  event_id text NOT NULL,
  event_title text,
  event_start timestamptz NOT NULL,
  event_url text,
  notified_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT google_calendar_reminder_log_pkey PRIMARY KEY (id),
  CONSTRAINT google_calendar_reminder_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE,
  CONSTRAINT google_calendar_reminder_log_unique UNIQUE (user_id, event_id, event_start)
);
CREATE INDEX IF NOT EXISTS idx_google_calendar_reminder_log_user_time ON public.google_calendar_reminder_log USING btree (user_id, notified_at);

-- Quem está olhando uma conversa agora — persistido no banco (e não na
-- memória do processo) porque decide se o push é enviado.
CREATE TABLE IF NOT EXISTS public.chat_session_viewers (
  session_id uuid NOT NULL,
  user_id uuid NOT NULL,
  last_seen_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT chat_session_viewers_pkey PRIMARY KEY (session_id, user_id),
  CONSTRAINT chat_session_viewers_session_id_fkey FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
  CONSTRAINT chat_session_viewers_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chat_session_viewers_last_seen ON public.chat_session_viewers USING btree (last_seen_at);

-- Limiares das métricas do dashboard (linha única) -------------------------
CREATE TABLE IF NOT EXISTS public.config_metric_thresholds (
  id integer DEFAULT 1 NOT NULL,
  first_response_good_seconds integer DEFAULT 120 NOT NULL,
  first_response_warning_seconds integer DEFAULT 300 NOT NULL,
  pct_2min_good_percentage numeric DEFAULT 80 NOT NULL,
  pct_2min_warning_percentage numeric DEFAULT 60 NOT NULL,
  duration_good_minutes numeric DEFAULT 10 NOT NULL,
  duration_warning_minutes numeric DEFAULT 20 NOT NULL,
  satisfaction_good_percentage numeric DEFAULT 85 NOT NULL,
  satisfaction_warning_percentage numeric DEFAULT 70 NOT NULL,
  individual_peak_good integer DEFAULT 3 NOT NULL,
  individual_peak_warning integer DEFAULT 5 NOT NULL,
  waiting_now_good integer DEFAULT 2 NOT NULL,
  waiting_now_warning integer DEFAULT 5 NOT NULL,
  volume_min_expected integer DEFAULT 1 NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  capacity_ratio_good numeric DEFAULT 2 NOT NULL,
  capacity_ratio_warning numeric DEFAULT 4 NOT NULL,
  risk_satisfaction_drop_points numeric DEFAULT 15 NOT NULL,
  risk_recurrence_rate_warning numeric DEFAULT 20 NOT NULL,
  CONSTRAINT config_metric_thresholds_pkey PRIMARY KEY (id),
  CONSTRAINT config_metric_thresholds_single_row CHECK ((id = 1))
);

-- Histórico de edição e reações de mensagem --------------------------------
CREATE TABLE IF NOT EXISTS public.chat_message_edits (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  message_id uuid NOT NULL,
  previous_text text,
  edited_by uuid,
  edited_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT chat_message_edits_pkey PRIMARY KEY (id),
  CONSTRAINT chat_message_edits_edited_by_fkey FOREIGN KEY (edited_by) REFERENCES profiles(id) ON DELETE SET NULL,
  CONSTRAINT chat_message_edits_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chat_message_edits_message_id ON public.chat_message_edits USING btree (message_id);

CREATE TABLE IF NOT EXISTS public.chat_message_reactions (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  message_id uuid NOT NULL,
  user_id uuid NOT NULL,
  emoji text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT chat_message_reactions_message_id_user_id_key UNIQUE (message_id, user_id),
  CONSTRAINT chat_message_reactions_pkey PRIMARY KEY (id),
  CONSTRAINT chat_message_reactions_message_id_fkey FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
  CONSTRAINT chat_message_reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chat_message_reactions_message_id ON public.chat_message_reactions USING btree (message_id);

CREATE TABLE IF NOT EXISTS public.internal_chat_message_reactions (
  id uuid DEFAULT (md5(((random())::text || (clock_timestamp())::text)))::uuid NOT NULL,
  message_id uuid NOT NULL,
  user_id uuid NOT NULL,
  emoji text NOT NULL,
  created_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT internal_chat_message_reactions_message_id_user_id_key UNIQUE (message_id, user_id),
  CONSTRAINT internal_chat_message_reactions_pkey PRIMARY KEY (id),
  CONSTRAINT internal_chat_message_reactions_message_id_fkey FOREIGN KEY (message_id) REFERENCES internal_chat_messages(id) ON DELETE CASCADE,
  CONSTRAINT internal_chat_message_reactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_internal_chat_message_reactions_message_id ON public.internal_chat_message_reactions USING btree (message_id);

-- Colunas acrescentadas por migração ---------------------------------------
-- profiles.is_active é a mais crítica da lista: sem ela o login falha na
-- primeira consulta, e era o que impedia este arquivo de subir um banco novo.
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS read_by uuid[] DEFAULT '{}'::uuid[];
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS deleted_by uuid;
ALTER TABLE public.chat_messages ADD COLUMN IF NOT EXISTS delivered_by uuid[] DEFAULT '{}'::uuid[];
-- Status de treinamento da empresa — 3 estados (2026-11-19, substituiu o
-- campo booleano is_in_training): NULL (nenhum), 'em_treinamento' ou
-- 'treinamento_concluido'. Origem, início e ÚLTIMA SAÍDA de "em_treinamento"
-- (training_removed_at é o que impede a importação da Planilha de CS de
-- devolver o status sozinha). O gatilho registra tudo em qualquer caminho de
-- escrita — ver migrations/company_training_auto.sql e
-- migrations/company_training_status.sql.
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS training_status TEXT;
ALTER TABLE public.companies ADD CONSTRAINT companies_training_status_check
  CHECK (training_status IS NULL OR training_status IN ('em_treinamento', 'treinamento_concluido'));
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS training_origin TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS training_started_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS training_removed_at TIMESTAMP WITH TIME ZONE;

CREATE OR REPLACE FUNCTION public.companies_training_track() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.training_status = 'em_treinamento' THEN
      NEW.training_started_at := COALESCE(NEW.training_started_at, now());
    END IF;
    IF NEW.training_status IS NOT NULL THEN
      NEW.training_origin := COALESCE(NEW.training_origin, 'manual');
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.training_status IS DISTINCT FROM OLD.training_status THEN
    IF NEW.training_status IS NOT NULL THEN
      IF NEW.training_status = 'em_treinamento' THEN
        NEW.training_started_at := now();
      END IF;
      IF NEW.training_origin IS NOT DISTINCT FROM OLD.training_origin THEN
        NEW.training_origin := 'manual';
      END IF;
    ELSE
      NEW.training_origin := NULL;
    END IF;
    IF OLD.training_status = 'em_treinamento' THEN
      NEW.training_removed_at := now();
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_companies_training_track ON public.companies;
CREATE TRIGGER trg_companies_training_track
  BEFORE INSERT OR UPDATE OF training_status ON public.companies
  FOR EACH ROW EXECUTE PROCEDURE public.companies_training_track();
-- Logo da empresa-cliente (ver migrations/companies_logo.sql) — mesmo padrão
-- de profiles.avatar_url/avatar_thumb_url.
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS logo_thumb_url TEXT;
-- Desativação de empresa, no lugar de exclusão (migrations/companies_desativar.sql)
-- — drift encontrado em 2026-08-31, nunca tinha sido refletido aqui.
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_companies_active ON public.companies (name) WHERE is_active;
ALTER TABLE public.internal_chat_messages ADD COLUMN IF NOT EXISTS read_by uuid[] DEFAULT '{}'::uuid[];
ALTER TABLE public.internal_chat_messages ADD COLUMN IF NOT EXISTS delivered_by uuid[] DEFAULT '{}'::uuid[];
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true NOT NULL;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notify_ticket_new boolean DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notify_ticket_assigned boolean DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notify_ticket_update boolean DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notify_ticket_closed boolean DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notify_chat_new boolean DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notify_chat_message boolean DEFAULT true;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS attachments_data jsonb DEFAULT '[]'::jsonb;

-- Arquivamento das listas de configuração (migrations/config_lists_archive.sql)
ALTER TABLE public.config_categories    ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.config_request_types ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.config_products      ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.config_effort_levels ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.config_outcomes      ADD COLUMN IF NOT EXISTS archived_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_config_categories_active    ON public.config_categories (label)    WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_config_request_types_active ON public.config_request_types (label) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_config_products_active      ON public.config_products (label)      WHERE archived_at IS NULL;

-- Não incluídas de propósito:
--   public.users             — tabela vazia, sem nenhuma referência no código;
--                              sobra da fase Supabase, não deve ser provisionada.
--   public.schema_migrations — criada e mantida por scripts/run-migrations.js,
--                              que é o dono dela.

-- =========================================================================
-- GIRO DE ATENDIMENTO (migrations/giro_atendimento.sql)
-- =========================================================================
-- Rodízio diário da equipe de suporte. Não confundir com public.queues
-- ("Fila"): a Fila distribui a conversa que CHEGA; o Giro é a ordem em que a
-- equipe se reveza para PEGAR o próximo atendimento, reordenada a cada dia.
-- O detalhamento de cada decisão está na migration; aqui fica só o DDL, para
-- este arquivo continuar provisionando um banco novo por completo.

CREATE TABLE IF NOT EXISTS public.giro_checklist_items (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  label TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS public.giro_participants (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_schedule TEXT,
  position_type TEXT NOT NULL DEFAULT 'free',
  fixed_position INTEGER,
  out_of_rotation BOOLEAN NOT NULL DEFAULT false,
  absent_until TIMESTAMP WITH TIME ZONE,
  absence_note TEXT,
  -- Ordem "programada" dos livres, definida arrastando a lista em
  -- Configuração (migrations/giro_base_order.sql) — base da rotação quando
  -- não há giro anterior pra herdar.
  base_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT giro_participants_position_type_check CHECK (position_type IN ('free', 'fixed'))
);
CREATE INDEX IF NOT EXISTS idx_giro_participants_absent ON public.giro_participants(absent_until);
CREATE INDEX IF NOT EXISTS idx_giro_participants_base_order ON public.giro_participants(base_order);

CREATE TABLE IF NOT EXISTS public.giro_days (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  giro_date DATE NOT NULL UNIQUE,
  handoff_mode TEXT NOT NULL DEFAULT 'auto',
  handoff_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT giro_days_handoff_mode_check CHECK (handoff_mode IN ('auto', 'pinned', 'none'))
);

CREATE TABLE IF NOT EXISTS public.giro_day_rows (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  day_id UUID NOT NULL REFERENCES public.giro_days(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  service_type TEXT NOT NULL DEFAULT 'Chamado',
  service_time TEXT,
  note TEXT,
  lunch_time TEXT,
  checklist JSONB NOT NULL DEFAULT '{}'::jsonb,
  work_schedule TEXT,
  is_fixed BOOLEAN NOT NULL DEFAULT false,
  -- Quantas vezes esta linha já foi concluída hoje — quem tem menos vai na
  -- frente (migrations/giro_completed_count.sql). Reseta a cada dia porque a
  -- tabela é recriada do zero.
  completed_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT giro_day_rows_unique_user UNIQUE (day_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_giro_day_rows_day ON public.giro_day_rows(day_id, position);
CREATE INDEX IF NOT EXISTS idx_giro_day_rows_user ON public.giro_day_rows(user_id);

CREATE TABLE IF NOT EXISTS public.giro_history (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  day_id UUID NOT NULL REFERENCES public.giro_days(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  service_type TEXT NOT NULL,
  service_time TEXT,
  note TEXT,
  -- Posição que a linha tinha ANTES desta conclusão — permite reverter de
  -- verdade ao excluir o registro (ver deleteHistoryEntry).
  position_before INTEGER,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_giro_history_day ON public.giro_history(day_id, created_at);

INSERT INTO public.giro_checklist_items (label, sort_order) VALUES
  ('VPN',      1),
  ('Bitrix',   2),
  ('Odoo',     3),
  ('Telefone', 4),
  ('Almoço',   5)
ON CONFLICT (label) DO NOTHING;

-- Link da sala de reunião (Meet) do Giro — singleton, cadastrado em
-- Configuração (migrations/giro_meet_settings.sql).
CREATE TABLE IF NOT EXISTS public.giro_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  meet_url TEXT,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT giro_settings_singleton CHECK (id = 'default')
);

-- Horários de almoço configuráveis (migrations/giro_lunch_slots.sql). Cada
-- LINHA é uma vaga — a capacidade de um horário é quantas linhas existem com
-- o mesmo slot_time, não uma coluna de contagem à parte.
CREATE TABLE IF NOT EXISTS public.giro_lunch_slots (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  slot_time TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_giro_lunch_slots_time ON public.giro_lunch_slots(slot_time);

-- =========================================================================
-- SEED DATA SETUP
-- =========================================================================

-- Seed Companies
INSERT INTO public.companies (id, name, industry, phone) VALUES
('11111111-1111-4111-8111-111111111111', 'Empresa Matriz Ltda', 'Tecnologia', '1140040000')
ON CONFLICT (id) DO NOTHING;

-- Seed Default Priorities
INSERT INTO public.config_priorities (label, sla_hours, color) VALUES
('Baixa', 120, 'bg-slate-100 dark:bg-[var(--surface-pill)] text-slate-600 dark:text-[var(--text-secondary)]'),
('Média', 72, 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300'),
('Alta', 24, 'bg-orange-100 dark:bg-orange-500/20 text-orange-700 dark:text-orange-300'),
('Urgente', 12, 'bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-300')
ON CONFLICT (label) DO NOTHING;

-- Seed Default Statuses (Chamados)
INSERT INTO public.config_statuses (label, color, scope, is_closed, sort_order) VALUES
('Novo', 'bg-blue-50 text-blue-700', 'ticket', false, 0),
('Em Atendimento', 'bg-amber-50 text-amber-700', 'ticket', false, 1),
('Pendente', 'bg-slate-50 text-slate-700', 'ticket', false, 2),
('Aguardando Cliente', 'bg-amber-100 text-amber-700', 'ticket', false, 3),
('Aguardando Aprovação', 'bg-purple-100 text-purple-700', 'ticket', false, 4),
('Resolvido', 'bg-emerald-50 text-emerald-700', 'ticket', false, 5),
('Mesclado', 'bg-slate-200 text-slate-500', 'ticket', true, 7),
('Concluído', 'bg-emerald-100 text-emerald-700', 'ticket', true, 100)
ON CONFLICT (label, scope) DO NOTHING;

-- Seed Default Statuses (Tickets Internos)
INSERT INTO public.config_statuses (label, color, scope, is_closed, sort_order) VALUES
('Novo', 'bg-blue-100 text-blue-700', 'internal_ticket', false, 0),
('Em Andamento', 'bg-amber-100 text-amber-700', 'internal_ticket', false, 1),
('Em Espera', 'bg-slate-100 text-slate-700', 'internal_ticket', false, 2),
('Resolvido', 'bg-teal-100 text-teal-700', 'internal_ticket', false, 3),
('Concluído', 'bg-emerald-100 text-emerald-700', 'internal_ticket', true, 4)
ON CONFLICT (label, scope) DO NOTHING;

-- Relógio do GUT: Em Espera pausa; Homologação e Resolvido pausam e saem do ranking.
UPDATE public.config_statuses SET dev_wait_mode = 'pause'
 WHERE scope = 'internal_ticket' AND parent_status_id IS NULL AND label = 'Em Espera';
UPDATE public.config_statuses SET dev_wait_mode = 'exclude'
 WHERE scope = 'internal_ticket' AND parent_status_id IS NULL AND label IN ('Homologação', 'Resolvido');

INSERT INTO public.config_statuses (label, color, scope, is_closed, sort_order, parent_status_id)
SELECT s.label, 'bg-teal-50 text-teal-700', 'internal_ticket', false, s.ord, p.id
  FROM (VALUES ('Aguardando Publicação', 0), ('Aguardando Data de Hotfix', 1)) AS s(label, ord)
  CROSS JOIN LATERAL (SELECT id FROM public.config_statuses WHERE label = 'Resolvido' AND scope = 'internal_ticket' AND parent_status_id IS NULL) p
ON CONFLICT (label, scope) DO NOTHING;

-- Seed Default Categories
INSERT INTO public.config_categories (label) VALUES 
('Suporte Técnico'), 
('Financeiro'), 
('Comercial'), 
('Dúvidas'), 
('Reclamação')
ON CONFLICT (label) DO NOTHING;

-- Seed Default Tags
INSERT INTO public.config_tags (label, color, domain) VALUES 
('Bug', 'bg-red-100 text-red-700', 'ticket'), 
('Melhoria', 'bg-blue-100 text-blue-700', 'ticket'), 
('Urgente', 'bg-rose-100 text-rose-700', 'ticket')
ON CONFLICT (label) DO NOTHING;

-- Seed Config E-mail (linha única, desativada até alguém preencher o SMTP)
INSERT INTO public.config_email_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Seed Config Modo de Crise (linha única, desligado por padrão)
INSERT INTO public.config_crisis_mode (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Seed Default Absence Reasons
INSERT INTO public.absence_reasons (label) VALUES
('Almoço'),
('Reunião'),
('Pessoal'),
('Pausa')
ON CONFLICT (label) DO NOTHING;

-- Seed Horários de almoço do Giro (1 vaga às 11h/14h, 4 vagas às 12h/13h)
INSERT INTO public.giro_lunch_slots (slot_time)
SELECT slot_time FROM (VALUES
  ('11:00'),
  ('12:00'), ('12:00'), ('12:00'), ('12:00'),
  ('13:00'), ('13:00'), ('13:00'), ('13:00'),
  ('14:00')
) AS seed(slot_time)
WHERE NOT EXISTS (SELECT 1 FROM public.giro_lunch_slots);

-- Seed Default Quick Notes
INSERT INTO public.quick_notes (shortcut, content, category) VALUES 
('oi', 'Olá! Sou o analista de suporte. Como posso te ajudar hoje?', 'Saudação'), 
('aguarde', 'Por favor, aguarde um momento enquanto verifico essa informação no sistema.', 'Padrão'), 
('encerrar', 'Foi um prazer te ajudar! Tem algo mais em que eu possa ser útil?', 'Encerramento')
ON CONFLICT (shortcut) DO NOTHING;

-- Seed Default Queues
INSERT INTO public.queues (id, name, description, whatsapp_instance_id, member_ids) VALUES 
('q1', 'Nível 1 - Triagem', 'Primeiro atendimento e triagem de chamados', 'wa1', '{}'),
('q2', 'Nível 2 - Técnico', 'Suporte avançado e infraestrutura', 'wa2', '{}')
ON CONFLICT (id) DO UPDATE SET 
  name = EXCLUDED.name, 
  description = EXCLUDED.description;

-- Seed Default Internal Teams
INSERT INTO public.internal_teams (name, description) VALUES
  ('Desenvolvimento', 'Equipe responsável por desenvolvimento e manutenção de código'),
  ('Infraestrutura', 'Equipe de infraestrutura e operações'),
  ('QA', 'Equipe de testes e qualidade'),
  ('Produto', 'Equipe de produto e experiência do usuário')
ON CONFLICT (name) DO NOTHING;

-- Seed Default Role Permissions
INSERT INTO public.role_permissions (name, role, permissions) VALUES
  ('Administrador', 'Administrador', ARRAY[
    'tickets:read', 'tickets:write', 'tickets:assign',
    'customers:read', 'customers:write', 'customers:training',
    'team:read', 'team:write',
    'settings:read', 'settings:write',
    'reports:read',
    'internal:view', 'internal:edit',
    'tickets:outside_queue',
    'dashboard:view', 'chat:internal'
  ]::TEXT[]),
  ('Equipe', 'Equipe', ARRAY[
    'tickets:read', 'tickets:write', 'tickets:assign',
    'customers:read',
    'team:read',
    'reports:read',
    'internal:view', 'internal:edit',
    'tickets:outside_queue',
    'dashboard:view', 'chat:internal', 'ai:assistant'
  ]::TEXT[]),
  ('Cliente', 'Cliente', ARRAY[
    'tickets:read', 'tickets:write', 'customers:read'
  ]::TEXT[]),
  ('Funcionário', 'Funcionário', ARRAY[]::TEXT[]),
  ('Time Interno', 'Time Interno', ARRAY[
    'internal:view', 'internal:edit', 'chat:internal', 'ai:assistant'
  ]::TEXT[])
-- Único índice que cobre (name) sozinho é o parcial (role_permissions_name_global_idx,
-- WHERE internal_team_id IS NULL) — sem o WHERE aqui, ON CONFLICT (name) não
-- encontra o índice pra "casar" e o INSERT falha (nunca rodava do zero).
ON CONFLICT (name) WHERE internal_team_id IS NULL DO NOTHING;

-- DO block to seed Admin and Client users directly
DO $$
DECLARE
  v_admin_id UUID := '9ca681d2-06c7-4a9c-8ef0-cfe404078356'; -- Constant UUID for Admin Supremo
  v_client_id UUID := '1a72a112-2c67-4a9c-8ef0-cfe404078311'; -- Constant UUID for José Cliente
BEGIN
  -- Usuário administrador de seed, com senha em hash PBKDF2.
  --
  -- SEM SENHA UTILIZÁVEL, de propósito. Estas mesmas contas existem no banco
  -- de produção e este arquivo é versionado: o hash que ficava aqui usava salt
  -- fixo e correspondia a uma senha trivial, ou seja, quem lesse o repositório
  -- entrava como Administrador. Foi substituído por um marcador que nenhuma
  -- senha satisfaz (o prefixo pbkdf2$ é obrigatório para não cair na
  -- comparação em texto puro de verifyPassword, em lib/auth-utils.ts).
  --
  -- Para liberar o acesso num ambiente novo, gere o hash com a própria função
  -- do projeto e faça o UPDATE:
  --   node -e "console.log(require('./lib/auth-utils').hashPassword('SUA_SENHA'))"
  --   UPDATE public.profiles SET password = '<hash>', must_change_password = TRUE
  --    WHERE email = 'admin@systemsat.com.br';
  INSERT INTO public.profiles (
    id, email, name, role, is_admin, lives_in_squad, company_id, 
    password, must_change_password, view_all_company_tickets
  )
  VALUES (
    v_admin_id, 'admin@systemsat.com.br', 'Admin Supremo', 'Administrador', TRUE, TRUE, 
    '11111111-1111-4111-8111-111111111111'::UUID,
    'pbkdf2$SEM_SENHA_DEFINIDA$SEM_SENHA_DEFINIDA$SEM_SENHA_DEFINIDA',
    TRUE, TRUE
  )
  ON CONFLICT (email) DO NOTHING;

  -- Cliente de seed, mesma observação do administrador acima.
  INSERT INTO public.profiles (
    id, email, name, role, is_admin, lives_in_squad, company_id, 
    password, must_change_password, view_all_company_tickets
  )
  VALUES (
    v_client_id, 'jose@cliente.com', 'José Cliente', 'Cliente', TRUE, FALSE, 
    '11111111-1111-4111-8111-111111111111'::UUID,
    'pbkdf2$SEM_SENHA_DEFINIDA$SEM_SENHA_DEFINIDA$SEM_SENHA_DEFINIDA',
    TRUE, TRUE
  )
  ON CONFLICT (email) DO NOTHING;

  -- Analyst status for Admin
  INSERT INTO public.analyst_status (user_id, is_online, last_active, current_load)
  VALUES (v_admin_id, FALSE, now(), 0)
  ON CONFLICT (user_id) DO NOTHING;
END $$;

-- Registro RÍGIDO de criação de usuários (gatilho em profiles + tabela só-inserção)
-- — ver migrations/user_creation_log.sql para a explicação completa.
CREATE TABLE IF NOT EXISTS public.user_creation_log (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  -- Quem foi criado (foto no momento da criação)
  created_user_id UUID NOT NULL,
  created_user_name TEXT,
  created_user_email TEXT,
  created_user_role TEXT,
  created_user_company_id UUID,
  created_user_company_name TEXT,
  -- Por qual login foi criado (foto). NULL = sem login (sistema/integração/desconhecido)
  created_by_id UUID,
  created_by_name TEXT,
  created_by_email TEXT,
  created_by_role TEXT,
  created_by_company_id UUID,
  -- De onde veio a criação
  source TEXT NOT NULL DEFAULT 'desconhecido',
  actor_label TEXT,
  ip TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_creation_log_created_at ON public.user_creation_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_creation_log_created_by ON public.user_creation_log (created_by_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_creation_log_created_user ON public.user_creation_log (created_user_id);

-- Grava a linha de log a cada perfil criado.
CREATE OR REPLACE FUNCTION public.fn_log_profile_creation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_actor_id UUID;
  v_actor_name TEXT;
  v_actor_email TEXT;
  v_actor_role TEXT;
  v_actor_company UUID;
  v_company_name TEXT;
BEGIN
  -- current_setting(..., true) devolve NULL se a variável nunca foi definida;
  -- o BEGIN/EXCEPTION cobre um valor que não seja um UUID válido.
  BEGIN
    v_actor_id := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  EXCEPTION WHEN others THEN
    v_actor_id := NULL;
  END;

  IF v_actor_id IS NOT NULL THEN
    SELECT p.name, p.email, p.role, p.company_id
      INTO v_actor_name, v_actor_email, v_actor_role, v_actor_company
      FROM public.profiles p WHERE p.id = v_actor_id;
  END IF;

  SELECT c.name INTO v_company_name FROM public.companies c WHERE c.id = NEW.company_id;

  INSERT INTO public.user_creation_log (
    created_user_id, created_user_name, created_user_email, created_user_role,
    created_user_company_id, created_user_company_name,
    created_by_id, created_by_name, created_by_email, created_by_role, created_by_company_id,
    source, actor_label, ip, user_agent
  ) VALUES (
    NEW.id, NEW.name, NEW.email, NEW.role,
    NEW.company_id, v_company_name,
    v_actor_id, v_actor_name, v_actor_email, v_actor_role, v_actor_company,
    COALESCE(NULLIF(current_setting('app.source', true), ''), 'desconhecido'),
    NULLIF(current_setting('app.actor_label', true), ''),
    NULLIF(current_setting('app.ip', true), ''),
    NULLIF(current_setting('app.user_agent', true), '')
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_creation_log ON public.profiles;
CREATE TRIGGER trg_profiles_creation_log
  AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE PROCEDURE public.fn_log_profile_creation();

-- Somente-inserção.
CREATE OR REPLACE FUNCTION public.fn_user_creation_log_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'user_creation_log é somente-inserção: % não é permitido', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_creation_log_no_change ON public.user_creation_log;
CREATE TRIGGER trg_user_creation_log_no_change
  BEFORE UPDATE OR DELETE ON public.user_creation_log
  FOR EACH ROW EXECUTE PROCEDURE public.fn_user_creation_log_immutable();

DROP TRIGGER IF EXISTS trg_user_creation_log_no_truncate ON public.user_creation_log;
CREATE TRIGGER trg_user_creation_log_no_truncate
  BEFORE TRUNCATE ON public.user_creation_log
  FOR EACH STATEMENT EXECUTE PROCEDURE public.fn_user_creation_log_immutable();

-- Cursor do rodízio por fila (quem recebeu a última distribuição automática) — ver
-- migrations/queue_rotation_cursor.sql.
CREATE TABLE IF NOT EXISTS public.queue_rotation_cursor (
  queue_key TEXT PRIMARY KEY,
  assignee_id UUID,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Definição única de "tempo de 1ª resposta" do chat (grava chat_histories.first_response_seconds
-- e recalcula o histórico) — ver migrations/chat_first_response_seconds.sql para as regras.
CREATE OR REPLACE FUNCTION public.chat_first_response_seconds(p_session_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
AS $$
  WITH cust AS (
    SELECT MIN(c.created_at) AS at
      FROM public.chat_messages c
      LEFT JOIN public.profiles cp ON cp.id = c.sender_id
     WHERE c.session_id = p_session_id
       AND c.type NOT IN ('system', 'internal')
       AND NOT (c.metadata ? 'auto_reply' OR c.metadata ? 'template')
       AND NOT (c.sender_id IS NULL AND c.sender_name LIKE 'SSX Desk%')
       AND (
            COALESCE(c.metadata->>'source', '') IN ('pyvon', 'whatsapp')
         OR cp.id IS NULL
         OR cp.role NOT IN ('Administrador', 'Equipe', 'Time Interno')
       )
  )
  SELECT ROUND(EXTRACT(EPOCH FROM (MIN(r.created_at) - cust.at)))::int
    FROM cust
    JOIN public.chat_messages r
      ON r.session_id = p_session_id
     AND r.created_at > cust.at
     AND r.type NOT IN ('system', 'internal')
     AND COALESCE(r.metadata->>'source', '') NOT IN ('pyvon', 'whatsapp', 'crisis_mode')
     AND NOT (r.metadata ? 'auto_reply' OR r.metadata ? 'template')
     AND ((r.text IS NOT NULL AND r.text <> '')
          OR jsonb_array_length(COALESCE(r.metadata->'attachments', '[]'::jsonb)) > 0)
    JOIN public.profiles rp
      ON rp.id = r.sender_id
     AND rp.role IN ('Administrador', 'Equipe', 'Time Interno')
   GROUP BY cust.at
$$;

-- Histórico do GUT do ticket interno (migrations/internal_ticket_gut.sql) —
-- somente-inserção: gatilhos barram UPDATE, DELETE e TRUNCATE.
CREATE TABLE IF NOT EXISTS public.internal_ticket_gut_history (
  id UUID PRIMARY KEY DEFAULT md5(random()::text || clock_timestamp()::text)::uuid,
  internal_ticket_id TEXT NOT NULL,
  actor_id UUID,
  actor_name TEXT,
  old_g SMALLINT, old_u SMALLINT, old_t SMALLINT,
  new_g SMALLINT, new_u SMALLINT, new_t SMALLINT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_internal_ticket_gut_history_ticket
  ON public.internal_ticket_gut_history (internal_ticket_id, created_at);
CREATE OR REPLACE FUNCTION public.fn_internal_ticket_gut_history_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'internal_ticket_gut_history é somente-inserção: % não é permitido', TG_OP;
END;
$$;
DROP TRIGGER IF EXISTS trg_internal_ticket_gut_history_no_change ON public.internal_ticket_gut_history;
CREATE TRIGGER trg_internal_ticket_gut_history_no_change
  BEFORE UPDATE OR DELETE ON public.internal_ticket_gut_history
  FOR EACH ROW EXECUTE FUNCTION public.fn_internal_ticket_gut_history_immutable();
DROP TRIGGER IF EXISTS trg_internal_ticket_gut_history_no_truncate ON public.internal_ticket_gut_history;
CREATE TRIGGER trg_internal_ticket_gut_history_no_truncate
  BEFORE TRUNCATE ON public.internal_ticket_gut_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_internal_ticket_gut_history_immutable();

-- Tempo por status e sub-status do ticket interno (migrations/internal_ticket_status_periods.sql).
-- Gatilho em internal_tickets grava um trecho por (status, sub-status, fila).

CREATE TABLE IF NOT EXISTS public.internal_ticket_status_periods (
  id UUID PRIMARY KEY DEFAULT (md5(random()::text || clock_timestamp()::text)::uuid),
  internal_ticket_id TEXT NOT NULL REFERENCES public.internal_tickets(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  sub_status TEXT,
  queue_id UUID REFERENCES public.internal_ticket_queues(id) ON DELETE SET NULL,
  started_at TIMESTAMP WITH TIME ZONE NOT NULL,
  ended_at TIMESTAMP WITH TIME ZONE,
  since_deploy BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_it_status_periods_ticket
  ON public.internal_ticket_status_periods(internal_ticket_id, started_at);
CREATE INDEX IF NOT EXISTS idx_it_status_periods_ended
  ON public.internal_ticket_status_periods(ended_at);
-- No máximo UM trecho aberto por ticket.
CREATE UNIQUE INDEX IF NOT EXISTS uq_it_status_periods_open
  ON public.internal_ticket_status_periods(internal_ticket_id) WHERE ended_at IS NULL;

CREATE OR REPLACE FUNCTION public.track_internal_ticket_status_period()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_now TIMESTAMP WITH TIME ZONE := clock_timestamp();
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.internal_ticket_status_periods (internal_ticket_id, status, sub_status, queue_id, started_at)
    VALUES (NEW.id, COALESCE(NEW.status, 'Novo'), NULLIF(NEW.sub_status, ''), NEW.internal_queue_id, NEW.created_at);
  ELSIF COALESCE(NEW.status, '') IS DISTINCT FROM COALESCE(OLD.status, '')
     OR NULLIF(NEW.sub_status, '') IS DISTINCT FROM NULLIF(OLD.sub_status, '')
     OR NEW.internal_queue_id IS DISTINCT FROM OLD.internal_queue_id THEN
    UPDATE public.internal_ticket_status_periods
       SET ended_at = GREATEST(v_now, started_at)
     WHERE internal_ticket_id = NEW.id AND ended_at IS NULL;
    INSERT INTO public.internal_ticket_status_periods (internal_ticket_id, status, sub_status, queue_id, started_at)
    VALUES (NEW.id, COALESCE(NEW.status, 'Novo'), NULLIF(NEW.sub_status, ''), NEW.internal_queue_id, v_now);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_internal_tickets_status_periods ON public.internal_tickets;
CREATE TRIGGER trg_internal_tickets_status_periods
  AFTER INSERT OR UPDATE OF status, sub_status, internal_queue_id ON public.internal_tickets
  FOR EACH ROW EXECUTE FUNCTION public.track_internal_ticket_status_period();

-- Tickets já existentes: status atual contando a partir de agora.
INSERT INTO public.internal_ticket_status_periods (internal_ticket_id, status, sub_status, queue_id, started_at, since_deploy)
SELECT i.id, COALESCE(i.status, 'Novo'), NULLIF(i.sub_status, ''), i.internal_queue_id, now(), true
  FROM public.internal_tickets i
 WHERE NOT EXISTS (SELECT 1 FROM public.internal_ticket_status_periods p WHERE p.internal_ticket_id = i.id);

-- ===== Sugestões (migrations/suggestions.sql, 2026-12-11) =====
-- Sugestões e relatos de erro dentro do SSX Desk (2026-12-11, pedido do
-- usuário): aba "Sugestões" e "Triagem" em /novidades e relatório em
-- /reports/suggestions. Substitui o site externo de sugestões (não importa
-- dados de lá). Regras em lib/suggestions.ts e app/api/suggestions/route.ts.
-- Idempotente. Postgres de produção é antigo: id com md5(random()), sem
-- gen_random_uuid().

CREATE SEQUENCE IF NOT EXISTS public.suggestion_seq START 1;

CREATE TABLE IF NOT EXISTS public.suggestions (
  id UUID PRIMARY KEY DEFAULT md5(random()::text || clock_timestamp()::text)::uuid,
  number INTEGER NOT NULL DEFAULT nextval('public.suggestion_seq') UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('ideia', 'erro')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 5 AND 140),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 10 AND 8000),
  module TEXT,
  impact TEXT CHECK (impact IS NULL OR (impact IN ('baixo', 'medio', 'alto'))),
  links JSONB NOT NULL DEFAULT '[]'::jsonb,
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Autor: sempre da sessão. Sem CASCADE: usuário excluído não apaga a ideia.
  author_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Só ideia pode ser anônima (o autor continua gravado, só não é mostrado).
  anonymous BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'nova' CHECK (status IN (
    'nova', 'em_analise', 'planejada', 'em_desenvolvimento', 'concluida',
    'ja_existia', 'nao_era_erro', 'nao_sera_feito', 'cancelado', 'duplicada')),
  priority TEXT CHECK (priority IS NULL OR priority IN ('baixa', 'media', 'alta', 'critica')),
  favorite BOOLEAN NOT NULL DEFAULT FALSE,
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  internal_note TEXT,
  public_reply TEXT,
  replied_at TIMESTAMPTZ,
  replied_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  duplicate_of UUID REFERENCES public.suggestions(id) ON DELETE SET NULL,
  -- Contador mantido NA MESMA transação do voto (app/api/suggestions).
  votes_count INTEGER NOT NULL DEFAULT 0 CHECK (votes_count >= 0),
  -- 1ª decisão da triagem (saiu de "nova") e entrega (virou "concluida").
  first_reviewed_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT suggestions_anonymous_only_ideia CHECK (NOT anonymous OR type = 'ideia'),
  CONSTRAINT suggestions_impact_only_erro CHECK (impact IS NULL OR type = 'erro'),
  CONSTRAINT suggestions_nao_era_erro_only_erro CHECK (status <> 'nao_era_erro' OR type = 'erro'),
  CONSTRAINT suggestions_links_array CHECK (jsonb_typeof(links) = 'array'),
  CONSTRAINT suggestions_attachments_array CHECK (jsonb_typeof(attachments) = 'array')
);

CREATE INDEX IF NOT EXISTS idx_suggestions_type_status ON public.suggestions (type, status);
CREATE INDEX IF NOT EXISTS idx_suggestions_author ON public.suggestions (author_id);
CREATE INDEX IF NOT EXISTS idx_suggestions_created ON public.suggestions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_suggestions_done ON public.suggestions (done_at) WHERE done_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.suggestion_votes (
  suggestion_id UUID NOT NULL REFERENCES public.suggestions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (suggestion_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_suggestion_votes_user ON public.suggestion_votes (user_id);
CREATE INDEX IF NOT EXISTS idx_suggestion_votes_created ON public.suggestion_votes (created_at);

-- Histórico de status: toda troca grava uma linha (inclusive a criação, com
-- from_status NULL). Base do relatório (transições no período).
CREATE TABLE IF NOT EXISTS public.suggestion_status_history (
  id UUID PRIMARY KEY DEFAULT md5(random()::text || clock_timestamp()::text)::uuid,
  suggestion_id UUID NOT NULL REFERENCES public.suggestions(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_suggestion_status_history_sugg ON public.suggestion_status_history (suggestion_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_suggestion_status_history_changed ON public.suggestion_status_history (changed_at);
