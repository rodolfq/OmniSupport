'use client';

import React, { useState, useEffect, useRef } from 'react';
import { StyledSelect } from '@/components/styled-select';
import { UserAvatar } from '@/components/user-avatar';
import { X, User, MessageCircle, Clock, Link2, Paperclip, Save, Maximize2, Minimize2, Send, Lock, History, Download, File, Film, Loader2, Check, CheckCheck, Copy, GitMerge } from 'lucide-react';
import { motion } from 'motion/react';
import { createPortal } from 'react-dom';
import { Ticket, TicketStatus, User as UserType, Message, UserRole, StatusConfig, Company, Attachment, PriorityConfig, CategoryConfig, RequestTypeConfig, ProductConfig, InternalTicket, Permission, TicketEvaluation, InternalTicketQueue } from '@/lib/types';
import { statusesForQueue } from '@/lib/internal-queue-statuses';
import { cn, selectableOptions, linkifyPlainUrls, htmlHasContent, preserveBlankLines } from '@/lib/utils';
import { PRIORITY_LEVEL_LABELS, PRIORITY_STAR_SLOTS, starsForPriorityLevel, priorityLevelAfterStarClick, priorityStarsTitle } from '@/lib/priority-stars';
import { useApp } from '@/app/app-context';
import { Star, MoreHorizontal, ThumbsUp, ThumbsDown } from 'lucide-react';
import { TicketMergeModal } from './ticket-merge-modal';
import { toast } from 'sonner';
import { RichEditor } from './rich-editor';
import { AttachmentGallery, AttachmentPreviewModal, AttachmentChipThumb } from './attachment-gallery';
import { LinkInternalTicketModal } from './link-internal-ticket-modal';
import { LinkSessionToTicketModal } from './link-session-to-ticket-modal';
import { StartWhatsAppConversationModal } from './start-whatsapp-conversation-modal';
import { ChatAttachmentList } from './chat-attachment-list';
import { ConfirmDialog } from './confirm-dialog';
import { ClientTime } from './client-time';
import { TicketService, MessageService, InternalTicketService } from '@/lib/services/ticket-service';
import { claimGiroTurnForTicket } from '@/lib/services/giro-client';
import { duplicateTicket } from '@/lib/services/chat-session-actions';
import { fetchSessionMessages, fetchTicketSessions, SessionMessagesResult, LinkedChatSession } from '@/lib/services/chat-service';
import { useAutoTranscribeMissingAudio } from '@/hooks/use-auto-transcribe-missing-audio';
import { UserService } from '@/lib/services/user-service';
import { CompanyService } from '@/lib/services/company-service';
import { ConfigService } from '@/lib/services/config-service';
import {
  useCompaniesQuery, useProfilesWithAvatarQuery, useConfigStatusesQuery, useConfigCategoriesQuery,
  useConfigRequestTypesQuery, useConfigProductsQuery, useConfigPrioritiesQuery, useInternalTeamsQuery, useQueuesQuery, useInternalTicketQueuesQuery
} from '@/lib/query-hooks';
import { isClosedTicketStatus, registerClosedStatusLabels, getCustomerStatusLabel } from '@/lib/ticket-status';
import { getTicketSlaStatus, isTicketSlaExempt } from '@/lib/sla';
import { FieldChange, formatChangeMessage } from '@/lib/ticket-diff';
import { uploadAttachment } from '@/lib/attachment-upload';
import { splitAttachmentsByBudget, MAX_ATTACHMENT_TOTAL_LABEL } from '@/lib/attachment-limits';
import { createTicket } from '@/lib/tickets';
import { NewEmployeeModal } from './new-employee-modal';
import { GutPicker, GutDraft, gutDraftComplete } from './gut-panel';
import { useQueryClient } from '@tanstack/react-query';

// Valor-sentinela da opção "+ Criar novo funcionário" no Contato (modo criação).
const NEW_EMPLOYEE_OPTION = '__new_employee__';

interface TicketDetailModalProps {
  ticket: Ticket | null;
  onClose: () => void;
  // Pré-preenche o composer de resposta ao abrir — usado pelo fluxo de
  // "Copiar para Chamado" a partir de um Ticket Interno (app/(portal)/tickets/tickets-view.tsx).
  initialDraft?: { text: string; attachments: Attachment[]; visibleToCustomer: boolean } | null;
  // MODO CRIAÇÃO (2026-11-12, pedido do usuário): a abertura de chamado pela
  // equipe usa ESTA tela, já com a cara de chamado aberto, em vez do
  // formulário em modal. `ticket` chega como um rascunho (sem id) montado por
  // NewTicketModal; nada é gravado ao mexer nos campos — o botão "Criar
  // chamado" junta tudo e cria. Abas e painel que só existem para um chamado
  // de verdade (notas, histórico, ticket interno, conversa) ficam ocultos.
  creating?: boolean;
  // Chamado criado: quem abriu troca o rascunho pelo chamado de verdade.
  onCreated?: (ticketId: string) => void;
}

// Mesmo vocabulário de cor do Kanban em /internal-tickets — não inventa
// paleta nova pro mesmo conceito de status.
function internalStatusMeta(status?: string | null) {
  switch (status) {
    case 'Em Andamento':
    case 'Em Atendimento':
      return { label: 'Andamento', color: 'bg-[var(--surface-warning)] text-[var(--text-warning)]' };
    case 'Em Espera':
    case 'Pendente':
      return { label: status, color: 'bg-[var(--surface-pill)] text-[var(--text-secondary)]' };
    case 'Concluído':
    case 'Resolvido':
    case 'Encerrado':
      return { label: status, color: 'bg-[var(--surface-success)] text-[var(--text-success)]' };
    case 'Cancelado':
      return { label: status, color: 'bg-[var(--surface-danger)] text-[var(--text-danger)]' };
    default:
      return { label: status || 'Novo', color: 'bg-[var(--surface-info)] text-[var(--text-info)]' };
  }
}

