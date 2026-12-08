-- "Não é um bug" no ticket interno (2026-12-08, pedido do usuário).
-- Marcação manual, como Reprovação de QA / Ambiente reprovado: não mexe em
-- prioridade, GUT, SLA nem pontuação. Aditiva: o código só envia o campo
-- quando ele muda, então a tela segue funcionando sem esta migration (só não
-- grava a marcação).
ALTER TABLE public.internal_tickets
  ADD COLUMN IF NOT EXISTS not_a_bug BOOLEAN NOT NULL DEFAULT false;
