-- Remoção do Agente de IA (Sasha) e da busca semântica (2026-12-04, pedido do
-- usuário). O código que lia/escrevia estas tabelas saiu (widget, rotas
-- /api/ai-assistant, embedding-service, embedding-scheduler).
--
-- Os GATILHOS precisam sair: eles enfileiravam toda mensagem nova (chamado,
-- ticket interno, chat, chat interno) em ai_embedding_queue, e sem o
-- agendador que drenava a fila ela cresceria para sempre.
--
-- As TABELAS só guardam dado DERIVADO (vetores calculados a partir das
-- mensagens, que continuam intactas nas tabelas de origem) — apagar não perde
-- nada original e libera o espaço (~140 MB em produção em 2026-11).
--
-- ai_assistant_settings NÃO é removida: guarda a chave do Groq e a
-- configuração do Detector de Insatisfação, que continuam em uso.
-- Idempotente.

DROP TRIGGER IF EXISTS trg_ai_embed_ticket_messages ON public.ticket_messages;
DROP TRIGGER IF EXISTS trg_ai_embed_internal_ticket_messages ON public.internal_ticket_messages;
DROP TRIGGER IF EXISTS trg_ai_embed_chat_messages ON public.chat_messages;
DROP TRIGGER IF EXISTS trg_ai_embed_internal_chat_messages ON public.internal_chat_messages;
DROP FUNCTION IF EXISTS public.ai_enqueue_embedding();

DROP TABLE IF EXISTS public.ai_embedding_queue;
DROP TABLE IF EXISTS public.ai_embeddings;
