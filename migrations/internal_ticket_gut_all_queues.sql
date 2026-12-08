-- GUT em todas as filas de ticket interno, menos as de suporte (2026-12-08,
-- pedido do usuário: "pode colocar pra funcionar em todas as filas, menos na
-- de suporte"). Antes eram só as "Desenvolvimento - …" (Hardware e Infra
-- fora). Só dado: a regra já lê internal_ticket_queues.is_development, que na
-- tela passou a se chamar "Participa do GUT". "Suporte - MOVA" também fica
-- fora (fila de suporte); dá para marcar na tela de Filas de Ticket Interno.
UPDATE public.internal_ticket_queues
   SET is_development = true, updated_at = now()
 WHERE is_development = false
   AND name NOT ILIKE 'Suporte%';