export function TicketDetailModal({ ticket, onClose, initialDraft, creating = false, onCreated }: TicketDetailModalProps) {
  const isCreating = creating;
  const scrollRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const { currentUser, hasPermission, triggerRefresh, suppressTicketAssignedNotification, notifications, markTicketNotificationsRead, userStatus, setActiveOmniChatId, setIsOmniChatOpen } = useApp();
  const isCustomer = currentUser?.role === UserRole.CUSTOMER;
  // Funcionário também não deve ver o detalhe interno do chamado — antes só
  // Cliente caía neste resumo simplificado, e Funcionário (sem tickets:read)
  // não batia em nenhum dos dois blocos (nem o interno, nem este), ficando
  // sem resumo nenhum. Só usada aqui: os outros `isCustomer`/`!isCustomer`
  // deste arquivo já dependem de hasPermission(TICKETS_READ) em paralelo, que
  // Funcionário nunca tem — então já ficam ocultos pra ele por esse caminho.
  const isCompanyUser = isCustomer || currentUser?.role === UserRole.EMPLOYEE;
  // tickets:write já cobre isso (não muda) — tickets:status_change dá SÓ a
  // troca de status, sem liberar os demais campos do chamado (ver gating
  // espelhado no servidor, app/api/tickets/route.ts).
  const canChangeStatus = hasPermission(Permission.TICKETS_WRITE) || hasPermission(Permission.TICKETS_STATUS_CHANGE);
  const canDuplicateTicket = hasPermission(Permission.TICKETS_DUPLICATE);
  const canMergeTicket = hasPermission(Permission.TICKETS_MERGE);
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState(false);
  const [isMergeOpen, setIsMergeOpen] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement>(null);

  // Menu '...': fecha ao clicar fora e com Esc.
  useEffect(() => {
    if (!isActionsMenuOpen) return;
    const onDown = (e: MouseEvent) => { if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) setIsActionsMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsActionsMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [isActionsMenuOpen]);
  // "Vincular conversa" (aba Conversa): a checagem de verdade é no servidor
  // ('link-ticket'); aqui só esconde o botão de quem não pode.
  const canLinkChat = !isCompanyUser && hasPermission(Permission.TICKETS_LINK_CHAT);

  // As 9 buscas de config/referência abaixo eram feitas do zero (Promise.all)
  // toda vez que este modal abria — hoje vêm de queries com cache
  // compartilhado (lib/query-hooks.ts), reaproveitando o que outra tela ou
  // outro chamado já aberto na mesma sessão já buscou. useProfilesWithAvatarQuery
  // (não a "lite") porque este modal mostra avatar de analista.
  const companiesQuery = useCompaniesQuery();
  const profilesQuery = useProfilesWithAvatarQuery();
  const statusesQuery = useConfigStatusesQuery('ticket');
  const categoriesQuery = useConfigCategoriesQuery();
  const requestTypesQuery = useConfigRequestTypesQuery();
  const productsQuery = useConfigProductsQuery();
  const prioritiesQuery = useConfigPrioritiesQuery();
  const internalTeamsQuery = useInternalTeamsQuery();
  const queuesQuery = useQueuesQuery();

  // States
  const [isFocused, setIsFocused] = useState(false);
  const [activeTab, setActiveTab] = useState<'description' | 'internal' | 'history' | 'attachments' | 'chat'>('description');
  // Aba "Conversa": a LISTA das conversas vinculadas ao chamado; o histórico
  // completo (chatSessionData) só é buscado ao clicar em uma delas e aparece
  // num modal por cima do chamado.
  const [linkedSessions, setLinkedSessions] = useState<LinkedChatSession[] | null>(null);
  const [isLoadingLinkedSessions, setIsLoadingLinkedSessions] = useState(false);
  const [openedSessionId, setOpenedSessionId] = useState<string | null>(null);
  // Vincular conversa a partir do chamado: o `ticket` que chega por prop só
  // ganha chatSessionId quando a lista recarrega, então a aba Conversa precisa
  // aparecer já no momento em que a primeira conversa é vinculada.
  const [isLinkSessionOpen, setIsLinkSessionOpen] = useState(false);
  const [justLinkedSession, setJustLinkedSession] = useState(false);
  // "Iniciar conversa" com o contato de UMA conversa vinculada específica —
  // guarda nome/telefone (não é por sessão aberta: dá pra disparar tanto da
  // linha da lista quanto de dentro do histórico aberto de uma delas) e abre
  // StartWhatsAppConversationModal igual ao mesmo botão em chat-history/page.tsx.
  const [startConversationTarget, setStartConversationTarget] = useState<{ phone: string; name: string } | null>(null);
  const [chatSessionData, setChatSessionData] = useState<SessionMessagesResult | null>(null);
  const [isLoadingChatSession, setIsLoadingChatSession] = useState(false);
  // Corte de "não lido" pra este chamado (ver efeito de markTicketNotificationsRead
  // mais abaixo) — null enquanto não é o responsável, ou antes da resposta
  // chegar. Usado só pra destacar visualmente notas/logs criados depois dele.
  const [unreadSince, setUnreadSince] = useState<string | null>(null);
  // Precisa ficar ANTES do `if (!ticket) return null;` mais abaixo: um Hook
  // chamado depois de um retorno condicional muda de quantidade entre
  // renders (chamado quando `ticket` existe, pulado quando não) — violação
  // de rules-of-hooks que corrompe o estado interno do React entre um render
  // e outro do mesmo modal. `ticket?.chatSessionId` já é opcional, então mover
  // pra cá não muda o comportamento, só a ordem.
  useAutoTranscribeMissingAudio(
    openedSessionId || undefined,
    chatSessionData?.messages,
    (updater) => setChatSessionData(prev => prev ? { ...prev, messages: updater(prev.messages) } : prev)
  );
  // Esc com uma conversa aberta por cima fecha só ela, não o chamado inteiro.
  useEffect(() => {
    if (!openedSessionId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      setOpenedSessionId(null);
      setChatSessionData(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [openedSessionId]);
  const [historyTab, setHistoryTab] = useState<'customer' | 'internal' | 'recent-tickets'>('customer');
  const [recentCompanyTickets, setRecentCompanyTickets] = useState<Ticket[]>([]);
  const [loadingRecentCompanyTickets, setLoadingRecentCompanyTickets] = useState(false);
  // Painel de anotações do Ticket Interno vinculado, exibido no lado direito
  // quando a aba do cadeado (activeTab === 'internal') está ativa — lê/escreve
  // direto em internal_ticket_messages do ticket interno selecionado, não nas
  // mensagens do chamado pai.
  const [selectedInternalTicketId, setSelectedInternalTicketId] = useState<string | null>(null);
  const [internalTicketMessages, setInternalTicketMessages] = useState<Message[]>([]);
  const [isLoadingInternalTicketMessages, setIsLoadingInternalTicketMessages] = useState(false);
  // Só usado <md: os dois painéis (dados/conversa) não cabem lado a lado numa
  // tela de celular — alterna entre eles em vez de espremer os dois.
  const [mobilePanel, setMobilePanel] = useState<'details' | 'chat'>('details');
  // Semeado direto do initialDraft (em vez de só via useEffect abaixo) —
  // o RichEditor lê `content` só na criação do editor Tiptap
  // (immediatelyRender: false atrasa isso pro primeiro efeito dele), então
  // se `message` ainda estivesse vazio nesse primeiro render, dependíamos
  // do efeito de sync do RichEditor rodar depois pra puxar o texto; aqui já
  // nasce certo.
  const [message, setMessage] = useState(() => initialDraft?.text || '');
   const [messageAttachments, setMessageAttachments] = useState<Attachment[]>(() => initialDraft?.attachments || []);
   // Upload de anexo agora é de verdade (multipart, ver lib/attachment-upload.ts),
   // então pode demorar num arquivo grande — trava o "Enviar Nota" até terminar.
   const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
   const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);
   const messageFileInputRef = useRef<HTMLInputElement>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [analysts, setAnalysts] = useState<UserType[]>([]);
  const [allUsers, setAllUsers] = useState<UserType[]>([]);
  const [statuses, setStatuses] = useState<StatusConfig[]>([]);
  const [categories, setCategories] = useState<CategoryConfig[]>([]);
  const [requestTypes, setRequestTypes] = useState<RequestTypeConfig[]>([]);
  const [products, setProducts] = useState<ProductConfig[]>([]);
  const [priorities, setPriorities] = useState<PriorityConfig[]>([]);
  const [employeeIds, setEmployeeIds] = useState<string[]>(ticket?.employeeIds || []);
  const [isDuplicatingTicket, setIsDuplicatingTicket] = useState(false);
  const [isDuplicateConfirmOpen, setIsDuplicateConfirmOpen] = useState(false);

  // ... (rest of memos)
  const allAttachments = React.useMemo(() => {
    if (!ticket) return [];
    const fromTicket = Array.isArray(ticket.attachments) ? ticket.attachments : [];
    const fromMessages = messages.flatMap(m => Array.isArray(m.attachments) ? m.attachments : []);
    
    // De-duplicate by ID or URL and skip empty objects
    const seen = new Set();
    return [...fromTicket, ...fromMessages].filter(att => {
      if (!att || typeof att !== 'object' || (!att.id && !att.url)) return false;
      const key = att.id || att.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [ticket, messages]);

  const [assigneeId, setAssigneeId] = useState(ticket?.assigneeId || '');
  const [ticketStatus, setTicketStatus] = useState(ticket?.status || TicketStatus.NEW);
  const [ticketSubStatus, setTicketSubStatus] = useState<string | null>(ticket?.subStatus || null);
  const [openSubStatusMenuFor, setOpenSubStatusMenuFor] = useState<string | null>(null);
  const [ticketDescription, setTicketDescription] = useState(ticket?.description || '');
  const [ticketTitle, setTicketTitle] = useState(ticket?.title || '');
  // Avaliação do chamado pelo cliente (Bom/Ruim + comentário) — só leitura
  // aqui; quem avalia é o Cliente/Funcionário, pelo aviso em "Meus Chamados"
  // (components/ticket-evaluation-modal.tsx). Busca à parte (não vem junto do
  // ticket da listagem) pra não pesar a consulta principal de chamados.
  const [ticketEvaluation, setTicketEvaluation] = useState<TicketEvaluation | null>(null);
  useEffect(() => {
    if (!ticket?.id) { setTicketEvaluation(null); return; }
    let cancelled = false;
    fetch(`/api/tickets?action=evaluation&ticketId=${encodeURIComponent(ticket.id)}`)
      .then(res => res.ok ? res.json() : { evaluation: null })
      .then(data => { if (!cancelled) setTicketEvaluation(data?.evaluation ?? null); })
      .catch(() => { if (!cancelled) setTicketEvaluation(null); });
    return () => { cancelled = true; };
  }, [ticket?.id]);
  const [mainQueue, setMainQueue] = useState(ticket?.queueId || '');
  const [mainCategory, setMainCategory] = useState(ticket?.categoryId || '');
  const [mainRequestType, setMainRequestType] = useState(ticket?.requestTypeId || '');
  const [mainProduct, setMainProduct] = useState(ticket?.productId || '');
  const [mainPriority, setMainPriority] = useState(ticket?.priority || 'Média');
  const [mainTags, setMainTags] = useState(ticket?.tags || []);
  const [customerId, setCustomerId] = useState(ticket?.customerId || '');
  const [companyId, setCompanyId] = useState(ticket?.companyId || '');
  // Em modo criação a descrição já nasce em edição (não há "Editar/Salvar").
  const [isEditingDescription, setIsEditingDescription] = useState(creating);
  // Modo criação: anexos do chamado ainda não criado, o envio em andamento e o
  // modal de "+ Criar novo funcionário".
  const [draftAttachments, setDraftAttachments] = useState<Attachment[]>(() => (creating ? ticket?.attachments || [] : []));
  const [isUploadingDraftAttachment, setIsUploadingDraftAttachment] = useState(false);
  const [isSubmittingCreate, setIsSubmittingCreate] = useState(false);
  const [isNewEmployeeOpen, setIsNewEmployeeOpen] = useState(false);
  const draftFileInputRef = useRef<HTMLInputElement>(null);
  // Esc com o cadastro de funcionário aberto por cima fecha só ele — o
  // listener de Esc do chamado (mais abaixo) lê este ref.
  const newEmployeeOpenRef = useRef(false);
  newEmployeeOpenRef.current = isNewEmployeeOpen;
  const [companies, setCompanies] = useState<any[]>([]);
  const [internalTeams, setInternalTeams] = useState<Array<{id: string, name: string}>>([]);
  // member_ids em snake_case de propósito — vem de `SELECT *` sem remapear
  // (ver /api/config?type=queues), diferente da rota dedicada /api/queues
  // (essa sim em camelCase) que a tela de Filas usa.
  const [queues, setQueues] = useState<Array<{id: string, name: string, member_ids?: string[]}>>([]);

  // Só quem é da fila selecionada pode virar responsável — sem fila
  // escolhida, mantém a lista inteira de sempre. O responsável ATUAL sempre
  // entra na lista mesmo se não for mais da fila (ex.: fila trocada depois
  // de atribuído), senão o <select> mostraria o valor sem a opção
  // correspondente. `analysts` (lista cheia) continua servindo pra
  // resolver nome/avatar em qualquer lugar — só o dropdown usa a filtrada.
  const assignableAnalysts = React.useMemo(() => {
    if (!mainQueue) return analysts;
    const memberIds = new Set(queues.find(q => q.id === mainQueue)?.member_ids || []);
    return analysts.filter(a => memberIds.has(a.id) || a.id === assigneeId);
  }, [analysts, queues, mainQueue, assigneeId]);

  // Autosave do chamado principal: edições de campo (status, prioridade,
  // categoria, responsável, empresa, contato, colaboradores, tags) são
  // agrupadas por DEBOUNCE_MS antes de gravar, em vez de uma gravação (e uma
  // mensagem automática de WhatsApp pro cliente) por campo alterado.
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const pendingOverridesRef = useRef<Partial<Ticket>>({});
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // "De onde" o diff do histórico compara — começa no ticket recebido e
  // avança a cada gravação bem-sucedida, pra uma sequência de edições na
  // mesma sessão (A→B, depois B→A) gerar os dois registros corretos em vez
  // de comparar sempre contra o valor de quando o modal abriu.
  const lastSavedRef = useRef<Ticket | null>(ticket);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const DEBOUNCE_MS = 1200;

  // Internal Ticket States — um chamado pode ter vários tickets internos
  // vinculados (N:N via ticket_internal_links), então isso é sempre uma
  // lista, nunca um registro único.
  const [internalTickets, setInternalTickets] = useState<InternalTicket[]>([]);
  // "Ao concluir, fechar também os tickets internos vinculados" (2026-11-19,
  // pedido do usuário). Vale só para ESTE fechamento — não é configuração
  // salva. Ref junto com o state porque a gravação do status passa pelo
  // debounce (commitTicketSave roda depois, com o closure antigo).
  const [closeLinkedInternal, setCloseLinkedInternal] = useState(false);
  const closeLinkedInternalRef = useRef(false);
  useEffect(() => { closeLinkedInternalRef.current = closeLinkedInternal; }, [closeLinkedInternal]);
  // Status FECHADOS do cadastro de ticket interno (Configurações > Status,
  // escopo internal_ticket) — o primeiro pela ordem é o que o ticket interno
  // recebe ao ser fechado junto com o chamado.
  const [internalClosedLabels, setInternalClosedLabels] = useState<string[]>([]);
  const [internalStatusConfigs, setInternalStatusConfigs] = useState<StatusConfig[]>([]);
  useEffect(() => {
    if (internalTickets.length === 0 || internalClosedLabels.length > 0) return;
    ConfigService.getStatuses('internal_ticket')
      .then((list: any[]) => {
        setInternalStatusConfigs(list || []);
        const closed = (list || [])
          .filter(st => st.isClosed && !st.parentStatusId)
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
          .map(st => st.label);
        setInternalClosedLabels(closed.length > 0 ? closed : ['Concluído']);
      })
      .catch(() => setInternalClosedLabels(['Concluído']));
  }, [internalTickets.length]);
  const openLinkedInternal = internalTickets.filter(it => !!it.uuid && !(internalClosedLabels.length > 0
    ? internalClosedLabels.includes(it.status || '')
    : isClosedTicketStatus(it.status || '')));
  const [showCreatePanel, setShowCreatePanel] = useState(false);
  const [itTitle, setItTitle] = useState('');
  // Fila do ticket interno criado daqui (2026-11-13, substitui a equipe).
  const [itQueueId, setItQueueId] = useState('');
  const internalQueuesQuery = useInternalTicketQueuesQuery();
  const internalQueues = ((internalQueuesQuery.data || []) as InternalTicketQueue[]).filter(q => q.isActive);
  const [itAssignee, setItAssignee] = useState('');
  const [itPriority, setItPriority] = useState(1);
  // GUT do ticket interno criado daqui (2026-12-04). O servidor herda as
  // estrelas do CHAMADO, então a obrigatoriedade segue a prioridade do chamado:
  // quem tem a permissão do GUT preenche quando o chamado tem 1 estrela ou mais.
  const [itGut, setItGut] = useState<GutDraft>({});
  // A permissão do navegador é lida uma vez, ao abrir o portal. Se o perfil
  // ganhou a permissão do GUT depois, a tela escondia o campo e o servidor
  // (que lê do banco) recusava por falta de GUT (2026-12-09). Quando o servidor
  // responde gut_required, o campo passa a aparecer.
  const [gutRequiredByServer, setGutRequiredByServer] = useState(false);
  const canManageGut = hasPermission(Permission.INTERNAL_GUT_MANAGE) || gutRequiredByServer;
  // Criar o ticket interno já com título, descrição (texto e imagens) e
  // anexos do chamado (2026-11-23, pedido do usuário) — ligado por padrão,
  // aí só falta escolher fila e responsável.
  const [itCopyContent, setItCopyContent] = useState(true);
  // "Replicar do chamado" num ticket interno JÁ vinculado: guarda qual está
  // aguardando confirmação (sobrescreve título e descrição dele).
  const [replicateTarget, setReplicateTarget] = useState<{ uuid: string; label: string } | null>(null);
  const [isReplicating, setIsReplicating] = useState(false);
  const [showLinkModal, setShowLinkModal] = useState(false);
  // Trava de duplo clique na criação do ticket interno (achado pelo usuário,
  // 2026-11-16: 2 cliques rápidos criavam 2 tickets). Ref, não state: o
  // check precisa valer já no instante do clique, antes de qualquer
  // re-render — mesmo padrão já usado no guard de gravação de áudio do chat
  // widget (startingRecordingRef). isCreatingIT (state) só serve pra
  // desabilitar o botão na tela; quem bloqueia de verdade é o ref.
  const isCreatingITRef = useRef(false);
  const [isCreatingIT, setIsCreatingIT] = useState(false);
  // Um UUID por TENTATIVA de criação, reaproveitado em todo clique duplo
  // dessa mesma tentativa — é a chave de idempotência que o servidor usa
  // pra nunca criar dois tickets pro mesmo clique (ver app/api/internal-tickets/route.ts).
  // Null = painel fechado/sem tentativa em andamento; gerado ao abrir o
  // painel e descartado ao fechar/criar com sucesso, pra uma criação NOVA
  // (outro clique em "+ Novo") sempre ganhar um id novo.
  const createITRequestIdRef = useRef<string | null>(null);
  // Guarda o texto/anexos de uma mensagem do chamado enquanto o analista
  // vincula um Ticket Interno (fluxo "Copiar para Ticket Interno" sem
  // nenhum vínculo ainda) — aplicado assim que handleLinkInternalTicket
  // termina, sem precisar clicar em copiar de novo.
  const pendingCopyToInternalRef = useRef<{ text: string; attachments: Attachment[] } | null>(null);

  // Evita vazar os timers do autosave se o componente desmontar com uma
  // gravação agendada ainda não disparada.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
    };
  }, []);

  // Ao entrar na aba do cadeado (Tickets Internos), seleciona o primeiro
  // vinculado por padrão — se houver mais de um, o seletor no topo permite trocar.
  useEffect(() => {
    if (activeTab !== 'internal') return;
    if (internalTickets.length === 0) {
      setSelectedInternalTicketId(null);
      return;
    }
    if (!selectedInternalTicketId || !internalTickets.some(it => it.uuid === selectedInternalTicketId)) {
      setSelectedInternalTicketId(internalTickets[0].uuid || null);
    }
  }, [activeTab, internalTickets, selectedInternalTicketId]);

  useEffect(() => {
    if (!selectedInternalTicketId) {
      setInternalTicketMessages([]);
      return;
    }
    let cancelled = false;
    setIsLoadingInternalTicketMessages(true);
    MessageService.getByInternalTicket(selectedInternalTicketId)
      .then(msgs => { if (!cancelled) setInternalTicketMessages(msgs); })
      .catch(err => console.error('Erro ao carregar anotações do ticket interno:', err))
      .finally(() => { if (!cancelled) setIsLoadingInternalTicketMessages(false); });
    return () => { cancelled = true; };
  }, [selectedInternalTicketId]);

  // Item 12 do roadmap: quando este chamado foi absorvido numa mesclagem,
  // busca o número do chamado sobrevivente só pra exibir no aviso do topo.
  const [mergedIntoTicketNumber, setMergedIntoTicketNumber] = useState<number | null>(null);
  useEffect(() => {
    if (!ticket?.mergedIntoId) {
      setMergedIntoTicketNumber(null);
      return;
    }
    let cancelled = false;
    TicketService.getById(ticket.mergedIntoId).then(t => {
      if (!cancelled) setMergedIntoTicketNumber(t?.ticketNumber ?? null);
    });
    return () => { cancelled = true; };
  }, [ticket?.mergedIntoId]);

  // Deriva os 9 estados de config/referência a partir das queries cacheadas
  // (declaradas no topo do componente) sempre que o modal está aberto e
  // algum resultado chega/atualiza — substitui o antigo fetchConfigs()
  // (Promise.all direto no supabase.from(...) a cada abertura de chamado).
  useEffect(() => {
    if (!ticket) return;

    const profiles = profilesQuery.data;
    if (profiles) {
      // /api/users?type=all já devolve camelCase (companyId, internalTeamIds,
      // avatarUrl, isAdmin) — sem precisar remapear como no fetch antigo via
      // supabase.from(), que trazia a linha crua (snake_case).
      setAllUsers(profiles as any);
      // Equipe/Administrador: sempre entram inteiros — só Time Interno tem
      // escopo. Quem vê chamado (Administrador/Equipe) enxerga TODO o Time
      // Interno como candidato a responsável, porque é a Fila (member_ids)
      // quem decide de verdade quem pode assumir um chamado específico (ver
      // assignableAnalysts abaixo) — restringir aqui também deixava gente
      // que É da fila (ex.: Time Interno) fora da lista sem chance nenhuma.
      // `isAdmin` (profiles.is_admin) é a flag de "admin da empresa-cliente"
      // (Cliente), não tem nada a ver com o papel Administrador daqui —
      // depender dela pra incluir Administrador excluía quem tivesse essa
      // flag falsa, e via de regra é sempre falsa pra papel interno.
      //
      // Achado em 2026-09-29 (Bianca Oliveira — Time Interno/Suporte — não
      // encontrava o próprio nome como responsável): até aqui, um viewer Time
      // Interno via só os colegas de Time Interno do PRÓPRIO time, além de
      // Equipe/Administrador inteiros — inconsistente com o parágrafo acima,
      // que é justamente o argumento de por que NÃO restringir por time (quem
      // decide é a Fila). Resultado prático: alguém de outro time interno
      // (Desenvolvimento/Hardware/Treinamento/CRC-CS) nunca via ninguém do
      // Suporte na lista, e vice-versa — mesmo estando os dois na mesma Fila.
      // Sem essa restrição, Time Interno passa a enxergar TODO mundo, igual
      // Equipe/Administrador; `assignableAnalysts` continua sendo o filtro
      // que importa de verdade.
      setAnalysts(profiles.filter((u: any) => u.role === 'Equipe' || u.role === 'Administrador' || u.role === 'Time Interno') as any);
    }
    const statusList = statusesQuery.data;
    if (statusList) {
      // Guarda a lista inteira (pai + sub-status) — o picker mostra só os
      // pais como pílula clicável, mas usa os filhos pra montar o menu de
      // sub-status (hover/clique no pai, ver StatusManager).
      const normalized = statusList.map((s: any) => ({ ...s, parentStatusId: s.parent_status_id, isClosed: s.is_closed }));
      setStatuses(normalized as any);
      registerClosedStatusLabels(normalized);
    }
    if (categoriesQuery.data) setCategories(categoriesQuery.data as any);
    if (requestTypesQuery.data) setRequestTypes(requestTypesQuery.data as any);
    if (productsQuery.data) setProducts(productsQuery.data as any);
    if (prioritiesQuery.data) setPriorities(prioritiesQuery.data as any);
    if (companiesQuery.data) setCompanies(companiesQuery.data as any);
    if (internalTeamsQuery.data) setInternalTeams(internalTeamsQuery.data as any);
    if (queuesQuery.data) setQueues(queuesQuery.data as any);
  }, [
    ticket, currentUser,
    profilesQuery.data, statusesQuery.data, categoriesQuery.data, requestTypesQuery.data,
    productsQuery.data, prioritiesQuery.data, companiesQuery.data, internalTeamsQuery.data, queuesQuery.data
  ]);

  // Fila padrão do chamado novo: "Suporte" (regra de 2026-10-20, a mesma do
  // formulário antigo), ou a fila de que o operador é membro se "Suporte" não
  // existir. Só enquanto o campo estiver vazio — não sobrescreve escolha.
  useEffect(() => {
    if (!isCreating || mainQueue || queues.length === 0) return;
    const suporte = queues.find(q => q.name === 'Suporte');
    const minha = currentUser ? queues.find(q => q.member_ids?.includes(currentUser.id)) : undefined;
    const escolhida = suporte || minha;
    if (escolhida) setMainQueue(escolhida.id);
  }, [isCreating, queues, mainQueue, currentUser]);

  useEffect(() => {
    if (!isCreating || companyId || !customerId || allUsers.length === 0) return;
    const contato = allUsers.find(u => u.id === customerId);
    if (contato?.companyId) setCompanyId(contato.companyId);
  }, [isCreating, companyId, customerId, allUsers]);

  useEffect(() => {
    if (!ticket) return;

    setAssigneeId(ticket.assigneeId || '');
    setTicketStatus(ticket.status);
    setTicketSubStatus(ticket.subStatus || null);
    setTicketDescription(ticket.description);
    setTicketTitle(ticket.title);
    setMainQueue(ticket.queueId || '');
    setMainCategory(ticket.categoryId || '');
    setMainRequestType(ticket.requestTypeId || '');
    setMainProduct(ticket.productId || '');
    setMainPriority(ticket.priority);
    setMainTags(ticket.tags || []);
    setCustomerId(ticket.customerId);
    setCompanyId(ticket.companyId || '');
    lastSavedRef.current = ticket;
    setEmployeeIds(ticket.employeeIds || []);
    if (!isCreating) {
      loadMessages();
      loadInternalTickets();
    }

    // Zera o número do ícone "Meus Chamados" na sidebar pra ESTE chamado —
    // só faz sentido pra quem é o responsável (é dele que a contagem soma),
    // ver app/api/notifications/badges/route.ts. Guarda o corte anterior
    // (unreadSinceRef) pra destacar, no corpo do chamado, exatamente o que
    // gerou a notificação — sem isso, a marca "Novo" já teria desaparecido
    // no instante seguinte (o upsert já avançou o cursor pra agora).
    if (!isCreating && currentUser && ticket.assigneeId === currentUser.id) {
      setUnreadSince(null);
      markTicketNotificationsRead(ticket.id).then(previousReadAt => setUnreadSince(previousReadAt));
    } else {
      setUnreadSince(null);
    }
    setChatSessionData(null);
    setLinkedSessions(null);
    setOpenedSessionId(null);
    setIsLinkSessionOpen(false);
    setJustLinkedSession(false);
    setRecentCompanyTickets([]);

    // Set default history tab based on role and permissions
    if (currentUser?.role === UserRole.EMPLOYEE) {
      setHistoryTab('customer');
    } else if (hasPermission(Permission.INTERNAL_TICKETS_VIEW) && !hasPermission(Permission.TICKETS_READ)) {
      setHistoryTab('internal');
    } else {
      setHistoryTab('customer');
    }

    // Revise default active tab based on permissions
    if (!hasPermission(Permission.TICKETS_READ) && hasPermission(Permission.INTERNAL_TICKETS_VIEW)) {
      setActiveTab('internal');
    } else {
      setActiveTab('description');
    }
  }, [ticket, currentUser, hasPermission]);

  // Chamado não tem tempo real (diferente de chat_sessions/chat interno, que
  // já têm SSE via lib/chat-events.ts) — sem isso, uma nota nova só aparecia
  // ao reabrir o chamado (bug relatado: "não reflete imediatamente"). Polling
  // simples, no mesmo espírito do poller de segurança de 30s do chat,
  // enquanto o modal deste chamado estiver aberto. `loadMessages` é
  // referenciada dentro do callback (definida mais abaixo neste componente),
  // não na criação do efeito — por quando o setInterval de fato dispara, ela
  // já existe.
  useEffect(() => {
    if (!ticket?.id) return;
    const interval = setInterval(() => {
      loadMessages().catch(err => console.error('Erro ao atualizar mensagens do chamado:', err));
    }, 15000);
    return () => clearInterval(interval);
  }, [ticket?.id]);

  // Aplica o rascunho vindo de "Copiar para Chamado" (Ticket Interno →
  // Chamado) por cima dos defaults do efeito acima — precisa rodar depois
  // dele na mesma montagem, daí ser um efeito separado.
  useEffect(() => {
    if (!ticket || !initialDraft) return;
    setMessage(initialDraft.text);
    setMessageAttachments(initialDraft.attachments);
    setHistoryTab(initialDraft.visibleToCustomer ? 'customer' : 'internal');
  }, [ticket?.id, initialDraft]);

  // Mensagem mais nova agora vem primeiro no array (ordem DESC) — "seguir a
  // conversa" passou a significar rolar pro TOPO, não mais pro fim.
  useEffect(() => {
    if (scrollRef.current) {
      const scrollContainer = scrollRef.current;
      requestAnimationFrame(() => {
        scrollContainer.scrollTo({
          top: 0,
          behavior: 'smooth'
        });
      });
      setTimeout(() => {
        scrollContainer.scrollTop = 0;
      }, 100);
    }
  }, [messages, historyTab]);

  // Esc fecha igual ao clique fora (handleRequestClose, definido mais abaixo
  // — a referência só é avaliada quando a tecla é apertada, depois que o
  // componente já terminou de montar, então a ordem de declaração aqui não
  // importa). Guard `!ticket` primeiro evita acessar handleRequestClose
  // antes dele existir no render em que o modal está fechado (ticket nulo).
  useEffect(() => {
    if (!ticket) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !newEmployeeOpenRef.current) handleRequestClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [ticket]);

  if (!ticket) return null;

const loadMessages = async () => {
     if (ticket) {
       const msgs = await MessageService.getByTicket(ticket.id);
       setMessages(msgs);
     }
   };

   // Marca de "Novo" (notas, notas internas e logs de alteração — Histórico):
   // criado depois do corte de leitura anterior e por OUTRA pessoa que não o
   // próprio usuário — mesmo critério do contador do ícone "Meus Chamados"
   // (ver app/api/notifications/badges/route.ts), só que aplicado item a item
   // dentro do chamado, pra mostrar exatamente de onde veio a notificação.
   const isNewSinceLastRead = (m: { timestamp: string; senderId?: string | null }) =>
     !!unreadSince && m.senderId !== currentUser?.id && new Date(m.timestamp).getTime() > new Date(unreadSince).getTime();

   // Guia o usuário até a aba certa antes de ele ter que abrir uma por uma —
   // mesmo critério de isNewSinceLastRead, só que resumido a "existe alguma
   // coisa nova aqui" por seção do chamado.
   const hasNewCustomerNotes = messages.some(m => m.type !== 'system' && m.type !== 'system_log' && m.isVisibleToCustomer && isNewSinceLastRead(m));
   const hasNewInternalNotes = messages.some(m => m.type !== 'system' && m.type !== 'system_log' && !m.isVisibleToCustomer && isNewSinceLastRead(m));
   const hasNewHistoryLog = messages.some(m => (m.type === 'system' || m.type === 'system_log') && isNewSinceLastRead(m));

   // Busca sob demanda (só quando a aba "Conversa" é aberta) — a maioria dos
   // chamados nunca chega a ter essa aba clicada, então não faz sentido buscar
   // o histórico do chat vinculado em todo carregamento do modal.
   const loadLinkedSessions = async () => {
     if (!ticket || linkedSessions || isLoadingLinkedSessions) return;
     setIsLoadingLinkedSessions(true);
     try {
       setLinkedSessions(await fetchTicketSessions(ticket.id));
     } catch (err) {
       console.error('Error loading linked chat sessions:', err);
       toast.error('Erro ao carregar as conversas vinculadas.');
     } finally {
       setIsLoadingLinkedSessions(false);
     }
   };

   // Depois de vincular uma conversa: recarrega a lista (sem o "já carregou" do
   // loadLinkedSessions), abre a aba e pede pra lista de chamados recarregar.
   const handleSessionLinked = async () => {
     if (!ticket) return;
     setJustLinkedSession(true);
     setActiveTab('chat');
     setIsLoadingLinkedSessions(true);
     try {
       setLinkedSessions(await fetchTicketSessions(ticket.id));
     } catch (err) {
       console.error('Error reloading linked chat sessions:', err);
       setLinkedSessions(null);
     } finally {
       setIsLoadingLinkedSessions(false);
     }
     triggerRefresh();
   };

   const openLinkedSession = async (sessionId: string) => {
     if (isLoadingChatSession) return;
     setOpenedSessionId(sessionId);
     setChatSessionData(null);
     setIsLoadingChatSession(true);
     try {
       setChatSessionData(await fetchSessionMessages(sessionId));
     } catch (err) {
       console.error('Error loading linked chat session messages:', err);
       toast.error('Erro ao carregar o histórico da conversa.');
       setOpenedSessionId(null);
     } finally {
       setIsLoadingChatSession(false);
     }
   };

   const closeLinkedSession = () => {
     setOpenedSessionId(null);
     setChatSessionData(null);
   };

   // Mesma exigência de "Iniciar Conversa" de Empresas/Histórico de Conversas:
   // quem inicia vira o responsável (atribuição em PyvonService.startConversation),
   // então barra ANTES de abrir o modal — barrar só depois deixaria uma
   // conversa criada e atribuída a quem acabou de ser recusado.
   const handleStartConversation = (phone: string | undefined, name: string | undefined) => {
     if (userStatus !== 'online') {
       toast.error('Você precisa estar Online para assumir atendimentos!');
       return;
     }
     const digits = String(phone || '').replace(/\D/g, '');
     setStartConversationTarget({
       phone: digits.length >= 10 && digits.length <= 13 ? digits : '',
       name: name || ''
     });
   };


   const loadInternalTickets = async () => {
     if (!ticket) return;
     const list = await InternalTicketService.getByParentAll(ticket.id);
     setInternalTickets(list);
   };

   // Rótulo do chamado para os registros ("#1234").
   const ticketRefLabel = () => {
     const n = (ticket as any)?.ticketNumber;
     return n ? `#${String(n).padStart(4, '0')}` : `#${String(ticket?.id || '').slice(0, 8)}`;
   };
   // Anexos do PRÓPRIO chamado (os da abertura, não os das mensagens): ticket
   // interno não tem anexo no cabeçalho, então eles entram como uma nota.
   const ticketOwnAttachments = (): Attachment[] =>
     (Array.isArray(ticket?.attachments) ? ticket!.attachments! : []).filter(a => a && (a.url || a.id));
   const copyTicketAttachmentsToInternal = async (internalUuid: string) => {
     const atts = ticketOwnAttachments();
     if (!currentUser || atts.length === 0) return;
     const note: Message = {
       id: Math.random().toString(36).substr(2, 9),
       ticketId: internalUuid,
       senderId: currentUser.id,
       text: `Anexos do chamado ${ticketRefLabel()}`,
       timestamp: new Date().toISOString(),
       isVisibleToCustomer: false,
       type: 'internal',
       attachments: atts
     };
     await MessageService.createInternal(note, internalUuid);
   };

   const resetCreateForm = () => {
     setItCopyContent(true);
     setItTitle(ticketTitle || ticket?.title || '');
     setItQueueId('');
     setItAssignee('');
     setItPriority(1);
     setItGut({});
     // Painel reaberto = tentativa de criação NOVA, nunca reaproveita o id da
     // tentativa anterior (senão um 2º ticket legítimo, criado depois de o
     // 1º já ter sido salvo, seria descartado como "duplicata" pelo servidor).
     createITRequestIdRef.current = null;
   };

   // Nível do chamado (1 = Baixa … 4 = Urgente), o que o ticket interno vai herdar.
   const itInheritedLevel = Math.max(
     ['Baixa', 'Média', 'Alta', 'Urgente'].indexOf(mainPriority || '') + 1,
     ['Baixa', 'Média', 'Alta', 'Urgente'].indexOf(ticket?.priority || '') + 1,
     1,
   );
   const itGutRequired = itInheritedLevel >= 2;

   const handleCreateInternalTicket = async () => {
      if (!currentUser || !ticket || !itTitle.trim() || isCreatingITRef.current) return;
      if (!itQueueId) {
        toast.error('Escolha a fila do ticket interno.');
        return;
      }
      const gutPreenchido = Object.keys(itGut).length > 0;
      if (gutPreenchido && !gutDraftComplete(itGut)) {
        toast.error('Preencha as três notas do GUT ou nenhuma.');
        return;
      }
      if (canManageGut && itGutRequired && !gutDraftComplete(itGut)) {
        toast.error('Preencha o GUT: é obrigatório para ticket com 1 estrela ou mais.');
        return;
      }
      isCreatingITRef.current = true;
      setIsCreatingIT(true);
      try {
      if (!createITRequestIdRef.current) {
        createITRequestIdRef.current = crypto.randomUUID();
      }
      const newIT: InternalTicket = {
        id: undefined,
        parentTicketId: ticket.id,
        parentTicketIds: [ticket.id],
        title: itTitle,
        internalQueueId: itQueueId,
        assigneeId: itAssignee || undefined,
        priority: itPriority,
        tags: [],
        creatorId: currentUser.id,
        description: itCopyContent ? (ticketDescription || '') : '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        creationRequestId: createITRequestIdRef.current,
        gut: canManageGut && gutDraftComplete(itGut) ? itGut : null,
      };
      const saved = await InternalTicketService.saveWithDetails(newIT, ticket.id);
      const savedId = saved.id;
      if (itCopyContent) {
        // Falhar nos anexos não desfaz o ticket criado: só avisa.
        await copyTicketAttachmentsToInternal(saved.uuid).catch(() => toast.error('Ticket interno criado, mas não foi possível copiar os anexos do chamado.'));
      }

      const msg: Message = {
        id: Math.random().toString(36).substr(2, 9),
        ticketId: ticket.id,
        senderId: currentUser.id,
        text: `Criou o ticket interno ${savedId}`,
        timestamp: new Date().toISOString(),
        isVisibleToCustomer: false,
        type: 'internal'
      };
      await MessageService.create(msg);
      loadMessages();
      await loadInternalTickets();
      setShowCreatePanel(false);
      // Sucesso: descarta o id da tentativa, pra próxima abertura do painel
      // nascer com um novo (ver resetCreateForm).
      createITRequestIdRef.current = null;
      toast.success('Ticket interno criado');
      } catch (error: any) {
        // Erro de rede/servidor: MANTÉM o id da tentativa — se o usuário
        // tentar de novo é o mesmo clique lógico, e o servidor deduplica por
        // esse id caso a 1ª chamada tenha de fato ido adiante (resposta
        // perdida, mas o INSERT aconteceu).
        if (error?.code === 'gut_required') setGutRequiredByServer(true);
        toast.error(error?.message || 'Erro ao criar o ticket interno.');
      } finally {
        isCreatingITRef.current = false;
        setIsCreatingIT(false);
      }
    };

    const handleReplicateToInternal = async () => {
      if (!replicateTarget || !ticket || isReplicating) return;
      const target = replicateTarget;
      setIsReplicating(true);
      try {
        // Usa o que está na tela agora (título/descrição podem ainda estar no
        // debounce do autosave do chamado).
        const title = (ticketTitle || ticket.title || '').trim();
        if (!title) { toast.error('O chamado está sem título.'); return; }
        await InternalTicketService.replicateFromTicket(
          target.uuid,
          { title, description: ticketDescription || '' },
          `Título e descrição replicados do chamado ${ticketRefLabel()}`
        );
        await copyTicketAttachmentsToInternal(target.uuid).catch(() => toast.error('Não foi possível copiar os anexos do chamado.'));
        await loadInternalTickets();
        toast.success(`${target.label} atualizado com o título e a descrição do chamado.`);
        setReplicateTarget(null);
      } catch (err: any) {
        toast.error(err?.message || 'Erro ao replicar o chamado no ticket interno.');
      } finally {
        setIsReplicating(false);
      }
    };

    const handleLinkInternalTicket = async (internalTicketId: string) => {
      if (!ticket || !currentUser) return;

      try {
        const { prioritySync } = await InternalTicketService.linkExisting(ticket.id, internalTicketId);
        if (prioritySync?.synced) {
          const quem = prioritySync.winner === 'ticket' ? 'do chamado (aberto primeiro)' : 'do ticket interno (aberto primeiro)';
          toast.warning(`Prioridades diferentes — sincronizado para ${priorityStarsTitle(prioritySync.starsAfter)}, ${quem}.`);
        }
      } catch (error) {
        toast.error('Erro ao vincular ticket interno');
        return;
      }

      // A anotação usa o rótulo do ticket interno (int-0001), não o id do
      // banco — achado do usuário, 2026-11-12: aqui só chega o id (uuid), e a
      // anotação saía "Vinculou ao ticket interno d803c0…". A lista de
      // vinculados recarregada logo em seguida já traz o rótulo formatado, então
      // ela é buscada ANTES de gravar a anotação (e alimenta a tela também).
      const linkedList = await InternalTicketService.getByParentAll(ticket.id).catch(() => null);
      if (linkedList) setInternalTickets(linkedList);
      const linkedLabel = linkedList?.find(it => it.uuid === internalTicketId)?.id || internalTicketId;

      const msg: Message = {
        id: Math.random().toString(36).substr(2, 9),
        ticketId: ticket.id,
        senderId: currentUser.id,
        text: `Vinculou ao ticket interno ${linkedLabel}`,
        timestamp: new Date().toISOString(),
        isVisibleToCustomer: false,
        type: 'internal'
      };
      await MessageService.create(msg);
      loadMessages();
      if (!linkedList) await loadInternalTickets();
      setShowLinkModal(false);
      toast.success('Ticket interno vinculado com sucesso');

      // Se o vínculo veio do fluxo "Copiar para Ticket Interno" sem nenhum
      // ticket interno ainda vinculado, aplica a cópia agora que já existe
      // um destino, sem exigir um segundo clique no botão de copiar.
      if (pendingCopyToInternalRef.current) {
        const pending = pendingCopyToInternalRef.current;
        pendingCopyToInternalRef.current = null;
        setMessage(pending.text);
        setMessageAttachments(pending.attachments);
        setSelectedInternalTicketId(internalTicketId);
        setActiveTab('internal');
      }
    };

    const handleUnlinkInternalTicket = async (internalTicketId: string, label: string) => {
      if (!ticket || !currentUser) return;
      try {
        await InternalTicketService.unlink(ticket.id, internalTicketId);
      } catch (error) {
        toast.error('Erro ao desvincular ticket interno');
        return;
      }

      const msg: Message = {
        id: Math.random().toString(36).substr(2, 9),
        ticketId: ticket.id,
        senderId: currentUser.id,
        text: `Desvinculou o ticket interno ${label}`,
        timestamp: new Date().toISOString(),
        isVisibleToCustomer: false,
        type: 'internal'
      };
      await MessageService.create(msg);
      loadMessages();
      await loadInternalTickets();
      toast.success('Ticket interno desvinculado');
    };

    // Nota visível ao cliente: salva a mensagem e pronto — WhatsApp (template
    // Pyvon aprovado, ver atualizacao_chamado) e e-mail (mesmo layout do
    // aviso de chamado aberto) saem sozinhos, do lado do servidor, disparados
    // pela automação "Comentário interno convertido em resposta"
    // (resposta_analista, ver handleTicketMessageCreated em
    // lib/services/automation-service.ts) — não é mais responsabilidade
    // desta tela escolher canal nem duplicar envio. Antes existiam dois
    // botões (um só salvava + mandava e-mail; outro também forçava um
    // WhatsApp em texto livre, sem template) — unificados aqui num só,
    // porque a automação já cobre os dois canais de forma confiável.
    // Nota com SÓ anexo é válida (texto vazio): o editor vazio devolve
    // "<p></p>", que também conta como sem texto.
    const noteHasText = () => !!message.trim() && message !== '<p></p>';
    const canSendNote = () => (noteHasText() || messageAttachments.length > 0) && !isUploadingAttachment;

    const handleSendMessage = async (isInternal: boolean) => {
      if (!canSendNote() || !currentUser || !ticket) return;

      const newMessage: Message = {
        id: Math.random().toString(36).substr(2, 9),
        ticketId: ticket.id,
        senderId: currentUser.id,
        text: noteHasText() ? message : '',
        timestamp: new Date().toISOString(),
        isVisibleToCustomer: !isInternal,
        type: isInternal ? 'internal' : 'text',
        attachments: messageAttachments.length > 0 ? messageAttachments : undefined
      };

      // Sem try/catch aqui, uma falha (ex.: 413 do proxy pra anexo grande —
      // ver guia-implementacao-servidor.html) virava um "Uncaught (in
      // promise)" no console, sem nenhum aviso em tela pro usuário.
      try {
        await MessageService.create(newMessage);
      } catch (err: any) {
        console.error('Erro ao enviar mensagem do chamado:', err);
        toast.error(err?.message || 'Erro ao enviar mensagem.');
        return;
      }

      // Não chama TicketService.update aqui: a rota action=create-message já
      // grava `tickets.updated_at = NOW()` como parte do INSERT da mensagem
      // (ver app/api/tickets/route.ts). Chamar de novo era redundante e,
      // depois do endurecimento de permissão do PUT (só tickets:write),
      // travava Cliente/Funcionário — que legitimamente respondem o próprio
      // chamado, mas nunca têm essa permissão — com "Você não tem permissão
      // para editar chamados."
      setMessage('');
      setMessageAttachments([]);
      loadMessages().catch(err => console.error('Erro ao atualizar mensagens do chamado:', err));
      triggerRefresh();
    };

    // Posta direto no ticket interno selecionado (internal_ticket_messages),
    // não nas mensagens do chamado pai — mesmo padrão usado em
    // app/(portal)/internal-tickets/[id]/page.tsx.
    const handleSendInternalTicketNote = async () => {
      if (!canSendNote() || !currentUser || !selectedInternalTicketId) return;

      const newMessage: Message = {
        id: Math.random().toString(36).substr(2, 9),
        ticketId: selectedInternalTicketId,
        senderId: currentUser.id,
        text: noteHasText() ? message : '',
        timestamp: new Date().toISOString(),
        isVisibleToCustomer: false,
        type: 'internal',
        attachments: messageAttachments.length > 0 ? messageAttachments : undefined
      };

      try {
        await MessageService.createInternal(newMessage, selectedInternalTicketId);
        setMessage('');
        setMessageAttachments([]);
        const msgs = await MessageService.getByInternalTicket(selectedInternalTicketId);
        setInternalTicketMessages(msgs);
        triggerRefresh();
      } catch (err) {
        console.error('Erro ao enviar nota do ticket interno:', err);
        toast.error('Erro ao enviar nota.');
      }
    };

    // Leva o texto/anexos de uma mensagem do chamado pro composer da aba
    // "Ticket Interno" (mesmo estado message/messageAttachments dos dois
    // painéis) — o analista revisa e envia como uma nova nota, não é enviado
    // automaticamente.
    const handleCopyMessageToInternalTicket = (m: Message) => {
      if (internalTickets.length === 0) {
        toast.info('Vincule um ticket interno para copiar esta mensagem.');
        pendingCopyToInternalRef.current = { text: m.text, attachments: m.attachments || [] };
        setShowLinkModal(true);
        return;
      }
      setMessage(m.text);
      setMessageAttachments(m.attachments || []);
      if (!selectedInternalTicketId) {
        setSelectedInternalTicketId(internalTickets[0].uuid || null);
      }
      setActiveTab('internal');
    };

    // Botão "Ciente" (pedido do usuário, 2026-11-04): marca a mensagem do
    // cliente como vista sem precisar responder de fato — tira o chamado do
    // card "Chamados sem Resposta" do Dashboard (ex.: cliente só agradeceu).
    // Toggle: clicar de novo desmarca. Otimista — reverte se a rota falhar.
    const handleToggleAcknowledgeMessage = async (m: Message) => {
      const wasAcknowledged = !!m.acknowledgedAt;
      setMessages(prev => prev.map(msg => msg.id === m.id
        ? { ...msg, acknowledgedAt: wasAcknowledged ? null : new Date().toISOString(), acknowledgedByName: wasAcknowledged ? null : (currentUser?.name || null) }
        : msg
      ));
      try {
        const result = await MessageService.acknowledge(m.id);
        setMessages(prev => prev.map(msg => msg.id === m.id
          ? { ...msg, acknowledgedAt: result.acknowledgedAt, acknowledgedByName: result.acknowledgedByName }
          : msg
        ));
      } catch (err: any) {
        setMessages(prev => prev.map(msg => msg.id === m.id ? { ...msg, acknowledgedAt: m.acknowledgedAt, acknowledgedByName: m.acknowledgedByName } : msg));
        toast.error(err.message || 'Erro ao marcar como ciente.');
      }
    };

    // Sentido inverso: leva o texto/anexos de uma anotação do Ticket Interno
    // vinculado (painel "Anotações do Ticket Interno", aba do cadeado) pro
    // composer de resposta deste mesmo chamado — já é o mesmo modal/ticket,
    // então não precisa navegar nem escolher destino, só trocar de aba.
    const handleCopyInternalNoteToTicket = (m: Message) => {
      setMessage(m.text);
      setMessageAttachments(m.attachments || []);
      setHistoryTab('customer');
      setActiveTab('description');
    };

    const handleSelectRecentTicketsTab = async () => {
      setHistoryTab('recent-tickets');
      if (!ticket?.companyId) return;
      setLoadingRecentCompanyTickets(true);
      try {
        const recent = await TicketService.getRecentByCompany(ticket.companyId, ticket.id, 5);
        setRecentCompanyTickets(recent);
      } catch (err) {
        console.error('Erro ao carregar chamados recentes da empresa:', err);
      } finally {
        setLoadingRecentCompanyTickets(false);
      }
    };

    // Compartilhado entre o seletor de arquivo ("Anexar") e o colar
    // (Ctrl+V) de imagem no editor da nota — mesmas regras (teto de
    // tamanho, upload de verdade) pros dois caminhos.
    const addMessageAttachments = async (selected: File[]) => {
      if (selected.length === 0) return;

      // Barra ANTES de subir o arquivo — sem isso, o erro só aparecia no
      // console na hora de ENVIAR a nota (413 do proxy, ver
      // guia-implementacao-servidor.html), sem nenhum aviso em tela.
      const existingBytes = messageAttachments.reduce((sum, a) => sum + (a.size || 0), 0);
      const { accepted: files, rejected } = splitAttachmentsByBudget(selected, existingBytes);
      if (rejected.length > 0) {
        rejected.forEach(file => {
          toast.error(`${file.name} excede o limite de ${MAX_ATTACHMENT_TOTAL_LABEL} por envio.`);
        });
      }
      if (files.length === 0) return;

      setIsUploadingAttachment(true);
      try {
        for (const file of files) {
          try {
            const attachment = await uploadAttachment(file);
            setMessageAttachments(prev => [...prev, attachment]);
          } catch {
            toast.error(`Erro ao fazer upload de ${file.name}`);
          }
        }
      } finally {
        setIsUploadingAttachment(false);
      }
    };

    const handleMessageFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
      await addMessageAttachments(Array.from(e.target.files || []));
      // Reset input
      if (messageFileInputRef.current) {
        messageFileInputRef.current.value = '';
      }
    };

    // Cola imagem copiada (print/screenshot, Ctrl+V) como ANEXO da nota —
    // mesmo mecanismo do botão "Anexar", não embutida no texto rico. O
    // editor da nota roda em modo 'simple' (ver RichEditor), sem o node de
    // imagem no schema — faz sentido, já que a nota também vira mensagem de
    // WhatsApp/e-mail, sem como representar embed — então colar precisa
    // virar anexo de verdade, igual já funciona no chat de atendimento
    // (ver addFilesAsChatAttachments em chat-widget.tsx).
    const handleMessagePasteImages = (files: File[]) => {
      addMessageAttachments(files);
    };

  const flashSaved = () => {
    setSaveStatus('saved');
    if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
    savedBadgeTimerRef.current = setTimeout(() => setSaveStatus('idle'), 2500);
  };

  // Grava de fato no banco, usando os overrides acumulados em pendingOverridesRef
  // (mesclados com qualquer override passado na hora, para chamadas explícitas
  // que precisam garantir um valor específico mesmo que o debounce não tenha
  // capturado o evento ainda).
  const commitTicketSave = async (overrides: Partial<Ticket> = {}) => {
    if (!ticket) return;

    const merged = { ...pendingOverridesRef.current, ...overrides };
    pendingOverridesRef.current = {};
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    // Use values from overrides if provided, otherwise fallback to local state
    // We prioritize overrides to handle immediate updates from onChange events
    const statusToSave = merged.status || ticketStatus;
    const subStatusToSave = 'subStatus' in merged ? merged.subStatus : ticketSubStatus;
    const priorityToSave = merged.priority || mainPriority;
    const queueToSave = 'queueId' in merged ? merged.queueId : mainQueue;
    const categoryIdToSave = 'categoryId' in merged ? merged.categoryId : mainCategory;
    const requestTypeToSave = 'requestTypeId' in merged ? merged.requestTypeId : mainRequestType;
    const productToSave = 'productId' in merged ? merged.productId : mainProduct;
    const assigneeToSave = 'assigneeId' in merged ? merged.assigneeId : assigneeId;
    const companyToSave = merged.companyId || companyId;
    const customerToSave = merged.customerId || customerId;
    const employeesToSave = merged.employeeIds || employeeIds;
    const descriptionToSave = merged.description !== undefined ? merged.description : ticketDescription;
    const titleToSave = merged.title !== undefined ? merged.title : ticketTitle;

    const updated: Ticket = {
      ...ticket,
      title: titleToSave,
      queueId: queueToSave || undefined,
      categoryId: categoryIdToSave || undefined,
      requestTypeId: requestTypeToSave || undefined,
      productId: productToSave || undefined,
      priority: priorityToSave as any,
      assigneeId: assigneeToSave || undefined,
      customerId: customerToSave,
      companyId: companyToSave,
      employeeIds: employeesToSave,
      status: statusToSave as any,
      subStatus: subStatusToSave ?? null,
      description: descriptionToSave,
      tags: mainTags,
      updatedAt: new Date().toISOString()
    };

    // Diff contra o último estado salvo nesta sessão (não contra o ticket de
    // quando o modal abriu) — vira uma mensagem de sistema na aba Histórico
    // (não aparece na Conversa, só registra pra consulta).
    const prev = lastSavedRef.current || ticket;
    const changes: FieldChange[] = [];
    if (titleToSave !== prev.title) {
      changes.push({ label: 'Título', from: prev.title, to: titleToSave });
    }
    if (statusToSave !== prev.status) {
      changes.push({ label: 'Estágio', from: prev.status, to: statusToSave as string });
    }
    if ((subStatusToSave || '') !== (prev.subStatus || '')) {
      changes.push({ label: 'Sub-status', from: prev.subStatus || 'Nenhum', to: subStatusToSave || 'Nenhum' });
    }
    if (priorityToSave !== prev.priority) {
      changes.push({ label: 'Prioridade', from: prev.priority, to: priorityToSave as string });
    }
    if ((queueToSave || '') !== (prev.queueId || '')) {
      const fromName = prev.queueId ? (queues.find(q => q.id === prev.queueId)?.name || 'alguma fila') : 'Sem fila';
      const toName = queueToSave ? (queues.find(q => q.id === queueToSave)?.name || 'alguma fila') : 'Sem fila';
      changes.push({ label: 'Fila', from: fromName, to: toName });
    }
    if ((categoryIdToSave || '') !== (prev.categoryId || '')) {
      const fromName = prev.categoryId ? (categories.find(c => c.id === prev.categoryId)?.label || 'alguma categoria') : 'Sem categoria';
      const toName = categoryIdToSave ? (categories.find(c => c.id === categoryIdToSave)?.label || 'alguma categoria') : 'Sem categoria';
      changes.push({ label: 'Categoria', from: fromName, to: toName });
    }
    if ((requestTypeToSave || '') !== (prev.requestTypeId || '')) {
      const fromName = prev.requestTypeId ? (requestTypes.find(r => r.id === prev.requestTypeId)?.label || 'algum tipo') : 'Sem tipo de solicitação';
      const toName = requestTypeToSave ? (requestTypes.find(r => r.id === requestTypeToSave)?.label || 'algum tipo') : 'Sem tipo de solicitação';
      changes.push({ label: 'Tipo de Solicitação', from: fromName, to: toName });
    }
    if ((productToSave || '') !== (prev.productId || '')) {
      const fromName = prev.productId ? (products.find(p => p.id === prev.productId)?.label || 'algum produto') : 'Sem produto';
      const toName = productToSave ? (products.find(p => p.id === productToSave)?.label || 'algum produto') : 'Sem produto';
      changes.push({ label: 'Produto', from: fromName, to: toName });
    }
    if ((assigneeToSave || '') !== (prev.assigneeId || '')) {
      const fromName = prev.assigneeId ? (analysts.find(a => a.id === prev.assigneeId)?.name || 'alguém') : 'Não atribuído';
      const toName = assigneeToSave ? (analysts.find(a => a.id === assigneeToSave)?.name || 'alguém') : 'Não atribuído';
      changes.push({ label: 'Responsável', from: fromName, to: toName });
    }
    if ((companyToSave || '') !== (prev.companyId || '')) {
      const fromName = prev.companyId ? (companies.find(c => c.id === prev.companyId)?.name || 'alguém') : 'Nenhuma';
      const toName = companyToSave ? (companies.find(c => c.id === companyToSave)?.name || 'alguém') : 'Nenhuma';
      changes.push({ label: 'Cliente', from: fromName, to: toName });
    }
    if ((customerToSave || '') !== (prev.customerId || '')) {
      const fromName = prev.customerId ? (allUsers.find(u => u.id === prev.customerId)?.name || 'alguém') : 'Nenhum';
      const toName = customerToSave ? (allUsers.find(u => u.id === customerToSave)?.name || 'alguém') : 'Nenhum';
      changes.push({ label: 'Contato', from: fromName, to: toName });
    }

    // Fechamento AGORA (aberto -> fechado), com a caixa marcada: fecha junto
    // os tickets internos vinculados que ainda estão abertos.
    const closingNow = isClosedTicketStatus(statusToSave as string) && !isClosedTicketStatus(prev.status);
    const internalToClose = closingNow && closeLinkedInternalRef.current
      ? openLinkedInternal.map(it => it.uuid as string)
      : [];

    setSaveStatus('saving');
    try {
      await TicketService.update(updated);
      lastSavedRef.current = updated;
      if (internalToClose.length > 0) {
        // Mesma ação da edição em massa da lista de Tickets Internos: grava o
        // histórico e avisa criador/responsável/seguidores como uma mudança
        // de status feita à mão. Falhar aqui não desfaz o fechamento do chamado.
        try {
          // Status por fila (2026-11-24): cada ticket fecha com o 1º status
          // que finaliza na fila DELE; fila sem configuração usa o do cadastro.
          const fallback = internalClosedLabels[0] || 'Concluído';
          const porStatus = new Map<string, string[]>();
          for (const uuid of internalToClose) {
            const it = internalTickets.find(x => x.uuid === uuid);
            const fila = (internalQueuesQuery.data as InternalTicketQueue[] | undefined)?.find(q => q.id === it?.internalQueueId);
            const fechado = statusesForQueue(internalStatusConfigs, fila).find(s => !s.parentStatusId && s.isClosed)?.label || fallback;
            porStatus.set(fechado, [...(porStatus.get(fechado) || []), uuid]);
          }
          for (const [status, ids] of porStatus) {
            await InternalTicketService.bulkUpdate(ids, { status });
          }
          toast.success(internalToClose.length === 1
            ? 'Ticket interno vinculado também foi fechado.'
            : `${internalToClose.length} tickets internos vinculados também foram fechados.`);
          setCloseLinkedInternal(false);
          loadInternalTickets();
        } catch (err: any) {
          toast.error(`Chamado fechado, mas não foi possível fechar os tickets internos: ${err?.message || 'erro'}`);
        }
      }
      if (changes.length > 0 && currentUser) {
        await MessageService.create({
          id: Math.random().toString(36).substr(2, 9),
          ticketId: ticket.id,
          senderId: currentUser.id,
          text: formatChangeMessage(changes),
          timestamp: new Date().toISOString(),
          isVisibleToCustomer: false,
          type: 'system'
        });
        loadMessages();
      }
      triggerRefresh();
      flashSaved();
    } catch (err) {
      console.error('Erro ao salvar chamado:', err);
      setSaveStatus('error');
      toast.error('Erro ao salvar chamado. Tente novamente.');
    }
  };

  // Edições "silenciosas" (troca de campo em selects/botões): acumula e
  // espera DEBOUNCE_MS de inatividade antes de gravar, pra várias trocas em
  // sequência (ex.: categoria, depois responsável, depois prioridade) virarem
  // uma gravação só — e um evento de automação só, não um por campo.
  const scheduleTicketSave = (overrides: Partial<Ticket>) => {
    // Modo criação: o valor já está no estado da tela (quem chama faz o
    // setX antes); não existe chamado pra gravar até "Criar chamado".
    if (isCreating) return;
    pendingOverridesRef.current = { ...pendingOverridesRef.current, ...overrides };
    setSaveStatus('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { commitTicketSave(); }, DEBOUNCE_MS);
  };

  // Ações explícitas (botão Salvar, Assumir, Finalizar, fechar com edição
  // pendente): grava imediatamente, incorporando qualquer alteração ainda
  // não commitada pelo debounce.
  const flushTicketSave = (overrides: Partial<Ticket> = {}) => {
    if (isCreating) return Promise.resolve();
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    return commitTicketSave(overrides);
  };

  const saveMainTicketDescription = async () => {
    // Compara com a última versão SALVA (lastSavedRef), não com a prop `ticket`:
    // a prop só muda quando a lista recarrega, então depois de um 1º salvamento
    // ela fica velha — e voltar ao texto original passaria por "sem alteração".
    if ((lastSavedRef.current || ticket).description === ticketDescription) {
      setIsEditingDescription(false);
      return;
    }

    setSaveStatus('saving');
    try {
      const updated: Ticket = { ...(lastSavedRef.current || ticket), description: ticketDescription, updatedAt: new Date().toISOString() };
      await TicketService.update(updated);
      lastSavedRef.current = updated;
      // Fica registrado, mas não vira mensagem visível — só entra na aba
      // Histórico ('system_log', igual ao ticket interno).
      if (currentUser) {
        await MessageService.create({
          id: Math.random().toString(36).substr(2, 9),
          ticketId: ticket.id,
          senderId: currentUser.id,
          text: 'Descrição atualizada',
          timestamp: new Date().toISOString(),
          isVisibleToCustomer: false,
          type: 'system_log'
        });
        loadMessages();
      }
      triggerRefresh();
      setIsEditingDescription(false);
      flashSaved();
    } catch (err) {
      console.error('Erro ao salvar descrição:', err);
      setSaveStatus('error');
      toast.error('Erro ao salvar descrição. Tente novamente.');
    }
  };

  const handleTakeTicket = async () => {
    if (!currentUser || !ticket) return;
    const nextStatus = ticket.status === TicketStatus.NEW ? TicketStatus.IN_PROGRESS : ticket.status;
    setAssigneeId(currentUser.id);
    setTicketStatus(nextStatus);
    if (nextStatus !== ticket.status) setTicketSubStatus(null);
    suppressTicketAssignedNotification(ticket.id);
    flushTicketSave({
      assigneeId: currentUser.id,
      status: nextStatus,
      subStatus: nextStatus !== ticket.status ? null : undefined
    });
    // Assumir um chamado Sem Analista consome a vez do analista no Giro de
    // Atendimento (se ele participar hoje) — pro Giro é o mesmo evento que
    // concluir um atendimento: vai pro fim da ordem, com o número do chamado
    // e o horário registrados. Fire-and-forget: nunca pode atrapalhar o
    // "Assumir" em si, nem exige que o analista participe do Giro.
    claimGiroTurnForTicket(ticket.ticketNumber ?? null, ticket.id);
  };

  // Se houver uma edição agendada pelo debounce ainda não gravada, garante
  // que ela seja enviada antes de fechar o modal (em vez de perdê-la). Sem o
  // await, onClose() rodava (e disparava o refetch da lista) antes da
  // gravação terminar — a edição chegava a salvar no banco, mas a tela
  // recarregava com o dado antigo antes disso, dando a impressão de que
  // tinha sido perdida.
  const handleRequestClose = async () => {
    if (isCreating) { onClose(); return; }
    if (saveTimerRef.current || Object.keys(pendingOverridesRef.current).length > 0) {
      await flushTicketSave();
    }
    onClose();
  };

  // Upload de anexo do chamado ainda não criado — mesmo fluxo e limites do
  // formulário antigo (multipart de verdade, ver lib/attachment-upload.ts).
  const handleDraftFiles = async (files: FileList | File[] | null) => {
    if (!files) return;
    const existingBytes = draftAttachments.reduce((sum, a) => sum + (a.size || 0), 0);
    const { accepted, rejected } = splitAttachmentsByBudget(Array.from(files), existingBytes);
    rejected.forEach(file => toast.error(`${file.name} excede o limite de ${MAX_ATTACHMENT_TOTAL_LABEL} por envio.`));
    if (accepted.length === 0) return;
    setIsUploadingDraftAttachment(true);
    try {
      for (const file of accepted) {
        try {
          const attachment = await uploadAttachment(file);
          setDraftAttachments(prev => [...prev, attachment]);
        } catch {
          toast.error(`Erro ao fazer upload de ${file.name}`);
        }
      }
    } finally {
      setIsUploadingDraftAttachment(false);
    }
  };

  // "Criar chamado": as mesmas regras do formulário antigo — título, empresa e
  // contato, mais Fila/Tipo/Produto (obrigatórios para a equipe desde
  // 2026-10-20, conferidos também no servidor).
  const handleCreateTicket = async () => {
    if (!currentUser || isSubmittingCreate) return;
    const faltando: string[] = [];
    if (!ticketTitle.trim()) faltando.push('Título');
    if (!companyId) faltando.push('Cliente');
    if (!customerId) faltando.push('Contato');
    if (!mainQueue) faltando.push('Fila');
    if (!mainRequestType) faltando.push('Tipo');
    if (!mainProduct) faltando.push('Produto');
    if (faltando.length > 0) {
      toast.error(`Preencha antes de criar: ${faltando.join(', ')}.`);
      return;
    }
    if (isUploadingDraftAttachment) {
      toast.error('Aguarde o envio dos anexos terminar.');
      return;
    }
    setIsSubmittingCreate(true);
    try {
      const draft: Ticket = {
        ...ticket,
        id: '',
        title: ticketTitle.trim(),
        description: ticketDescription,
        status: ticketStatus as any,
        subStatus: ticketSubStatus ?? null,
        priority: mainPriority as any,
        companyId,
        customerId,
        queueId: mainQueue || undefined,
        categoryId: mainCategory || undefined,
        requestTypeId: mainRequestType || undefined,
        productId: mainProduct || undefined,
        employeeIds,
        tags: mainTags,
        assigneeId: assigneeId || undefined,
        attachments: draftAttachments,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      const created = await createTicket(draft);
      const label = created.ticketNumber ? `#${String(created.ticketNumber).padStart(4, '0')}` : '';
      toast.success(`Chamado ${label} criado com sucesso!`.replace('  ', ' '), { description: draft.title });
      triggerRefresh();
      if (created.id) onCreated?.(created.id);
      else onClose();
    } catch (err: any) {
      console.error('Erro ao criar chamado:', err);
      toast.error(err?.message || 'Erro ao criar o chamado.');
    } finally {
      setIsSubmittingCreate(false);
    }
  };

  // Funcionário criado pelo "+ Criar novo funcionário" do Contato: entra na
  // lista (invalida o cache de perfis) e já fica selecionado como contato e
  // colaborador — mesmo comportamento do formulário antigo.
  const handleEmployeeCreated = async ({ id }: { id: string; name: string }) => {
    setIsNewEmployeeOpen(false);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['ref', 'profiles-lite'] }),
      profilesQuery.refetch()
    ]);
    setCustomerId(id);
    setEmployeeIds(prev => (prev.includes(id) ? prev : [...prev, id]));
    toast.success('Funcionário criado e selecionado como contato.');
  };

  // Número + título juntos (2026-11-25, pedido do usuário): "#7476 - Título",
  // pronto pra colar em conversa, e-mail ou planilha.
  const handleCopyNumberAndTitle = async () => {
    if (!ticket) return;
    const numero = ticket.ticketNumber ? String(ticket.ticketNumber).padStart(4, '0') : ticket.id.slice(0, 8);
    const text = `#${numero} - ${(ticketTitle || ticket.title || '').trim()}`;
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Número e título copiados!');
    } catch (err) {
      console.error('Erro ao copiar número e título:', err);
      toast.error('Não foi possível copiar.');
    }
  };

  // Link curto e compartilhável (/tickets/<número>) — mesmo usado nos
  // e-mails automáticos, resolve pro lugar certo dependendo de quem abrir.
  const handleCopyTicketLink = async () => {
    if (!ticket) return;
    const link = `${window.location.origin}/tickets/${ticket.ticketNumber ?? ticket.id}`;
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link do chamado copiado!');
    } catch (err) {
      console.error('Erro ao copiar link:', err);
      toast.error('Não foi possível copiar o link.');
    }
  };

  // Item 12 do roadmap: cria uma cópia "em branco" (dados cadastrais + corpo,
  // sem mensagens) — não navega pro chamado novo automaticamente, só avisa.
  const handleDuplicateTicket = async () => {
    if (!ticket || isDuplicatingTicket) return;
    if (!canDuplicateTicket) {
      toast.error('Você não tem permissão para duplicar chamados.');
      return;
    }
    setIsDuplicateConfirmOpen(false);
    setIsDuplicatingTicket(true);
    try {
      const result = await duplicateTicket(ticket.id);
      if ('error' in result) {
        toast.error(result.error);
        return;
      }
      toast.success(`Chamado duplicado: #${String(result.ticketNumber).padStart(4, '0')}`);
      triggerRefresh();
    } catch (err) {
      console.error('Erro ao duplicar chamado:', err);
      toast.error('Erro ao duplicar chamado.');
    } finally {
      setIsDuplicatingTicket(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-[110] flex items-center justify-end">
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={handleRequestClose}
        className="absolute inset-0 bg-slate-900/40"
      />
      <motion.div
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', damping: 25, stiffness: 200 }}
        className={cn(
          // Só a largura transita por CSS (botão de tela cheia): transition-all
          // pegava também o deslize da animação e, ao FECHAR, o painel sumia
          // sem animar (2026-11-13).
          "relative bg-[var(--surface-card)] h-full shadow-2xl border-l border-[var(--border-default)] flex flex-col md:flex-row transition-[max-width] duration-500 ease-in-out",
          isFocused ? "w-full" : "w-full md:max-w-[90vw]"
        )}
      >
        {/* Alternador Detalhes/Conversa — só em telas <md, onde os dois
            painéis não cabem lado a lado */}
        <div className={cn("md:hidden flex bg-[var(--surface-pill)] p-1 gap-1 border-b border-[var(--border-default)] shrink-0", isCreating && "!hidden")}>
          <button
            onClick={() => setMobilePanel('details')}
            className={cn(
              "flex-1 py-2.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all",
              mobilePanel === 'details' ? "bg-[var(--surface-card)] text-[var(--accent-text)] shadow-sm" : "text-[var(--text-tertiary)]"
            )}
          >
            Detalhes
          </button>
          <button
            onClick={() => setMobilePanel('chat')}
            className={cn(
              "flex-1 py-2.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all",
              mobilePanel === 'chat' ? "bg-[var(--surface-card)] text-[var(--accent-text)] shadow-sm" : "text-[var(--text-tertiary)]"
            )}
          >
            Conversa
          </button>
        </div>

        {/* Left Side: Ticket Info */}
        <div className={cn(
          "flex-1 flex-col min-w-0 bg-[var(--surface-card)] overflow-y-auto md:overflow-visible",
          mobilePanel === 'details' || isCreating ? "flex" : "hidden md:flex"
        )}>
          {/* Header Bar */}
          <div className="border-b border-[var(--border-default)] bg-[var(--surface-card)]/50">
            {/* Linha 1: identidade do chamado + ações */}
            <div className="px-8 pt-4 pb-2 flex items-center justify-between gap-6">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span className="text-xs font-black text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-0.5 rounded tracking-widest shrink-0">
                  {isCreating ? 'NOVO CHAMADO' : <>#{ticket.ticketNumber ? String(ticket.ticketNumber).padStart(4, '0') : ticket.id.slice(0, 8)}</>}
                </span>
                {!isCreating && (
                  <>
                    <span className="text-[var(--text-tertiary)] font-bold shrink-0">/</span>
                    <span className="text-sm font-bold text-[var(--text-primary)] truncate min-w-0">{ticket.title}</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {isCreating ? (
                  <div className="flex items-center gap-2 pr-3 border-r border-[var(--border-default)]">
                    <button
                      onClick={handleCreateTicket}
                      disabled={isSubmittingCreate || isUploadingDraftAttachment}
                      className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-xl text-xs font-black uppercase tracking-widest shadow-lg transition-all disabled:opacity-60"
                    >
                      {isSubmittingCreate ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                      Criar chamado
                    </button>
                  </div>
                ) : !isCompanyUser && (
                  <div className="flex items-center gap-2 pr-3 border-r border-[var(--border-default)]">
                    {!assigneeId && (
                      <button
                        onClick={handleTakeTicket}
                        className="px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-xl text-xs font-black uppercase tracking-widest shadow-lg shadow-amber-100 transition-all"
                      >
                        Assumir
                      </button>
                    )}
                    <button
                      onClick={() => flushTicketSave()}
                      className="flex items-center gap-2 px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-xl text-xs font-black uppercase tracking-widest shadow-lg shadow-indigo-100 transition-all"
                    >
                      <Save size={16} />
                      Salvar
                    </button>
                    {saveStatus === 'saving' && (
                      <span className="flex items-center gap-1.5 text-[10px] font-bold text-[var(--text-tertiary)]">
                        <Loader2 size={12} className="animate-spin" /> Salvando...
                      </span>
                    )}
                    {saveStatus === 'saved' && (
                      <span className="flex items-center gap-1.5 text-[10px] font-bold text-[var(--text-success)] animate-in fade-in">
                        <Check size={12} /> Salvo
                      </span>
                    )}
                  </div>
                )}
                <div className="flex items-center gap-1">
                  {!isCreating && (
                  <div ref={actionsMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setIsActionsMenuOpen(v => !v)}
                      aria-haspopup="menu"
                      aria-expanded={isActionsMenuOpen}
                      aria-label="Mais ações do chamado"
                      title="Mais ações"
                      className="p-2 hover:bg-[var(--border-default)] rounded-xl transition-all text-[var(--text-tertiary)]"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                    {isActionsMenuOpen && (
                      <div role="menu" className="absolute right-0 top-full mt-1 z-[125] w-60 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-xl p-1">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => { setIsActionsMenuOpen(false); handleCopyTicketLink(); }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-pill)]"
                        >
                          <Link2 size={15} aria-hidden /> Copiar link do chamado
                        </button>
                        {!isCompanyUser && canDuplicateTicket && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={isDuplicatingTicket}
                            onClick={() => { setIsActionsMenuOpen(false); setIsDuplicateConfirmOpen(true); }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-pill)] disabled:opacity-50"
                          >
                            {isDuplicatingTicket ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Copy size={15} aria-hidden />} Duplicar chamado
                          </button>
                        )}
                        {!isCompanyUser && canMergeTicket && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setIsActionsMenuOpen(false); setIsMergeOpen(true); }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm text-[var(--text-primary)] hover:bg-[var(--surface-pill)]"
                          >
                            <GitMerge size={15} aria-hidden /> Mesclar chamado
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  )}
                  <button onClick={() => setIsFocused(!isFocused)} className="p-2 hover:bg-[var(--border-default)] rounded-xl transition-all text-[var(--text-tertiary)]">
                    {isFocused ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
                  </button>
                  <button onClick={handleRequestClose} className="p-2 hover:bg-[var(--surface-danger)] rounded-xl transition-all text-[var(--text-tertiary)] hover:text-[var(--text-danger)]">
                    <X size={18} />
                  </button>
                </div>
              </div>
            </div>

            {/* Linha de criação — data + quem criou (ticket.createdBy é o
                autor de verdade, gravado no INSERT; nunca editável). */}
            <div className="px-8 pb-2 -mt-1">
              {isCreating ? (
                <span className="text-[10px] font-medium text-[var(--text-tertiary)]">
                  Preencha os dados e clique em <strong>Criar chamado</strong>. Nada é gravado antes disso.
                </span>
              ) : (
              <span className="text-[14px] font-medium text-[var(--text-tertiary)]">
                Criado em <ClientTime date={ticket.createdAt} showDate showTime />
                {ticket.createdBy && (
                  <> · por {allUsers.find(u => u.id === ticket.createdBy)?.name || 'Usuário removido'}</>
                )}
              </span>
              )}
            </div>

            {/* Linha 2: status do chamado (linha própria, sem disputar espaço com os botões) */}
            {!isCompanyUser && (
              <div className="px-8 pb-3">
                {statuses.length > 0 ? (
                  <div className="inline-flex bg-[var(--surface-pill)] p-0.5 rounded-lg">
                    {statuses.filter(s => !s.parentStatusId).map((s) => {
                      const children = statuses.filter(c => c.parentStatusId === s.id);
                      const isOpen = openSubStatusMenuFor === s.id;
                      const isActive = ticketStatus === s.label;
                      return (
                        <div
                          key={s.id}
                          className="relative"
                          onMouseEnter={() => { if (children.length > 0) setOpenSubStatusMenuFor(s.id); }}
                          onMouseLeave={() => setOpenSubStatusMenuFor(prev => prev === s.id ? null : prev)}
                        >
                          <button
                            disabled={!canChangeStatus}
                            onClick={() => {
                              setTicketStatus(s.label as any);
                              setTicketSubStatus(null);
                              scheduleTicketSave({ status: s.label as any, subStatus: null });
                              if (children.length > 0) {
                                setOpenSubStatusMenuFor(prev => prev === s.id ? null : s.id);
                              }
                            }}
                            title={canChangeStatus ? undefined : 'Você não tem permissão para alterar o status deste chamado.'}
                            className={cn(
                              "px-3 py-1 text-[10px] font-semibold uppercase rounded-md transition-all whitespace-nowrap",
                              isActive ? "bg-[var(--surface-card)] text-[var(--accent-text)] shadow-sm" : "text-[var(--text-tertiary)] hover:bg-[var(--border-default)]/50",
                              !canChangeStatus && "opacity-50 cursor-not-allowed hover:bg-transparent"
                            )}
                          >
                            {s.label}
                            {isActive && ticketSubStatus && <span className="opacity-70 normal-case"> · {ticketSubStatus}</span>}
                          </button>

                          {isOpen && children.length > 0 && (
                            <div className="absolute left-0 top-full pt-1 z-20 min-w-[160px]">
                            <div className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-xl shadow-xl p-1">
                              {isActive && ticketSubStatus && (
                                <button
                                  disabled={!canChangeStatus}
                                  onClick={() => {
                                    setTicketSubStatus(null);
                                    scheduleTicketSave({ status: s.label as any, subStatus: null });
                                    setOpenSubStatusMenuFor(null);
                                  }}
                                  className={cn(
                                    "w-full text-left px-3 py-1.5 text-[10px] font-semibold uppercase rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] transition-all",
                                    !canChangeStatus && "opacity-50 cursor-not-allowed hover:bg-transparent"
                                  )}
                                >
                                  Nenhum
                                </button>
                              )}
                              {children.map(child => (
                                <button
                                  key={child.id}
                                  disabled={!canChangeStatus}
                                  onClick={() => {
                                    setTicketStatus(s.label as any);
                                    setTicketSubStatus(child.label);
                                    scheduleTicketSave({ status: s.label as any, subStatus: child.label });
                                    setOpenSubStatusMenuFor(null);
                                  }}
                                  className={cn(
                                    "w-full text-left px-3 py-1.5 text-[10px] font-semibold uppercase rounded-lg transition-all whitespace-nowrap",
                                    isActive && ticketSubStatus === child.label ? "bg-[var(--surface-pill)] text-[var(--accent-text)]" : "text-[var(--text-secondary)] hover:bg-[var(--surface-pill)]",
                                    !canChangeStatus && "opacity-50 cursor-not-allowed hover:bg-transparent"
                                  )}
                                >
                                  {child.label}
                                </button>
                              ))}
                            </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[var(--surface-pill)] animate-pulse">
                    <div className="w-9 h-3 rounded bg-[var(--border-default)]" />
                    <div className="w-9 h-3 rounded bg-[var(--border-default)]" />
                    <div className="w-9 h-3 rounded bg-[var(--border-default)]" />
                  </div>
                )}
              </div>
            )}
            {!isCompanyUser && canChangeStatus && hasPermission(Permission.INTERNAL_TICKETS_EDIT)
              && openLinkedInternal.length > 0 && !isClosedTicketStatus((lastSavedRef.current || ticket).status) && (
              <label className="mx-8 mb-3 flex items-center gap-2 text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer select-none w-fit">
                <input
                  type="checkbox"
                  checked={closeLinkedInternal}
                  onChange={(e) => setCloseLinkedInternal(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                {openLinkedInternal.length === 1
                  ? `Ao concluir este chamado, fechar também o ticket interno vinculado (${openLinkedInternal[0].id})`
                  : `Ao concluir este chamado, fechar também os ${openLinkedInternal.length} tickets internos vinculados`}
              </label>
            )}
            {ticket.mergedIntoId && (
              <div className="mx-8 mb-3 px-3 py-2 rounded-xl bg-[var(--surface-pill)] border border-[var(--border-default)] flex items-center gap-2 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)]">
                <GitMerge size={13} />
                Este chamado foi mesclado no chamado #{String(mergedIntoTicketNumber ?? '').padStart(4, '0')}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto">
            {/* Title Large */}
            <div className="px-8 py-8 space-y-6">
               {/* Botão de copiar logo depois do fim do título (2026-11-25): o
                   campo tem a largura do texto — um espelho invisível com a
                   mesma fonte define a largura, e o input ocupa a mesma célula. */}
               <div className="flex items-start gap-1 min-w-0">
               <div className="inline-grid min-w-0 max-w-full -mx-2" style={{ gridTemplateColumns: 'minmax(0, max-content)' }}>
               {!isCustomer && hasPermission(Permission.TICKETS_READ) ? (
                 <>
                 <span aria-hidden className="invisible whitespace-pre overflow-hidden [grid-area:1/1] text-3xl font-black tracking-tight leading-tight border border-transparent px-2 pr-6">
                   {ticketTitle || (isCreating ? 'Título do chamado' : ' ')}
                 </span>
                 <input
                   value={ticketTitle}
                   autoFocus={isCreating && !ticketTitle}
                   placeholder={isCreating ? 'Título do chamado' : undefined}
                   onChange={(e) => setTicketTitle(e.target.value)}
                   onBlur={() => {
                     if (isCreating) return;
                     if (!ticketTitle.trim()) {
                       setTicketTitle(ticket.title);
                       return;
                     }
                     flushTicketSave({ title: ticketTitle });
                   }}
                   onKeyDown={(e) => {
                     if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                     if (e.key === 'Escape') { setTicketTitle(ticket.title); (e.target as HTMLInputElement).blur(); }
                   }}
                   className="w-full [grid-area:1/1] text-3xl font-black text-[var(--text-primary)] tracking-tight leading-tight bg-transparent border border-transparent rounded-lg px-2 hover:border-[var(--border-default)] focus:border-[var(--accent)] focus:outline-none transition-colors"
                 />
                 </>
               ) : (
                 <h1 className="px-2 text-3xl font-black text-[var(--text-primary)] tracking-tight leading-tight">{ticket.title}</h1>
               )}
               </div>
               {!isCreating && (
                 <button
                   type="button"
                   onClick={handleCopyNumberAndTitle}
                   title="Copiar número e título"
                   aria-label="Copiar número e título do chamado"
                   className="mt-2 p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-pill)] shrink-0"
                 >
                   <Copy size={18} />
                 </button>
               )}
               </div>

               {/* Avaliação do chamado pelo cliente — aparece só quando existe. */}
               {ticketEvaluation && (
                 <div className={cn(
                   'rounded-xl border p-4 flex items-start gap-3',
                   ticketEvaluation.rating === 'good'
                     ? 'bg-[var(--surface-success)] border-[var(--text-success)]/20'
                     : 'bg-[var(--surface-danger)] border-[var(--text-danger)]/20'
                 )}>
                   {ticketEvaluation.rating === 'good'
                     ? <ThumbsUp size={18} className="text-[var(--text-success)] shrink-0 mt-0.5" />
                     : <ThumbsDown size={18} className="text-[var(--text-danger)] shrink-0 mt-0.5" />}
                   <div className="min-w-0">
                     <p className={cn('text-xs font-black uppercase tracking-widest', ticketEvaluation.rating === 'good' ? 'text-[var(--text-success)]' : 'text-[var(--text-danger)]')}>
                       Avaliação do cliente: {ticketEvaluation.rating === 'good' ? 'Bom' : 'Ruim'}
                       {ticketEvaluation.customerName && <span className="font-medium normal-case tracking-normal"> · {ticketEvaluation.customerName}</span>}
                     </p>
                     {ticketEvaluation.comment && (
                       <p className="text-sm text-[var(--text-secondary)] mt-1">{ticketEvaluation.comment}</p>
                     )}
                   </div>
                 </div>
               )}

               {/* Grid Info (Odoo style) */}
               {!isCustomer && hasPermission(Permission.TICKETS_READ) && (
                 <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-12 gap-y-4">
                    {/* Column 1 */}
                    <div className="space-y-3">
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Fila{isCreating && <span className="text-[var(--text-danger)]"> *</span>}</span>
                          <StyledSelect
                            value={mainQueue}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMainQueue(val);
                              scheduleTicketSave({ queueId: val });
                            }}
                            className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 cursor-pointer hover:bg-[var(--surface-card)] transition-all"
                          >
                            <option value="">Sem fila</option>
                            {queues.map(q => (
                              <option key={q.id} value={q.id}>{q.name}</option>
                            ))}
                          </StyledSelect>
                       </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Tipo{isCreating && <span className="text-[var(--text-danger)]"> *</span>}</span>
                          <StyledSelect
                            value={mainRequestType}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMainRequestType(val);
                              scheduleTicketSave({ requestTypeId: val });
                            }}
                            className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 cursor-pointer hover:bg-[var(--surface-card)] transition-all"
                          >
                            <option value="">Sem tipo de solicitação</option>
                            {selectableOptions(requestTypes, mainRequestType).map(rt => (
                              <option key={rt.id} value={rt.id}>
                                {rt.label}{rt.isArchived ? ' (arquivado)' : ''}
                              </option>
                            ))}
                          </StyledSelect>
                       </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Produto{isCreating && <span className="text-[var(--text-danger)]"> *</span>}</span>
                          <StyledSelect
                            value={mainProduct}
                            onChange={(e) => {
                              const val = e.target.value;
                              setMainProduct(val);
                              scheduleTicketSave({ productId: val });
                            }}
                            className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 cursor-pointer hover:bg-[var(--surface-card)] transition-all"
                          >
                            <option value="">Sem produto</option>
                            {selectableOptions(products, mainProduct).map(p => (
                              <option key={p.id} value={p.id}>
                                {p.label}{p.isArchived ? ' (arquivado)' : ''}
                              </option>
                            ))}
                          </StyledSelect>
                       </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Responsável</span>
                          <div className="flex items-center gap-2">
                             {/* A foto fica fora do <select> porque <option>
                                 não aceita imagem — ela acompanha o valor
                                 selecionado, do mesmo jeito que aparece no
                                 card do chamado. */}
                             <UserAvatar
                               name={analysts.find(a => a.id === assigneeId)?.name}
                               thumbUrl={analysts.find(a => a.id === assigneeId)?.avatarThumbUrl}
                               size={22}
                             />
                             {hasPermission(Permission.TICKETS_ASSIGN) ? (
                               <StyledSelect
                                 value={assigneeId}
                                 onChange={(e) => {
                                   const val = e.target.value;
                                   setAssigneeId(val);
                                   if (val && val === currentUser?.id) suppressTicketAssignedNotification(ticket.id);
                                   scheduleTicketSave({ assigneeId: val });
                                 }}
                                 className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 cursor-pointer hover:bg-[var(--surface-card)] transition-all"
                               >
                                 <option value="">Não atribuído</option>
                                 {assignableAnalysts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                               </StyledSelect>
                             ) : (
                               <span className="text-sm font-bold text-[var(--text-secondary)]">
                                 {analysts.find(a => a.id === assigneeId)?.name || 'Não atribuído'}
                               </span>
                             )}
                          </div>
                       </div>

<div className="flex items-start gap-4">
                           <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Vencimento</span>
                           <div className="flex flex-col">
                             {(() => {
                               // Única fórmula de Vencimento do projeto (lib/sla.ts,
                               // getTicketSlaStatus) — mesma usada na lista de
                               // chamados, pra nunca mais divergir entre as duas
                               // telas (achado do usuário, 2026-10-16: aqui dentro
                               // chegou a existir cálculo em horas CORRIDAS,
                               // enquanto a lista já usava horas ÚTEIS).
                               const { limit, isOverdue } = getTicketSlaStatus(ticket.createdAt, mainPriority, priorities, undefined, isTicketSlaExempt(ticketSubStatus, statusesQuery.data));
                               const overdue = isOverdue && !isClosedTicketStatus(ticketStatus);
                               return (
                                 <>
                                   <span className={cn("text-sm font-bold", overdue ? "text-[var(--text-danger)]" : "text-[var(--text-secondary)]")}>
                                     {limit ? limit.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '---'}
                                   </span>
                                   {overdue && (
                                     <span className="text-[10px] font-semibold text-[var(--text-danger)] uppercase tracking-tight">Prazo ultrapassado</span>
                                   )}
                                 </>
                               );
                             })()}
                           </div>
                        </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Prioridade</span>
                          <div className="flex items-center gap-0.5 pt-0.5" title={priorityStarsTitle(PRIORITY_LEVEL_LABELS.indexOf(mainPriority as any) + 1)}>
                             {PRIORITY_STAR_SLOTS.map((star) => {
                               // 3 estrelas (2026-12-03): Baixa = 0 ... Urgente = 3, ver lib/priority-stars.ts.
                               const currentLevel = PRIORITY_LEVEL_LABELS.indexOf(mainPriority as any) + 1;
                               const currentStars = starsForPriorityLevel(currentLevel);

                               return (
                                <button
                                  key={star}
                                  type="button"
                                  aria-label={`Prioridade: ${PRIORITY_LEVEL_LABELS[priorityLevelAfterStarClick(currentLevel, star) - 1]}`}
                                  onClick={() => {
                                    const nextLabel = PRIORITY_LEVEL_LABELS[priorityLevelAfterStarClick(currentLevel, star) - 1];
                                    if (nextLabel === mainPriority) return;

                                    setMainPriority(nextLabel);
                                    scheduleTicketSave({ priority: nextLabel as any });
                                  }}
                                  className="hover:scale-110 transition-all focus:outline-none"
                                >
                                  <Star 
                                    size={14} 
                                    className={cn(
                                      "transition-colors",
                                      star <= currentStars ? "fill-amber-400 text-[var(--text-warning)]" : "text-slate-200"
                                    )} 
                                  />
                                </button>
                               );
                             })}
                          </div>
                       </div>
                    </div>

                    {/* Column 2 */}
                    <div className="space-y-3">
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Cliente{isCreating && <span className="text-[var(--text-danger)]"> *</span>}</span>
                          <StyledSelect 
                             value={companyId}
                             onChange={(e) => {
                               const val = e.target.value;
                               setCompanyId(val);
                               let newCustomerId = customerId;
                               const currentCustomer = allUsers.find(u => u.id === customerId);
                               if (val && currentCustomer && currentCustomer.companyId !== val) {
                                 newCustomerId = '';
                                 setCustomerId('');
                               }
                               scheduleTicketSave({ companyId: val, customerId: newCustomerId });
                             }}
                             className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 cursor-pointer hover:bg-[var(--surface-card)] transition-all"
                          >
                             <option value="">Selecione uma empresa</option>
                             {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </StyledSelect>
                       </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Contato{isCreating && <span className="text-[var(--text-danger)]"> *</span>}</span>
<StyledSelect 
                              value={customerId || ''}
                              onChange={(e) => {
                               const val = e.target.value;
                               if (val === NEW_EMPLOYEE_OPTION) {
                                 setIsNewEmployeeOpen(true);
                                 return;
                               }
                               setCustomerId(val);
                               // Na abertura, o contato também passa a
                               // acompanhar o chamado (era assim no formulário).
                               if (isCreating && val) setEmployeeIds(prev => (prev.includes(val) ? prev : [...prev, val]));
                               scheduleTicketSave({ customerId: val });
                             }}
                              disabled={isCreating && !companyId}
                             className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 cursor-pointer hover:bg-[var(--surface-card)] transition-all"
                          >
                             <option value="">Selecione um contato</option>
                             {isCreating && companyId && <option value={NEW_EMPLOYEE_OPTION}>+ Criar novo funcionário</option>}
                             {allUsers
                               // Cliente também é contato válido, não só Funcionário — achado
                               // 2026-11-05 (chamado #6412): empresa sem nenhum Funcionário
                               // cadastrado (só a conta "Cliente") nunca aparecia aqui.
                               .filter(u => (u.role === UserRole.EMPLOYEE || u.role === UserRole.CUSTOMER) && (!companyId || u.companyId === companyId))
                               .map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                          </StyledSelect>
                       </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Telefone</span>
                          <span className="text-sm font-medium text-[var(--text-tertiary)]">{allUsers.find(u => u.id === customerId)?.phone || 'Não informado'}</span>
                       </div>
                       <div className="flex items-start gap-4">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Colaboradores</span>
                          <div className="flex flex-col gap-2 flex-1">
                             <div className="flex flex-wrap gap-1">
                                {employeeIds.map(empId => {
                                   const emp = allUsers.find(u => u.id === empId);
                                   return (
                                      <span key={empId} className="inline-flex items-center gap-1 px-2 py-0.5 bg-[var(--surface-pill)] text-[var(--text-secondary)] rounded text-[10px] font-bold">
                                         {emp?.name}
                                         <button 
                                           onClick={() => {
                                              const next = employeeIds.filter(id => id !== empId);
                                              setEmployeeIds(next);
                                              scheduleTicketSave({ employeeIds: next });
                                           }}
                                           className="hover:text-[var(--text-danger)]"
                                         >
                                            <X size={10} />
                                         </button>
                                      </span>
                                   );
                                })}
                             </div>
                             <StyledSelect 
                                onChange={(e) => {
                                   if (!e.target.value) return;
                                   if (!employeeIds.includes(e.target.value)) {
                                      const next = [...employeeIds, e.target.value];
                                      setEmployeeIds(next);
                                      scheduleTicketSave({ employeeIds: next });
                                   }
                                   e.target.value = "";
                                }}
                                className="text-[10px] font-semibold uppercase text-[var(--accent-text)] bg-transparent border-none outline-none cursor-pointer hover:underline"
                             >
                                <option value="">+ Adicionar</option>
                                {allUsers
                                  // Escopado pela empresa do CHAMADO (companyId), não a lista inteira —
                                  // achado 2026-09-30: mostrava funcionário de qualquer empresa-cliente,
                                  // não só da empresa selecionada aqui. Cliente também entra (achado
                                  // 2026-11-05, #6412): empresa só com a conta "Cliente", sem nenhum
                                  // Funcionário, não tinha ninguém pra adicionar.
                                  .filter(u => (u.role === UserRole.EMPLOYEE || u.role === UserRole.CUSTOMER) && u.companyId === companyId && !employeeIds.includes(u.id))
                                  .map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                             </StyledSelect>
                          </div>
                       </div>
                       <div className="flex items-start gap-4 pt-1">
                          <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Marcadores</span>
<input 
                              value={mainTags.join(', ')}
                              onChange={(e) => setMainTags(e.target.value.split(',').map(s => s.trim()).filter(s => !!s))}
                              onBlur={() => scheduleTicketSave({})}
                              placeholder="tags..."
                              className="text-sm font-bold text-[var(--text-secondary)] bg-transparent border-none outline-none focus:ring-2 focus:ring-[var(--accent)]/10 rounded px-1 -ml-1 flex-1 hover:bg-[var(--surface-card)] transition-all"
                           />
                       </div>
                    </div>
                 </div>
               )}

               {isCompanyUser && (
                  <div className="flex items-start gap-4">
                     <span className="text-[11px] font-semibold uppercase text-[var(--text-tertiary)] w-24 pt-0.5">Status</span>
                     <span className="text-sm font-bold text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-0.5 rounded uppercase tracking-tighter">{getCustomerStatusLabel(ticket.status)}</span>
                  </div>
               )}

               {/* Tabs Layout */}
               <div className="mt-12 border-t border-[var(--border-default)]">
                  <div className="flex border-b border-[var(--border-default)]">
                     {hasPermission(Permission.TICKETS_READ) && (
                       <button 
                         onClick={() => setActiveTab('description')}
                         className={cn(
                           "px-6 py-3 text-[11px] font-semibold uppercase tracking-widest border-b-2 transition-all",
                           activeTab === 'description' ? "border-[var(--accent)] text-[var(--accent-text)]" : "border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                         )}
                       >
                         Descrição
                       </button>
                     )}
{!isCreating && currentUser?.role !== UserRole.EMPLOYEE && hasPermission(Permission.INTERNAL_TICKETS_VIEW) && (
                       <button 
                         onClick={() => setActiveTab('internal')}
                         className={cn(
                           "px-6 py-3 text-[11px] font-semibold uppercase tracking-widest border-b-2 transition-all flex items-center gap-2",
                           activeTab === 'internal' ? "border-[var(--text-warning-strong)] text-[var(--text-warning)]" : "border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                         )}
                       >
                         <Lock size={12} /> Ticket Interno
                       </button>
                     )}
                      {!isCreating && (
                      <button
                        onClick={() => setActiveTab('history')}
                        className={cn(
                          "relative px-4 py-3 border-b-2 transition-all flex items-center justify-center",
                          activeTab === 'history' ? "border-slate-500 text-[var(--text-secondary)] bg-[var(--surface-card)]/50" : "border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                        )}
                        title="Histórico de alterações"
                      >
                        <History size={16} />
                        {hasNewHistoryLog && (
                          <span className="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                        )}
                      </button>
                      )}
                      <button 
                        onClick={() => setActiveTab('attachments')}
                        className={cn(
                          "px-6 py-3 text-[11px] font-semibold uppercase tracking-widest border-b-2 transition-all flex items-center gap-2",
                          activeTab === 'attachments' ? "border-[var(--accent)] text-[var(--accent-text)]" : "border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                        )}
                      >
                        <Paperclip size={12} /> {(isCreating ? draftAttachments.length : allAttachments.length) > 0 && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />} Anexos
                      </button>
                      {!isCreating && (ticket.chatSessionId || justLinkedSession || canLinkChat) && (
                        <button
                          onClick={() => { setActiveTab('chat'); loadLinkedSessions(); }}
                          className={cn(
                            "px-6 py-3 text-[11px] font-semibold uppercase tracking-widest border-b-2 transition-all flex items-center gap-2",
                            activeTab === 'chat' ? "border-[var(--accent)] text-[var(--accent-text)]" : "border-transparent text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                          )}
                        >
                          <MessageCircle size={12} /> Conversa
                        </button>
                      )}
                  </div>

                  {/* Tab Content */}
                  <div className="py-8">
                     {activeTab === 'description' && (
                       <div className="space-y-4">
<div className="flex items-center justify-between">
                              <h3 className="text-xs font-black uppercase text-[var(--text-tertiary)] tracking-widest">Descrição do Chamado</h3>
                              {!isCreating && currentUser?.role !== UserRole.EMPLOYEE && (
                                <button
                                  onClick={() => isEditingDescription ? saveMainTicketDescription() : setIsEditingDescription(true)}
                                  className="text-xs font-black text-[var(--accent-text)] uppercase hover:underline"
                                >
                                  {isEditingDescription ? 'Salvar' : 'Editar'}
                                </button>
                              )}
                           </div>
                           {isEditingDescription ? (
                             <RichEditor toolbar="basic" content={ticketDescription} onChange={setTicketDescription} minHeight="300px" />
                           ) : (
                             <div className="rich-html text-sm font-medium text-[var(--text-secondary)] leading-relaxed prose prose-sm max-w-none prose-p:my-2 prose-img:rounded-xl prose-img:border" dangerouslySetInnerHTML={{ __html: linkifyPlainUrls(preserveBlankLines(ticketDescription)) }} />
                           )}
                       </div>
                     )}

                     {activeTab === 'attachments' && !isCreating && (
                        <div className="animate-in fade-in slide-in-from-bottom-2 duration-300">
                           <AttachmentGallery attachments={allAttachments} />
                        </div>
                      )}

                     {activeTab === 'attachments' && isCreating && (
                        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                          <div
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => { e.preventDefault(); handleDraftFiles(e.dataTransfer.files); }}
                            onClick={() => draftFileInputRef.current?.click()}
                            className="cursor-pointer rounded-xl border-2 border-dashed border-[var(--border-default)] hover:border-[var(--accent)] p-6 text-center transition-colors"
                          >
                            {isUploadingDraftAttachment ? (
                              <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-tertiary)]"><Loader2 size={14} className="animate-spin" /> Enviando anexo...</span>
                            ) : (
                              <span className="text-xs font-semibold text-[var(--text-tertiary)]">Clique ou arraste arquivos para anexar ao chamado</span>
                            )}
                            <input
                              ref={draftFileInputRef}
                              type="file"
                              multiple
                              className="hidden"
                              onChange={(e) => { handleDraftFiles(e.target.files); e.target.value = ''; }}
                            />
                          </div>
                          {draftAttachments.length > 0 && (
                            <div className="flex flex-wrap gap-2">
                              {draftAttachments.map(att => (
                                <span key={att.id} className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--surface-pill)] text-xs font-semibold text-[var(--text-secondary)]">
                                  <Paperclip size={12} /> {att.name}
                                  <button onClick={() => setDraftAttachments(prev => prev.filter(a => a.id !== att.id))} className="hover:text-[var(--text-danger)]" title="Remover anexo">
                                    <X size={12} />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {activeTab === 'chat' && (
                        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                          <div className="flex items-center justify-between gap-3">
                            <h3 className="text-xs font-black uppercase text-[var(--text-tertiary)] tracking-widest">
                              {linkedSessions && linkedSessions.length > 0
                                ? `${linkedSessions.length} Conversa${linkedSessions.length > 1 ? 's' : ''} Vinculada${linkedSessions.length > 1 ? 's' : ''}`
                                : 'Conversas Vinculadas'}
                            </h3>
                            {canLinkChat && (
                              <button
                                onClick={() => setIsLinkSessionOpen(true)}
                                className="inline-flex items-center gap-2 px-3 py-1.5 bg-[var(--surface-card)] border-2 border-[var(--border-default)] text-[var(--text-primary)] rounded-xl text-[10px] font-semibold uppercase tracking-widest hover:border-[var(--accent)]/40 hover:bg-[var(--surface-pill)] transition-all shrink-0"
                              >
                                <Link2 size={12} /> Vincular conversa
                              </button>
                            )}
                          </div>
                          {isLoadingLinkedSessions ? (
                            <p className="text-sm text-[var(--text-tertiary)] font-medium">Carregando...</p>
                          ) : !linkedSessions ? (
                            <p className="text-sm text-[var(--text-tertiary)] font-medium">Não foi possível carregar as conversas vinculadas.</p>
                          ) : linkedSessions.length === 0 ? (
                            <p className="text-sm text-[var(--text-tertiary)] font-medium">
                              Nenhuma conversa vinculada a este chamado.{canLinkChat ? ' Use "Vincular conversa" para associar uma.' : ''}
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {linkedSessions.map(s => {
                                const channelLabel = s.channel === 'pyvon' ? 'WhatsApp (Pyvon)' : s.channel === 'whatsapp_baileys' ? 'WhatsApp (não-oficial)' : s.channel === 'widget' ? 'Portal (chat)' : null;
                                const isOpening = isLoadingChatSession && openedSessionId === s.id;
                                return (
                                  // Era um <button> só — virou <div role="button"> porque agora
                                  // precisa de um botão de VERDADE aninhado dentro ("Iniciar
                                  // conversa"), e <button> dentro de <button> é inválido/quebra o
                                  // clique. Teclado continua funcionando (Enter/Espaço abrem).
                                  <div
                                    key={s.id}
                                    role="button"
                                    tabIndex={isLoadingChatSession ? -1 : 0}
                                    onClick={() => { if (!isLoadingChatSession) openLinkedSession(s.id); }}
                                    onKeyDown={(e) => {
                                      if ((e.key === 'Enter' || e.key === ' ') && !isLoadingChatSession) {
                                        e.preventDefault();
                                        openLinkedSession(s.id);
                                      }
                                    }}
                                    className={cn(
                                      "w-full text-left p-4 bg-[var(--surface-card)] border border-[var(--border-default)] rounded-2xl hover:border-[var(--accent)]/50 hover:bg-[var(--surface-pill)] transition-all flex items-center justify-between gap-3 cursor-pointer",
                                      isLoadingChatSession && "opacity-60 pointer-events-none"
                                    )}
                                  >
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        {s.conversationNumber ? (
                                          <span className="text-[10px] font-black text-[var(--accent-text)]">Conversa #{String(s.conversationNumber).padStart(4, '0')}</span>
                                        ) : null}
                                        <span className={cn(
                                          "text-[9px] font-bold uppercase px-2 py-0.5 rounded-full",
                                          s.status === 'closed' ? "bg-[var(--surface-pill)] text-[var(--text-tertiary)]" : "bg-[var(--surface-success)] text-[var(--text-success)]"
                                        )}>
                                          {s.status === 'closed' ? 'Encerrada' : 'Em andamento'}
                                        </span>
                                        {channelLabel && <span className="text-[10px] font-semibold text-[var(--text-tertiary)]">{channelLabel}</span>}
                                      </div>
                                      <p className="text-sm font-bold text-[var(--text-primary)] mt-1 truncate">{s.customerName || 'Cliente'}</p>
                                      <p className="text-[10px] text-[var(--text-tertiary)] font-medium mt-0.5">
                                        <ClientTime date={s.startedAt} showDate /> · {s.messageCount} mensagem{s.messageCount === 1 ? '' : 's'}{s.assigneeName ? ` · com ${s.assigneeName}` : ''}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0">
                                      {hasPermission(Permission.OUTSIDE_QUEUE_VIEW) && s.customerPhone && (
                                        <button
                                          type="button"
                                          onClick={(e) => { e.stopPropagation(); handleStartConversation(s.customerPhone, s.customerName); }}
                                          title="Iniciar nova conversa com este contato"
                                          className="p-1.5 text-[var(--text-tertiary)] hover:text-[var(--accent-text)] hover:bg-[var(--surface-pill)] rounded-lg transition-all"
                                        >
                                          <MessageCircle size={14} />
                                        </button>
                                      )}
                                      {isOpening
                                        ? <Loader2 size={16} className="animate-spin text-[var(--accent-text)]" />
                                        : <span className="text-[10px] font-black uppercase tracking-widest text-[var(--accent-text)]">Abrir →</span>}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {canLinkChat && (
                        <LinkSessionToTicketModal
                          isOpen={isLinkSessionOpen}
                          onClose={() => setIsLinkSessionOpen(false)}
                          ticketId={ticket.id}
                          onLinked={handleSessionLinked}
                        />
                      )}

                      {startConversationTarget && (
                        <StartWhatsAppConversationModal
                          isOpen={!!startConversationTarget}
                          onClose={() => setStartConversationTarget(null)}
                          defaultPhone={startConversationTarget.phone}
                          defaultName={startConversationTarget.name}
                          onSuccess={(sessionId) => {
                            // Mesmo caminho de "Iniciar conversa" em Empresas/Histórico de
                            // Conversas: abre a conversa nova no chat flutuante por cima.
                            setActiveOmniChatId(sessionId);
                            setIsOmniChatOpen(true);
                            setStartConversationTarget(null);
                          }}
                        />
                      )}

                      {openedSessionId && typeof document !== 'undefined' && createPortal(
                        <div className="fixed inset-0 z-[500] flex items-center justify-center p-4">
                          <div className="absolute inset-0 bg-slate-900/60" onClick={closeLinkedSession} />
                          <div className="relative bg-[var(--surface-card)] w-full max-w-2xl max-h-[88vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden border border-[var(--border-default)]">
                            <div className="p-5 border-b border-[var(--border-default)] flex items-start justify-between gap-4 shrink-0">
                              <div className="min-w-0">
                                <h3 className="text-sm font-black uppercase tracking-tight text-[var(--text-primary)] truncate">
                                  {linkedSessions?.find(s => s.id === openedSessionId)?.conversationNumber
                                    ? `Conversa #${String(linkedSessions?.find(s => s.id === openedSessionId)?.conversationNumber).padStart(4, '0')}`
                                    : 'Conversa'}
                                  {chatSessionData?.session.customerName ? ` · ${chatSessionData.session.customerName}` : ''}
                                </h3>
                                {chatSessionData && (
                                  <p className="text-[10px] text-[var(--text-tertiary)] font-medium mt-0.5">
                                    Iniciada em <ClientTime date={chatSessionData.session.startedAt} showDate />
                                  </p>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {chatSessionData?.session.customerPhone && hasPermission(Permission.OUTSIDE_QUEUE_VIEW) && (
                                  <button
                                    type="button"
                                    onClick={() => handleStartConversation(chatSessionData.session.customerPhone, chatSessionData.session.customerName)}
                                    title="Iniciar nova conversa com este contato"
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:text-[var(--accent-text)] hover:bg-[var(--surface-pill)] rounded-lg transition-all"
                                  >
                                    <MessageCircle size={13} /> Iniciar conversa
                                  </button>
                                )}
                                <button onClick={closeLinkedSession} title="Fechar (Esc)" className="p-1.5 text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] transition-colors">
                                  <X size={18} />
                                </button>
                              </div>
                            </div>
                            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3 bg-[var(--surface-page)]">
                              {isLoadingChatSession || !chatSessionData ? (
                                <p className="text-sm text-[var(--text-tertiary)] font-medium flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Carregando conversa...</p>
                              ) : chatSessionData.messages.length === 0 ? (
                                <p className="text-sm text-[var(--text-tertiary)] font-medium">Esse atendimento não tem mensagens registradas.</p>
                              ) : (
                                chatSessionData.messages.map(m => (
                                  <div key={m.id} className="p-4 bg-[var(--surface-card)] border border-[var(--border-default)] rounded-2xl">
                                    <div className="flex items-center justify-between mb-1">
                                      <span className="text-[11px] font-black uppercase text-[var(--text-secondary)]">{m.senderName || 'Cliente'}</span>
                                      <span className="text-[10px] text-[var(--text-tertiary)] font-semibold">
                                        <ClientTime date={m.timestamp} />
                                      </span>
                                    </div>
                                    <p className="text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap break-words">{m.text}</p>
                                    <ChatAttachmentList attachments={m.attachments || []} />
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        </div>,
                        document.body
                      )}

                      {activeTab === 'internal' && (
                       <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
                          <div className="flex items-center justify-between">
                             <h3 className="text-xs font-black uppercase text-[var(--text-tertiary)] tracking-widest">
                                {internalTickets.length > 0 ? `${internalTickets.length} Ticket${internalTickets.length > 1 ? 's' : ''} Interno${internalTickets.length > 1 ? 's' : ''} Vinculado${internalTickets.length > 1 ? 's' : ''}` : 'Nenhum Ticket Interno Vinculado'}
                             </h3>
                             <div className="flex items-center gap-2">
                                <button
                                  onClick={() => setShowLinkModal(true)}
                                  className="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] transition-all"
                                >
                                  Vincular Existente
                                </button>
                                <button
                                  onClick={() => { resetCreateForm(); setShowCreatePanel(true); }}
                                  className="px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest bg-[var(--text-warning-strong)] text-white hover:bg-[var(--accent-warning-hover)] transition-all"
                                >
                                  + Criar Novo
                                </button>
                             </div>
                          </div>

                          {internalTickets.length === 0 && !showCreatePanel && (
                            <div className="text-center py-16 border-2 border-dashed border-[var(--border-default)] rounded-3xl">
                               <Lock className="mx-auto text-slate-200 mb-3" size={40} />
                               <p className="text-sm font-medium text-[var(--text-tertiary)] max-w-sm mx-auto">Nenhum ticket interno vinculado ainda. Crie um para acionar o time técnico ou vincule um já existente.</p>
                            </div>
                          )}

                          {internalTickets.map((it) => {
                            const meta = internalStatusMeta(it.status);
                            const assignee = allUsers.find(u => u.id === it.assigneeId);
                            const creator = allUsers.find(u => u.id === it.creatorId);
                            const unread = it.uuid ? notifications.some(n => n.targetId === it.uuid && !n.read) : false;
                            return (
                              <div key={it.uuid} className="relative p-4 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] hover:border-[var(--text-warning-strong)]/40 transition-all">
                                {unread && <span className="absolute top-3 right-3 w-2 h-2 rounded-full bg-[var(--text-danger)]" />}
                                <div className="flex items-start justify-between gap-3 mb-2 pr-4">
                                   <div className="flex items-center gap-2 min-w-0">
                                      <span className="text-[10px] font-black text-[var(--text-warning)] shrink-0">INT-{it.internalTicketNumber?.toString().padStart(4, '0') || '----'}</span>
                                      <span className={cn("text-[9px] font-bold uppercase px-2 py-0.5 rounded-full shrink-0", meta.color)}>{meta.label}</span>
                                   </div>
                                   <button
                                     onClick={() => it.uuid && handleUnlinkInternalTicket(it.uuid, `INT-${it.internalTicketNumber?.toString().padStart(4, '0') || ''}`)}
                                     title="Desvincular deste chamado"
                                     className="text-[var(--text-tertiary)] hover:text-[var(--text-danger)] transition-colors shrink-0"
                                   >
                                     <X size={14} />
                                   </button>
                                </div>
                                <p className="text-sm font-bold text-[var(--text-primary)] mb-2 line-clamp-2">{it.title}</p>
                                <div className="flex items-center justify-between text-[10px] text-[var(--text-tertiary)] font-medium">
                                   {/* Fila do ticket interno (a "Equipe" saiu do ticket em 2026-11-13);
                                       ticket antigo sem fila mostra a equipe de antes. */}
                                   <span>{(it.internalQueueId && (internalQueuesQuery.data as InternalTicketQueue[] | undefined)?.find(q => q.id === it.internalQueueId)?.name) || (it.teamId ? `Equipe (antiga): ${it.teamId}` : 'Sem fila')} {assignee ? `· ${assignee.name}` : ''}</span>
                                   <span>{creator ? `por ${creator.name}` : ''}</span>
                                </div>
                                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
                                  <a
                                    href={`/internal-tickets/${it.uuid}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-widest text-[var(--accent-text)] hover:underline"
                                  >
                                    Abrir ticket completo →
                                  </a>
                                  {hasPermission(Permission.INTERNAL_TICKETS_EDIT) && it.uuid && (
                                    <button
                                      type="button"
                                      onClick={() => setReplicateTarget({ uuid: it.uuid!, label: `INT-${it.internalTicketNumber?.toString().padStart(4, '0') || ''}` })}
                                      title="Substitui o título e a descrição deste ticket interno pelos do chamado (com imagens) e copia os anexos do chamado"
                                      className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-widest text-[var(--text-secondary)] hover:text-[var(--accent-text)]"
                                    >
                                      <Copy size={11} /> Replicar do chamado
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}

                          {showCreatePanel && (
                            <div className="p-5 rounded-2xl border border-[var(--border-alert)] bg-[var(--surface-warning)]/40 space-y-4">
                               <label className="flex items-start gap-2 text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={itCopyContent}
                                    onChange={(e) => {
                                      setItCopyContent(e.target.checked);
                                      setItTitle(e.target.checked ? (ticketTitle || ticket?.title || '') : `Interno: ${ticketTitle || ticket?.title || ''}`);
                                    }}
                                    className="mt-0.5 accent-[var(--accent)]"
                                  />
                                  <span>
                                    Copiar título e descrição do chamado (texto e imagens)
                                    {ticketOwnAttachments().length > 0 && ` e ${ticketOwnAttachments().length} anexo(s)`}
                                    <span className="block text-[10px] font-medium text-[var(--text-tertiary)]">Só falta escolher a fila e o responsável.</span>
                                  </span>
                               </label>
                               <div className="flex flex-col gap-1.5">
                                  <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)]">Título</label>
                                  <input
                                    autoFocus
                                    value={itTitle}
                                    onChange={(e) => setItTitle(e.target.value)}
                                    className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-lg px-3 py-2 text-sm font-bold text-[var(--text-secondary)] focus:border-[var(--text-warning-strong)] outline-none"
                                  />
                               </div>
                               <div className="grid grid-cols-2 gap-4">
                                  <div className="flex flex-col gap-1.5">
                                     <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)]">Fila</label>
                                     <StyledSelect
                                       value={itQueueId}
                                       onChange={(e) => { setItQueueId(e.target.value); setItAssignee(''); }}
                                       className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-lg px-3 py-2 text-xs font-bold text-[var(--text-secondary)] focus:border-[var(--text-warning-strong)] outline-none"
                                     >
                                       <option value="">Escolha a fila...</option>
                                       {internalQueues.map(q => (
                                         <option key={q.id} value={q.id}>{q.name}</option>
                                       ))}
                                     </StyledSelect>
                                  </div>
                                  <div className="flex flex-col gap-1.5">
                                     <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)]">Responsável</label>
                                     <StyledSelect
                                       value={itAssignee}
                                       onChange={(e) => setItAssignee(e.target.value)}
                                       className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-lg px-3 py-2 text-xs font-bold text-[var(--text-secondary)] focus:border-[var(--text-warning-strong)] outline-none"
                                     >
                                       <option value="">Não atribuído</option>
                                       {analysts
                                          .filter(a => !itQueueId || (internalQueues.find(q => q.id === itQueueId)?.memberIds || []).includes(a.id))
                                          .map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                                     </StyledSelect>
                                  </div>
                               </div>
                               <div className="flex flex-col gap-1.5">
                                  <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)]">Prioridade</label>
                                  <div className="flex items-center gap-1">
                                     {PRIORITY_STAR_SLOTS.map((star) => (
                                       <button key={star} type="button" title={priorityStarsTitle(priorityLevelAfterStarClick(itPriority, star))} onClick={() => setItPriority(priorityLevelAfterStarClick(itPriority, star))} className="hover:scale-125 transition-all">
                                         <Star size={18} className={cn(star <= starsForPriorityLevel(itPriority) ? "fill-amber-400 text-[var(--text-warning)]" : "text-slate-200")} />
                                       </button>
                                     ))}
                                  </div>
                               </div>
                               <div className="flex flex-col gap-1.5">
                                  <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)]">
                                    GUT {canManageGut ? (itGutRequired ? '(obrigatório)' : '(opcional)') : ''}
                                  </label>
                                  {canManageGut ? (
                                    <GutPicker value={itGut} onChange={setItGut} disabled={isCreatingIT} />
                                  ) : (
                                    <p className="text-xs text-[var(--text-tertiary)]">O suporte define o GUT depois. Até lá o ticket aparece como “sem GUT”.</p>
                                  )}
                               </div>
                               <div className="flex justify-end gap-2">
                                  <button onClick={() => setShowCreatePanel(false)} disabled={isCreatingIT} className="px-4 py-2 rounded-lg text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-card)] disabled:opacity-50">Cancelar</button>
                                  <button
                                    onClick={handleCreateInternalTicket}
                                    disabled={!itTitle.trim() || isCreatingIT}
                                    className="px-4 py-2 rounded-lg text-xs font-black uppercase tracking-widest bg-[var(--text-warning-strong)] text-white hover:bg-[var(--accent-warning-hover)] disabled:opacity-50 flex items-center gap-1.5"
                                  >
                                    {isCreatingIT && <Loader2 size={13} className="animate-spin" />}
                                    {isCreatingIT ? 'Criando...' : 'Criar Ticket Interno'}
                                  </button>
                               </div>
                            </div>
                          )}
                       </div>
                     )}

                     {activeTab === 'history' && (
                       <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300 px-2 lg:px-0">
                         <div className="flex items-center justify-between">
                            <h3 className="text-xs font-black uppercase text-[var(--text-tertiary)] tracking-widest">Logs de Alteração</h3>
                         </div>
                         <div className="space-y-4">
                           {(() => {
                             const changeLog = messages.filter(m => m.type === 'system' || m.type === 'system_log');
                             if (changeLog.length === 0) {
                               return (
                                 <div className="text-center py-12 bg-[var(--surface-card)]/50 rounded-2xl border border-dashed border-[var(--border-default)]">
                                    <History size={24} className="mx-auto text-slate-300 mb-3" />
                                    <p className="text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-widest">Nenhuma alteração registrada</p>
                                 </div>
                               );
                             }
                             return [...changeLog].reverse().map((entry) => {
                               const author = allUsers.find(u => u.id === entry.senderId)?.name || 'Sistema';
                               const isNew = isNewSinceLastRead(entry);
                               return (
                                 <div key={entry.id} className={cn(
                                   "flex gap-4 p-4 rounded-xl border transition-colors",
                                   isNew
                                     ? "border-[var(--accent)]/30 bg-[var(--accent)]/5 ring-1 ring-[var(--accent)]/20"
                                     : "border-[var(--border-default)] bg-[var(--surface-card)]/30"
                                 )}>
                                   <div className="w-8 h-8 rounded-full bg-[var(--surface-pill)] flex items-center justify-center shrink-0">
                                     <History size={14} className="text-[var(--text-tertiary)]" />
                                   </div>
                                   <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-2 mb-1">
                                        <span className="text-xs font-bold text-[var(--text-primary)] truncate">{author}</span>
                                        {isNew && (
                                          <span className="text-[8px] font-black px-1 py-0.5 bg-[var(--accent)] text-white rounded uppercase tracking-tighter shrink-0">Novo</span>
                                        )}
                                        <span className="text-[10px] font-medium text-[var(--text-tertiary)] shrink-0 ml-auto"><ClientTime date={entry.timestamp} showDate={true} /></span>
                                      </div>
                                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap">{entry.text}</p>
                                   </div>
                                 </div>
                               );
                             });
                           })()}
                         </div>
                       </div>
                     )}
                  </div>
               </div>
            </div>
          </div>
        </div>

        {/* Right Side: Activity/Chat Panel */}
        <div className={cn(
          "w-full md:w-[450px] border-l border-[var(--border-default)] flex-col bg-[var(--surface-card)]/50 min-h-0",
          mobilePanel === 'chat' ? "flex" : "hidden md:flex",
          // Notas/histórico só existem depois de criado o chamado.
          isCreating && "!hidden"
        )}>
           {/* Top Tabs */}
           <div className="px-6 py-4 border-b border-[var(--border-default)] bg-[var(--surface-card)] flex items-center justify-between">
              {activeTab === 'internal' ? (
                <div className="flex items-center gap-3 min-w-0">
                   <span className="text-[10px] font-black uppercase tracking-widest text-[var(--text-warning)] flex items-center gap-1.5 shrink-0">
                     <Lock size={12} /> Anotações do Ticket Interno
                   </span>
                   {internalTickets.length > 1 && (
                     <StyledSelect
                       value={selectedInternalTicketId || ''}
                       onChange={(e) => setSelectedInternalTicketId(e.target.value)}
                       className="bg-[var(--surface-pill)] border border-[var(--border-default)] rounded-lg px-2 py-1 text-[10px] font-bold text-[var(--text-secondary)] outline-none min-w-0"
                     >
                       {internalTickets.map(it => (
                         <option key={it.uuid} value={it.uuid}>INT-{it.internalTicketNumber?.toString().padStart(4, '0') || '----'}</option>
                       ))}
                     </StyledSelect>
                   )}
                </div>
              ) : (
              <div className="flex gap-4">
                 {hasPermission(Permission.TICKETS_READ) && (
                   <button
                     onClick={() => setHistoryTab('customer')}
                     className={cn(
                       "flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest transition-all",
                       historyTab === 'customer' ? "text-[var(--accent-text)]" : "text-[var(--text-tertiary)]"
                     )}
                   >
                     Histórico Cliente
                     {hasNewCustomerNotes && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />}
                   </button>
                 )}
                 {currentUser?.role !== UserRole.CUSTOMER && hasPermission(Permission.INTERNAL_TICKETS_VIEW) && (
                    <button
                      onClick={() => setHistoryTab('internal')}
                      className={cn(
                        "flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest transition-all",
                        historyTab === 'internal' ? "text-[var(--text-warning)]" : "text-[var(--text-tertiary)]"
                       )}
                    >
                      Anotação Interna
                      {hasNewInternalNotes && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />}
                    </button>
                 )}
                 {!isCustomer && hasPermission(Permission.TICKETS_READ) && !!ticket?.companyId && (
                    <button
                      onClick={handleSelectRecentTicketsTab}
                      className={cn(
                        "text-[10px] font-semibold uppercase tracking-widest transition-all",
                        historyTab === 'recent-tickets' ? "text-[var(--accent-text)]" : "text-[var(--text-tertiary)]"
                       )}
                    >
                      Chamados Recentes
                    </button>
                 )}
              </div>
              )}
           </div>

           {activeTab === 'internal' ? (
             <>
             <div className="flex-1 overflow-y-auto p-6 space-y-6">
                {!selectedInternalTicketId ? (
                  <div className="text-center py-20">
                     <Lock className="mx-auto text-slate-200 mb-2" size={32} />
                     <p className="text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-widest">Nenhum ticket interno vinculado</p>
                  </div>
                ) : isLoadingInternalTicketMessages ? (
                  <div className="flex items-center justify-center py-10 text-[var(--text-tertiary)]">
                    <Loader2 size={20} className="animate-spin" />
                  </div>
                ) : internalTicketMessages.filter(m => m.type !== 'system' && m.type !== 'system_log').length === 0 ? (
                  <div className="text-center py-20">
                     <Clock className="mx-auto text-slate-200 mb-2" size={32} />
                     <p className="text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-widest">Nenhuma anotação registrada</p>
                  </div>
                ) : (
                  internalTicketMessages.filter(m => m.type !== 'system' && m.type !== 'system_log').map((m) => {
                    const sender = allUsers.find(u => u.id === m.senderId);
                    return (
                      <div key={m.id} className="group animate-in fade-in slide-in-from-right-2 duration-300">
                        <div className="flex gap-3">
                          <UserAvatar
                            name={sender?.name || 'U'}
                            thumbUrl={sender?.avatarThumbUrl}
                            size={32}
                            fallbackClassName="bg-[var(--text-warning-strong)] text-white font-black shadow-sm"
                            className="mt-1"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                              <span className="text-xs font-black text-[var(--text-primary)]">{sender?.name}</span>
                              <span className="text-[9px] font-bold text-[var(--text-tertiary)]"><ClientTime date={m.timestamp} showDate /></span>
                              <button
                                type="button"
                                onClick={() => handleCopyInternalNoteToTicket(m)}
                                title="Copiar para Chamado"
                                className="ml-auto opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--accent-text)] hover:bg-[var(--surface-pill)] shrink-0"
                              >
                                <Copy size={12} />
                              </button>
                            </div>
                            {/* Nota só com anexo não ganha balão vazio. */}
                            {htmlHasContent(m.text) && (
                            <div
                              className="rich-html p-3 rounded-2xl text-sm leading-relaxed shadow-sm prose prose-sm max-w-none min-w-0 [overflow-wrap:anywhere] bg-[var(--surface-warning)] border border-[var(--border-alert)] text-[var(--text-warning)] border-l-4 border-l-amber-400 prose-amber"
                              dangerouslySetInnerHTML={{ __html: linkifyPlainUrls(preserveBlankLines(m.text)) }}
                            />
                            )}
                            {/* Imagem aparece em si (não como "anexo" com nome), igual às
                                notas do ticket interno — 2026-11-24, pedido do usuário. */}
                            <ChatAttachmentList attachments={m.attachments || []} />
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
             </div>
             {selectedInternalTicketId && (
               <div className="p-6 bg-[var(--surface-card)] border-t border-[var(--border-default)]">
                  <div className="space-y-4">
                     {messageAttachments.length > 0 && (
                       <div className="flex flex-wrap gap-2">
                         {messageAttachments.map(att => (
                           <div key={att.id} className="flex items-center gap-1 px-2 py-1 bg-[var(--surface-pill)] rounded-lg text-[10px]">
                             <AttachmentChipThumb attachment={att} size={14} fallback={<File size={12} />} />
                             <span className="truncate max-w-[120px]">{att.name}</span>
                             <button
                               onClick={() => setMessageAttachments(prev => prev.filter(a => a.id !== att.id))}
                               className="text-[var(--text-danger)] hover:text-[var(--text-danger)]"
                             >
                               <X size={10} />
                             </button>
                           </div>
                         ))}
                       </div>
                     )}
                     <RichEditor
                       content={message}
                       onChange={setMessage}
                       placeholder="Nota do ticket interno... (@ para marcar alguém)"
                       // @ marca alguém da equipe na nota do TICKET INTERNO (2026-11-16).
                       mentionItems={analysts.map(a => ({ id: a.id, label: a.name }))}
                       toolbar="basic"
                       minHeight="100px"
                       maxHeight="35vh"
                       onPasteImages={handleMessagePasteImages}
                     />
                     <div className="flex items-center justify-between">
                        <div>
                           <input
                             type="file"
                             ref={messageFileInputRef}
                             onChange={handleMessageFileUpload}
                             multiple
                             className="hidden"
                           />
                           <button
                             type="button"
                             onClick={() => messageFileInputRef.current?.click()}
                             disabled={isUploadingAttachment}
                             className="px-3 py-1.5 rounded-lg border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-card)] transition-colors text-[10px] font-semibold uppercase tracking-widest flex items-center gap-1 disabled:opacity-50"
                           >
                             {isUploadingAttachment ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
                             {isUploadingAttachment ? 'Enviando...' : 'Anexar'}
                           </button>
                        </div>
                        <button
                          onClick={handleSendInternalTicketNote}
                          disabled={!canSendNote()}
                          className="px-6 py-2 rounded-xl transition-all disabled:opacity-50 shadow-lg text-xs font-black uppercase tracking-widest flex items-center gap-2 bg-[var(--text-warning-strong)] hover:bg-[var(--accent-warning-hover)] text-white shadow-amber-100"
                        >
                           <Send size={16} />
                           Enviar Nota
                        </button>
                     </div>
                  </div>
               </div>
             )}
             </>
           ) : historyTab === 'recent-tickets' ? (
             <div className="flex-1 overflow-y-auto p-6 space-y-3">
                {loadingRecentCompanyTickets ? (
                  <div className="flex items-center justify-center py-10 text-[var(--text-tertiary)]">
                    <Loader2 size={20} className="animate-spin" />
                  </div>
                ) : recentCompanyTickets.length === 0 ? (
                  <div className="text-center py-16">
                     <History className="mx-auto text-slate-200 mb-2" size={28} />
                     <p className="text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-widest">Nenhum outro chamado recente desta empresa</p>
                  </div>
                ) : (
                  recentCompanyTickets.map(rt => (
                    <div key={rt.id} className="p-4 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)]">
                       <div className="flex items-center justify-between gap-3 mb-1">
                          <span className="text-[10px] font-black text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-0.5 rounded tracking-widest">#{rt.ticketNumber ? String(rt.ticketNumber).padStart(4, '0') : rt.id.slice(0, 8)}</span>
                          <span className={cn(
                            "text-[9px] font-semibold uppercase tracking-widest px-2 py-0.5 rounded-full",
                            isClosedTicketStatus(rt.status) ? "bg-[var(--surface-success)] text-[var(--text-success)]" : "bg-[var(--surface-info)] text-[var(--text-info)]"
                          )}>
                             {rt.status}
                          </span>
                       </div>
                       <p className="text-sm font-bold text-[var(--text-primary)] truncate mb-1">{rt.title}</p>
                       <p className="text-[10px] text-[var(--text-tertiary)] font-medium">
                          {rt.priority} · <ClientTime date={rt.createdAt} showDate showTime />
                       </p>
                    </div>
                  ))
                )}
             </div>
           ) : (
           <>
           <div ref={scrollRef} className="flex-1 overflow-y-auto p-6 space-y-6">
              {messages
                .filter(m => m.type !== 'system' && m.type !== 'system_log' && (historyTab === 'customer' ? m.isVisibleToCustomer : !m.isVisibleToCustomer))
                .map((m) => {
                  const isInternal = m.type === 'internal' || !m.isVisibleToCustomer;
                  // m.senderName/senderAvatarThumbUrl vêm prontos da rota (JOIN
                  // com profiles) — allUsers só como reforço pra quem já tem
                  // acesso a ele (equipe), porque Cliente/Funcionário recebem
                  // 403 de /api/users?type=all e allUsers fica sempre vazio
                  // pra eles, o que fazia até a PRÓPRIA mensagem cair no
                  // fallback genérico "U" sem nome nenhum ao lado da hora.
                  const sender = allUsers.find(u => u.id === m.senderId);
                  const senderName = m.senderName || sender?.name || null;
                  const senderAvatarThumbUrl = m.senderAvatarThumbUrl || sender?.avatarThumbUrl;
                  const isNew = isNewSinceLastRead(m);
                  // Botão "Ciente" (2026-11-04): só em mensagem do
                  // cliente/funcionário, só pra quem vê o chamado como equipe.
                  const isFromCustomer = m.senderRole === UserRole.CUSTOMER || m.senderRole === UserRole.EMPLOYEE;
                  const canAcknowledge = isFromCustomer && !isCompanyUser;

                  return (
                    <div key={m.id} className={cn(
                      "group animate-in fade-in slide-in-from-right-2 duration-300 rounded-2xl transition-colors",
                      isNew && "-mx-2 px-2 py-1 bg-[var(--accent)]/5 ring-1 ring-[var(--accent)]/25"
                    )}>
                      <div className="flex gap-3">
                        <UserAvatar
                          name={senderName || 'Sistema'}
                          thumbUrl={senderAvatarThumbUrl}
                          size={32}
                          fallbackClassName={cn(
                            "text-white font-black shadow-sm",
                            isInternal ? "bg-[var(--text-warning-strong)]" : isFromCustomer ? "bg-[var(--accent)]" : "bg-[var(--brand-primary-hover)]"
                          )}
                          className="mt-1"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="text-xs font-black text-[var(--text-primary)]">{senderName || 'Sistema'}</span>
                            <span className="text-[9px] font-bold text-[var(--text-tertiary)]"><ClientTime date={m.timestamp} showDate /></span>
                            {isNew && (
                              <span className="text-[8px] font-black px-1 py-0.5 bg-[var(--accent)] text-white rounded uppercase tracking-tighter">Novo</span>
                            )}
                            {isInternal && (
                              <span className="text-[8px] font-semibold px-1 py-0.5 bg-[var(--surface-warning)] text-[var(--text-warning)] rounded uppercase tracking-tighter">Interno</span>
                            )}
                            {(canAcknowledge || (!isCustomer && hasPermission(Permission.INTERNAL_TICKETS_VIEW))) && (
                              <div className="ml-auto flex items-center gap-1 shrink-0">
                                {canAcknowledge && (
                                  m.acknowledgedAt ? (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleAcknowledgeMessage(m)}
                                      title={`Marcado como ciente${m.acknowledgedByName ? ` por ${m.acknowledgedByName}` : ''} — clique para desmarcar`}
                                      className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--surface-success)] text-[var(--text-success)] text-[9px] font-black uppercase tracking-tighter hover:opacity-80 transition-opacity"
                                    >
                                      <Check size={10} />
                                      Ciente
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleAcknowledgeMessage(m)}
                                      title='Marcar como "Ciente" — tira este chamado do card "Sem Resposta" sem precisar responder'
                                      className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--text-success)] hover:bg-[var(--surface-success)]"
                                    >
                                      <Check size={12} />
                                    </button>
                                  )
                                )}
                                {!isCustomer && hasPermission(Permission.INTERNAL_TICKETS_VIEW) && (
                                  <button
                                    type="button"
                                    onClick={() => handleCopyMessageToInternalTicket(m)}
                                    title="Copiar para Ticket Interno"
                                    className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--text-warning)] hover:bg-[var(--surface-warning)]"
                                  >
                                    <Copy size={12} />
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
<div className={cn(
                             "rich-html p-3 rounded-2xl text-sm leading-relaxed shadow-sm prose prose-sm max-w-none min-w-0 [overflow-wrap:anywhere]",
                             isInternal
                               ? "bg-[var(--surface-warning)] border border-[var(--border-alert)] text-[var(--text-warning)] border-l-4 border-l-amber-400 prose-amber"
                               // Histórico Cliente (2026-11-30, pedido do usuário): uma cor para
                               // quem é do cliente e outra para a equipe. Verde-água = cliente,
                               // azul = analista (tokens --tint-* do app/globals.css).
                               : isFromCustomer
                                 ? "bg-[var(--tint-accent)] border border-[var(--border-accent-soft)] border-l-4 border-l-[var(--accent)] text-[var(--text-secondary)]"
                                 : "bg-[var(--tint-brand)] border border-[var(--border-brand-soft)] border-l-4 border-l-[var(--text-info)] text-[var(--text-secondary)]"
                           )}
                           dangerouslySetInnerHTML={{ __html: linkifyPlainUrls(preserveBlankLines(m.text)) }}
                           />
                           {/* Check azul: cliente leu via WhatsApp ("Prosseguir") — 2026-10-21. */}
                           {!isInternal && m.readByCustomerAt && (
                             <p className="flex items-center gap-1 mt-1 text-[9px] font-semibold text-[var(--text-info)]" title="Lido pelo cliente via WhatsApp">
                               <CheckCheck size={11} />
                               Lido pelo cliente em <ClientTime date={m.readByCustomerAt} showDate />
                             </p>
                           )}
                           {/* Imagem aparece em si (não como "anexo" com nome), igual às
                               notas do ticket interno — 2026-11-24, pedido do usuário. */}
                           <ChatAttachmentList attachments={m.attachments || []} />
                         </div>
                      </div>
                    </div>
                  );
              })}
              {(historyTab === 'customer'
                ? messages.filter(m => m.type !== 'system' && m.type !== 'system_log' && m.isVisibleToCustomer).length
                : messages.filter(m => m.type !== 'system' && m.type !== 'system_log' && !m.isVisibleToCustomer).length) === 0 && (
                <div className="text-center py-20">
                   <Clock className="mx-auto text-slate-200 mb-2" size={32} />
                   <p className="text-xs font-bold text-[var(--text-tertiary)] uppercase tracking-widest">Nenhuma atividade registrada</p>
                </div>
              )}
           </div>

{/* Input Tool area */}
             <div className="p-6 bg-[var(--surface-card)] border-t border-[var(--border-default)]">
                <div className="space-y-4">
                   {/* Attachment preview */}
                   {messageAttachments.length > 0 && (
                     <div className="flex flex-wrap gap-2">
                       {messageAttachments.map(att => (
                         <div key={att.id} className="flex items-center gap-1 px-2 py-1 bg-[var(--surface-pill)] rounded-lg text-[10px]">
                           <AttachmentChipThumb attachment={att} size={14} fallback={<File size={12} />} />
                           <span className="truncate max-w-[120px]">{att.name}</span>
                           <button
                             onClick={() => setMessageAttachments(prev => prev.filter(a => a.id !== att.id))}
                             className="text-[var(--text-danger)] hover:text-[var(--text-danger)]"
                           >
                             <X size={10} />
                           </button>
                         </div>
                       ))}
                     </div>
                   )}
                   
                   <RichEditor
                     content={message}
                     onChange={setMessage}
                     placeholder={historyTab === 'internal' ? "Nota interna..." : "Escreva sua resposta..."}
                     minHeight="100px"
                     maxHeight="35vh"
                     toolbar="simple"
                     onPasteImages={handleMessagePasteImages}
                   />
                   <div className="flex items-center justify-between">
                      <div>
                         <input
                           type="file"
                           ref={messageFileInputRef}
                           onChange={handleMessageFileUpload}
                           multiple
                           className="hidden"
                         />
                         <button
                           type="button"
                           onClick={() => messageFileInputRef.current?.click()}
                           disabled={isUploadingAttachment}
                           className="px-3 py-1.5 rounded-lg border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-card)] transition-colors text-[10px] font-semibold uppercase tracking-widest flex items-center gap-1 disabled:opacity-50"
                         >
                           {isUploadingAttachment ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
                           {isUploadingAttachment ? 'Enviando...' : 'Anexar'}
                         </button>
                      </div>
                      <div className="flex items-center gap-2">
                         <button
                           onClick={() => handleSendMessage(historyTab === 'internal')}
                           disabled={!canSendNote()}
                           className={cn(
                             "px-6 py-2 rounded-xl transition-all disabled:opacity-50 shadow-lg text-xs font-black uppercase tracking-widest flex items-center gap-2",
                             historyTab === 'internal' ? "bg-[var(--text-warning-strong)] hover:bg-[var(--accent-warning-hover)] text-white shadow-amber-100" : "bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white shadow-indigo-100"
                           )}
                         >
                            <Send size={16} />
                            Enviar Nota
                         </button>
                      </div>
                   </div>
                </div>
             </div>
           </>
           )}
        </div>
      </motion.div>
    </div>
    <LinkInternalTicketModal
      isOpen={showLinkModal}
      onClose={() => setShowLinkModal(false)}
      onLink={handleLinkInternalTicket}
      excludeIds={internalTickets.map(it => it.uuid).filter(Boolean) as string[]}
    />
    <AttachmentPreviewModal attachment={previewAttachment} onClose={() => setPreviewAttachment(null)} />
    {isCreating && (
      <NewEmployeeModal
        isOpen={isNewEmployeeOpen}
        onClose={() => setIsNewEmployeeOpen(false)}
        companyId={companyId}
        onSuccess={handleEmployeeCreated}
      />
    )}
    <ConfirmDialog
      isOpen={!!replicateTarget}
      onClose={() => { if (!isReplicating) setReplicateTarget(null); }}
      onConfirm={handleReplicateToInternal}
      title={`Replicar o chamado em ${replicateTarget?.label || 'ticket interno'}?`}
      description={`O título e a descrição de ${replicateTarget?.label || 'ticket interno'} serão SUBSTITUÍDOS pelos deste chamado (texto e imagens)${ticketOwnAttachments().length > 0 ? ', e os anexos do chamado entram como uma nota' : ''}. As notas do ticket interno não mudam, e a alteração fica no histórico dele.`}
      confirmLabel="Replicar"
      cancelLabel="Cancelar"
    />
    <ConfirmDialog
      isOpen={isDuplicateConfirmOpen}
      onClose={() => setIsDuplicateConfirmOpen(false)}
      onConfirm={handleDuplicateTicket}
      title="Duplicar chamado?"
      description="Será criado um novo chamado com os mesmos dados cadastrais e a mesma descrição, sem as mensagens da conversa."
      confirmLabel="Duplicar chamado"
      cancelLabel="Cancelar"
    />
    {isMergeOpen && ticket && (
      <TicketMergeModal
        source={{ id: ticket.id, ticketNumber: (ticket as any).ticketNumber ?? null, title: ticket.title, companyId: (ticket as any).companyId ?? null }}
        onClose={() => setIsMergeOpen(false)}
        beforeMerge={async () => { await Promise.resolve(flushTicketSave()); }}
        onMerged={() => { setIsMergeOpen(false); triggerRefresh(); onClose(); }}
      />
    )}
  </>
  );
}






