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
