import { Permission } from './types';

// Novidades do sistema (2026-12-03, pedido do usuário): a tela "Novidades" e o
// aviso no primeiro acesso depois de uma publicação leem SÓ este arquivo.
// Como ele vai junto no build, a tela se atualiza sozinha a cada publicação —
// não há cadastro manual nem tabela de novidades no banco.
//
// COMO ACRESCENTAR (toda mudança que a equipe percebe na tela entra aqui):
//  - `seq` sempre MAIOR que o da última entrada (nunca reaproveite nem
//    renumere): o "já vi" de cada pessoa é o maior seq que ela viu
//    (profiles.release_notes_seen_seq).
//  - Texto para quem USA o sistema, não para quem programa: o que mudou e onde.
//  - `permission`: só quem tem (qualquer uma das) permissão vê a entrada. Sem
//    ela, toda a equipe vê. Cliente/Funcionário nunca veem nenhuma.
//  - Mudança só de código (sem efeito na tela) não entra.

export type ReleaseNoteArea =
  | 'Chamados'
  | 'Tickets Internos'
  | 'Chat com Cliente'
  | 'Chat Interno'
  | 'Integrações'
  | 'Geral';

export type ReleaseNoteKind = 'novidade' | 'melhoria' | 'correcao';

export interface ReleaseNote {
  seq: number;
  /** Data em que a mudança foi feita (AAAA-MM-DD). A tela agrupa por ela. */
  date: string;
  area: ReleaseNoteArea;
  kind: ReleaseNoteKind;
  title: string;
  description: string;
  permission?: Permission | Permission[];
}

