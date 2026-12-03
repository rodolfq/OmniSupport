-- Tela "Novidades" (2026-12-03, pedido do usuário): maior "seq" de
-- lib/release-notes.ts que cada pessoa já viu. As novidades em si moram no
-- código (vão junto na publicação); o banco guarda só o "já vi", para o aviso
-- do primeiro acesso valer em qualquer computador. 0 = nunca viu nada, então
-- toda a equipe recebe o aviso na primeira publicação. Idempotente.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS release_notes_seen_seq INTEGER NOT NULL DEFAULT 0;
