import { query } from '@/lib/db';
import { logAudit } from '@/lib/audit-log';

// Configuração de IA em Configurações > Inteligência Artificial, guardada na
// linha singleton ai_assistant_settings (id=1).
//
// 2026-12-04: o Agente de IA (Sasha — widget, busca semântica, prompt, modelo,
// avatar) foi REMOVIDO a pedido do usuário. As colunas dele na tabela
// (system_prompt, model, semantic_search_enabled, avatar_*) ficaram no banco,
// sem uso. O nome do arquivo e da tabela ficaram por compatibilidade; o que
// resta aqui serve só às funções de IA que continuam:
//  - chave do Groq trocável sem deploy (resumo de chat no histórico e no
//    chamado, detecção de insatisfação — ver lib/groq-client.ts);
//  - liga/desliga e critério extra do detector de insatisfação.

export interface EffectiveAssistantConfig {
  // Já resolve o fallback para ENABLE_DISSATISFACTION_DETECTOR quando ninguém
  // decidiu nada na tela.
  dissatisfactionDetectorEnabled: boolean;
  // '' quando não customizado (concatenado direto no prompt).
  dissatisfactionExtraInstructions: string;
  // NULL = usa GROQ_API_KEY do ambiente. Só para uso interno do servidor —
  // NUNCA repassar ao navegador (getRawAssistantSettings devolve só booleano).
  groqApiKey: string | null;
}

interface SettingsRow {
  dissatisfaction_detector_enabled: boolean | null;
  dissatisfaction_extra_instructions: string | null;
  groq_api_key: string | null;
}

async function fetchSettingsRow(): Promise<SettingsRow> {
  const res = await query(
    `SELECT dissatisfaction_detector_enabled, dissatisfaction_extra_instructions, groq_api_key
       FROM public.ai_assistant_settings WHERE id = 1`
  );
  return res.rows[0] || { dissatisfaction_detector_enabled: null, dissatisfaction_extra_instructions: null, groq_api_key: null };
}

export async function getEffectiveAssistantConfig(): Promise<EffectiveAssistantConfig> {
  const row = await fetchSettingsRow();
  return {
    dissatisfactionDetectorEnabled: row.dissatisfaction_detector_enabled ?? (process.env.ENABLE_DISSATISFACTION_DETECTOR === 'true'),
    dissatisfactionExtraInstructions: row.dissatisfaction_extra_instructions?.trim() || '',
    groqApiKey: row.groq_api_key?.trim() || null,
  };
}

// O que está de fato salvo (sem fallback), para a tela.
export async function getRawAssistantSettings(): Promise<{
  dissatisfactionDetectorEnabled: boolean | null;
  dissatisfactionExtraInstructions: string | null;
  // Booleano só — NUNCA o valor da chave.
  groqApiKeyOverrideConfigured: boolean;
}> {
  const row = await fetchSettingsRow();
  return {
    dissatisfactionDetectorEnabled: row.dissatisfaction_detector_enabled ?? null,
    dissatisfactionExtraInstructions: row.dissatisfaction_extra_instructions || null,
    groqApiKeyOverrideConfigured: !!row.groq_api_key?.trim(),
  };
}

export async function saveAssistantConfig(
  actorId: string,
  actorName: string,
  updates: {
    dissatisfactionDetectorEnabled: boolean | null;
    dissatisfactionExtraInstructions: string | null;
    // Tri-state: o form nunca pré-preenche a chave (é segredo), então "campo
    // em branco" não pode significar "apagar" — undefined = não mexe, null =
    // remove o override (volta ao .env), string = nova chave.
    groqApiKey?: string | null;
  }
): Promise<void> {
  const setClauses = ['dissatisfaction_detector_enabled = $1', 'dissatisfaction_extra_instructions = $2', 'updated_at = now()', 'updated_by = $3'];
  const params: any[] = [updates.dissatisfactionDetectorEnabled, updates.dissatisfactionExtraInstructions?.trim() || null, actorId];
  if (updates.groqApiKey !== undefined) {
    params.push(updates.groqApiKey?.trim() || null);
    setClauses.push(`groq_api_key = $${params.length}`);
  }

  await query(`UPDATE public.ai_assistant_settings SET ${setClauses.join(', ')} WHERE id = 1`, params);
  logAudit({
    actorId,
    actorName,
    action: 'update',
    entityType: 'ai_assistant_settings',
    entityId: '1',
    entityLabel: 'Inteligência Artificial',
    changes: {
      dissatisfactionDetectorEnabled: updates.dissatisfactionDetectorEnabled,
      dissatisfactionExtraInstructionsLength: updates.dissatisfactionExtraInstructions?.trim()?.length || 0,
      // Nunca logar a chave em si — só a ação.
      groqApiKeyAction: updates.groqApiKey === undefined ? 'unchanged' : updates.groqApiKey ? 'set' : 'cleared',
    },
  });
}
