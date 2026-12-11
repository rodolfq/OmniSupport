'use client';

import { shouldThisTabAlert, startVisibleTabHeartbeat } from '@/lib/notification-tab-claim';
import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { User, UserRole, Permission, AbsenceReason, Attachment } from '@/lib/types';
import { safeJsonStringify, truncateNotificationText } from '@/lib/utils';
import { toast } from 'sonner';
import { Bell } from 'lucide-react';
import { AbsenceReasonService, AnalystService } from '@/lib/services/chat-service';
import { subscribeToPush } from '@/hooks/use-push-subscription';

const NOTIFICATION_TOAST_MS = 6000;

// Cartão de aviso que SEMPRE fecha sozinho. O Sonner pausa o cronômetro
// enquanto o mouse está sobre o cartão (ou a aba está oculta) — e o cartão
// nasce no canto superior direito, bem debaixo do sino, onde o mouse costuma
// ficar parado: o cartão nunca expirava e só saía pelo X. Por isso, além da
// `duration` do Sonner, um dismiss explícito um pouco depois.
function showTimedToast(title: string, options: Parameters<typeof toast>[1] = {}, ms = NOTIFICATION_TOAST_MS) {
  const id = toast(title, { ...options, duration: ms });
  setTimeout(() => toast.dismiss(id), ms + 500);
  return id;
}

export interface AppNotification {
  id: string;
  sourceId?: string;
  title: string;
  message: string;
  type: 'ticket_new' | 'ticket_update' | 'ticket_assigned' | 'ticket_closed' | 'chat_new' | 'chat_message' | 'chat_survey_response' | 'internal_chat_message' | 'internal_ticket_message' | 'internal_ticket_status' | 'customer_evaluation_prompt' | 'hotfix_overdue' | 'calendar_event' | 'suggestion_update';
  targetId?: string;
  recipientId: string;
  timestamp: string;
  read: boolean;
  // "Visto" ≠ "lido": abrir o sino zera o número vermelho dele (visto), mas a
  // notificação continua não lida — o destaque na lista e o número por
  // conversa no widget só saem quando a pessoa realmente abre aquilo.
  // Ausente em notificações guardadas antes deste campo = ainda não vista.
  seen?: boolean;
  // Dados extras que não cabem em title/message — 'customer_evaluation_prompt'
  // leva o nome da empresa e a sessão de chat de origem até o modal de
  // avaliação; 'calendar_event' leva o link do evento/reunião do Google, que
  // não tem página própria dentro do SSX Desk pra virar targetId.
  meta?: { companyName?: string; chatSessionId?: string; contactId?: string; contactName?: string; eventUrl?: string };
}

export interface NotificationSettings {
  systemSound: string;
  chatSound: string;
  internalChatSound: string;
  ticket_new: boolean;
  ticket_assigned: boolean;
  ticket_update: boolean;
  ticket_closed: boolean;
  chat_new: boolean;
  chat_message: boolean;
  chat_survey_response: boolean;
  internal_chat_message: boolean;
  internal_ticket_message: boolean;
  internal_ticket_status: boolean;
  customer_evaluation_prompt: boolean;
  hotfix_overdue: boolean;
  calendar_event: boolean;
  suggestion_update: boolean;
  osNotificationsEnabled: boolean;
}

interface AppContextType {
   currentUser: User | null;
   // React.Dispatch (não só `(user) => void`) porque o valor real vem direto
   // de useState — settings/page.tsx usa a forma funcional
   // (`setCurrentUser(prev => ...)`), que funciona em runtime mas só
   // type-checka com a assinatura completa do dispatcher.
   setCurrentUser: React.Dispatch<React.SetStateAction<User | null>>;
   authInitialized: boolean;
  // Verdadeiro quando o servidor não respondeu (falha de rede ou 5xx). Não é sessão expirada: a tela
  // mostra "tentar de novo" em vez de mandar a pessoa para o login.
  authUnavailable: boolean;
   hasPermission: (permission: Permission) => boolean;
  isNewTicketModalOpen: boolean;
  setIsNewTicketModalOpen: (open: boolean) => void;
  preselectedUserId: string | null;
  setPreselectedUserId: (id: string | null) => void;
  preselectedCompanyId: string | null;
  setPreselectedCompanyId: (id: string | null) => void;
  // Título/descrição prontos para o NewTicketModal (components/new-ticket-
  // modal.tsx) abrir já preenchido — usado ao transformar uma mensagem do
  // chat interno em chamado (ver app/(portal)/chat-internal/page.tsx).
  // Mesma ideia de preselectedUserId/CompanyId acima, só que pro conteúdo
  // em vez de quem/qual empresa.
  prefilledTicketTitle: string | null;
  setPrefilledTicketTitle: (title: string | null) => void;
  prefilledTicketDescription: string | null;
  setPrefilledTicketDescription: (description: string | null) => void;
  // Rascunho de mensagem "copiado" de um Ticket Interno para virar resposta
  // de um Chamado — precisa sobreviver à navegação client-side entre
  // /internal-tickets/[id] e /tickets (rotas diferentes, mesmo AppProvider).
  pendingTicketDraft: { ticketId: string; text: string; attachments: Attachment[]; visibleToCustomer: boolean } | null;
  setPendingTicketDraft: (draft: AppContextType['pendingTicketDraft']) => void;
  isOmniChatOpen: boolean;
  setIsOmniChatOpen: (open: boolean) => void;
  isOmniChatExpanded: boolean;
  setIsOmniChatExpanded: (expanded: boolean) => void;
  activeOmniChatId: string | null;
  setActiveOmniChatId: (id: string | null) => void;
  refreshTrigger: number;
  triggerRefresh: () => void;
  notifications: AppNotification[];
  addNotification: (notification: Omit<AppNotification, 'id' | 'timestamp' | 'read' | 'recipientId'>, recipientId: string) => void;
  markNotificationRead: (id: string | 'all') => void;
  markNotificationsSeen: () => void;
  markNotificationsAsReadByTarget: (targetId: string) => void;
  clearNotifications: () => void;
  pruneStaleChatNotifications: (validSessionIds: string[]) => void;
  playSound: (type: 'system' | 'chat' | 'internal_chat') => void;
  suppressTicketAssignedNotification: (ticketId: string) => void;
  notificationSettings: NotificationSettings;
  updateNotificationSettings: (settings: Partial<NotificationSettings>) => void;
  osNotificationPermission: NotificationPermission | 'unsupported';
  requestOsNotificationPermission: () => Promise<void>;
  whatsappStatus: 'connected' | 'disconnected' | 'connecting' | 'error';
  setWhatsappStatus: (status: 'connected' | 'disconnected' | 'connecting' | 'error') => void;
  dbStatus: 'connected' | 'disconnected' | 'error';
  // Detectado por polling contra /api/version (BUILD_ID do Next) — ver efeito
  // mais abaixo. O banner (components/version-update-banner.tsx) é montado
  // no layout do portal.
  newVersionAvailable: boolean;
  userStatus: 'online' | 'away' | 'offline';
  userStatusReason: string | null;
  lunchSecondsRemaining: number | null;
  absenceReasons: AbsenceReason[];
  setUserStatus: (status: 'online' | 'away' | 'offline', reason?: string) => void;
  refreshAbsenceReasons: () => Promise<void>;
  navBadges: NavBadges;
  refreshNavBadges: () => Promise<void>;
  markTicketNotificationsRead: (ticketId: string) => Promise<string | null>;
  markInternalTicketNotificationsRead: (internalTicketId: string) => Promise<string | null>;
}

