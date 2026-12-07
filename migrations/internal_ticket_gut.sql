-- Matriz GUT no ticket interno (2026-12-04, pedido do usuário).
--
-- As estrelas (internal_tickets.priority) continuam sendo a classificação
-- principal. O GUT só desempata dentro de cada nível de estrela, e o tempo de
-- espera no desenvolvimento soma um bônus limitado. Nota GUT, bônus e
-- prioridade NÃO são gravados: são calculados na consulta
-- (lib/gut.ts + lib/services/internal-ticket-ranking.ts).
--
-- Idempotente. Só acrescenta: nenhuma coluna existente muda de valor, exceto
-- os dois backfills de configuração abaixo (filas de desenvolvimento e
-- comportamento dos status), que só preenchem colunas novas.

-- 1. As três notas, inteiras de 1 a 5, todas preenchidas ou nenhuma.
ALTER TABLE public.internal_tickets
  ADD COLUMN IF NOT EXISTS gut_g SMALLINT,
  ADD COLUMN IF NOT EXISTS gut_u SMALLINT,
  ADD COLUMN IF NOT EXISTS gut_t SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'internal_tickets_gut_range') THEN
    ALTER TABLE public.internal_tickets ADD CONSTRAINT internal_tickets_gut_range CHECK (
      (gut_g IS NULL OR gut_g BETWEEN 1 AND 5) AND
      (gut_u IS NULL OR gut_u BETWEEN 1 AND 5) AND
      (gut_t IS NULL OR gut_t BETWEEN 1 AND 5));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'internal_tickets_gut_all_or_none') THEN
    ALTER TABLE public.internal_tickets ADD CONSTRAINT internal_tickets_gut_all_or_none CHECK (
      (gut_g IS NULL AND gut_u IS NULL AND gut_t IS NULL) OR
      (gut_g IS NOT NULL AND gut_u IS NOT NULL AND gut_t IS NOT NULL));
  END IF;
END $$;

-- 2. Quais filas são "o desenvolvimento" (decisão do usuário: as filas
-- "Desenvolvimento - …"; Hardware e Infra não entram). Editável na tela de
-- Filas de Ticket Interno.
ALTER TABLE public.internal_ticket_queues
  ADD COLUMN IF NOT EXISTS is_development BOOLEAN NOT NULL DEFAULT false;
UPDATE public.internal_ticket_queues
   SET is_development = true
 WHERE name ILIKE 'Desenvolvimento -%' AND is_development = false;

-- 3. Como cada status trata o relógio da espera no desenvolvimento:
--   NULL      = conta (padrão);
--   'pause'   = para o relógio, o ticket continua no ranking;
--   'exclude' = para o relógio e o ticket sai do ranking.
-- Sub-status sem valor próprio herda do status pai. Editável em Gestão de Status.
ALTER TABLE public.config_statuses
  ADD COLUMN IF NOT EXISTS dev_wait_mode TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'config_statuses_dev_wait_mode_check') THEN
    ALTER TABLE public.config_statuses ADD CONSTRAINT config_statuses_dev_wait_mode_check
      CHECK (dev_wait_mode IS NULL OR dev_wait_mode IN ('pause', 'exclude'));
  END IF;
END $$;
UPDATE public.config_statuses SET dev_wait_mode = 'pause'
 WHERE scope = 'internal_ticket' AND parent_status_id IS NULL AND label = 'Em Espera' AND dev_wait_mode IS NULL;
UPDATE public.config_statuses SET dev_wait_mode = 'exclude'
 WHERE scope = 'internal_ticket' AND parent_status_id IS NULL AND label IN ('Homologação', 'Resolvido') AND dev_wait_mode IS NULL;

-- 4. Histórico do GUT: quem, quando, antes, depois e motivo. Somente-inserção
-- (mesmo padrão de user_creation_log): os gatilhos barram UPDATE, DELETE e
-- TRUNCATE. Sem FK de propósito: o histórico sobrevive à exclusão do ticket
-- e do usuário (nome do autor guardado como foto).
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

-- 5. Permissão "Definir GUT" (internal:gut_manage) só para os perfis Suporte e
-- Supervisão da equipe interna Suporte (decisão do usuário). Administrador já
-- recebe todas as permissões automaticamente.
UPDATE public.role_permissions rp
   SET permissions = array_append(rp.permissions, 'internal:gut_manage')
  FROM public.internal_teams t
 WHERE rp.internal_team_id = t.id
   AND t.name = 'Suporte'
   AND rp.name IN ('Suporte', 'Supervisão')
   AND NOT ('internal:gut_manage' = ANY(rp.permissions));
