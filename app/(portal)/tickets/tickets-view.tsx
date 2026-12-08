"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { useEscapeToClose } from '@/hooks/use-escape-to-close';
import { StyledSelect } from '@/components/styled-select';
import {
  Ticket,
  TicketStatus,
  Permission,
  UserRole,
  Attachment,
} from "@/lib/types";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { prefetchTicketModalReferenceData, useProfilesLiteQuery, useConfigPrioritiesQuery, useConfigStatusesQuery } from "@/lib/query-hooks";
import { TicketService } from "@/lib/services/ticket-service";

import { SearchFilters, searchTickets, getQuickFilterCounts, QuickFilterCounts, TicketSort } from "@/lib/search";
import { isClosedTicketStatus, isInProgressTicketStatus } from "@/lib/ticket-status";
import { getTicketSlaStatus, isTicketSlaExempt } from "@/lib/sla";
import { mergeTickets } from "@/lib/services/chat-session-actions";
import { ConfigService } from "@/lib/services/config-service";
import { findStatusColor } from "@/lib/status-colors";
import { TicketExportButton } from "@/components/ticket-export-button";
import type { ReportExportColumn } from "@/lib/export/table-export";
import {
  FileText,
  ChevronLeft,
  ChevronRight,
  Star,
  ArrowUpDown,
  GripVertical,
  Loader2,
  CheckSquare,
  Square,
  Users,
  RefreshCw,
  X,
  GitMerge,
  Tag,
  Link2,
  Clock,
  MessageCircle,
  Plus,
  Inbox,
  User as UserIcon,
  AlertTriangle,
  Flame,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AnimatePresence, motion } from "motion/react";
