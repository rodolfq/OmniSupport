import { NextRequest, NextResponse } from 'next/server';
import { EmailService } from '@/lib/services/email-service';
import { getCurrentActionUser, getActorEffectivePermissions } from '@/lib/server-auth';

// Envio avulso de e-mail pelo SMTP configurado. Auditoria de permissões
// (2026-12-11): antes bastava estar logado — qualquer sessão, inclusive de
// Cliente/Funcionário, mandava HTML livre a qualquer destinatário pelo SMTP
// da empresa (vetor de phishing). Nenhuma tela chama esta rota hoje (os
// e-mails do sistema saem por EmailService direto no servidor); ela fica
// restrita a quem administra o e-mail: Administrador ou `settings:email`.
export async function POST(request: NextRequest) {
  const actor = await getCurrentActionUser();
  if (!actor) return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  if (actor.role !== 'Administrador') {
    const permissions = await getActorEffectivePermissions(actor.id);
    if (!permissions.includes('settings:email')) {
      return NextResponse.json({ error: 'Você não tem permissão para enviar e-mail por aqui.' }, { status: 403 });
    }
  }
  const { to, subject, html } = await request.json();

  try {
    await EmailService.send(to, subject, html);
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('[api/email/send] Failed:', { to, subject, message: error?.message });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
