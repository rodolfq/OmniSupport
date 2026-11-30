// Reconhece a resposta "Prosseguir" do template de atualização de chamado.
//
// Caso real (2026-11-26, chamado #7768, ELITHIUM): empresas que atendem por
// uma ferramenta de WhatsApp compartilhada (vários atendentes no mesmo
// número) mandam o nome de quem está usando antes de toda mensagem:
//   "*Angelica Gomes*:\nProsseguir"
// Antes só valia o texto exato "Prosseguir", então esses cliques não
// entregavam a nota. Em produção (13/10 a 26/11) foram 4 casos, todos nesse
// formato — também aparece "*Nome:*" (dois-pontos dentro do negrito).
//
// De propósito NÃO é "contém prosseguir": cliente escreve "podemos
// prosseguir?" ou "como prosseguir nesse caso?" e isso é pergunta pro
// analista, não confirmação. Só a LINHA de assinatura (negrito + dois-pontos,
// sozinha na 1ª linha) é removida; o resto precisa ser exatamente "Prosseguir".
const SIGNATURE_LINE = /^\s*\*[^*\r\n]{1,80}?(?::\*|\*[ \t]*:)[ \t]*\r?\n/;

export function stripSenderSignature(text: string): string {
  return String(text || '').replace(SIGNATURE_LINE, '');
}

export function isProsseguirReply(text: string): boolean {
  return stripSenderSignature(text).trim().toLowerCase().replace(/[.,!?]+$/, '') === 'prosseguir';
}
