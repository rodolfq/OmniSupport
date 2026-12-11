import { getCurrentActionUser, getActorEffectivePermissions } from './server-auth';
import { isScheduledInTodayGiro } from './services/giro-service';
import { canUseSuggestions } from './suggestions';

/**
 * Checagens de permissão por domínio, compartilhadas por rotas de API e pelas
 * Server Actions que ainda restam.
 *
 * Vieram de `app/actions.ts` (assertCanManageQueues, assertCanManageHotfixes,
 * assertCanManageWhatsapp, assertCanManageAssistant, assertCanManageTeam) na
 * separação front/back. Mesmo motivo de lib/server-auth.ts: enquanto rota e
 * action coexistem, as duas precisam aplicar a MESMA regra — e um arquivo sem
 * `'use server'` não expõe ajudante de autorização como endpoint público.
 */

export type PermissionCheck = { ok: true; actor: any } | { ok: false; error: string };

/**
 * Administrador do sistema passa sempre; os demais precisam da permissão
 * nomeada no Perfil de Acesso.
 */
async function assertPermission(permission: string, mensagemNegada: string): Promise<PermissionCheck> {
  const actor = await getCurrentActionUser();
  if (!actor) return { ok: false, error: 'Sessão inválida.' };
  if (actor.role === 'Administrador') return { ok: true, actor };

  const permissions = await getActorEffectivePermissions(actor.id);
  if (!permissions.includes(permission)) return { ok: false, error: mensagemNegada };
  return { ok: true, actor };
}

export function assertCanManageQueues(): Promise<PermissionCheck> {
  return assertPermission('queues:manage', 'Você não tem permissão para gerenciar filas.');
}

export function assertCanManageHotfixes(): Promise<PermissionCheck> {
  return assertPermission('hotfixes:manage', 'Você não tem permissão para gerenciar hotfixes.');
}

/** hotfixes:manage também libera a visualização — ver lib/types.ts (HOTFIXES_VIEW). */
export async function assertCanViewHotfixes(): Promise<PermissionCheck> {
  const actor = await getCurrentActionUser();
  if (!actor) return { ok: false, error: 'Sessão inválida.' };
  if (actor.role === 'Administrador') return { ok: true, actor };

  const permissions = await getActorEffectivePermissions(actor.id);
  if (permissions.includes('hotfixes:view') || permissions.includes('hotfixes:manage')) return { ok: true, actor };
  return { ok: false, error: 'Você não tem permissão para ver hotfixes.' };
}

export function assertCanManageWhatsapp(): Promise<PermissionCheck> {
  return assertPermission('whatsapp:manage', 'Você não tem permissão para gerenciar WhatsApp.');
}

/**
 * Giro de Atendimento. `giro:manage` implica `giro:view` — quem gerencia o
 * rodízio obviamente pode olhá-lo, e exigir as duas marcadas juntas no Perfil
 * de Acesso seria uma pegadinha silenciosa (a tela abriria vazia para quem
 * marcou só "Gerenciar").
 *
 * Sem nenhuma das duas, ainda passa quem está ESCALADO no giro de hoje
 * (isScheduledInTodayGiro) — participação no rodízio já pressupõe que a
 * pessoa precisa ver/mexer na própria linha (pop-up de almoço, checklist,
 * concluir atendimento), e cobrar giro:view em cima disso só travaria quem
 * foi incluído no giro sem alguém revisar o Perfil de Acesso.
 */
export async function assertCanViewGiro(): Promise<PermissionCheck> {
  const actor = await getCurrentActionUser();
  if (!actor) return { ok: false, error: 'Sessão inválida.' };
  if (actor.role === 'Administrador') return { ok: true, actor };

  const permissions = await getActorEffectivePermissions(actor.id);
  if (permissions.includes('giro:view') || permissions.includes('giro:manage')) return { ok: true, actor };
  if (await isScheduledInTodayGiro(actor.id)) return { ok: true, actor };

  return { ok: false, error: 'Você não tem permissão para ver o Giro de Atendimento.' };
}

export function assertCanManageGiro(): Promise<PermissionCheck> {
  return assertPermission('giro:manage', 'Você não tem permissão para gerenciar o Giro de Atendimento.');
}

export function assertCanManageInternalQueues(): Promise<PermissionCheck> {
  return assertPermission('internal:queues_manage', 'Você não tem permissão para configurar as filas de ticket interno.');
}

/** Converte a checagem no status HTTP correto: 401 sem sessão, 403 sem direito. */
export function permissionErrorStatus(error: string): number {
  return error === 'Sessão inválida.' ? 401 : 403;
}

/**
 * Sugestões (aba de /novidades, 2026-12-11). Usar (enviar, votar, ver as
 * próprias) vale para quem enxerga a tela Novidades — papel de equipe —, sem
 * permissão própria (decisão do usuário). A regra é UMA só, canUseSuggestions
 * em lib/suggestions.ts, também usada pela tela.
 */
export async function assertCanUseSuggestions(): Promise<PermissionCheck> {
  const actor = await getCurrentActionUser();
  if (!actor) return { ok: false, error: 'Sessão inválida.' };
  if (!canUseSuggestions(actor.role)) return { ok: false, error: 'Sugestões estão disponíveis só para a equipe.' };
  return { ok: true, actor };
}

/** Triagem. Implica o uso comum (quem faz triagem também envia e vota). */
export async function assertCanManageSuggestions(): Promise<PermissionCheck> {
  const base = await assertCanUseSuggestions();
  if (!base.ok) return base;
  if (base.actor.role === 'Administrador') return base;
  const permissions = await getActorEffectivePermissions(base.actor.id);
  if (!permissions.includes('suggestions:manage')) return { ok: false, error: 'Você não tem permissão para fazer a triagem de sugestões.' };
  return base;
}

/** true quando o ator pode fazer triagem — usado para decidir o que mostrar (Erros de todos, nota interna). */
export async function actorCanManageSuggestions(actor: { id: string; role: string }): Promise<boolean> {
  if (actor.role === 'Administrador') return true;
  const permissions = await getActorEffectivePermissions(actor.id);
  return permissions.includes('suggestions:manage');
}

export function assertCanViewSuggestionsReport(): Promise<PermissionCheck> {
  return assertPermission('reports:suggestions', 'Você não tem permissão para ver o relatório de sugestões.');
}
