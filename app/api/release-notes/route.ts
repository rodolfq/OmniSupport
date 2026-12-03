import { NextResponse } from 'next/server';
import { query } from '@/lib/db';
import { getCurrentActionUser } from '@/lib/server-auth';
import { LATEST_RELEASE_NOTE_SEQ } from '@/lib/release-notes';

/**
 * "Já vi" da tela Novidades (2026-12-03). As novidades vêm de
 * lib/release-notes.ts (embutido no build); aqui só se lê/grava o maior seq
 * que a PRÓPRIA pessoa da sessão já viu.
 *
 * Só a equipe (Administrador/Equipe/Time Interno), por decisão do usuário: o
 * público da tela é estrutural, não uma ação que se libere por perfil — por
 * isso não há Permission própria. Cliente/Funcionário recebem 403.
 */
export const dynamic = 'force-dynamic';

const TEAM_ROLES = ['Administrador', 'Equipe', 'Time Interno'];

async function teamActor() {
  const actor = await getCurrentActionUser();
  if (!actor) return { error: NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 }) };
  if (!TEAM_ROLES.includes(actor.role)) return { error: NextResponse.json({ error: 'Disponível só para a equipe.' }, { status: 403 }) };
  return { actor };
}

export async function GET() {
  const { actor, error } = await teamActor();
  if (error) return error;
  try {
    const res = await query('SELECT release_notes_seen_seq FROM public.profiles WHERE id = $1', [actor.id]);
    return NextResponse.json({ seenSeq: Number(res.rows[0]?.release_notes_seen_seq ?? 0), available: true });
  } catch (err: any) {
    // Banco sem a migration: não mostra o aviso (senão ele voltaria a cada
    // acesso, já que não há onde gravar o "já vi").
    if (err?.code === '42703') return NextResponse.json({ seenSeq: LATEST_RELEASE_NOTE_SEQ, available: false });
    console.error('[release-notes] GET', err);
    return NextResponse.json({ error: 'Erro ao carregar as novidades.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const { actor, error } = await teamActor();
  if (error) return error;
  let body: any = {};
  try { body = await request.json(); } catch { /* corpo vazio = marcar tudo */ }
  // Nunca acima do que existe no build, e nunca volta atrás (GREATEST): duas
  // abas abertas com versões diferentes não desfazem o "já vi" uma da outra.
  const requested = Number.isInteger(body?.seq) ? body.seq : LATEST_RELEASE_NOTE_SEQ;
  const seq = Math.max(0, Math.min(requested, LATEST_RELEASE_NOTE_SEQ));
  try {
    const res = await query(
      `UPDATE public.profiles
          SET release_notes_seen_seq = GREATEST(release_notes_seen_seq, $2)
        WHERE id = $1
        RETURNING release_notes_seen_seq`,
      [actor.id, seq]
    );
    return NextResponse.json({ seenSeq: Number(res.rows[0]?.release_notes_seen_seq ?? seq) });
  } catch (err: any) {
    if (err?.code === '42703') return NextResponse.json({ seenSeq: seq, available: false });
    console.error('[release-notes] POST', err);
    return NextResponse.json({ error: 'Erro ao gravar.' }, { status: 500 });
  }
}
