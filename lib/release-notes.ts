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
  | 'Relatórios'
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
  {
    seq: 17,
    date: '2026-12-04',
    area: 'Tickets Internos',
    kind: 'novidade',
    title: 'Matriz GUT na fila do desenvolvimento',
    description: 'O ticket interno ganhou a classificação GUT (Gravidade, Urgência e Tendência, notas de 1 a 5). As estrelas continuam mandando: dentro de cada nível de estrela, a fila do desenvolvimento passa a seguir a prioridade = GUT + um bônus pelo tempo de espera. O ticket mostra a posição na fila (ex.: "2º de 10 em 2 estrelas") e explica a conta. Só o suporte define o GUT; tickets sem GUT usam uma nota provisória e aparecem no filtro "Só sem GUT". A marcação "Prioridade máxima na fila" foi substituída pelo GUT.',
  },
  {
    seq: 18,
    date: '2026-12-07',
    area: 'Geral',
    kind: 'correcao',
    title: 'Listas não recarregam mais sozinhas sem motivo',
    description: 'Em computadores com o relógio um pouco diferente do servidor, as listas de chamados e tickets internos recarregavam a cada poucos segundos depois que um chamado era encerrado ou atribuído. Agora recarregam uma vez só, quando algo muda de verdade.',
  },
  {
    seq: 19,
    date: '2026-12-07',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'GUT e posição na fila visíveis nas listas',
    description: 'Em Todos os Chamados (tabela, cards e Kanban), no Dashboard e em Meus Chamados, cada ticket interno mostra a posição na fila do desenvolvimento entre os de mesma estrela (ex.: "2º") e a nota GUT com o bônus de espera (ex.: "GUT 45 +12"). Passe o mouse para ver a conta completa. Na tabela, o GUT ganhou coluna própria. Tickets com GUT fora da fila do desenvolvimento também mostram a nota.',
  },
  {
    seq: 20,
    date: '2026-12-07',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Tickets internos ordenados por estrelas e GUT, com estrelas nos cards',
    description: 'Em todas as listas de tickets internos (tabela, cards e Kanban, no Todos os Chamados, Dashboard e Meus Chamados), a ordem agora é: primeiro as estrelas (mais estrelas no topo) e, entre os de mesma estrela, o GUT com o bônus de espera. A prioridade nos cards passou a aparecer como estrelas, igual aos chamados, no lugar das barrinhas.',
  },
  {
    seq: 21,
    date: '2026-12-07',
    area: 'Geral',
    kind: 'melhoria',
    title: 'Avisos e e-mails mostram o nome do ticket',
    description: 'Os e-mails de ticket interno e de chamado atribuído, e os avisos do sino e da tela, passam a trazer o nome do ticket logo no título, com o número no fim — por exemplo, "Nova nota: Consumo excessivo no chip ST8310 (int-11227)". Antes aparecia só o número.',
  },
  {
    seq: 22,
    date: '2026-12-07',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Coluna "Criador" na lista de tickets internos',
    description: 'Na visualização em lista (tabela) de Todos os Chamados > Tickets Internos, uma nova coluna mostra quem abriu cada ticket, ao lado do responsável. A exportação em PDF/XLS também passou a trazer o criador.',
  },
  {
    seq: 23,
    date: '2026-12-08',
    area: 'Tickets Internos',
    kind: 'novidade',
    title: 'Marcação "Não é um bug"',
    description: 'O ticket interno ganhou a caixa "Não é um bug", logo abaixo de Desfecho. Ela fica registrada no histórico do ticket e não muda prioridade, GUT nem prazo.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 24,
    date: '2026-12-08',
    area: 'Chamados',
    kind: 'correcao',
    title: 'Lista de Todos os Chamados ajustada a telas menores',
    description: 'Na visualização em lista de Todos os Chamados (chamados e tickets internos), as colunas não se espremem nem quebram mais em telas menores. Títulos, nomes de cliente e de fila longos aparecem cortados com reticências (passe o mouse para ver o texto inteiro), e quando não cabe tudo a lista rola para o lado.',
    permission: [Permission.TICKETS_READ, Permission.INTERNAL_TICKETS_VIEW],
  },
  {
    seq: 25,
    date: '2026-12-08',
    area: 'Geral',
    kind: 'correcao',
    title: 'Sistema mais rápido',
    description: 'Meus Chamados e a lista de conversas do chat passaram a carregar só o que cada pessoa precisa, em vez de baixar tudo e filtrar no navegador. Isso deixava o sistema lento para todos em horário de pico.',
  },
  {
    seq: 26,
    date: '2026-12-08',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'GUT conta dias úteis pela virada do dia e vale em mais filas',
    description: 'A espera do GUT passou a contar um dia útil a cada virada de dia (meia-noite) de segunda a sexta: um ticket que chegou na segunda à tarde já tem 1 dia útil na terça de manhã. O GUT também passou a valer em todas as filas de ticket interno, inclusive Hardware e Infra, menos as de Suporte. Em Configurações > Filas de Ticket Interno, a opção agora se chama "Participa do GUT". A aba Tempo por status do ticket ganhou a coluna Dias úteis, com a mesma conta.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 27,
    date: '2026-12-08',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Editar os anexos de uma nota já enviada',
    description: 'Ao editar uma nota sua no histórico do ticket interno, agora dá para remover anexos (no X ao lado de cada um) e anexar arquivos novos pelo botão "Anexar arquivo". Imagem colada ou arrastada durante a edição também vira anexo.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 28,
    date: '2026-12-11',
    area: 'Geral',
    kind: 'novidade',
    title: 'Sugestões: envie ideias e relate erros aqui mesmo',
    description: 'Nesta tela, na aba "Sugestões", você envia uma ideia de melhoria ou relata um erro, com prints (cole com Ctrl+V), arquivos e links, e vota nas ideias dos colegas. Em "Minhas" ficam tudo o que você enviou e a resposta da equipe; você é avisado no sininho quando o status muda ou chega resposta. Relatos de erro só você e quem faz a triagem veem, e a ideia pode ser enviada sem mostrar seu nome.',
  },
  {
    seq: 29,
    date: '2026-12-11',
    area: 'Geral',
    kind: 'novidade',
    title: 'Triagem de sugestões',
    description: 'Quem faz a triagem tem a aba "Triagem" em Novidades: muda status e prioridade, responde publicamente (o autor é avisado), escreve nota interna, marca favorita, oculta da lista e indica duplicada de outra sugestão.',
    permission: Permission.SUGGESTIONS_MANAGE,
  },
  {
    seq: 30,
    date: '2026-12-11',
    area: 'Relatórios',
    kind: 'novidade',
    title: 'Relatório de Sugestões e Melhorias',
    description: 'Em Relatórios, o card "Sugestões e Melhorias" mostra o que chegou, as decisões, o que foi entregue, os módulos com mais demanda e os erros em aberto, com atalhos de período. Dá para baixar o relatório em PDF e montar o PDF "Novidades para divulgar", escolhendo as melhorias que entram.',
    permission: Permission.REPORTS_SUGGESTIONS,
  },
  {
    seq: 31,
    date: '2026-12-11',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Link do ticket interno mais curto e colar arquivos na nota',
    description: 'O endereço do ticket interno aberto passou a mostrar o número do ticket, igual ao link do botão "Copiar link". No campo de nota, além de imagens, agora dá para colar (Ctrl+V) ou arrastar qualquer arquivo — ele entra como anexo da nota.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 32,
    date: '2026-12-11',
    area: 'Chamados',
    kind: 'melhoria',
    title: 'Filtro "Em aberto" em Meus Chamados',
    description: 'Em Meus Chamados, o filtro que se chamava "Todos" passou a se chamar "Em aberto", que é o que ele mostra: todos os chamados, menos os finalizados. Para ver os finalizados, use o filtro "Finalizado".',
  },
  {
    seq: 33,
    date: '2026-12-11',
    area: 'Geral',
    kind: 'novidade',
    title: 'Exportar a Triagem em Excel ou PDF',
    description: 'Na aba Triagem de Novidades, o botão "Exportar" gera a lista filtrada em planilha Excel (todas as colunas, com filtro, cabeçalho fixo e uma aba de resumo) ou em PDF (capa com indicadores, distribuições e uma ficha por item). O arquivo respeita os filtros e a ordem que estão na tela.',
    permission: Permission.SUGGESTIONS_MANAGE,
  },
  {
    seq: 34,
    date: '2026-12-09',
    area: 'Tickets Internos',
    kind: 'correcao',
    title: 'Campo GUT aparece quando é obrigatório',
    description: 'Ao criar um ticket interno (direto ou a partir de um chamado), o sistema podia recusar por falta de GUT sem mostrar o campo para preenchê-lo. Agora, se o GUT for exigido, o campo aparece na hora para você preencher e criar o ticket.',
    permission: Permission.INTERNAL_GUT_MANAGE,
  },
  {
    seq: 35,
    date: '2026-12-09',
    area: 'Chamados',
    kind: 'correcao',
    title: 'Chamado gerado pelo chat aparece na hora',
    description: 'Ao gerar um chamado pelo chat (ou ao finalizar atendimentos em lote na Central de Atendimento), Meus Chamados, Todos os Chamados e o Dashboard se atualizam sozinhos, inclusive em outras abas abertas. Não é mais preciso recarregar a página para ver o chamado novo.',
    permission: Permission.OUTSIDE_QUEUE_VIEW,
  },
  {
    seq: 36,
    date: '2026-12-09',
    area: 'Tickets Internos',
    kind: 'melhoria',
    title: 'Passar pelas fotos do ticket interno',
    description: 'Ao clicar numa foto do ticket interno (anexo de nota, imagem colada numa nota ou na aba Anexos), o visualizador mostra todas as fotos e vídeos do ticket, inclusive os da descrição: dá para passar com as setas da tela ou do teclado, deslizando no celular ou pelas miniaturas, como no chat.',
    permission: Permission.INTERNAL_TICKETS_VIEW,
  },
  {
    seq: 37,
    date: '2026-12-11',
    area: 'Chamados',
    kind: 'melhoria',
    title: 'Colunas do Kanban mais altas',
    description: 'As colunas dos quadros Kanban (Dashboard, Meus Chamados e Tickets Internos) ficaram bem mais altas, ocupando quase a altura da tela: cabem muito mais cards de uma vez, sem precisar rolar dentro da coluna.',
  },
  {
    seq: 38,
    date: '2026-12-11',
    area: 'Chat com Cliente',
    kind: 'correcao',
    title: 'Tela não trava mais depois de usar o chat em modo foco',
    description: 'Ao fechar o chat com Esc enquanto ele estava maximizado (modo foco), os botões da página (menu, Giro e outros) paravam de responder até o chat ser aberto de novo. Agora o Esc primeiro sai do modo foco, mantendo a conversa aberta, e fechar o chat sempre deixa a página funcionando.',
    permission: Permission.OUTSIDE_QUEUE_VIEW,
  },
];

/** Maior seq existente — teto do "já vi" gravado pelo servidor. */
export const LATEST_RELEASE_NOTE_SEQ = RELEASE_NOTES.reduce((max, n) => Math.max(max, n.seq), 0);