export const RELEASE_NOTE_KIND_LABEL: Record<ReleaseNoteKind, string> = {
  novidade: 'Novidade',
  melhoria: 'Melhoria',
  correcao: 'Correção',
};

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    seq: 1,
    date: '2026-11-30',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Histórico do ticket interno em destaque',
    description: 'O painel de notas do ticket interno ganhou fundo âmbar, cartões com o nome e a foto de quem escreveu, e os eventos automáticos ficaram mais discretos, para separar bem o que é conversa da equipe.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 2,
    date: '2026-11-30',
    area: 'Chamados',
    kind: 'melhoria',
    title: 'Mensagens do cliente e do analista com cores diferentes',
    description: 'No histórico do chamado, as mensagens do cliente aparecem em verde-água e as do analista em azul, cada uma com a foto ao lado. As notas internas continuam como antes.',
    permission: Permission.TICKETS_READ,
  },
  {
    seq: 3,
    date: '2026-11-30',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Só quem escreveu a nota pode editá-la',
    description: 'O lápis de editar aparece só nas suas próprias notas do ticket interno. Excluir continua igual.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 4,
    date: '2026-12-03',
    area: 'Chat Interno',
    kind: 'novidade',
    title: 'Fechar conversa e contatos pela busca',
    description: 'Dá para fechar uma conversa pelo X no topo, pelo X na lista ou pelo botão direito. Se alguém escrever nela depois, ela volta para a lista sozinha. A lista de contatos agora aparece quando você digita na busca.',
    permission: Permission.CHAT_INTERNAL_VIEW,
  },
  {
    seq: 5,
    date: '2026-12-03',
    area: 'Chat Interno',
    kind: 'novidade',
    title: 'Ver quem reagiu à mensagem',
    description: 'Passe o mouse sobre uma reação para ver quem reagiu. Vale no chat interno e no chat com o cliente.',
    permission: [Permission.CHAT_INTERNAL_VIEW, Permission.OUTSIDE_QUEUE_VIEW],
  },
  {
    seq: 6,
    date: '2026-12-03',
    area: 'Chat Interno',
    kind: 'novidade',
    title: 'Colar imagem com Ctrl+V',
    description: 'Copie um print ou uma imagem e cole direto no campo de mensagem: ela é enviada na hora, como um anexo.',
    permission: Permission.CHAT_INTERNAL_VIEW,
  },
  {
    seq: 7,
    date: '2026-12-03',
    area: 'Chat Interno',
    kind: 'novidade',
    title: '"Visto por" nos grupos',
    description: 'Na sua última mensagem de um grupo aparece quantas pessoas já a viram. Clique para ver quem viu e quem ainda não viu.',
    permission: Permission.CHAT_INTERNAL_VIEW,
  },
  {
    seq: 8,
    date: '2026-12-03',
    area: 'Chat Interno',
    kind: 'melhoria',
    title: 'Conversa aberta mais fácil de identificar',
    description: 'A conversa que está aberta fica destacada na lista, com cor e uma faixa ao lado, também no modo escuro. O botão de GIF saiu do campo de mensagem; os GIFs já enviados continuam aparecendo.',
    permission: Permission.CHAT_INTERNAL_VIEW,
  },
  {
    seq: 9,
    date: '2026-12-03',
    area: 'Geral',
    kind: 'melhoria',
    title: 'Prioridade com 3 estrelas',
    description: 'A prioridade de chamados e tickets internos agora vai de 0 a 3 estrelas: Baixa = nenhuma, Média = 1, Alta = 2 e Urgente = 3. Os prazos não mudaram. Para voltar para Baixa, clique na última estrela acesa.',
    permission: [Permission.TICKETS_READ, Permission.INTERNAL_TICKETS_VIEW],
  },
  {
    seq: 10,
    date: '2026-12-03',
    area: 'Tickets Internos',
    kind: 'correcao',
    title: 'Ticket Urgente aparecia como Baixa na lista',
    description: 'Na lista de Tickets Internos, a prioridade de tickets Urgentes era mostrada como Baixa. Agora aparece certa.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 11,
    date: '2026-12-03',
    area: 'Integrações',
    kind: 'melhoria',
    title: 'Telefone do contato na API de clientes em treinamento',
    description: 'A API de conversas de clientes em treinamento passou a enviar também o telefone do contato (campo customerPhone).',
    permission: Permission.SETTINGS_INTEGRATIONS,
  },
  {
    seq: 12,
    date: '2026-12-04',
    area: 'Chat Interno',
    kind: 'correcao',
    title: 'Horário das mensagens no horário de Brasília',
    description: 'O horário das mensagens e da lista de conversas do chat interno agora segue sempre o horário de Brasília, mesmo que o relógio do computador esteja em outro fuso.',
    permission: Permission.CHAT_INTERNAL_VIEW,
  },
  {
    seq: 13,
    date: '2026-12-04',
    area: 'Geral',
    kind: 'melhoria',
    title: 'Anexos baixam com o nome e o conteúdo originais',
    description: 'Arquivos enviados a partir de agora (por clientes, pelo WhatsApp ou pela equipe) são baixados exatamente como chegaram, com o nome original. Vídeos de DVR e áudios de voz continuam tocando na tela por uma cópia, mas o download é sempre do arquivo original. Anexos antigos também passam a baixar com o nome original.',
  },
  {
    seq: 14,
    date: '2026-12-04',
    area: 'Chat com Cliente',
    kind: 'correcao',
    title: 'Áudios marcados como "não enviada" sem motivo',
    description: 'Ao enviar um áudio pelo WhatsApp, às vezes a mensagem aparecia como não enviada, embora o problema fosse o sistema ficar alguns segundos ocupado transcrevendo esse mesmo áudio. A transcrição agora roda à parte e não atrasa mais o envio nem o resto do sistema.',
    permission: Permission.OUTSIDE_QUEUE_VIEW,
  },
  {
    seq: 15,
    date: '2026-12-04',
    area: 'Chat com Cliente',
    kind: 'melhoria',
    title: 'Áudios gravados mais leves',
    description: 'Os áudios gravados pelo botão de microfone do chat agora ficam cerca de 15 vezes menores, então chegam bem mais rápido ao cliente no WhatsApp.',
    permission: Permission.OUTSIDE_QUEUE_VIEW,
  },
  {
    seq: 16,
    date: '2026-12-04',
    area: 'Geral',
    kind: 'melhoria',
    title: 'Agente de IA (Sasha) removido',
    description: 'O assistente de IA do canto da tela foi retirado do sistema. Continuam funcionando: a transcrição de áudio, a detecção de insatisfação e os resumos de conversa no Histórico de Conversas e no chamado. A configuração que sobrou está em Configurações > Sistema > Inteligência Artificial.',
  },
];

/** Maior seq existente — teto do "já vi" gravado pelo servidor. */
export const LATEST_RELEASE_NOTE_SEQ = RELEASE_NOTES.reduce((max, n) => Math.max(max, n.seq), 0);