import { ModernSearchBar } from "@/components/modern-search-bar";
import { TicketDetailModal } from "@/components/ticket-detail-modal";
import { UserAvatar } from "@/components/user-avatar";
import { InlineAssigneePicker } from "@/components/inline-assignee-picker";
import { useApp } from "@/app/app-context";
import {
  DndContext,
  DragOverlay,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragStartEvent,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import { KANBAN_BOARD_CLASS, KANBAN_COLUMN_CLASS } from '@/lib/kanban-layout';
import { useCollapsedKanbanColumns } from '@/hooks/use-collapsed-kanban-columns';
import { KanbanCollapseButton, KanbanCollapsedColumn } from '@/components/kanban-collapse';

interface Column {
  id: string;
  label: string;
  sortable?: boolean;
}

interface TicketKanbanStatusMeta {
  value: string;
  label: string;
  color: string;
  dot: string;
  accent: string;
  isClosed: boolean;
}

// Chave sintética da coluna de substatus (pedido do usuário, 2026-10-29) —
// nunca bate com um ticket.status real, então não colide com o agrupamento
// normal por status. Só existe pro substatus "Aguardando Publicação", dentro
// de "Aguardando Equipe Interna" — os demais substatus continuam dentro da
// coluna do próprio status pai, sem coluna própria.
const AGUARDANDO_PUBLICACAO_COLUMN_KEY = '__substatus:Aguardando Publicação__';
// Tipado como `string` (não inferido como literal) de propósito: `ticket.status`
// é `TicketStatus`, um enum fixo que não inclui os status dinâmicos de
// `config_statuses` (ex. esta "Aguardando Equipe Interna") — comparar contra um
// literal faria o TS recusar por "sem overlap"; `string` evita o falso positivo.
const AGUARDANDO_PUBLICACAO_PARENT_STATUS: string = 'Aguardando Equipe Interna';
const AGUARDANDO_PUBLICACAO_SUBSTATUS: string = 'Aguardando Publicação';

const DEFAULT_TICKET_KANBAN_STATUSES: TicketKanbanStatusMeta[] = [
  { value: "Novo", label: "Novo", color: "bg-[var(--surface-info)] text-[var(--text-info)]", dot: "bg-[var(--text-info)]", accent: "#2563EB", isClosed: false },
  { value: "Em Atendimento", label: "Em Atendimento", color: "bg-[var(--surface-warning)] text-[var(--text-warning)]", dot: "bg-[var(--text-warning-strong)]", accent: "#D97706", isClosed: false },
  { value: "Aguardando Cliente", label: "Aguardando Cliente", color: "bg-[var(--surface-pill)] text-[var(--text-secondary)]", dot: "bg-[var(--text-secondary)]", accent: "#64748B", isClosed: false },
  { value: "Concluído", label: "Concluído", color: "bg-[var(--surface-success)] text-[var(--text-success)]", dot: "bg-[var(--text-success)]", accent: "#16A34A", isClosed: true },
];

function SortableHeader({
  column,
  sortConfig,
  onSort,
}: {
  column: Column;
  sortConfig: { key: string; direction: "asc" | "desc" } | null;
  onSort: (key: string) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: column.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 10 : 0,
    position: "relative" as const,
  };

  return (
    <th
      ref={setNodeRef}
      style={style}
      className={cn(
        "px-3 xl:px-6 py-4 xl:py-5 text-[10px] font-semibold uppercase text-[var(--text-tertiary)] tracking-widest transition-colors whitespace-nowrap",
        column.sortable && "cursor-pointer hover:text-[var(--accent-text)]",
        isDragging && "bg-[var(--surface-card)] shadow-lg opacity-80",
      )}
    >
      <div className="flex items-center gap-2">
        <div
          {...attributes}
          {...listeners}
          className="cursor-grab active:cursor-grabbing p-1 -ml-2 text-slate-300 hover:text-[var(--text-tertiary)]"
        >
          <GripVertical size={10} />
        </div>
        <div
          className={cn("flex-1 flex items-center gap-2", column.sortable && "cursor-pointer")}
          onClick={() => column.sortable && onSort(column.id)}
        >
          {column.label}
          {column.sortable && (
            <ArrowUpDown
              size={12}
              className={cn(
                "transition-colors",
                sortConfig?.key === column.id
                  ? "text-[var(--accent-text)]"
                  : "text-slate-200",
              )}
            />
          )}
        </div>
      </div>
    </th>
  );
}

// Mesmo vocabulário de cor do Kanban em Tickets Internos — o anel do chip
// usa a cor do status mais urgente entre os tickets internos vinculados.
// "Resolvido" (cadastrado depois) pintava com o azul do "Novo" — 2026-11-24.
const INTERNAL_STATUS_RANK: Record<string, number> = { 'Em Andamento': 0, 'Novo': 1, 'Em Espera': 2, 'Resolvido': 3, 'Concluído': 4 };
const INTERNAL_STATUS_DOT: Record<string, string> = {
  'Novo': 'bg-[var(--text-info)]',
  'Em Andamento': 'bg-[var(--text-warning)]',
  'Em Espera': 'bg-[var(--text-secondary)]',
  'Resolvido': 'bg-[var(--text-success)]',
  'Concluído': 'bg-[var(--text-success)]',
};

interface InternalLinkRow {
  ticket_id: string;
  internal_ticket_id: string;
  status: string;
}

export function TicketsView({
  viewToggle,
  viewModeSwitcher,
  viewMode,
  openTicketId,
}: {
  viewToggle?: React.ReactNode;
  viewModeSwitcher?: React.ReactNode;
  viewMode: "cards" | "table" | "kanban";
  openTicketId?: string | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // Fase 4 (roadmap de cache): dispara ANTES do clique tudo que o modal do
  // chamado vai buscar — pelo hover, não pelo clique, pra já estar no cache
  // (ou pelo menos em voo) quando o modal realmente abrir.
  const prefetchTicketModal = () => prefetchTicketModalReferenceData(queryClient);
  const { currentUser, hasPermission, notifications, setIsNewTicketModalOpen, pendingTicketDraft, setPendingTicketDraft, refreshTrigger } = useApp();
  const [internalLinks, setInternalLinks] = useState<InternalLinkRow[]>([]);
  const [filteredTickets, setFilteredTickets] = useState<Ticket[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [openDraft, setOpenDraft] = useState<{ text: string; attachments: Attachment[]; visibleToCustomer: boolean } | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [pageSize] = useState(10);
  // Kanban não pagina por número de página como Tabela/Cards — mostra um
  // LOTE (sempre a partir do começo) que só cresce com "Carregar mais"/
  // "Carregar todos", igual ao padrão já usado em Meus Chamados/Tickets
  // Internos. Antes o board pedia o mesmo pageSize=10 da tabela (o servidor
  // também travava em 10, ver app/api/search/route.ts) e nunca tinha como
  // ver o resto — só 10 chamados no total, espalhados pelas colunas.
  const KANBAN_BATCH_SIZE = 60;
  const [kanbanPageSize, setKanbanPageSize] = useState(KANBAN_BATCH_SIZE);
  const [searchFilters, setSearchFilters] = useState<SearchFilters>({});
  // Atalhos rápidos do cabeçalho (Todos/Minhas/Sem responsável/Atrasadas/
  // Alta prioridade) — dimensão independente do painel de Filtros avançados
  // do ModernSearchBar, combinada com ele só na hora de chamar a API.
  const [quickFilter, setQuickFilter] = useState<"all" | "mine" | "unassigned" | "overdue" | "high">("all");
  const [quickCounts, setQuickCounts] = useState<QuickFilterCounts>({ all: 0, mine: 0, unassigned: 0, overdue: 0, high: 0 });
  const [sortConfig, setSortConfig] = useState<{
    key: string;
    direction: "asc" | "desc";
  } | null>(null);
  const [kanbanStatuses, setKanbanStatuses] = useState<TicketKanbanStatusMeta[]>(DEFAULT_TICKET_KANBAN_STATUSES);

  // Bulk actions state
  const [selectedTickets, setSelectedTickets] = useState<string[]>([]);
  const [showBulkActions, setShowBulkActions] = useState(false);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [isMergeModalOpen, setIsMergeModalOpen] = useState(false);
  const [isTitleModalOpen, setIsTitleModalOpen] = useState(false);
  const [isTagsModalOpen, setIsTagsModalOpen] = useState(false);
  const [isPriorityModalOpen, setIsPriorityModalOpen] = useState(false);
  useEscapeToClose(isTransferModalOpen, () => setIsTransferModalOpen(false));
  useEscapeToClose(isStatusModalOpen, () => setIsStatusModalOpen(false));
  useEscapeToClose(isMergeModalOpen, () => setIsMergeModalOpen(false));
  useEscapeToClose(isTitleModalOpen, () => setIsTitleModalOpen(false));
  useEscapeToClose(isTagsModalOpen, () => setIsTagsModalOpen(false));
  useEscapeToClose(isPriorityModalOpen, () => setIsPriorityModalOpen(false));
  const [selectedTeamId, setSelectedTeamId] = useState<string>('');
  const [selectedAssigneeId, setSelectedAssigneeId] = useState<string>('');
  const [selectedMasterTicketId, setSelectedMasterTicketId] = useState<string>('');
  const [newBulkTitle, setNewBulkTitle] = useState<string>('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tags, setTags] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [teamMembers, setTeamMembers] = useState<any[]>([]);

  const [columns, setColumns] = useState<Column[]>([
    { id: "id", label: "ID", sortable: true },
    { id: "title", label: "Assunto", sortable: true },
    { id: "company", label: "Cliente", sortable: true },
    { id: "assignee", label: "Responsável", sortable: true },
    { id: "status", label: "Status", sortable: true },
    { id: "priority", label: "Prioridade", sortable: true },
    { id: "sla", label: "Vencimento", sortable: true },
    { id: "action", label: "Ação", sortable: false },
  ]);

  const [loading, setLoading] = useState(true);
  // Prioridades via React Query (mesmo cache do modal de detalhe do chamado,
  // ticket-detail-modal.tsx) — antes era um fetch avulso, feito UMA vez só
  // (guardado por referenceDataUserIdRef) e nunca mais atualizado. Editar o
  // SLA de uma prioridade em Configurações invalida esse cache (ver
  // system-config-content.tsx, queryClient.invalidateQueries), então o modal
  // já pegava o valor novo na próxima abertura — mas a coluna Vencimento desta
  // lista continuava calculando com o sla_hours ANTIGO até a página ser
  // recarregada. Compartilhar o mesmo hook elimina a divergência na raiz, em
  // vez de só encurtar a janela de desatualização (2026-10-14).
  const prioritiesQuery = useConfigPrioritiesQuery();
  const priorities = (prioritiesQuery.data as any[]) || [];
  // Lista COMPLETA de status (inclusive sub-status, com `slaExempt`) — mesmo
  // cache de react-query que o resto da tela já usa pra outras configs, só
  // pra checar isenção de SLA por sub-status (ver lib/sla.ts,
  // isTicketSlaExempt). `kanbanStatuses` abaixo é um recorte à parte, só com
  // os status de TOPO e já no formato do board — não serve pra isso.
  const allStatusesQuery = useConfigStatusesQuery('ticket');
  const allStatuses = (allStatusesQuery.data as any[]) || [];
  const [companies, setCompanies] = useState<any[]>([]);
  const [queues, setQueues] = useState<any[]>([]);
  // Só usado pra achar nome/iniciais do responsável (nunca avatar, ver uso
  // abaixo) — via hook compartilhado "lite" (sem avatar_url) em vez de
  // /api/users?type=all buscado do zero toda vez que a tela monta. É a tela
  // mais visitada do sistema, então esse era o maior desperdício de payload.
  const { data: usersLiteData } = useProfilesLiteQuery();
  // useMemo é essencial: `users` entra na dependência de um useEffect abaixo
  // (loadMembers) que chama setState — sem memo, `(data || [])` cria um
  // array novo a cada render enquanto a query não resolve, causando loop de
  // render infinito (mesmo bug já visto e corrigido em chat-widget.tsx).
  const users = useMemo(() => (usersLiteData || []) as any[], [usersLiteData]);
  const lastAutomaticRequestKeyRef = useRef('');
  const referenceDataUserIdRef = useRef('');
  // Guard de ordem pro `loadTickets()` — mesmo padrão de
  // `sessionsReloadSeqRef` em chat-widget.tsx. Sem isso, digitar rápido na
  // busca (cada tecla reseta o debounce de 300ms de ModernSearchBar, mas
  // chamadas de rede já disparadas continuam correndo) deixava uma resposta
  // MAIS ANTIGA (ex.: busca por "58", larga, casa muita coisa) sobrescrever
  // uma resposta MAIS NOVA que já tinha voltado (ex.: busca final "5837",
  // estreita) se a antiga demorasse mais pra responder — a Tabela/Kanban
  // ficava mostrando um resultado velho e sem relação com o texto digitado,
  // enquanto os chips de contagem (protegidos por cleanup de useEffect)
  // já mostravam o número certo. `loadTickets` é chamado em vários pontos
  // (efeito de busca, após cada ação em lote) — o guard mora na própria
  // função pra proteger todos eles de uma vez.
  const ticketsFetchSeqRef = useRef(0);

  // Trocar responsável direto na lista usa a mesma permissão da edição de
  // chamado — é a mesma escrita, só que sem abrir o registro.
  const canReassign = hasPermission(Permission.TICKETS_WRITE) || currentUser?.role === UserRole.ADMIN;
  // tickets:write já cobre isso (não muda) — tickets:status_change dá SÓ a
  // troca de status (Kanban/lote), sem liberar os demais campos.
  const canChangeStatus = hasPermission(Permission.TICKETS_WRITE) || hasPermission(Permission.TICKETS_STATUS_CHANGE) || currentUser?.role === UserRole.ADMIN;
  const canMergeTickets = hasPermission(Permission.TICKETS_MERGE) || currentUser?.role === UserRole.ADMIN;

  // Só quem atende entra na lista de responsáveis (mesmo recorte do modal de
  // transferência em lote): Cliente/Funcionário nunca são responsáveis.
  const assignableUsers = useMemo(
    () => users
      .filter((u: any) => ['Administrador', 'Equipe', 'Time Interno'].includes(u.role))
      .map((u: any) => ({ id: u.id, name: u.name, avatarThumbUrl: u.avatarThumbUrl })),
    [users]
  );

  // A troca otimista fica definida mais abaixo, junto de filteredTickets e
  // bulkUpdateTickets (ver reassignTicket).

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const bulkUpdateTickets = async (ids: string[], updates: any) => {
    const res = await fetch('/api/tickets', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, updates })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Erro na atualização em lote');
    }
  };

  // Troca de responsável direto na lista, OTIMISTA: a linha mostra o novo
  // responsável na hora e volta ao anterior se o servidor recusar. Numa fila de
  // redistribuição, esperar o ida-e-volta a cada clique inviabiliza a tarefa —
  // e a recusa é rara o bastante para valer o desfazer.
  const reassignTicket = async (ticketId: string, assigneeId: string | null) => {
    const anterior = filteredTickets.find(t => t.id === ticketId)?.assigneeId ?? null;
    setFilteredTickets(prev =>
      prev.map(t => (t.id === ticketId ? { ...t, assigneeId: assigneeId || undefined } : t))
    );
    try {
      await bulkUpdateTickets([ticketId], { assigneeId });
      const nome = assigneeId ? (users.find((u: any) => u.id === assigneeId)?.name || 'responsável') : null;
      toast.success(nome ? `Chamado atribuído a ${nome}.` : 'Responsável removido do chamado.');
    } catch (err: any) {
      setFilteredTickets(prev =>
        prev.map(t => (t.id === ticketId ? { ...t, assigneeId: anterior || undefined } : t))
      );
      toast.error(err?.message || 'Não foi possível trocar o responsável.');
    }
  };

  // Sobrepõe a dimensão do chip ativo (Minhas/Sem responsável/Atrasadas/Alta
  // prioridade) em cima do que já está nos Filtros avançados — as duas
  // fontes de filtro convivem porque são independentes (ex.: dá pra ter
  // status=Novo no painel avançado E o chip "Minhas" ativo ao mesmo tempo).
  const effectiveFilters = useMemo<SearchFilters>(() => {
    if (quickFilter === "mine") return { ...searchFilters, assigneeId: currentUser?.id };
    if (quickFilter === "unassigned") return { ...searchFilters, unassigned: true };
    if (quickFilter === "overdue") return { ...searchFilters, slaOverdue: true };
    if (quickFilter === "high") return { ...searchFilters, highPriority: true };
    return searchFilters;
  }, [searchFilters, quickFilter, currentUser?.id]);

  const loadTickets = async () => {
    if (!currentUser) return;
    const seq = ++ticketsFetchSeqRef.current;
    setLoading(true);
    try {
      // Escopo por papel (Cliente só vê a própria empresa; quem não tem
      // Central de Atendimento só vê fila/atribuição própria) já é aplicado
      // no servidor (app/api/search/route.ts, buildScopeWhere) — dentro do
      // WHERE, antes da paginação. Fazer de novo aqui client-side, depois de
      // já ter só os `pageSize` da página atual, era o bug: podia sobrar
      // menos itens que o anunciado (ou nenhum) mesmo havendo mais páginas.
      // Kanban sempre busca a partir da página 1, com o LOTE crescente de
      // kanbanPageSize (ver comentário na declaração do state) — Tabela/Cards
      // continuam com a paginação numerada de sempre.
      // Kanban não tem cabeçalho clicável — ordenação só vale pra
      // Tabela/Cards (sortConfig.key já é um dos ids válidos de `columns`).
      const result = viewMode === "kanban"
        ? await searchTickets(effectiveFilters, 1, kanbanPageSize)
        : await searchTickets(effectiveFilters, currentPage, pageSize, sortConfig as TicketSort | null);

      // Só aplica se ainda for o pedido mais recente — ver comentário no
      // `ticketsFetchSeqRef` acima.
      if (seq !== ticketsFetchSeqRef.current) return;
      setFilteredTickets(result.tickets);
      setTotalCount(result.total);
      setTotalPages(Math.ceil(result.total / pageSize));
    } catch (error: any) {
      console.error("Error loading tickets:", error);
      // Mantém a lista anterior na tela e avisa — antes um erro da busca
      // derrubava a página inteira (2026-11-23).
      if (error?.name !== "AbortError" && seq === ticketsFetchSeqRef.current) {
        toast.error("Não foi possível carregar os chamados com esse filtro. Tente de novo.");
      }
    } finally {
      if (seq === ticketsFetchSeqRef.current) setLoading(false);
    }
  };

  const handleSearch = async (filters: SearchFilters, page: number) => {
    setSearchFilters(filters);
    setCurrentPage(page);
    setKanbanPageSize(KANBAN_BATCH_SIZE);
  };

  const handleQuickFilterChange = (key: typeof quickFilter) => {
    setQuickFilter(key);
    setCurrentPage(1);
    setKanbanPageSize(KANBAN_BATCH_SIZE);
  };

  const handlePagination = (newPage: number) => {
    setCurrentPage(newPage);
  };

  // Mesmo teto de 500 do servidor (app/api/search/route.ts) — sem isso o
  // botão prometeria "todos" e a resposta viria cortada em silêncio.
  const KANBAN_MAX_PAGE_SIZE = 500;
  const handleKanbanLoadMore = () => setKanbanPageSize(prev => Math.min(prev + KANBAN_BATCH_SIZE, KANBAN_MAX_PAGE_SIZE));
  const handleKanbanLoadAll = () => setKanbanPageSize(Math.min(Math.max(totalCount, KANBAN_BATCH_SIZE), KANBAN_MAX_PAGE_SIZE));

  useEffect(() => {
    if (!currentUser?.id) return;
    const requestKey = viewMode === "kanban"
      ? `${currentUser.id}:kanban:${kanbanPageSize}:${JSON.stringify(effectiveFilters)}:${refreshTrigger}`
      : `${currentUser.id}:${currentPage}:${JSON.stringify(effectiveFilters)}:${JSON.stringify(sortConfig)}:${refreshTrigger}`;
    if (lastAutomaticRequestKeyRef.current === requestKey) return;
    lastAutomaticRequestKeyRef.current = requestKey;
    loadTickets();
  }, [currentUser?.id, currentPage, viewMode, kanbanPageSize, effectiveFilters, sortConfig, refreshTrigger]);

  // Contagens dos chips — independem de qual chip está ativo (mostram as 5
  // colunas de uma vez), só acompanham os Filtros avançados/busca de texto.
  useEffect(() => {
    if (!currentUser?.id) return;
    let cancelled = false;
    getQuickFilterCounts(searchFilters, currentUser.id)
      .then((counts) => { if (!cancelled) setQuickCounts(counts); })
      .catch((err) => console.error("Error loading quick filter counts:", err));
    return () => { cancelled = true; };
  }, [currentUser?.id, searchFilters]);

  useEffect(() => {
    if (!currentUser?.id) return;
    if (referenceDataUserIdRef.current === currentUser.id) return;
    referenceDataUserIdRef.current = currentUser.id;

    const loadReferenceData = async () => {
      try {
        const [cRes, qRes] = await Promise.all([
          fetch('/api/companies').then(r => r.json()),
          fetch('/api/config?type=queues').then(r => r.json()),
        ]);
        setCompanies(cRes);
        setQueues(qRes);
      } catch (error) {
        console.error('Error loading ticket reference data:', error);
      }
    };

    loadReferenceData();
  }, [currentUser?.id]);

  // Deep link "/tickets?open=<id>" — usado pela cópia de nota de Ticket
  // Interno pra Chamado (internal-tickets/[id]/page.tsx), que navega pra cá
  // já com um rascunho pendente em pendingTicketDraft. Busca o ticket na
  // lista carregada primeiro (caminho comum) e só cai pro fetch direto se
  // ele estiver fora do filtro/página atual.
  useEffect(() => {
    if (!openTicketId) return;
    let cancelled = false;
    (async () => {
      const local = filteredTickets.find((t) => t.id === openTicketId);
      const found = local || (await TicketService.getById(openTicketId));
      if (cancelled) return;
      if (!found) {
        toast.error('Chamado não encontrado.');
      } else {
        setSelectedTicket(found);
        if (pendingTicketDraft?.ticketId === openTicketId) {
          setOpenDraft({
            text: pendingTicketDraft.text,
            attachments: pendingTicketDraft.attachments,
            visibleToCustomer: pendingTicketDraft.visibleToCustomer,
          });
          setPendingTicketDraft(null);
        }
      }
      router.replace('/tickets');
    })();
    return () => {
      cancelled = true;
    };
  }, [openTicketId]);

  // Chip de "tickets internos vinculados" na lista — só busca pra quem
  // efetivamente enxerga a tela de tickets internos.
  useEffect(() => {
    if (!currentUser?.id || !hasPermission(Permission.INTERNAL_TICKETS_VIEW)) return;
    fetch('/api/tickets?action=internal-links')
      .then(r => r.json())
      .then(setInternalLinks)
      .catch(() => {});
  }, [currentUser?.id, hasPermission]);

  // Status pra montar as colunas do Kanban — mesmo cadastro (Configurações >
  // Geral > Status) usado no board de Tickets Internos e no Dashboard.
  // "Mesclado" nunca vira coluna (pedido do usuário, 2026-09-29): mesclar é
  // uma operação de bastidor (SQL direto, sem passar pelo PATCH normal — ver
  // seção 15 do CLAUDE.md), não um passo do fluxo que alguém arrastaria um
  // card para dentro/fora.
  useEffect(() => {
    async function loadKanbanStatuses() {
      try {
        const data = await ConfigService.getStatuses('ticket');
        const topLevel = data.filter(s => !s.parentStatusId && s.label !== 'Mesclado');
        if (topLevel.length > 0) {
          setKanbanStatuses(topLevel.map(s => {
            const c = findStatusColor(s.color);
            return { value: s.label, label: s.label, color: `${c.bg} ${c.text}`, dot: c.dot, accent: c.accent, isClosed: !!s.isClosed };
          }));
        }
      } catch (error) {
        console.error('Error loading ticket statuses for kanban:', error);
      }
    }
    loadKanbanStatuses();
  }, []);

  // Coluna de status fechado (hoje só "Concluído", já que "Mesclado" foi
  // excluído acima) só aparece quando "Mostrar chamados encerrados" está
  // marcado no painel de Filtros — e, marcado, vira a ÚNICA coluna (pedido do
  // usuário, 2026-09-29): sem isso, o board sempre carregava/mostrava chamado
  // fechado misturado com os em aberto, mesmo com o filtro desmarcado.
  const displayedKanbanStatuses = useMemo(() => {
    const base = kanbanStatuses.filter(s => (effectiveFilters.includeClosed ? s.isClosed : !s.isClosed));
    // Coluna extra só pro substatus "Aguardando Publicação" (pedido do
    // usuário, 2026-10-29) — nunca aparece junto de "Mostrar chamados
    // encerrados" (ela é sempre aberta, não faz sentido nesse modo, que já
    // vira "só a coluna fechada" de propósito). Entra logo depois da coluna
    // "Aguardando Equipe Interna"; se essa coluna não existir no cadastro
    // (ex.: status renomeado), cai no início em vez de sumir sem explicação.
    if (effectiveFilters.includeClosed) return base;
    const parentIdx = base.findIndex(s => s.value === AGUARDANDO_PUBLICACAO_PARENT_STATUS);
    const parent = kanbanStatuses.find(s => s.value === AGUARDANDO_PUBLICACAO_PARENT_STATUS);
    if (!parent) return base;
    const substatusColumn: TicketKanbanStatusMeta = {
      value: AGUARDANDO_PUBLICACAO_COLUMN_KEY,
      label: AGUARDANDO_PUBLICACAO_SUBSTATUS,
      color: parent.color,
      dot: parent.dot,
      accent: parent.accent,
      isClosed: false,
    };
    const result = [...base];
    result.splice(parentIdx + 1, 0, substatusColumn);
    return result;
  }, [kanbanStatuses, effectiveFilters.includeClosed]);

  const internalLinksByTicket = useMemo(() => {
    const map = new Map<string, InternalLinkRow[]>();
    internalLinks.forEach((l) => {
      if (!map.has(l.ticket_id)) map.set(l.ticket_id, []);
      map.get(l.ticket_id)!.push(l);
    });
    return map;
  }, [internalLinks]);

  const getInternalChip = (ticketId: string) => {
    const items = internalLinksByTicket.get(ticketId);
    if (!items || items.length === 0) return null;
    const worst = [...items].sort((a, b) => (INTERNAL_STATUS_RANK[a.status] ?? 1) - (INTERNAL_STATUS_RANK[b.status] ?? 1))[0];
    const unread = items.some((it) => notifications.some((n) => n.targetId === it.internal_ticket_id && !n.read));
    return { count: items.length, status: worst.status, unread };
  };

  // Bulk actions functions
  const toggleSelectAll = () => {
    if (selectedTickets.length === filteredTickets.length) {
      setSelectedTickets([]);
    } else {
      setSelectedTickets(filteredTickets.map(t => t.id));
    }
  };

  const toggleSelectTicket = (ticketId: string) => {
    setSelectedTickets(prev =>
      prev.includes(ticketId)
        ? prev.filter(id => id !== ticketId)
        : [...prev, ticketId]
    );
  };

  const handleBulkTransfer = async () => {
    if (!selectedAssigneeId || selectedTickets.length === 0) return;

    try {
      await bulkUpdateTickets(selectedTickets, { assigneeId: selectedAssigneeId });

      toast.success(`${selectedTickets.length} chamado(s) transferido(s) com sucesso!`);
      setSelectedTickets([]);
      setIsTransferModalOpen(false);
      loadTickets();
    } catch (error: any) {
      toast.error('Erro ao transferir: ' + error.message);
    }
  };

  const handleBulkStatusChange = async (newStatus: string) => {
    if (selectedTickets.length === 0) return;
    if (!canChangeStatus) {
      toast.error('Você não tem permissão para alterar o status de chamados.');
      return;
    }

    try {
      await bulkUpdateTickets(selectedTickets, { status: newStatus });

      toast.success(`${selectedTickets.length} chamado(s) atualizado(s) para "${newStatus}"`);
      setSelectedTickets([]);
      setIsStatusModalOpen(false);
      loadTickets();
    } catch (error: any) {
      toast.error('Erro ao alterar status: ' + error.message);
    }
  };

  // Muda o status de UM chamado só — usado pelo drag-and-solto do Kanban
  // (arrastar um card pra outra coluna), reaproveitando o mesmo endpoint da
  // ação em lote. newSubStatus só vai explícito quando a coluna de destino
  // exige um (hoje só "Aguardando Publicação") — omitido, o servidor já zera
  // o substatus sozinho junto de qualquer troca de status (ver PATCH em
  // app/api/tickets/route.ts).
  const handleSingleStatusChange = async (ticketId: string, newStatus: string, newSubStatus?: string | null) => {
    if (!canChangeStatus) {
      toast.error('Você não tem permissão para alterar o status de chamados.');
      return;
    }
    try {
      await bulkUpdateTickets([ticketId], newSubStatus !== undefined ? { status: newStatus, subStatus: newSubStatus } : { status: newStatus });
      await loadTickets();
    } catch (error: any) {
      toast.error('Erro ao alterar status: ' + error.message);
    }
  };

  const handleMergeTickets = async () => {
    if (!selectedMasterTicketId || selectedTickets.length < 2) return;
    if (!canMergeTickets) {
      toast.error('Você não tem permissão para mesclar chamados.');
      return;
    }

    const ticketsToMerge = selectedTickets.filter(id => id !== selectedMasterTicketId);
    const masterTicket = filteredTickets.find(t => t.id === selectedMasterTicketId);

    if (!masterTicket) {
      toast.error('Chamado principal não encontrado');
      return;
    }

    try {
      const result = await mergeTickets(ticketsToMerge, selectedMasterTicketId);
      if (result && 'error' in result) {
        toast.error('Erro ao mesclar: ' + result.error);
        return;
      }

      toast.success(`${ticketsToMerge.length} chamado(s) mesclado(s) ao chamado #${masterTicket.ticketNumber || masterTicket.id.slice(0, 8)}`);
      setSelectedTickets([]);
      setIsMergeModalOpen(false);
      loadTickets();
    } catch (error: any) {
      toast.error('Erro ao mesclar: ' + error.message);
    }
  };

  const handleBulkTitleChange = async () => {
    if (!newBulkTitle.trim() || selectedTickets.length === 0) return;

    try {
      await bulkUpdateTickets(selectedTickets, { title: newBulkTitle });

      toast.success(`${selectedTickets.length} título(s) atualizado(s)`);
      setSelectedTickets([]);
      setIsTitleModalOpen(false);
      setNewBulkTitle('');
      loadTickets();
    } catch (error: any) {
      toast.error('Erro ao alterar título: ' + error.message);
    }
  };

  const handleBulkTagsChange = async () => {
    if (selectedTickets.length === 0) return;

    try {
      const existingTags = [...new Set(filteredTickets.filter(t => selectedTickets.includes(t.id)).flatMap(t => t.tags || []))];
      const allTags = [...new Set([...existingTags, ...selectedTags])];

      await bulkUpdateTickets(selectedTickets, { tags: allTags });

      toast.success(`${selectedTickets.length} marcador(es) atualizado(s)`);
      setSelectedTickets([]);
      setIsTagsModalOpen(false);
      setSelectedTags([]);
      loadTickets();
    } catch (error: any) {
      toast.error('Erro ao alterar marcadores: ' + error.message);
    }
  };

  const handleBulkPriorityChange = async (priority: string) => {
    if (!priority || selectedTickets.length === 0) return;

    try {
      await bulkUpdateTickets(selectedTickets, { priority });

      toast.success(`${selectedTickets.length} prioridade(s) atualizada(s)`);
      setSelectedTickets([]);
      setIsPriorityModalOpen(false);
      loadTickets();
    } catch (error: any) {
      toast.error('Erro ao alterar prioridade: ' + error.message);
    }
  };

  // Load teams and their members
  useEffect(() => {
    if (!isTransferModalOpen) return;

    const loadTeams = async () => {
      const res = await fetch('/api/tickets?action=teams');
      const data = res.ok ? await res.json() : [];
      setTeams(data);
    };
    loadTeams();
  }, [isTransferModalOpen]);

  useEffect(() => {
    if (!selectedTeamId) {
      setTeamMembers([]);
      return;
    }

    // Deriva do mesmo `users` (hook compartilhado "lite") já carregado acima
    // — antes buscava /api/users?type=all de novo, do zero, toda vez que o
    // analista trocava a equipe selecionada no seletor de transferência.
    const team = teams.find(t => t.id === selectedTeamId);
    const members = team?.member_ids ? users.filter((u: any) => team.member_ids.includes(u.id)) : [];
    setTeamMembers(members);
  }, [selectedTeamId, teams, users]);

  useEffect(() => {
    setShowBulkActions(selectedTickets.length > 0);
  }, [selectedTickets]);

  const loadTags = async () => {
    const res = await fetch('/api/config?type=tags');
    const data = res.ok ? await res.json() : [];
    setTags(data);
  };

  // Ordena no SERVIDOR agora (ver ORDER BY em app/api/search/route.ts) — o
  // clique no cabeçalho só reordenava `filteredTickets`, que na Tabela é
  // só a PÁGINA atual (pageSize=10, paginação numerada real). Reordenar
  // isso localmente nunca tocava os chamados das outras páginas: clicar
  // "Responsável" parecia ordenar, mas só embaralhava os 10 já carregados.
  // Achado do usuário, 2026-11-19. Troca de ordenação volta pra página 1
  // (mesmo padrão de troca de filtro) — a página 2 do sort antigo não
  // corresponde a nada na ordem nova.
  const handleSort = (key: string) => {
    let direction: "asc" | "desc" = "asc";
    if (
      sortConfig &&
      sortConfig.key === key &&
      sortConfig.direction === "asc"
    ) {
      direction = "desc";
    }
    setSortConfig({ key, direction });
    setCurrentPage(1);
  };

  // `filteredTickets` já vem do servidor na ordem certa (com sortConfig) —
  // nada a reordenar aqui. `visibleTickets` existe só porque outros pontos
  // da tela (seleção em lote, "Carregar mais") já esperam esse nome.
  const visibleTickets = filteredTickets;

  const paginationPages = useMemo(() => {
    if (totalPages <= 5) {
      return Array.from({ length: totalPages }, (_, index) => index + 1);
    }

    const start = Math.min(Math.max(1, currentPage - 2), totalPages - 4);
    return Array.from({ length: 5 }, (_, index) => start + index);
  }, [currentPage, totalPages]);

  const getSLAStatus = (ticket: Ticket) => {
    const { limit, isOverdue, isNear } = getTicketSlaStatus(ticket.createdAt, ticket.priority, priorities, undefined, isTicketSlaExempt(ticket.subStatus, allStatuses));
    if (!limit) return { label: "---", color: "text-[var(--text-tertiary)]", isOverdue: false };

    return {
      label: limit.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
      color: isOverdue
        ? "text-[var(--text-danger)] font-semibold"
        : isNear
          ? "text-orange-600 dark:text-orange-400 font-bold"
          : "text-[var(--text-tertiary)] font-medium",
      isOverdue,
    };
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      setColumns((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id);
        const newIndex = items.findIndex((i) => i.id === over.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  };

  const renderCell = (columnId: string, ticket: Ticket) => {
    switch (columnId) {
      case "id": {
        // ID column - checkbox is rendered separately in the row
        const chip = getInternalChip(ticket.id);
        return (
          <td key="id" className="px-3 xl:px-6 py-4 xl:py-5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] font-semibold text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-1 rounded">
                #{ticket.ticketNumber ? String(ticket.ticketNumber).padStart(4, '0') : ticket.id.slice(0, 8)}
              </span>
              {chip && (
                <span
                  title={`${chip.count} ticket${chip.count > 1 ? 's' : ''} interno${chip.count > 1 ? 's' : ''} · ${chip.status}`}
                  className="relative inline-flex items-center gap-1 bg-[var(--surface-pill)] border border-[var(--border-default)] rounded-full pl-1.5 pr-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]"
                >
                  <Link2 size={10} />
                  {chip.count}
                  <span className={cn("w-1.5 h-1.5 rounded-full", INTERNAL_STATUS_DOT[chip.status] || "bg-[var(--text-info)]")} />
                  {chip.unread && (
                    <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-[var(--text-danger)]" />
                  )}
                </span>
              )}
            </div>
          </td>
        );
      }
      case "title":
        return (
          <td key="title" className="px-3 xl:px-6 py-4 xl:py-5">
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span title={ticket.title} className="font-bold text-[var(--text-primary)] text-[13px] italic whitespace-nowrap truncate max-w-[200px] lg:max-w-[280px] 2xl:max-w-[420px]">
                  {ticket.title}
                </span>
                {ticket.id === "ex-ticket-payment-error" && (
                  <span className="text-[9px] font-semibold uppercase tracking-tight text-[var(--accent-text)] bg-[var(--accent)]/10 border border-[var(--accent)]/30 px-1.5 py-0.5 rounded shadow-sm animate-pulse select-none whitespace-nowrap">
                    Chamado Exemplo (Sem Banco)
                  </span>
                )}
              </div>
              <span className="text-[10px] text-[var(--text-tertiary)] font-medium whitespace-nowrap">
                {queues.find((q) => q.id === ticket.queueId)?.name || "Sem fila"}
              </span>
            </div>
          </td>
        );
      case "company":
        const company = companies.find((c) => c.id === ticket.companyId);
        return (
          <td key="company" className="px-3 xl:px-6 py-4 xl:py-5">
            <span title={company?.name || undefined} className="block text-sm font-bold text-[var(--text-secondary)] truncate max-w-[150px] xl:max-w-[220px]">
              {company?.name || "---"}
            </span>
          </td>
        );
      case "assignee":
        return (
          <td key="assignee" className="px-3 xl:px-6 py-4 xl:py-5">
            {/* Clicável: troca o responsável sem abrir o chamado.
                "Dísponivel" (com o acento no lugar errado) virou
                "Sem responsável", que é o que o campo vazio significa —
                "disponível" descrevia o analista, não o chamado. */}
            <InlineAssigneePicker
              currentAssigneeId={ticket.assigneeId}
              options={assignableUsers}
              editable={canReassign}
              emptyLabel="Sem responsável"
              onChange={(id) => reassignTicket(ticket.id, id)}
            />
          </td>
        );
      case "status":
        return (
          <td key="status" className="px-3 xl:px-6 py-4 xl:py-5">
            <span
              className={cn(
                "px-3 py-1 rounded-full text-[10px] font-semibold uppercase tracking-tighter whitespace-nowrap",
                ticket.status === TicketStatus.NEW
                  ? "bg-[var(--surface-info)] text-[var(--text-info)]"
                  : isInProgressTicketStatus(ticket.status)
                    ? "bg-[var(--surface-warning)] text-[var(--text-warning)]"
                    : isClosedTicketStatus(ticket.status)
                      ? "bg-[var(--surface-success)] text-[var(--text-success)]"
                      : "bg-[var(--surface-pill)] text-[var(--text-secondary)]",
              )}
            >
              {ticket.status}
              {/* Substatus de QUALQUER status (pedido do usuário, 2026-11-08
                  — mesmo ajuste em Meus Chamados e no Kanban/Cards acima). */}
              {ticket.subStatus && <span className="opacity-70 normal-case"> · {ticket.subStatus}</span>}
            </span>
          </td>
        );
      case "priority":
        return (
          <td key="priority" className="px-3 xl:px-6 py-4 xl:py-5">
            <div className="flex items-center gap-0.5">
              {[1, 2, 3].map((star) => {
                const priorityLabels = ["Baixa", "Média", "Alta", "Urgente"];
                const currentPriority =
                  priorityLabels.indexOf(ticket.priority as string) + 1;
                return (
                  <Star
                    key={star}
                    size={12}
                    className={cn(
                      star < currentPriority
                        ? "fill-amber-400 text-[var(--text-warning)]"
                        : "text-slate-200",
                    )}
                  />
                );
              })}
            </div>
          </td>
        );
      case "sla":
        const sla = getSLAStatus(ticket);
        return (
          <td key="sla" className="px-3 xl:px-6 py-4 xl:py-5">
            <div className="flex flex-col">
              <span className={cn("text-[10px] uppercase whitespace-nowrap", sla.color)}>
                {sla.label}
              </span>
              {sla.isOverdue && (
                <span className="text-[8px] font-semibold text-[var(--text-danger)] uppercase tracking-tighter">
                  SLA Vencido
                </span>
              )}
            </div>
          </td>
        );
      case "action":
        return (
          <td key="action" className="px-3 xl:px-6 py-4 xl:py-5 text-right">
            <div className="flex items-center justify-end gap-1">
              <button
                type="button"
                className="p-2 text-slate-300 group-hover:text-[var(--accent-text)] transition-colors"
                title="Abrir chamado"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          </td>
        );
      default:
        return null;
    }
  };

  const renderTicketCard = (t: Ticket) => {
    const company = companies.find((c) => c.id === t.companyId);
    const assignee = users.find((u) => u.id === t.assigneeId);
    const sla = getSLAStatus(t);
    const priorityLabels = ["Baixa", "Média", "Alta", "Urgente"];
    const currentPriority = priorityLabels.indexOf(t.priority as string) + 1;
    const chip = getInternalChip(t.id);

    return (
      <motion.div
        key={t.id}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        whileHover={{ y: -2 }}
        onClick={() => setSelectedTicket(t)}
        onMouseEnter={prefetchTicketModal}
        className={cn(
          "bg-[var(--surface-card)] border border-[var(--border-default)] rounded-2xl p-5 shadow-sm hover:shadow-md hover:border-[var(--accent)]/40 transition-all cursor-pointer group",
          sla.isOverdue && "bg-[var(--surface-danger)]/30"
        )}
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] font-semibold text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-0.5 rounded">
              #{t.ticketNumber ? String(t.ticketNumber).padStart(4, '0') : t.id.slice(0, 8)}
            </span>
            {chip && (
              <span className="relative inline-flex items-center gap-1 bg-[var(--surface-pill)] border border-[var(--border-default)] rounded-full pl-1.5 pr-2 py-0.5 text-[9px] font-semibold text-[var(--text-secondary)]">
                <Link2 size={9} />
                {chip.count}
                <span className={cn("w-1.5 h-1.5 rounded-full", INTERNAL_STATUS_DOT[chip.status] || "bg-[var(--text-info)]")} />
                {chip.unread && <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-[var(--text-danger)]" />}
              </span>
            )}
          </div>
          <span
            className={cn(
              "px-2.5 py-1 rounded-full text-[9px] font-semibold uppercase tracking-tighter shrink-0",
              t.status === TicketStatus.NEW
                ? "bg-[var(--surface-info)] text-[var(--text-info)]"
                : isInProgressTicketStatus(t.status)
                  ? "bg-[var(--surface-warning)] text-[var(--text-warning)]"
                  : isClosedTicketStatus(t.status)
                    ? "bg-[var(--surface-success)] text-[var(--text-success)]"
                    : "bg-[var(--surface-pill)] text-[var(--text-secondary)]"
            )}
          >
            {t.status}
            {/* Substatus de QUALQUER status, não só um caso específico (pedido
                do usuário, 2026-11-08 — mesmo ajuste já feito em Meus
                Chamados, app/(portal)/my-tickets/page.tsx). */}
            {t.subStatus && <span className="opacity-70 normal-case"> · {t.subStatus}</span>}
          </span>
        </div>

        <p className="font-bold text-[var(--text-primary)] text-sm italic truncate">{t.title}</p>
        <p className="text-[10px] text-[var(--text-tertiary)] font-medium mt-0.5">
          {company?.name || queues.find((q: any) => q.id === t.queueId)?.name || "Sem fila"}
        </p>

        <div className="flex items-center justify-between mt-3 pt-3 border-t border-[var(--border-default)]">
          <div className="flex items-center gap-1.5 min-w-0">
            {assignee ? (
              <>
                <UserAvatar name={assignee.name} thumbUrl={assignee.avatarThumbUrl} />
                <span className="text-[11px] font-medium text-[var(--text-secondary)] truncate">{assignee.name}</span>
              </>
            ) : (
              <span className="text-[11px] text-slate-300 italic">Disponível</span>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            {[1, 2, 3].map((star) => (
              <Star
                key={star}
                size={11}
                className={cn(star < currentPriority ? "fill-amber-400 text-[var(--text-warning)]" : "text-slate-200")}
              />
            ))}
          </div>
        </div>
        {sla.isOverdue && (
          <p className="text-[9px] font-semibold text-[var(--text-danger)] uppercase tracking-tighter mt-1.5">SLA Vencido</p>
        )}
      </motion.div>
    );
  };

  // Exportação (pedido do usuário, 2026-11-18). `filteredTickets`/
  // `visibleTickets` aqui são só a PÁGINA/lote atual (Tabela pede 10 por
  // vez, Kanban um lote crescente) — exportar "os chamados filtrados" de
  // verdade exige buscar de novo com `effectiveFilters`, ignorando a
  // paginação da tela, até o mesmo teto de 500 que o Kanban já usa em
  // "Carregar todos" (ver KANBAN_MAX_PAGE_SIZE acima).
  const EXPORT_PAGE_SIZE = 500;

  const fmtExportDateTime = (iso?: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const ticketExportColumns: ReportExportColumn<any>[] = [
    { key: 'numero', label: 'Número' },
    { key: 'titulo', label: 'Título' },
    { key: 'cliente', label: 'Cliente' },
    { key: 'responsavel', label: 'Responsável' },
    { key: 'status', label: 'Status' },
    { key: 'prioridade', label: 'Prioridade' },
    { key: 'vencimento', label: 'Vencimento' },
    { key: 'abertoEm', label: 'Aberto em' },
  ];

  const buildTicketExportRows = async () => {
    const result = await searchTickets(effectiveFilters, 1, EXPORT_PAGE_SIZE);
    if (result.total > EXPORT_PAGE_SIZE) {
      toast.info(`Exportando os ${EXPORT_PAGE_SIZE} chamados mais recentes de ${result.total} — refine os filtros para exportar o restante.`);
    }
    return result.tickets.map((t) => {
      const company = companies.find((c) => c.id === t.companyId);
      const assignee = users.find((u: any) => u.id === t.assigneeId);
      const exempt = isTicketSlaExempt(t.subStatus, allStatuses);
      const { limit } = getTicketSlaStatus(t.createdAt, t.priority, priorities, undefined, exempt);
      return {
        numero: t.ticketNumber ? `#${String(t.ticketNumber).padStart(4, '0')}` : '',
        titulo: t.title,
        cliente: company?.name || '',
        responsavel: assignee?.name || 'Sem responsável',
        status: t.status,
        prioridade: t.priority,
        vencimento: exempt ? 'Isento' : fmtExportDateTime(limit as any),
        abertoEm: fmtExportDateTime(t.createdAt),
      };
    });
  };

  const buildExportFilterSummary = () => {
    const parts: string[] = [];
    if (effectiveFilters.query) parts.push(`Busca: "${effectiveFilters.query}"`);
    if (effectiveFilters.status) parts.push(`Status: ${effectiveFilters.status}`);
    if (effectiveFilters.priority) parts.push(`Prioridade: ${effectiveFilters.priority}`);
    if (effectiveFilters.companyId) {
      const c = companies.find((co) => co.id === effectiveFilters.companyId);
      if (c) parts.push(`Cliente: ${c.name}`);
    }
    if (effectiveFilters.startDate || effectiveFilters.endDate) {
      parts.push(`Período: ${effectiveFilters.startDate || '…'} a ${effectiveFilters.endDate || '…'}`);
    }
    if (effectiveFilters.slaOverdue) parts.push('SLA vencido');
    if (effectiveFilters.unassigned) parts.push('Sem responsável');
    if (effectiveFilters.highPriority) parts.push('Alta prioridade');
    if (effectiveFilters.includeClosed) parts.push('Incluindo encerrados');
    if (quickFilter !== 'all') parts.push(`Atalho: ${quickFilter === 'mine' ? 'Minhas' : quickFilter === 'unassigned' ? 'Sem responsável' : quickFilter === 'overdue' ? 'Atrasadas' : 'Alta prioridade'}`);
    return parts.length ? parts.join(' · ') : 'Sem filtros aplicados';
  };

  return (
    <div className="space-y-8">
      {/* Header — mesmo tratamento de cartão (fundo, borda, cantos, densidade
          da busca) do cabeçalho de Tickets Internos (internal-tickets-view.tsx),
          só que como cartão fechado em vez de faixa de borda única, pra
          combinar com os outros blocos soltos desta tela (tabela etc). */}
      <div className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-3xl p-4 sm:p-6">
      <div className="flex items-center justify-between mb-4 gap-4 flex-wrap">
        <div>
          <h2 className="text-2xl font-black text-[var(--text-primary)]">
            Chamados
          </h2>
          <p className="text-sm text-[var(--text-tertiary)] mt-1">
            Gerenciamento completo de solicitações
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {viewToggle}
          <TicketExportButton
            getRows={buildTicketExportRows}
            columns={ticketExportColumns}
            title="Chamados"
            filterSummary={buildExportFilterSummary()}
            fileBase="chamados"
          />
          <button
            onClick={() => setIsNewTicketModalOpen(true)}
            className="px-4 py-2 bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white rounded-xl text-xs font-semibold uppercase tracking-widest transition-all flex items-center gap-2 whitespace-nowrap"
          >
            <Plus size={16} />
            Novo Chamado
          </button>
          {showBulkActions && (
            <div className="flex items-center gap-3 bg-[var(--accent)]/10 px-4 py-2 rounded-2xl border border-[var(--accent)]/20">
              <span className="text-xs font-bold text-[var(--accent-text)]">
                {selectedTickets.length} selecionado(s)
              </span>
              <div className="flex gap-1.5 flex-wrap">
                {canReassign && (
                  <button
                    onClick={() => setIsTransferModalOpen(true)}
                    className="px-3 py-1.5 bg-[var(--surface-card)] text-[var(--accent-text)] rounded-xl text-[10px] font-semibold uppercase tracking-widest border border-[var(--accent)]/30 hover:bg-[var(--accent)] hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <Users size={12} /> Transferir
                  </button>
                )}
                {canChangeStatus && (
                  <button
                    onClick={() => setIsStatusModalOpen(true)}
                    className="px-3 py-1.5 bg-[var(--surface-card)] text-[var(--text-secondary)] rounded-xl text-[10px] font-semibold uppercase tracking-widest border border-[var(--border-default)] hover:bg-slate-600 hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <RefreshCw size={12} /> Status
                  </button>
                )}
                {canMergeTickets && (
                  <button
                    onClick={() => setIsMergeModalOpen(true)}
                    className="px-3 py-1.5 bg-[var(--surface-card)] text-[var(--text-success)] rounded-xl text-[10px] font-semibold uppercase tracking-widest border border-[var(--text-success)]/30 hover:bg-[var(--text-success)] hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <GitMerge size={12} /> Mesclar
                  </button>
                )}
                {canReassign && (
                  <button
                    onClick={() => setIsTitleModalOpen(true)}
                    className="px-3 py-1.5 bg-[var(--surface-card)] text-[var(--text-info)] rounded-xl text-[10px] font-semibold uppercase tracking-widest border border-[var(--text-info)]/30 hover:bg-[var(--text-info)] hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <FileText size={12} /> Título
                  </button>
                )}
                {canReassign && (
                  <button
                    onClick={() => setIsPriorityModalOpen(true)}
                    className="px-3 py-1.5 bg-[var(--surface-card)] text-[var(--text-warning)] rounded-xl text-[10px] font-semibold uppercase tracking-widest border border-[var(--border-alert)] hover:bg-[var(--accent-warning-hover)] hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <Star size={12} /> Prioridade
                  </button>
                )}
                {canReassign && (
                  <button
                    onClick={() => {
                      setIsTagsModalOpen(true);
                      loadTags();
                    }}
                    className="px-3 py-1.5 bg-[var(--surface-card)] text-purple-600 dark:text-purple-400 rounded-xl text-[10px] font-semibold uppercase tracking-widest border border-purple-200 dark:border-purple-500/30 hover:bg-purple-600 dark:hover:bg-purple-500 hover:text-white transition-all flex items-center gap-1.5"
                  >
                    <Tag size={12} /> Marcadores
                  </button>
                )}
                <button
                  onClick={() => setSelectedTickets([])}
                  className="p-1.5 text-[var(--text-tertiary)] hover:text-[var(--text-danger)] transition-all"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ModernSearchBar
        onSearch={handleSearch}
        loading={loading}
        extraControls={viewModeSwitcher}
        quickFilters={
          // Mesma posição/estilo dos chips de Tickets Internos
          // (internal-tickets-view.tsx) — só que aqui a contagem/filtro
          // rodam no servidor via searchFilters, já que a lista é paginada.
          currentUser?.role !== UserRole.CUSTOMER && currentUser?.role !== UserRole.EMPLOYEE ? (
            <div className="flex items-center gap-2 flex-wrap mb-1">
              {[
                { key: "all" as const, label: "Todos", icon: Inbox, count: quickCounts.all },
                { key: "mine" as const, label: "Minhas", icon: UserIcon, count: quickCounts.mine },
                { key: "unassigned" as const, label: "Sem responsável", icon: Inbox, count: quickCounts.unassigned },
                { key: "overdue" as const, label: "Atrasadas", icon: AlertTriangle, count: quickCounts.overdue },
                { key: "high" as const, label: "Alta prioridade", icon: Flame, count: quickCounts.high },
              ].map((chip) => (
                <button
                  key={chip.key}
                  onClick={() => handleQuickFilterChange(chip.key)}
                  className={cn(
                    "px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide transition-all flex items-center gap-1.5 border",
                    quickFilter === chip.key
                      ? "bg-[var(--accent)] border-[var(--accent)] text-white shadow-sm"
                      : "bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--accent)]/40"
                  )}
                >
                  <chip.icon size={11} />
                  {chip.label}
                  <span className={cn("px-1.5 rounded-full text-[9px]", quickFilter === chip.key ? "bg-white/20" : "bg-[var(--surface-pill)]")}>
                    {chip.count}
                  </span>
                </button>
              ))}
            </div>
          ) : null
        }
      />
      </div>

      {viewMode === "kanban" ? (
        <>
          <TicketKanbanBoard
            tickets={visibleTickets}
            statuses={displayedKanbanStatuses}
            loading={loading}
            onEdit={setSelectedTicket}
            onStatusChange={handleSingleStatusChange}
          />
          {/* Sem isso o board mostrava sempre só os primeiros
              KANBAN_BATCH_SIZE chamados no total (espalhados pelas colunas),
              sem nenhum jeito de ver o resto — mesmo padrão de "Carregar
              mais"/"Carregar todos" de Meus Chamados e Tickets Internos. */}
          {!loading && totalCount > visibleTickets.length && kanbanPageSize < KANBAN_MAX_PAGE_SIZE && (
            <div className="text-center py-6 flex items-center justify-center gap-4">
              <button
                onClick={handleKanbanLoadMore}
                className="bg-[var(--surface-card)] border border-[var(--border-default)] text-[var(--text-secondary)] px-6 py-2.5 rounded-xl text-[10px] font-semibold uppercase tracking-widest hover:border-[var(--accent)]/40 hover:text-[var(--accent-text)] transition-all shadow-sm group active:scale-95"
              >
                Carregar mais chamados <span className="text-[var(--accent-text)] ml-1">({totalCount - visibleTickets.length})</span>
              </button>
              <button
                onClick={handleKanbanLoadAll}
                className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:text-[var(--accent-text)] underline underline-offset-2 transition-all"
              >
                Carregar todos
              </button>
            </div>
          )}
          {/* Chegou no teto de 500 e ainda sobra chamado — avisa em vez de
              deixar os botões sumirem sem explicação nenhuma. */}
          {!loading && totalCount > visibleTickets.length && kanbanPageSize >= KANBAN_MAX_PAGE_SIZE && (
            <p className="text-center text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] py-4">
              Mostrando os {visibleTickets.length} mais recentes de {totalCount} — refine os filtros para ver o restante.
            </p>
          )}
        </>
      ) : viewMode === "cards" ? (
        <>
          {loading ? (
            <div className="flex flex-col items-center gap-4 text-[var(--text-tertiary)] py-20">
              <Loader2 size={32} className="animate-spin text-[var(--accent-text)]" />
              <p className="text-sm font-bold uppercase tracking-widest text-[10px]">Carregando chamados...</p>
            </div>
          ) : visibleTickets.length === 0 ? (
            <div className="flex flex-col items-center gap-2 text-[var(--text-tertiary)] py-20">
              <FileText size={48} className="opacity-20" />
              <p className="text-sm font-bold">Nenhum chamado encontrado com esses filtros</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleTickets.map((t) => renderTicketCard(t))}
            </div>
          )}
          {!loading && totalPages > 1 && (
            <div className="flex items-center justify-center gap-1.5" aria-label="Paginação de chamados">
              <button
                type="button"
                disabled={currentPage === 1}
                onClick={() => handlePagination(currentPage - 1)}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)]/30 hover:bg-[var(--accent)]/10 hover:text-[var(--accent-text)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft size={16} />
              </button>
              {paginationPages.map((pageNumber) => (
                <button
                  key={pageNumber}
                  type="button"
                  onClick={() => handlePagination(pageNumber)}
                  className={cn(
                    "h-9 min-w-9 rounded-lg px-2 text-xs font-black transition-colors",
                    currentPage === pageNumber
                      ? "bg-[var(--accent)] text-white shadow-md shadow-indigo-200"
                      : "border border-[var(--border-default)] text-[var(--text-tertiary)] hover:border-[var(--accent)]/30 hover:bg-[var(--accent)]/10 hover:text-[var(--accent-text)]"
                  )}
                >
                  {pageNumber}
                </button>
              ))}
              <button
                type="button"
                disabled={currentPage === totalPages}
                onClick={() => handlePagination(currentPage + 1)}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)]/30 hover:bg-[var(--accent)]/10 hover:text-[var(--accent-text)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
        </>
      ) : (
      <div className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-3xl overflow-hidden shadow-sm shadow-slate-200/50">
        <div className="hidden md:block overflow-x-auto">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <table className="w-full text-left border-collapse min-w-[900px]">
            <thead>
              <tr className="bg-[var(--surface-card)]/50 border-b border-[var(--border-default)]">
                <th className="px-3 xl:px-4 py-4 xl:py-5 w-12">
                  <button
                    onClick={toggleSelectAll}
                    className="p-1 hover:text-[var(--accent-text)] transition-colors"
                  >
                    {selectedTickets.length === filteredTickets.length && filteredTickets.length > 0 ? (
                      <CheckSquare size={16} className="text-[var(--accent-text)]" />
                    ) : (
                      <Square size={16} className="text-slate-300" />
                    )}
                  </button>
                </th>
                <SortableContext
                  items={columns.map((column) => column.id)}
                  strategy={horizontalListSortingStrategy}
                >
                  {columns.map((col) => (
                    <SortableHeader
                      key={col.id}
                      column={col}
                      sortConfig={sortConfig}
                      onSort={handleSort}
                    />
                  ))}
                </SortableContext>
              </tr>
            </thead>
<tbody className="divide-y divide-[var(--border-default)]">
              {loading ? (
                <tr>
                  <td
                    colSpan={columns.length + 1}
                    className="px-6 py-12 text-center"
                  >
                    <div className="flex flex-col items-center gap-4 text-[var(--text-tertiary)]">
                      <Loader2
                        size={32}
                        className="animate-spin text-[var(--accent-text)]"
                      />
                      <p className="text-sm font-bold uppercase tracking-widest text-[10px]">
                        Carregando chamados...
                      </p>
                    </div>
                  </td>
                </tr>
              ) : visibleTickets.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length + 1}
                    className="px-6 py-12 text-center"
                  >
                    <div className="flex flex-col items-center gap-2 text-[var(--text-tertiary)]">
                      <FileText size={48} className="opacity-20" />
                      <p className="text-sm font-bold">
                        Nenhum chamado encontrado com esses filtros
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                visibleTickets.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => setSelectedTicket(t)}
                    onMouseEnter={prefetchTicketModal}
                    className={cn(
                      "hover:bg-[var(--surface-card)]/80 cursor-pointer transition-colors group",
                      getSLAStatus(t).isOverdue && "bg-[var(--surface-danger)]/30",
                    )}
                  >
                    <td className="px-3 xl:px-4 py-4 xl:py-5 w-12">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelectTicket(t.id);
                        }}
                        className="p-1 hover:text-[var(--accent-text)] transition-colors"
                      >
                        {selectedTickets.includes(t.id) ? (
                          <CheckSquare size={16} className="text-[var(--accent-text)]" />
                        ) : (
                          <Square size={16} className="text-slate-300" />
                        )}
                      </button>
                    </td>
                    {columns.map((col) => renderCell(col.id, t))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </DndContext>
        </div>

        {/* Lista em cards <md — a tabela com colunas reordenáveis por
            arrasto não é uma boa experiência de toque numa tela estreita. */}
        <div className="md:hidden divide-y divide-[var(--border-default)]">
          {loading ? (
            <div className="flex flex-col items-center gap-4 text-[var(--text-tertiary)] px-6 py-12">
              <Loader2 size={32} className="animate-spin text-[var(--accent-text)]" />
              <p className="text-sm font-bold uppercase tracking-widest text-[10px]">Carregando chamados...</p>
            </div>
          ) : visibleTickets.length === 0 ? (
            <div className="flex flex-col items-center gap-2 text-[var(--text-tertiary)] px-6 py-12">
              <FileText size={48} className="opacity-20" />
              <p className="text-sm font-bold">Nenhum chamado encontrado com esses filtros</p>
            </div>
          ) : (
            visibleTickets.map((t) => {
              const company = companies.find((c) => c.id === t.companyId);
              const assignee = users.find((u) => u.id === t.assigneeId);
              const sla = getSLAStatus(t);
              const priorityLabels = ["Baixa", "Média", "Alta", "Urgente"];
              const currentPriority = priorityLabels.indexOf(t.priority as string) + 1;

              return (
                <div
                  key={t.id}
                  onClick={() => setSelectedTicket(t)}
                  onMouseEnter={prefetchTicketModal}
                  className={cn(
                    "px-5 py-4 cursor-pointer active:bg-[var(--surface-card)]/80 transition-colors",
                    sla.isOverdue && "bg-[var(--surface-danger)]/30"
                  )}
                >
                  <div className="flex items-start gap-3">
                    <button
                      onClick={(e) => { e.stopPropagation(); toggleSelectTicket(t.id); }}
                      className="p-1 mt-0.5 shrink-0 text-slate-300"
                    >
                      {selectedTickets.includes(t.id) ? (
                        <CheckSquare size={18} className="text-[var(--accent-text)]" />
                      ) : (
                        <Square size={18} />
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-semibold text-[var(--accent-text)] bg-[var(--accent)]/10 px-2 py-0.5 rounded shrink-0">
                          #{t.ticketNumber ? String(t.ticketNumber).padStart(4, '0') : t.id.slice(0, 8)}
                        </span>
                        {(() => {
                          const chip = getInternalChip(t.id);
                          if (!chip) return null;
                          return (
                            <span className="relative inline-flex items-center gap-1 bg-[var(--surface-pill)] border border-[var(--border-default)] rounded-full pl-1.5 pr-2 py-0.5 text-[9px] font-semibold text-[var(--text-secondary)] shrink-0">
                              <Link2 size={9} />
                              {chip.count}
                              <span className={cn("w-1.5 h-1.5 rounded-full", INTERNAL_STATUS_DOT[chip.status] || "bg-[var(--text-info)]")} />
                              {chip.unread && <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-[var(--text-danger)]" />}
                            </span>
                          );
                        })()}
                        <span
                          className={cn(
                            "px-2.5 py-1 rounded-full text-[9px] font-semibold uppercase tracking-tighter shrink-0",
                            t.status === TicketStatus.NEW
                              ? "bg-[var(--surface-info)] text-[var(--text-info)]"
                              : isInProgressTicketStatus(t.status)
                                ? "bg-[var(--surface-warning)] text-[var(--text-warning)]"
                                : isClosedTicketStatus(t.status)
                                  ? "bg-[var(--surface-success)] text-[var(--text-success)]"
                                  : "bg-[var(--surface-pill)] text-[var(--text-secondary)]"
                          )}
                        >
                          {t.status}
                        </span>
                      </div>
                      <p className="font-bold text-[var(--text-primary)] text-sm italic mt-1.5 truncate">{t.title}</p>
                      <p className="text-[10px] text-[var(--text-tertiary)] font-medium">{company?.name || queues.find((q: any) => q.id === t.queueId)?.name || "Sem fila"}</p>
                      <div className="flex items-center justify-between mt-2.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {assignee ? (
                            <>
                              <UserAvatar name={assignee.name} thumbUrl={assignee.avatarThumbUrl} />
                              <span className="text-[11px] font-medium text-[var(--text-secondary)] truncate">{assignee.name}</span>
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-300 italic">Disponível</span>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          {[1, 2, 3].map((star) => (
                            <Star
                              key={star}
                              size={11}
                              className={cn(star < currentPriority ? "fill-amber-400 text-[var(--text-warning)]" : "text-slate-200")}
                            />
                          ))}
                        </div>
                      </div>
                      {sla.isOverdue && (
                        <p className="text-[9px] font-semibold text-[var(--text-danger)] uppercase tracking-tighter mt-1.5">SLA Vencido</p>
                      )}
                    </div>
                    <ChevronRight size={18} className="text-slate-300 shrink-0 mt-1" />
                  </div>
                </div>
              );
            })
          )}
        </div>

        {!loading && (
          <div className="flex flex-col gap-4 border-t border-[var(--border-default)] px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs font-bold text-[var(--text-tertiary)]">
              {totalCount === 0
                ? 'Nenhum chamado'
                : `Exibindo ${(currentPage - 1) * pageSize + 1}-${Math.min(currentPage * pageSize, totalCount)} de ${totalCount} chamados`}
            </p>

            {totalPages > 1 && (
              <div className="flex items-center gap-1.5" aria-label="Paginação de chamados">
                <button
                  type="button"
                  title="Página anterior"
                  aria-label="Página anterior"
                  disabled={currentPage === 1}
                  onClick={() => handlePagination(currentPage - 1)}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)]/30 hover:bg-[var(--accent)]/10 hover:text-[var(--accent-text)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft size={16} />
                </button>

                {paginationPages.map((pageNumber) => (
                  <button
                    key={pageNumber}
                    type="button"
                    onClick={() => handlePagination(pageNumber)}
                    aria-label={`Ir para a página ${pageNumber}`}
                    aria-current={currentPage === pageNumber ? 'page' : undefined}
                    className={cn(
                      "h-9 min-w-9 rounded-lg px-2 text-xs font-black transition-colors",
                      currentPage === pageNumber
                        ? "bg-[var(--accent)] text-white shadow-md shadow-indigo-200"
                        : "border border-[var(--border-default)] text-[var(--text-tertiary)] hover:border-[var(--accent)]/30 hover:bg-[var(--accent)]/10 hover:text-[var(--accent-text)]"
                    )}
                  >
                    {pageNumber}
                  </button>
                ))}

                <button
                  type="button"
                  title="Próxima página"
                  aria-label="Próxima página"
                  disabled={currentPage === totalPages}
                  onClick={() => handlePagination(currentPage + 1)}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-default)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)]/30 hover:bg-[var(--accent)]/10 hover:text-[var(--accent-text)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      )}

      <AnimatePresence>
        {selectedTicket && (
          <TicketDetailModal
            ticket={selectedTicket}
            initialDraft={openDraft}
            onClose={() => {
              setSelectedTicket(null);
              setOpenDraft(null);
            }}
          />
        )}
      </AnimatePresence>

      {/* Transfer Modal */}
      <AnimatePresence>
        {isTransferModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60"
              onClick={() => setIsTransferModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-[var(--surface-card)] w-full max-w-md rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-[var(--border-default)]">
                <h3 className="text-xl font-black text-[var(--text-primary)]">Transferir Chamados</h3>
                <p className="text-sm text-[var(--text-tertiary)] mt-1">{selectedTickets.length} chamado(s) selecionado(s)</p>
              </div>

              <div className="p-8 space-y-4">
                <div>
                  <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)] mb-2 block">Equipe</label>
                  <StyledSelect
                    value={selectedTeamId}
                    onChange={(e) => {
                      setSelectedTeamId(e.target.value);
                      setSelectedAssigneeId('');
                    }}
                    className="w-full bg-[var(--surface-card)] border border-[var(--border-default)] rounded-xl px-4 py-3 text-sm font-bold outline-none"
                  >
                    <option value="">Selecione uma equipe</option>
                    {teams.map(team => (
                      <option key={team.id} value={team.id}>{team.name}</option>
                    ))}
                  </StyledSelect>
                </div>

                {selectedTeamId && (
                  <div>
                    <label className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)] mb-2 block">Analista</label>
                    <StyledSelect
                      value={selectedAssigneeId}
                      onChange={(e) => setSelectedAssigneeId(e.target.value)}
                      className="w-full bg-[var(--surface-card)] border border-[var(--border-default)] rounded-xl px-4 py-3 text-sm font-bold outline-none"
                    >
                      <option value="">Selecione um analista</option>
                      {teamMembers.map(m => (
                        <option key={m.id} value={m.id}>{m.name}</option>
                      ))}
                    </StyledSelect>
                  </div>
                )}
              </div>

              <div className="p-8 bg-[var(--surface-card)]/50 flex gap-4">
                <button
                  onClick={() => setIsTransferModalOpen(false)}
                  className="flex-1 py-3 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] rounded-2xl transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleBulkTransfer}
                  disabled={!selectedAssigneeId}
                  className="flex-1 py-3 bg-[var(--accent)] text-white text-[10px] font-semibold uppercase tracking-widest rounded-2xl hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-all"
                >
                  Transferir
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Status Modal */}
      <AnimatePresence>
        {isStatusModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60"
              onClick={() => setIsStatusModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-[var(--surface-card)] w-full max-w-md rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-[var(--border-default)]">
                <h3 className="text-xl font-black text-[var(--text-primary)]">Alterar Status</h3>
                <p className="text-sm text-[var(--text-tertiary)] mt-1">{selectedTickets.length} chamado(s) selecionado(s)</p>
              </div>

              <div className="p-8 grid grid-cols-2 gap-3">
                {/* Um botão por status de topo do cadastro (Configurações > Status),
                    o mesmo conjunto dos blocos do kanban — novo status cadastrado
                    aparece aqui sem mexer no código. Sub-status fica de fora (ele
                    é escolhido dentro do status pai, nunca direto). */}
                {kanbanStatuses.map(status => (
                  <button
                    key={status.value}
                    onClick={() => {
                      handleBulkStatusChange(status.value);
                      setIsStatusModalOpen(false);
                    }}
                    className={cn(
                      "py-3 rounded-xl text-[10px] font-semibold uppercase tracking-widest border transition-all",
                      status.color
                    )}
                  >
                    {status.label}
                  </button>
                ))}
              </div>

              <div className="p-8 bg-[var(--surface-card)]/50">
                <button
                  onClick={() => setIsStatusModalOpen(false)}
                  className="w-full py-3 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] rounded-2xl transition-all"
                >
                  Cancelar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Merge Modal */}
      <AnimatePresence>
        {isMergeModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60"
              onClick={() => setIsMergeModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-[var(--surface-card)] w-full max-w-md rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-[var(--border-default)]">
                <h3 className="text-xl font-black text-[var(--text-primary)]">Mesclar Chamados</h3>
                <p className="text-sm text-[var(--text-tertiary)] mt-1">Selecione o chamado principal</p>
              </div>

              <div className="p-8 max-h-80 overflow-y-auto space-y-2">
                {selectedTickets.map(id => {
                  const ticket = filteredTickets.find(t => t.id === id);
                  return ticket ? (
                    <button
                      key={id}
                      onClick={() => setSelectedMasterTicketId(id)}
                      className={cn(
                        "w-full p-4 rounded-xl border text-left transition-all",
                        selectedMasterTicketId === id
                          ? "border-[var(--text-success)]/30 bg-[var(--surface-success)]"
                          : "border-[var(--border-default)] hover:bg-[var(--surface-card)]"
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <div className={cn(
                          "w-4 h-4 rounded-full border-2",
                          selectedMasterTicketId === id ? "border-[var(--text-success)] bg-[var(--text-success)]" : "border-[var(--border-default)]"
                        )} />
                        <span className="font-bold text-[var(--text-primary)] text-sm">#{ticket.ticketNumber || ticket.id.slice(0, 8)}</span>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] mt-1 truncate">{ticket.title}</p>
                    </button>
                  ) : null;
                })}
              </div>

              <div className="p-8 bg-[var(--surface-card)]/50 flex gap-4">
                <button
                  onClick={() => setIsMergeModalOpen(false)}
                  className="flex-1 py-3 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] rounded-2xl transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleMergeTickets}
                  disabled={!selectedMasterTicketId}
                  className="flex-1 py-3 bg-[var(--text-success)] text-white text-[10px] font-semibold uppercase tracking-widest rounded-2xl hover:bg-emerald-700 disabled:opacity-50 transition-all"
                >
                  Mesclar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Title Modal */}
      <AnimatePresence>
        {isTitleModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60"
              onClick={() => setIsTitleModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-[var(--surface-card)] w-full max-w-md rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-[var(--border-default)]">
                <h3 className="text-xl font-black text-[var(--text-primary)]">Alterar Título</h3>
                <p className="text-sm text-[var(--text-tertiary)] mt-1">{selectedTickets.length} chamado(s) selecionado(s)</p>
              </div>

              <div className="p-8">
                <input
                  type="text"
                  value={newBulkTitle}
                  onChange={(e) => setNewBulkTitle(e.target.value)}
                  placeholder="Novo título..."
                  className="w-full bg-[var(--surface-card)] border border-[var(--border-default)] rounded-xl px-4 py-3 text-sm font-bold outline-none"
                />
              </div>

              <div className="p-8 bg-[var(--surface-card)]/50 flex gap-4">
                <button
                  onClick={() => setIsTitleModalOpen(false)}
                  className="flex-1 py-3 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] rounded-2xl transition-all"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleBulkTitleChange}
                  disabled={!newBulkTitle.trim()}
                  className="flex-1 py-3 bg-[var(--text-info)] text-white text-[10px] font-semibold uppercase tracking-widest rounded-2xl hover:bg-blue-700 disabled:opacity-50 transition-all"
                >
                  Alterar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Priority Modal */}
      <AnimatePresence>
        {isPriorityModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60"
              onClick={() => setIsPriorityModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-[var(--surface-card)] w-full max-w-md rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-[var(--border-default)]">
                <h3 className="text-xl font-black text-[var(--text-primary)]">Alterar Prioridade</h3>
                <p className="text-sm text-[var(--text-tertiary)] mt-1">{selectedTickets.length} chamado(s) selecionado(s)</p>
              </div>

              <div className="p-8 grid grid-cols-2 gap-3">
                {["Baixa", "Média", "Alta", "Urgente"].map(priority => (
                  <button
                    key={priority}
                    onClick={() => handleBulkPriorityChange(priority)}
                    className={cn(
                      "py-3 rounded-xl text-[10px] font-semibold uppercase tracking-widest border transition-all",
                      priority === "Baixa" ? "bg-[var(--surface-pill)] text-[var(--text-secondary)]" :
                      priority === "Média" ? "bg-[var(--surface-info)] text-[var(--text-info)]" :
                      priority === "Alta" ? "bg-[var(--surface-warning)] text-[var(--text-warning)]" :
                      "bg-[var(--surface-danger)] text-[var(--text-danger)]"
                    )}
                  >
                    {priority}
                  </button>
                ))}
              </div>

              <div className="p-8 bg-[var(--surface-card)]/50">
                <button
                  onClick={() => setIsPriorityModalOpen(false)}
                  className="w-full py-3 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] rounded-2xl transition-all"
                >
                  Cancelar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Tags Modal */}
      <AnimatePresence>
        {isTagsModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-900/60"
              onClick={() => setIsTagsModalOpen(false)}
            />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-[var(--surface-card)] w-full max-w-md rounded-[2.5rem] shadow-2xl overflow-hidden"
            >
              <div className="p-8 border-b border-[var(--border-default)]">
                <h3 className="text-xl font-black text-[var(--text-primary)]">Adicionar Marcadores</h3>
                <p className="text-sm text-[var(--text-tertiary)] mt-1">{selectedTickets.length} chamado(s) selecionado(s)</p>
              </div>

              <div className="p-8 max-h-60 overflow-y-auto space-y-2">
                {tags.map(tag => (
                  <button
                    key={tag.id}
                    onClick={() => {
                      setSelectedTags([tag.id]);
                      handleBulkTagsChange();
                    }}
                    className="w-full p-3 bg-[var(--surface-card)] border border-[var(--border-default)] rounded-xl text-left hover:bg-[var(--surface-pill)] transition-all"
                  >
                    <span className="text-sm font-bold text-[var(--text-secondary)]">{tag.label}</span>
                  </button>
                ))}
              </div>

              <div className="p-8 bg-[var(--surface-card)]/50">
                <button
                  onClick={() => setIsTagsModalOpen(false)}
                  className="w-full py-3 text-[10px] font-semibold uppercase tracking-widest text-[var(--text-tertiary)] hover:bg-[var(--surface-pill)] rounded-2xl transition-all"
                >
                  Cancelar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

// Kanban de Chamados — mesmo padrão de arrastar-e-soltar do board de
// Tickets Internos (@dnd-kit), colunas vindas do cadastro de Status
// (Configurações > Geral), arrastar um card muda o status via PATCH em lote.
function TicketKanbanBoard({
  tickets,
  statuses,
  loading,
  onEdit,
  onStatusChange,
}: {
  tickets: Ticket[];
  statuses: TicketKanbanStatusMeta[];
  loading: boolean;
  onEdit: (t: Ticket) => void;
  onStatusChange: (ticketId: string, newStatus: string, newSubStatus?: string | null) => void;
}) {
  const { isCollapsed, toggleCollapsed } = useCollapsedKanbanColumns('tickets');
  const [activeTicket, setActiveTicket] = useState<Ticket | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );

  // A coluna sintética de "Aguardando Publicação" puxa pra si os tickets que
  // batem com o par status+substatus — excluídos da coluna normal do status
  // pai, senão apareceriam duplicados nas duas colunas ao mesmo tempo.
  const isInSubstatusColumn = (t: Ticket) =>
    t.status === AGUARDANDO_PUBLICACAO_PARENT_STATUS && t.subStatus === AGUARDANDO_PUBLICACAO_SUBSTATUS;

  const columns = statuses.map(status => ({
    ...status,
    tickets: status.value === AGUARDANDO_PUBLICACAO_COLUMN_KEY
      ? tickets.filter(isInSubstatusColumn)
      : tickets.filter(t => t.status === status.value && !isInSubstatusColumn(t))
  }));

  const handleDragStart = (event: DragStartEvent) => {
    const ticket = tickets.find(t => t.id === event.active.id);
    setActiveTicket(ticket || null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveTicket(null);
    const { active, over } = event;
    if (!over) return;
    const ticket = tickets.find(t => t.id === active.id);
    if (!ticket) return;
    const targetKey = String(over.id);

    if (targetKey === AGUARDANDO_PUBLICACAO_COLUMN_KEY) {
      if (!isInSubstatusColumn(ticket)) {
        onStatusChange(ticket.id, AGUARDANDO_PUBLICACAO_PARENT_STATUS, AGUARDANDO_PUBLICACAO_SUBSTATUS);
      }
      return;
    }
    // Saindo da coluna sintética pra uma coluna normal do MESMO status pai
    // (ex.: de volta pra "Aguardando Equipe Interna"): status não muda, mas
    // o substatus precisa ser limpo — sem o OR abaixo, a checagem de status
    // isolada não dispararia nada e o card voltaria sozinho pra "Aguardando
    // Publicação" na próxima leitura.
    if (ticket.status !== targetKey || isInSubstatusColumn(ticket)) {
      onStatusChange(ticket.id, targetKey, null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center gap-4 text-[var(--text-tertiary)] py-20">
        <Loader2 size={32} className="animate-spin text-[var(--accent-text)]" />
        <p className="text-sm font-bold uppercase tracking-widest text-[10px]">Carregando chamados...</p>
      </div>
    );
  }

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className={KANBAN_BOARD_CLASS}>
        {columns.map((col) => (
          <TicketKanbanColumn key={col.value} col={col} onEdit={onEdit} collapsed={isCollapsed(col.value)} onToggleCollapse={() => toggleCollapsed(col.value)} />
        ))}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.18, 0.67, 0.6, 1.22)' }}>
        {activeTicket && <TicketKanbanCard ticket={activeTicket} onEdit={() => {}} dragging />}
      </DragOverlay>
    </DndContext>
  );
}

function TicketKanbanColumn({ col, onEdit, collapsed = false, onToggleCollapse = () => {} }: { col: TicketKanbanStatusMeta & { tickets: Ticket[] }; onEdit: (t: Ticket) => void; collapsed?: boolean; onToggleCollapse?: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: col.value });
  if (collapsed) {
    return <KanbanCollapsedColumn ref={setNodeRef} label={col.label} count={col.tickets.length} accent={col.accent} dotClass={col.dot} isOver={isOver} onExpand={onToggleCollapse} />;
  }

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-2xl border-t-4 transition-all overflow-hidden", KANBAN_COLUMN_CLASS,
        isOver ? "bg-[var(--surface-pill)] ring-2 ring-[var(--accent)]/30" : "bg-[var(--surface-card)]"
      )}
      style={{ borderTopColor: col.accent }}
    >
      <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--border-default)]">
        <span className={cn("w-2 h-2 rounded-full", col.dot)} />
        <h3 className="text-xs font-black uppercase tracking-wide text-[var(--text-secondary)]">{col.label}</h3>
        <span className="text-[10px] font-bold text-[var(--text-tertiary)] ml-auto bg-[var(--surface-pill)] px-2 py-0.5 rounded-full">
          {col.tickets.length}
        </span>
        <KanbanCollapseButton label={col.label} onClick={onToggleCollapse} />
      </div>

      <div className="p-3 space-y-2.5 min-h-[120px]">
        {col.tickets.length === 0 ? (
          <div className={cn("text-center py-8 rounded-xl border-2 border-dashed transition-colors", isOver ? "border-[var(--accent)]/40" : "border-[var(--border-default)]")}>
            <p className="text-[10px] text-[var(--text-tertiary)] font-medium uppercase tracking-wide">Arraste um card aqui</p>
          </div>
        ) : (
          col.tickets.map((ticket) => (
            <DraggableTicketKanbanCard key={ticket.id} ticket={ticket} onEdit={onEdit} />
          ))
        )}
      </div>
    </div>
  );
}

function DraggableTicketKanbanCard({ ticket, onEdit }: { ticket: Ticket; onEdit: (t: Ticket) => void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: ticket.id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, opacity: isDragging ? 0.4 : 1 }}
      className="touch-none"
    >
      <TicketKanbanCard ticket={ticket} onEdit={onEdit} />
    </div>
  );
}

function TicketKanbanCard({ ticket, onEdit, dragging = false }: { ticket: Ticket; onEdit: (t: Ticket) => void; dragging?: boolean }) {
  const priorityLabels = ["Baixa", "Média", "Alta", "Urgente"];
  const currentPriority = priorityLabels.indexOf(ticket.priority as string) + 1;

  return (
    <div
      onClick={() => !dragging && onEdit(ticket)}
      className={cn(
        "bg-[var(--surface-card)] rounded-xl p-3.5 border border-[var(--border-default)] transition-all group",
        dragging ? "shadow-2xl rotate-2 cursor-grabbing" : "hover:shadow-md hover:border-[var(--accent)]/40 cursor-grab active:cursor-grabbing"
      )}
    >
      <div className="flex items-start justify-between mb-2">
        <span className="text-[10px] font-mono font-semibold text-[var(--accent-text)]">
          #{ticket.ticketNumber ? String(ticket.ticketNumber).padStart(4, "0") : ticket.id.slice(0, 8)}
        </span>
        <div className="flex items-center gap-0.5">
          {[1, 2, 3].map((star) => (
            <Star
              key={star}
              size={10}
              className={cn(star < currentPriority ? "fill-amber-400 text-[var(--text-warning)]" : "text-slate-200")}
            />
          ))}
        </div>
      </div>

      <h4 className="font-bold text-[var(--text-primary)] text-sm mb-2 line-clamp-2 leading-snug italic" title={ticket.title}>
        {ticket.title}
      </h4>

      {/* O status em si já está implícito na coluna — o substatus não, por
          isso ganha badge própria aqui (pedido do usuário, 2026-11-08; mesmo
          padrão do Kanban de Meus Chamados, MyTicketKanbanCard). */}
      {ticket.subStatus && (
        <span className="inline-block mb-2 px-2 py-0.5 rounded-full text-[9px] font-semibold uppercase tracking-wide bg-[var(--surface-pill)] text-[var(--text-secondary)]">
          {ticket.subStatus}
        </span>
      )}

      {ticket.tags && ticket.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2.5">
          {ticket.tags.slice(0, 3).map(tag => (
            <span key={tag} className="bg-[var(--surface-pill)] text-[var(--text-tertiary)] px-1.5 py-0.5 rounded-md text-[9px] font-semibold uppercase tracking-wide">
              {tag}
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5 text-[var(--text-tertiary)]">
          {ticket.description && (
            <span className="flex items-center gap-1 text-[10px] font-bold">
              <MessageCircle size={11} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