// Números "stackados" dos ícones da sidebar (components/sidebar.tsx) — Chat
// Interno soma mensagens não lidas em todas as salas; Meus Chamados soma
// modificações/notas pendentes nos chamados atribuídos ao usuário (ver
// app/api/notifications/badges/route.ts).
export interface NavBadges {
  chatInternalUnread: number;
  myTicketsUnread: number;
  // Mesmo total de myTicketsUnread, mas por chamado — usado pra mostrar o
  // número no card individual dentro de app/(portal)/my-tickets/page.tsx.
  myTicketsUnreadByTicket: Record<string, number>;
  // Mesma ideia pro TICKET INTERNO (2026-10-21) — critério mais amplo
  // (qualquer ticket já aberto antes, não só os atribuídos ao usuário), pra
  // mostrar o indicativo em toda tela que lista ticket interno.
  internalTicketsUnread: number;
  internalTicketsUnreadByTicket: Record<string, number>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const DEFAULT_SETTINGS: NotificationSettings = {
  systemSound: '/audio/Alerta.mp3',
  chatSound: '/audio/notificação1.mp3',
  internalChatSound: '/audio/Nokia.mp3',
  ticket_new: true,
  ticket_assigned: true,
  ticket_update: true,
  ticket_closed: true,
  chat_new: true,
  chat_message: true,
  chat_survey_response: true,
  internal_chat_message: true,
  internal_ticket_message: true,
  internal_ticket_status: true,
  customer_evaluation_prompt: true,
  hotfix_overdue: true,
  calendar_event: true,
  suggestion_update: true,
  osNotificationsEnabled: true,
};

// O sininho guarda só avisos de CHAMADO e de TICKET INTERNO (2026-11-12,
// pedido do usuário). Os demais — conversa (chat_*), chat interno, resposta de
// pesquisa, hotfix vencido, lembrete de agenda — continuam avisando na hora
// (toast, som, notificação do sistema), mas não ficam gravados no sininho.
// O pedido de avaliação de cliente ('customer_evaluation_prompt') saiu junto
// com a funcionalidade (2026-11-13): avisos antigos desse tipo somem do sino.
export function isBellNotification(type: string): boolean {
  return type.startsWith('ticket_') || type.startsWith('internal_ticket_') || type === 'suggestion_update';
}

export function getNotificationTargetHref(notif: Pick<AppNotification, 'type' | 'targetId'>, isCompanyUser: boolean): string | null {
  if (!notif.targetId) return null;
  // targetId aqui é chat_histories.id, não chat_sessions.id — precisa vir
  // antes do startsWith('chat_') genérico abaixo, senão cai no ?chat=
  // errado (a conversa já está fechada, o destino é o histórico).
  if (notif.type === 'chat_survey_response') return `/chat-history?historyId=${notif.targetId}`;
  if (notif.type.startsWith('chat_')) return `${isCompanyUser ? '/my-tickets' : '/dashboard'}?chat=${notif.targetId}`;
  if (notif.type === 'internal_chat_message') return '/chat-internal';
  if (notif.type.startsWith('internal_ticket_')) return `/internal-tickets/${notif.targetId}`;
  if (notif.type === 'hotfix_overdue') return '/settings?tab=hotfixes';
  // Sugestão do próprio usuário (status/resposta mudou): abre o detalhe na aba Sugestões.
  if (notif.type === 'suggestion_update') return `/novidades?aba=sugestoes&sugestao=${notif.targetId}`;
  // O destino é o link do evento/reunião do Google (em meta.eventUrl),
  // externo ao SSX Desk — não faz sentido navegar a aba inteira pra lá só por
  // causa da notificação nativa do SO clicada em segundo plano. Quem quer
  // abrir o evento usa o botão dedicado (CalendarEventReminder/NotificationPanel).
  if (notif.type === 'calendar_event') return null;
  return `${isCompanyUser ? '/my-tickets' : '/dashboard'}?ticket=${notif.targetId}`;
}

function stripNotificationHtml(value: string) {
  return value
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// /api/auth/me pode falhar por instantes (rede do celular trocando de antena, reinício do servidor).
// Erro passageiro não é sessão expirada: repete antes de desistir. Só 401 de verdade é 'não logado'.
async function fetchSessionComRetentativa(): Promise<Response> {
  let ultimo: Response | null = null;
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include', cache: 'no-store' });
      if (res.ok || res.status === 401) return res;
      ultimo = res;
    } catch (err) {
      if (tentativa === 2) throw err;
    }
    await new Promise(r => setTimeout(r, 800 * (tentativa + 1)));
  }
  if (ultimo) return ultimo;
  throw new Error('Sem resposta de /api/auth/me');
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authInitialized, setAuthInitialized] = useState(false);
  const [authUnavailable, setAuthUnavailable] = useState(false);
  const [isNewTicketModalOpen, setIsNewTicketModalOpen] = useState(false);
  const [preselectedUserId, setPreselectedUserId] = useState<string | null>(null);
  const [preselectedCompanyId, setPreselectedCompanyId] = useState<string | null>(null);
  const [prefilledTicketTitle, setPrefilledTicketTitle] = useState<string | null>(null);
  const [prefilledTicketDescription, setPrefilledTicketDescription] = useState<string | null>(null);
  const [pendingTicketDraft, setPendingTicketDraft] = useState<AppContextType['pendingTicketDraft']>(null);
  const [isOmniChatOpen, setIsOmniChatOpen] = useState(false);
  const [isOmniChatExpanded, setIsOmniChatExpanded] = useState(false);
  const [activeOmniChatId, setActiveOmniChatId] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const userRef = useRef<User | null>(null);
  const activeChatRef = useRef<string | null>(null);
  const chatOpenRef = useRef<boolean>(false);
  const initialStatusLoadedRef = useRef<boolean>(false);
  // Status adotado DO SERVIDOR (outro aparelho mudou) não pode virar uma
  // gravação de volta — senão os aparelhos ficam reescrevendo um ao outro.
  const skipNextStatusWriteRef = useRef<boolean>(false);
  // Quando o usuário trocou o status AQUI pela última vez: a resposta de um
  // batimento que já estava em voo ainda traz o status antigo do servidor e
  // não pode desfazer a troca.
  const lastLocalStatusChangeAtRef = useRef<number>(0);
  const userStatusRef = useRef<{ status: 'online' | 'away' | 'offline'; reason: string | null }>({ status: 'online', reason: null });
  const audioCacheRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const audioUnlockedRef = useRef(false);

  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(DEFAULT_SETTINGS);
  const settingsRef = useRef<NotificationSettings>(DEFAULT_SETTINGS);
  const [osNotificationPermission, setOsNotificationPermission] = useState<NotificationPermission | 'unsupported'>('default');

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const lastCheckTimeRef = useRef<string>(new Date().toISOString());
  const notificationSourceIdsRef = useRef<Set<string>>(new Set());
  // Chamados que o próprio usuário acabou de se auto-atribuir (botão
  // "Assumir" ou selecionar a si mesmo no responsável): suprime o toast de
  // "Chamado atribuído" gerado pelo polling pra essa mudança específica, sem
  // afetar a notificação legítima de quando OUTRA pessoa te atribui.
  const suppressedAssignedTicketIdsRef = useRef<Set<string>>(new Set());

  const [whatsappStatus, setWhatsappStatus] = useState<'connected' | 'disconnected' | 'connecting' | 'error'>('disconnected');
  const [dbStatus, setDbStatus] = useState<'connected' | 'disconnected' | 'error'>('disconnected');
  const [newVersionAvailable, setNewVersionAvailable] = useState(false);
  const [userStatus, setUserStatusState] = useState<'online' | 'away' | 'offline'>('online');
  const [userStatusReason, setUserStatusReason] = useState<string | null>(null);
  const [userStatusSince, setUserStatusSince] = useState<string | null>(null);
  const [lunchSecondsRemaining, setLunchSecondsRemaining] = useState<number | null>(null);
  const [absenceReasons, setAbsenceReasons] = useState<AbsenceReason[]>([]);

  const triggerRefresh = React.useCallback(() => {
    setRefreshTrigger(prev => prev + 1);
    try {
      const channel = new BroadcastChannel('omni_sync');
      channel.postMessage('refresh');
      setTimeout(() => channel.close(), 100);
    } catch {
    }
  }, []);

  const playSound = React.useCallback((type: 'system' | 'chat' | 'internal_chat') => {
    try {
      const currentSettings = settingsRef.current;
      const defaultChatSound = '/audio/Notificação de Mensagem.mp3';
      const defaultSystemSound = '/audio/Alerta.mp3';
      const defaultInternalChatSound = '/audio/Nokia.mp3';

      const audioPath = type === 'system'
        ? (currentSettings.systemSound || defaultSystemSound)
        : type === 'internal_chat'
        ? (currentSettings.internalChatSound || defaultInternalChatSound)
        : (currentSettings.chatSound || defaultChatSound);

      let audio = audioCacheRef.current.get(audioPath);
      if (!audio) {
        audio = new Audio(audioPath);
        audio.preload = 'auto';
        audioCacheRef.current.set(audioPath, audio);
      }

      audio.pause();
      audio.currentTime = 0;
      audio.volume = 0.5;
      
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch(error => {
          console.warn('Audio playback was prevented by browser policies. Interaction required.', error);
        });
      }
    } catch (e) {
      console.error('Error playing sound:', e);
    }
  }, []);

  // Janela maior que o intervalo de polling (3s, ver useEffect mais abaixo)
  // pra garantir que a mudança seja detectada e suprimida antes de expirar.
  const SUPPRESS_ASSIGNED_WINDOW_MS = 15000;
  const suppressTicketAssignedNotification = React.useCallback((ticketId: string) => {
    suppressedAssignedTicketIdsRef.current.add(ticketId);
    setTimeout(() => suppressedAssignedTicketIdsRef.current.delete(ticketId), SUPPRESS_ASSIGNED_WINDOW_MS);
  }, []);

  const addNotification = React.useCallback((notif: Omit<AppNotification, 'id' | 'timestamp' | 'read' | 'recipientId'>, recipientId: string) => {
    if (notif.sourceId && notificationSourceIdsRef.current.has(`${recipientId}:${notif.sourceId}`)) {
      return;
    }

    // Mesmo comportamento do WhatsApp: mensagem da conversa que a pessoa já
    // está olhando agora (widget aberto, não minimizado, é essa mesma
    // conversa selecionada, aba em primeiro plano) não gera toast/som/sino —
    // ela só aparece na tela, sem interromper. Sai da conversa, minimiza o
    // widget, ou troca de aba, e volta a notificar normalmente.
    if (
      notif.type === 'chat_message' &&
      notif.targetId &&
      notif.targetId === activeChatRef.current &&
      chatOpenRef.current &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible'
    ) {
      return;
    }

    // Não notifica o próprio usuário sobre um auto-atribuição que ele
    // acabou de fazer (ver suppressTicketAssignedNotification) — quem
    // atribuiu o chamado a outra pessoa continua sendo avisado normalmente.
    if (
      notif.type === 'ticket_assigned' &&
      notif.targetId &&
      suppressedAssignedTicketIdsRef.current.has(notif.targetId)
    ) {
      return;
    }

    const isEnabled = settingsRef.current[notif.type as keyof NotificationSettings];
    
    if (isEnabled) {
      const newNotif: AppNotification = {
        ...notif,
        message: stripNotificationHtml(notif.message),
        id: Math.random().toString(36).substr(2, 9),
        recipientId,
        timestamp: new Date().toISOString(),
        read: false
      };
      if (newNotif.sourceId) {
        notificationSourceIdsRef.current.add(`${recipientId}:${newNotif.sourceId}`);
      }
      if (isBellNotification(newNotif.type)) {
        setNotifications(prev => {
          const updated = [newNotif, ...prev].slice(0, 100);
          localStorage.setItem('omni_notif_history', safeJsonStringify(updated));
          return updated;
        });
      }
      
      // Som, toast e notificação do SO saem em UMA aba só (2026-11-13): a
      // visível; sem nenhuma visível, a primeira que reivindicar. O sininho
      // (acima) continua sendo gravado em todas. Ver lib/notification-tab-claim.ts.
      const alertKey = `${recipientId}:${newNotif.sourceId || `${notif.type}:${notif.title}:${newNotif.message}`}`;
      shouldThisTabAlert(alertKey).then(alertHere => {
      if (!alertHere) return;
      const soundType = notif.type === 'internal_chat_message' ? 'internal_chat' : notif.type.startsWith('chat_') ? 'chat' : 'system';
      playSound(soundType);

      // Sem `type`: cai no estilo "default" do Toaster (ver app/layout.tsx),
      // com o visual da marca — não usa as cores semânticas do Sonner
      // (`richColors`, verde/vermelho/âmbar) porque essas são pra feedback
      // direto de uma ação do próprio usuário (toast.success/error), não pra
      // aviso de evento de terceiro.
      // Ticket interno com nota longa: só o começo + "Ver mais", que abre o
      // ticket por cima da tela atual (?internalTicket=, o mesmo parâmetro de
      // components/internal-ticket-modal-host.tsx). pushState em vez de
      // router: este contexto não tem router, e o App Router acompanha o
      // pushState (o useSearchParams do host enxerga a mudança).
      const isInternalTicketNotif = notif.type.startsWith('internal_ticket_') && !!notif.targetId;
      const preview = isInternalTicketNotif ? truncateNotificationText(newNotif.message) : { text: newNotif.message, truncated: false };
      showTimedToast(notif.title, {
        description: preview.text,
        icon: <Bell size={16} />,
        ...(preview.truncated ? {
          action: {
            label: 'Ver mais',
            onClick: () => {
              try {
                const url = new URL(window.location.href);
                url.searchParams.set('internalTicket', String(notif.targetId));
                window.history.pushState(null, '', url.toString());
              } catch {
                window.location.href = `/internal-tickets/${notif.targetId}`;
              }
            }
          }
        } : {})
      });

      // Notificação nativa do Windows: só quando a aba não está em primeiro
      // plano (senão duplicaria o toast acima) — é justamente o caso que o
      // toast sozinho não cobre hoje (janela minimizada / outro app em foco).
      if (
        settingsRef.current.osNotificationsEnabled &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        document.visibilityState !== 'visible'
      ) {
        try {
          const isCompanyUser = [UserRole.CUSTOMER, UserRole.EMPLOYEE].includes(userRef.current?.role as UserRole);
          const osNotif = new Notification(notif.title, {
            body: isInternalTicketNotif ? preview.text : newNotif.message,
            icon: '/branding/icon.png?v=2',
            tag: newNotif.sourceId || newNotif.id
          });
          osNotif.onclick = () => {
            window.focus();
            const href = getNotificationTargetHref(newNotif, isCompanyUser);
            if (href) window.location.href = href;
            osNotif.close();
          };
        } catch (e) {
          console.error('Error showing OS notification:', e);
        }
      }
      }).catch(() => {});
    }
  }, [playSound]);

  const checkNotifications = React.useCallback(async () => {
    if (!userRef.current?.id) return;

    const checkStartedAt = new Date().toISOString();

    try {
      const res = await fetch(`/api/notifications/check?since=${encodeURIComponent(lastCheckTimeRef.current)}`, {
        credentials: 'include'
      });

      if (!res.ok) return;

      const data = await res.json();
      const incoming: Array<Omit<AppNotification, 'id' | 'timestamp' | 'read' | 'recipientId'>> = data.notifications || [];

      // Só eventos ainda não vistos contam para recarregar as listas: um
      // evento repetido (mesmo sourceId) já foi tratado da primeira vez.
      const unseen = incoming.filter(n =>
        !n.sourceId || !notificationSourceIdsRef.current.has(`${userRef.current!.id}:${n.sourceId}`)
      );

      incoming.forEach((notif) => {
        addNotification(notif, userRef.current!.id);
      });

      // As listas de chamado ("Meus Chamados" etc.) só recarregavam por ação
      // da PRÓPRIA pessoa — um chamado atribuído a ela por outro analista só
      // aparecia depois de F5, mesmo com o aviso "Chamado atribuído" já no
      // sino. Estes três eventos mudam quem vê o quê (passou a ser meu,
      // encerrou, chegou um novo sem responsável); troca de mensagem/campo
      // não entra aqui de propósito, senão cada resposta recarregaria a lista.
      if (unseen.some(n => n.type === 'ticket_assigned' || n.type === 'ticket_closed' || n.type === 'ticket_new')) {
        triggerRefresh();
      }

      // Hora do servidor quando houver (relógio do computador pode estar
      // adiantado/atrasado em relação ao banco — ver /api/notifications/check).
      lastCheckTimeRef.current = typeof data.checkedAt === 'string' ? data.checkedAt : checkStartedAt;
    } catch (error) {
      console.error('Erro ao buscar notificações:', error);
    }
  }, [addNotification, triggerRefresh]);

  // Comparação por valor dos contadores (ordem das chaves irrelevante: o
  // servidor agrupa sem ORDER BY, então a ordem pode variar entre chamadas).
  const sameNavBadges = (a: NavBadges, b: NavBadges) => {
    const sameMap = (x: Record<string, number>, y: Record<string, number>) => {
      const kx = Object.keys(x);
      if (kx.length !== Object.keys(y).length) return false;
      return kx.every(k => x[k] === y[k]);
    };
    return a.chatInternalUnread === b.chatInternalUnread
      && a.myTicketsUnread === b.myTicketsUnread
      && a.internalTicketsUnread === b.internalTicketsUnread
      && sameMap(a.myTicketsUnreadByTicket, b.myTicketsUnreadByTicket)
      && sameMap(a.internalTicketsUnreadByTicket, b.internalTicketsUnreadByTicket);
  };
  const [navBadges, setNavBadges] = useState<NavBadges>({ chatInternalUnread: 0, myTicketsUnread: 0, myTicketsUnreadByTicket: {}, internalTicketsUnread: 0, internalTicketsUnreadByTicket: {} });

  const refreshNavBadges = React.useCallback(async () => {
    if (!userRef.current?.id) return;
    try {
      const res = await fetch('/api/notifications/badges', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      const next: NavBadges = {
        chatInternalUnread: data.chatInternalUnread || 0,
        myTicketsUnread: data.myTicketsUnread || 0,
        myTicketsUnreadByTicket: data.myTicketsUnreadByTicket || {},
        internalTicketsUnread: data.internalTicketsUnread || 0,
        internalTicketsUnreadByTicket: data.internalTicketsUnreadByTicket || {}
      };
      // Só troca o estado quando algum número MUDOU (2026-11-11, análise de
      // performance). Este polling roda a cada 3s e sempre devolvia um objeto
      // novo — o que re-renderizava o AppProvider e, com ele, TODA tela que
      // usa useApp() (lista de tickets internos com centenas de cards, o
      // detalhe com o editor...), a cada 3 segundos, mesmo sem nada novo.
      setNavBadges(prev => (sameNavBadges(prev, next) ? prev : next));
    } catch (error) {
      console.error('Erro ao buscar notificações da sidebar:', error);
    }
  }, []);

  // Chamado ao abrir o modal de detalhe de um chamado atribuído ao próprio
  // usuário (ver ticket-detail-modal.tsx) — zera a contagem de "Meus
  // Chamados" pra aquele chamado específico. Devolve o last_read_at
  // ANTERIOR (ou null, primeira vez) — o modal usa esse corte pra destacar
  // ali dentro exatamente o que gerou a notificação.
  const markTicketNotificationsRead = React.useCallback(async (ticketId: string): Promise<string | null> => {
    try {
      const res = await fetch('/api/notifications/badges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mark-ticket-read', ticketId })
      });
      refreshNavBadges();
      if (!res.ok) return null;
      const data = await res.json();
      return data.previousReadAt || null;
    } catch (error) {
      console.error('Erro ao marcar chamado como lido:', error);
      return null;
    }
  }, [refreshNavBadges]);

  // Mesma ideia, pro ticket interno (2026-10-21) — chamado ao abrir
  // app/(portal)/internal-tickets/[id]/page.tsx.
  const markInternalTicketNotificationsRead = React.useCallback(async (internalTicketId: string): Promise<string | null> => {
    try {
      const res = await fetch('/api/notifications/badges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mark-internal-ticket-read', internalTicketId })
      });
      refreshNavBadges();
      if (!res.ok) return null;
      const data = await res.json();
      return data.previousReadAt || null;
    } catch (error) {
      console.error('Erro ao marcar ticket interno como lido:', error);
      return null;
    }
  }, [refreshNavBadges]);

  useEffect(() => { userRef.current = currentUser; }, [currentUser]);
  useEffect(() => { activeChatRef.current = activeOmniChatId; }, [activeOmniChatId]);
  useEffect(() => { chatOpenRef.current = isOmniChatOpen; }, [isOmniChatOpen]);
  useEffect(() => { settingsRef.current = notificationSettings; }, [notificationSettings]);
  useEffect(() => {
    if (currentUser?.id) {
      lastCheckTimeRef.current = new Date().toISOString();
    }
  }, [currentUser?.id]);

  const refreshAbsenceReasons = React.useCallback(async () => {
    try {
      const reasons = await AbsenceReasonService.getAll();
      setAbsenceReasons(reasons);
    } catch (error) {
      console.error('Error loading absence reasons:', error);
    }
  }, []);

  const setUserStatus = React.useCallback((status: 'online' | 'away' | 'offline', reason?: string) => {
    lastLocalStatusChangeAtRef.current = Date.now();
    setUserStatusState(status);
    setUserStatusReason(reason || null);
    setUserStatusSince(new Date().toISOString());
  }, []);

  // O servidor é a fonte da verdade do status (Online/Ausente > motivo/
  // Offline): quando outro aparelho troca, este adota o que o servidor
  // devolve no batimento, sem regravar.
  useEffect(() => { userStatusRef.current = { status: userStatus, reason: userStatusReason }; }, [userStatus, userStatusReason]);

  const adoptServerStatus = React.useCallback((s: { status: 'online' | 'away' | 'offline'; reason: string | null; statusSince: string | null }) => {
    const cur = userStatusRef.current;
    if (cur.status !== s.status || (cur.reason || null) !== (s.reason || null)) {
      skipNextStatusWriteRef.current = true;
    }
    setUserStatusState(s.status);
    setUserStatusReason(s.reason || null);
    setUserStatusSince(s.statusSince);
  }, []);

  const notifyLunchOver = React.useCallback(() => {
    const title = 'Fim do horário de almoço';
    const message = 'Seus 60 minutos de almoço terminaram.';

    // O cronômetro roda em toda aba aberta: avisa numa só (ver addNotification).
    shouldThisTabAlert(`lunch:${userRef.current?.id || ''}:${new Date().toISOString().slice(0, 16)}`).then(alertHere => {
    if (!alertHere) return;
    showTimedToast(title, { description: message }, 8000);
    playSound('system');

    // Mesma regra da notificação nativa em addNotification: só dispara quando a
    // aba não está em primeiro plano, senão duplicaria o toast acima.
    if (
      settingsRef.current.osNotificationsEnabled &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted' &&
      document.visibilityState !== 'visible'
    ) {
      try {
        const osNotif = new Notification(title, {
          body: message,
          icon: '/branding/icon.png?v=2',
          tag: 'lunch-timer'
        });
        osNotif.onclick = () => {
          window.focus();
          osNotif.close();
        };
      } catch (e) {
        console.error('Error showing lunch OS notification:', e);
      }
    }
    }).catch(() => {});
  }, [playSound]);

  // Presença de "aba visível" para a coordenação de avisos entre abas.
  useEffect(() => startVisibleTabHeartbeat(), []);

  useEffect(() => {
    refreshAbsenceReasons();
  }, [refreshAbsenceReasons]);

  // Contador de 60 minutos do almoço: começa quando o motivo de ausência
  // selecionado é "Almoço" e dispara uma notificação (toast + som + nativa do
  // SO) ao terminar. A duração é calculada a partir de userStatusSince (não de
  // um cronômetro em memória) para sobreviver a um F5/nova aba no meio do
  // almoço. A chave em localStorage evita notificar de novo a cada reload
  // depois que os 60 minutos já passaram.
  useEffect(() => {
    if (userStatus !== 'away' || userStatusReason !== 'Almoço' || !userStatusSince || !currentUser?.id) {
      setLunchSecondsRemaining(null);
      return;
    }

    const LUNCH_DURATION_MS = 60 * 60 * 1000;
    const endsAt = new Date(userStatusSince).getTime() + LUNCH_DURATION_MS;
    const notifiedKey = `omni_lunch_notified:${currentUser.id}:${userStatusSince}`;

    const tick = () => {
      setLunchSecondsRemaining(Math.max(0, Math.round((endsAt - Date.now()) / 1000)));
    };
    tick();
    const interval = setInterval(tick, 1000);

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const msUntilEnd = endsAt - Date.now();
    if (!localStorage.getItem(notifiedKey)) {
      if (msUntilEnd <= 0) {
        notifyLunchOver();
        localStorage.setItem(notifiedKey, '1');
      } else {
        timeout = setTimeout(() => {
          notifyLunchOver();
          localStorage.setItem(notifiedKey, '1');
        }, msUntilEnd);
      }
    }

    return () => {
      clearInterval(interval);
      if (timeout) clearTimeout(timeout);
    };
  }, [userStatus, userStatusReason, userStatusSince, currentUser?.id, notifyLunchOver]);

  useEffect(() => {
    let isMounted = true;
    const initAuth = async () => {
      console.log('🔐 AppContext: Inicializando Auth Nativo...');
      try {
        const res = await fetchSessionComRetentativa();
        if (!isMounted) return;

        if (res.ok) {
          const data = await res.json();
          if (data.user) {
            setDbStatus('connected');
            console.log('👤 AppContext: Usuário autenticado via API:', data.user);
            if (data.user.status) {
              // Offline por logout/desconexão forçada não é uma escolha da
              // pessoa: abrir o sistema de novo volta pra Online (o efeito de
              // gravação abaixo persiste). Qualquer outro status é mantido.
              const leftBySession = data.user.status === 'offline'
                && (data.user.statusReason === 'Logout' || data.user.statusReason === 'Desconectado');
              if (leftBySession) {
                setUserStatusState('online');
                setUserStatusReason(null);
                setUserStatusSince(new Date().toISOString());
              } else {
                setUserStatusState(data.user.status);
                setUserStatusReason(data.user.statusReason || null);
                setUserStatusSince(data.user.statusSince || null);
              }
            }
            initialStatusLoadedRef.current = true;
            setAuthUnavailable(false);
            setCurrentUser({
              id: data.user.id,
              name: data.user.name,
              email: data.user.email,
              role: data.user.role,
              permissions: data.user.permissions,
              companyId: data.user.companyId,
              companyLogoThumbUrl: data.user.companyLogoThumbUrl,
              phone: data.user.phone,
              avatarUrl: data.user.avatarUrl,
              viewAllCompanyTickets: data.user.viewAllCompanyTickets,
              mustChangePassword: data.user.mustChangePassword,
              isAdmin: data.user.isAdmin,
              livesInSquad: data.user.livesInSquad,
              internalTeamIds: data.user.internalTeamIds,
              accessProfileId: data.user.accessProfileId,
              adminOfTeamIds: data.user.adminOfTeamIds,
              status: data.user.status,
              statusReason: data.user.statusReason
            });
          } else {
            setCurrentUser(null);
          }
        } else if (res.status === 401) {
          setCurrentUser(null);
        } else {
          // 5xx ou indisponível: o servidor não respondeu. Não é sessão expirada.
          setAuthUnavailable(true);
        }
      } catch (err) {
        setDbStatus('error');
        console.error('❌ AppContext: Erro na inicialização do Auth Nativo:', err);
        if (isMounted) setAuthUnavailable(true);
      } finally {
        if (isMounted) setAuthInitialized(true);
      }
    };

    initAuth();

    return () => {
      isMounted = false;
    };
  }, []);

  // Aviso de nova versão (components/version-update-banner.tsx): compara o
  // BUILD_ID que o Next gerou no deploy atual do servidor contra o que foi
  // capturado na primeira checagem desta aba. 15 min de intervalo (deploy não
  // é evento frequente, diferente do polling de notificação) + checagem ao
  // voltar o foco na aba, pra não esperar até 15 min depois de reabrir o
  // notebook. Some de tela só quando newVersionAvailable vira true — depois
  // disso o polling não tem mais nada a fazer.
  useEffect(() => {
    let isMounted = true;
    let knownBuildId: string | null = null;

    const checkVersion = async () => {
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        if (!res.ok || !isMounted) return;
        const data = await res.json();
        if (knownBuildId === null) {
          knownBuildId = data.buildId;
          return;
        }
        if (data.buildId !== knownBuildId) {
          setNewVersionAvailable(true);
        }
      } catch {
        // Rede instável não deve virar um aviso de versão falso.
      }
    };

    checkVersion();
    const interval = setInterval(checkVersion, 15 * 60 * 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') checkVersion(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      isMounted = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (!authInitialized || !currentUser?.id) return;

    // Sempre verifica, mesmo com a aba em segundo plano/minimizada — antes o
    // polling só rodava com document.visibilityState === 'visible', que é
    // exatamente por que nada chegava com a janela minimizada. Navegadores
    // ainda podem limitar (throttle) intervalos em abas em segundo plano por
    // muito tempo, mas isso é bem melhor que nunca verificar.
    refreshNavBadges();
    const interval = setInterval(() => {
      checkNotifications();
      refreshNavBadges();
    }, 3000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        checkNotifications();
        refreshNavBadges();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authInitialized, currentUser?.id, checkNotifications, refreshNavBadges]);

  // Login SEM recarregar a página (tela de login → dashboard): o usuário chega
  // sem status e o app não passa de novo por initAuth, então o estado local
  // ficava no padrão "Online" — e o primeiro batimento gravava isso por cima do
  // "Ausente > Almoço" que estava no servidor (marcado em outro aparelho).
  // Aqui o status real é buscado ANTES de qualquer gravação. Precisa vir antes
  // do efeito de gravação abaixo (que consome o initialStatusLoadedRef).
  useEffect(() => {
    if (!currentUser || currentUser.role === UserRole.CUSTOMER) return;
    if (initialStatusLoadedRef.current) return; // initAuth já carregou
    let cancelled = false;
    (async () => {
      try {
        const s = await AnalystService.heartbeat();
        if (cancelled || !s) return;
        if (!s.status) {
          // Primeiro uso: ainda não há registro — grava o padrão (Online).
          AnalystService.logStatusChange(currentUser.id, userStatusRef.current.status, userStatusRef.current.reason || undefined).catch(() => {});
          return;
        }
        const leftBySession = s.status === 'offline' && (s.reason === 'Logout' || s.reason === 'Desconectado');
        if (leftBySession) {
          // Logout/desconexão forçada não é escolha: entrar de novo é ficar Online.
          setUserStatus('online');
          return;
        }
        adoptServerStatus({ status: s.status, reason: s.reason, statusSince: s.statusSince });
      } catch (err) {
        console.error('Erro ao carregar o status de presença:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [currentUser?.id]);

  useEffect(() => {
    if (currentUser) {
      if (!initialStatusLoadedRef.current) {
        initialStatusLoadedRef.current = true;
        return;
      }
      if (skipNextStatusWriteRef.current) {
        skipNextStatusWriteRef.current = false;
        return;
      }
      const updateStatus = async () => {
        if (currentUser.role !== UserRole.CUSTOMER) {
          await AnalystService.logStatusChange(currentUser.id, userStatus, userStatusReason || undefined);
        }
      };
      updateStatus();
    }
  }, [userStatus, userStatusReason, currentUser?.id]);

  // Presença real do cliente no chat com a equipe (ver header do
  // components/chat-widget.tsx) — clientes não têm o toggle explícito
  // Online/Ausente da equipe acima, então um heartbeat simples enquanto o
  // app estiver visível é o que dá pra oferecer aqui. Reaproveita
  // analyst_status (nome genérico o bastante: user_id/is_online/last_active)
  // sem inserir em user_status_history, que é só pra log de equipe.
  // Limitação aceita: fechar a aba sem uma próxima visita não marca offline
  // sozinho — fica "online" até o isOnline ficar visualmente pouco confiável
  // (sem um "adeus" explícito não tem como fazer melhor sem infra nova).
  useEffect(() => {
    if (!currentUser || currentUser.role !== UserRole.CUSTOMER) return;
    const beat = () => {
      if (document.visibilityState !== 'visible') return;
      AnalystService.saveStatus({
        userId: currentUser.id,
        isOnline: true,
        lastActive: new Date().toISOString(),
        currentLoad: 0
      }).catch(() => {});
    };
    beat();
    const interval = setInterval(beat, 60000);
    document.addEventListener('visibilitychange', beat);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', beat);
    };
  }, [currentUser?.id, currentUser?.role]);

  // Mesma ideia acima, mas pra equipe (Administrador/Equipe/Time Interno/
  // Funcionário) — sem isso, "Online"/"Ausente" era só um valor gravado uma
  // vez (troca manual no menu) e nunca atualizado sozinho: fechar o
  // navegador sem trocar pra "Ausente" antes deixava a pessoa "disponível"
  // pra sempre nas telas de status (Filas, Equipe). Só atualiza last_active
  // com o status atual (não força online) — quem está "Ausente" continua
  // "Ausente"; o botão de presença (lib/presence.ts) trata como offline
  // quando o last_active fica velho demais, então parar de bater aqui (aba
  // fechada) já resolve sozinho, sem precisar de infra de "adeus" explícito.
  //
  // ATENÇÃO: o batimento NÃO grava o status local. Ele renova a presença e
  // recebe o status que está no servidor, e este aparelho ADOTA esse valor —
  // é isso que faz "Ausente > Almoço" marcado no computador valer também no
  // celular (antes cada aparelho reenviava o próprio estado a cada minuto e o
  // último a bater ganhava). Rodar também ao voltar pra aba/app cobre o celular
  // que estava em segundo plano.
  useEffect(() => {
    if (!currentUser || currentUser.role === UserRole.CUSTOMER) return;
    const userId = currentUser.id;
    let inFlight = false;
    const beat = async () => {
      if (document.visibilityState !== 'visible' || inFlight) return;
      inFlight = true;
      const startedAt = Date.now();
      try {
        const s = await AnalystService.heartbeat();
        // Saiu (logout) ou trocou de usuário enquanto a resposta vinha.
        if (userRef.current?.id !== userId) return;
        // Trocou de status AQUI perto desta resposta: o servidor ainda pode
        // estar com o valor antigo — a troca local manda.
        if (lastLocalStatusChangeAtRef.current > startedAt - 3000) return;
        const local = userStatusRef.current;

        // Sem registro no servidor (primeiro uso): este aparelho cria o dele.
        if (!s || !s.status) {
          AnalystService.logStatusChange(userId, local.status, local.reason || undefined).catch(() => {});
          return;
        }
        // Outro aparelho SAIU do sistema (logout) mas este continua em uso: não
        // derruba quem ainda está trabalhando — reafirma o status daqui.
        if (s.status === 'offline' && s.reason === 'Logout') {
          AnalystService.logStatusChange(userId, local.status, local.reason || undefined).catch(() => {});
          return;
        }
        adoptServerStatus({ status: s.status, reason: s.reason, statusSince: s.statusSince });
      } catch {
        // Falha de rede: o próximo batimento tenta de novo.
      } finally {
        inFlight = false;
      }
    };
    const interval = setInterval(beat, 60000);
    document.addEventListener('visibilitychange', beat);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', beat);
    };
  }, [currentUser?.id, currentUser?.role, adoptServerStatus]);

  useEffect(() => {
    const savedSettings = localStorage.getItem('omni_notif_settings');
    if (savedSettings) {
      try {
        const parsed = JSON.parse(savedSettings);
        if (typeof parsed.ticket_new === 'object') {
           setNotificationSettings(DEFAULT_SETTINGS);
        } else {
           // Mescla com os defaults (não substitui) para que campos novos
           // (ex: osNotificationsEnabled) adicionados depois que o usuário já
           // tinha uma preferência salva continuem com o valor padrão em vez
           // de undefined/false.
           setNotificationSettings({ ...DEFAULT_SETTINGS, ...parsed });
        }
      } catch (e) {
        console.error('Error loading settings', e);
      }
    }

    const savedNotifs = localStorage.getItem('omni_notif_history');
    if (savedNotifs) {
      try {
        const parsedNotifications = JSON.parse(savedNotifs);
        parsedNotifications
          .filter((n: AppNotification) => n.sourceId && n.recipientId)
          .forEach((n: AppNotification) => notificationSourceIdsRef.current.add(`${n.recipientId}:${n.sourceId}`));
        // Avisos de chat gravados antes da regra do sininho (isBellNotification)
        // saem da lista — o sourceId continua registrado acima, então não
        // voltam a disparar como novos.
        setNotifications((parsedNotifications as AppNotification[]).filter(n => isBellNotification(n.type)));
      } catch (e) {
        console.error('Error loading notifications', e);
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setOsNotificationPermission('unsupported');
      return;
    }
    setOsNotificationPermission(Notification.permission);
  }, []);

  const requestOsNotificationPermission = React.useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const result = await Notification.requestPermission();
      setOsNotificationPermission(result);
      if (result === 'granted') {
        subscribeToPush().catch(e => console.error('Error subscribing to push:', e));
      }
    } catch (e) {
      console.error('Error requesting OS notification permission:', e);
    }
  }, []);

  const updateNotificationSettings = React.useCallback((newSettings: Partial<NotificationSettings>) => {
    setNotificationSettings(prev => {
      const updated = { ...prev, ...newSettings };
      localStorage.setItem('omni_notif_settings', safeJsonStringify(updated));
      return updated;
    });
  }, []);

  useEffect(() => {
    const unlock = () => {
      if (audioUnlockedRef.current) return;

      const audio = new Audio('/audio/Alerta.mp3');
      audio.muted = true;
      audio.volume = 0;
      audio.play()
        .then(() => {
          audio.pause();
          audio.currentTime = 0;
          audioUnlockedRef.current = true;
        })
        .catch(() => {});
      window.removeEventListener('click', unlock);
      window.removeEventListener('keydown', unlock);
      console.log('Audio Context Unlocked');
    };
    window.addEventListener('click', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('click', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const markNotificationRead = React.useCallback((id: string | 'all') => {
    setNotifications(prev => {
      const updated = id === 'all' 
        ? prev.map(n => ({ ...n, read: true }))
        : prev.map(n => n.id === id ? { ...n, read: true } : n);
      localStorage.setItem('omni_notif_history', safeJsonStringify(updated));
      return updated;
    });
  }, []);

  // Chamado ao abrir o sino: zera o número vermelho sem marcar nada como lido.
  const markNotificationsSeen = React.useCallback(() => {
    setNotifications(prev => {
      if (!prev.some(n => !n.seen)) return prev;
      const updated = prev.map(n => n.seen ? n : { ...n, seen: true });
      localStorage.setItem('omni_notif_history', safeJsonStringify(updated));
      return updated;
    });
  }, []);

  const markNotificationsAsReadByTarget = React.useCallback((targetId: string) => {
    setNotifications(prev => {
      const hasUnread = prev.some(n => n.targetId === targetId && !n.read);
      if (!hasUnread) return prev;

      const updated = prev.map(n => n.targetId === targetId ? { ...n, read: true } : n);
      localStorage.setItem('omni_notif_history', safeJsonStringify(updated));
      return updated;
    });
  }, []);

  const clearNotifications = React.useCallback(() => {
    setNotifications([]);
    localStorage.removeItem('omni_notif_history');
  }, []);

  // Notificações de chat ficam guardadas no localStorage (persistem entre reloads),
  // então se a conversa de origem for encerrada/apagada elas viram "fantasmas" que
  // nunca mais somem sozinhas. Remove qualquer notificação de chat cujo targetId
  // não corresponda a nenhuma sessão atualmente existente.
  const pruneStaleChatNotifications = React.useCallback((validSessionIds: string[]) => {
    const validIds = new Set(validSessionIds);
    setNotifications(prev => {
      const filtered = prev.filter(n => !n.type.startsWith('chat_') || !n.targetId || validIds.has(n.targetId));
      if (filtered.length === prev.length) return prev;
      localStorage.setItem('omni_notif_history', safeJsonStringify(filtered));
      return filtered;
    });
  }, []);

  // Fonte única: o Perfil de Acesso do usuário (currentUser.permissions, já
  // resolvido no login/`/api/auth/me` via profiles.access_profile_id). Sem
  // fallback pra uma cópia hardcoded — se o perfil não carregou permissões,
  // nega por padrão em vez de reafirmar um conjunto potencialmente
  // desatualizado (ver auditoria: a cópia antiga em UserService podia
  // divergir silenciosamente do que estava salvo no perfil real).
  const hasPermission = React.useCallback((permission: Permission) => {
    if (!currentUser) return false;
    if (currentUser.role === UserRole.ADMIN) return true;
    return Array.isArray(currentUser.permissions) && currentUser.permissions.includes(permission);
  }, [currentUser]);

  const userNotifications = React.useMemo(() => 
    notifications.filter(n => n.recipientId === currentUser?.id),
  [notifications, currentUser?.id]);

return (
    <AppContext.Provider value={{ 
      currentUser, 
      setCurrentUser,
      authInitialized,
      authUnavailable,
      hasPermission,
      isNewTicketModalOpen, 
      setIsNewTicketModalOpen,
      preselectedUserId,
      setPreselectedUserId,
      preselectedCompanyId,
      setPreselectedCompanyId,
      prefilledTicketTitle,
      setPrefilledTicketTitle,
      prefilledTicketDescription,
      setPrefilledTicketDescription,
      pendingTicketDraft,
      setPendingTicketDraft,
      isOmniChatOpen,
      setIsOmniChatOpen,
      isOmniChatExpanded,
      setIsOmniChatExpanded,
      activeOmniChatId,
      setActiveOmniChatId,
      refreshTrigger,
      triggerRefresh,
      notifications: userNotifications,
      addNotification,
      markNotificationRead,
      markNotificationsSeen,
      markNotificationsAsReadByTarget,
      clearNotifications,
      pruneStaleChatNotifications,
      playSound,
      suppressTicketAssignedNotification,
      notificationSettings,
      updateNotificationSettings,
      osNotificationPermission,
      requestOsNotificationPermission,
      whatsappStatus,
      setWhatsappStatus,
      dbStatus,
      newVersionAvailable,
      userStatus,
      userStatusReason,
      lunchSecondsRemaining,
      absenceReasons,
      setUserStatus,
      refreshAbsenceReasons,
      navBadges,
      refreshNavBadges,
      markTicketNotificationsRead,
      markInternalTicketNotificationsRead
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
