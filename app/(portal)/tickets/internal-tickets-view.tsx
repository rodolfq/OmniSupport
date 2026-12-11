"use client";
import { GutRankBadge } from '@/components/gut-panel';
import { PriorityStars } from '@/components/priority-stars';

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useEscapeToClose } from '@/hooks/use-escape-to-close';
import { StyledSelect } from '@/components/styled-select';
import { NotificationCountBadge, UnreadDot } from '@/components/notification-count-badge';
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "motion/react";
import { useApp } from "@/app/app-context";
import { InternalTicket, Permission, User, InternalTicketQueue, StatusConfig } from "@/lib/types";
import { statusesForQueue, isStatusAllowedInQueue } from "@/lib/internal-queue-statuses";
import { InternalTicketService } from "@/lib/services/ticket-service";
import { NewInternalTicketModal } from "@/components/new-internal-ticket-modal";
import { ConfigService } from "@/lib/services/config-service";
import { useInternalTeamsQuery, useProfilesLiteQuery, useInternalTicketQueuesQuery } from "@/lib/query-hooks";
import { findStatusColor } from "@/lib/status-colors";
import { InlineAssigneePicker } from "@/components/inline-assignee-picker";
import { TicketExportButton } from "@/components/ticket-export-button";
import type { ReportExportColumn } from "@/lib/export/table-export";

import { toast } from "sonner";
import {
  Plus, Search, Filter, Clock, Edit3, Loader2,
  MessageCircle, Link2, User as UserIcon, Inbox,
  CheckSquare, Square, X, ArrowLeft as ArrowLeftIcon
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { InternalQueuePicker, InternalQueueQuickFilter, internalQueueLabel, useVisibleInternalQueues } from "@/components/internal-queue-picker";
import { useOpenInternalTicket } from "@/components/internal-ticket-modal-host";
import { KANBAN_BOARD_CLASS, KANBAN_COLUMN_CLASS, KANBAN_COLUMN_BODY_CLASS } from '@/lib/kanban-layout';
import { useCollapsedKanbanColumns } from '@/hooks/use-collapsed-kanban-columns';
import { KanbanCollapseButton, KanbanCollapsedColumn } from '@/components/kanban-collapse';
import {
  DndContext, DragOverlay, useDraggable, useDroppable, PointerSensor, useSensor, useSensors,
  type DragStartEvent, type DragEndEvent
} from "@dnd-kit/core";

interface InternalTicketItem extends InternalTicket {
  // Agrupamento exibido na lista (2026-11-13): o id da FILA, ou
  // "team:<nome>" para ticket antigo, que só tem equipe.
  groupKey?: string;
  linkedTicketTitles?: string[];
  assigneeName?: string;
  assigneeAvatarThumbUrl?: string | null;
  // Quem abriu o ticket (coluna "Criador" da tabela, 2026-12-07).
  creatorName?: string | null;
  creatorAvatarThumbUrl?: string | null;
  slaRemaining?: string | null;
  commentCount?: number;
}

const ITEMS_PER_PAGE = 20;
// A tela carrega TODOS os tickets do recorte de uma vez (2026-11-11, pedido
// do usuário: sem "Carregar mais"). Teto de segurança igual ao da action=board
// no servidor — passou disso, aparece um aviso pedindo pra refinar o filtro.
const MAX_ITEMS = 5000;

// Prioridade como barras (Linear-style) em vez de bolinha repetida — lê mais
// rápido num board cheio de cards e escala melhor visualmente.
// Mesma regra das estrelas (2026-12-03, lib/priority-stars.ts): Baixa = 0
// barras, Média = 1, Alta = 2, Urgente = 3. Antes o nível 4 (Urgente) não
// estava aqui e caía no fallback — o ticket Urgente aparecia como Baixa.
const priorityConfig = {
  1: { label: "Baixa", dotColor: "bg-[var(--text-tertiary)]", textColor: "text-[var(--text-tertiary)]", bars: 0 },
  2: { label: "Média", dotColor: "bg-[var(--text-warning-strong)]", textColor: "text-[var(--text-warning)]", bars: 1 },
  3: { label: "Alta", dotColor: "bg-[var(--text-warning-strong)]", textColor: "text-[var(--text-warning)]", bars: 2 },
  4: { label: "Urgente", dotColor: "bg-[var(--text-danger)]", textColor: "text-[var(--text-danger)]", bars: 3 },
};

// Estrelas, como nos chamados (2026-12-07 — eram barrinhas de "sinal").
function PriorityBars({ priority, size = "sm" }: { priority: number; size?: "sm" | "md" }) {
  return <PriorityStars level={priority} size={size === "md" ? 14 : 12} />;
}

interface KanbanStatusMeta {
  value: string;
  label: string;
  color: string;
  dot: string;
  accent: string;
  isClosed?: boolean;
}

const DEFAULT_KANBAN_STATUSES: KanbanStatusMeta[] = [
  { value: "Novo", label: "Novo", color: "bg-[var(--surface-info)] text-[var(--text-info)]", dot: "bg-[var(--text-info)]", accent: "#2563EB" },
  { value: "Em Andamento", label: "Em Andamento", color: "bg-[var(--surface-warning)] text-[var(--text-warning)]", dot: "bg-[var(--text-warning-strong)]", accent: "#D97706" },
  { value: "Em Espera", label: "Em Espera", color: "bg-[var(--surface-pill)] text-[var(--text-secondary)]", dot: "bg-[var(--text-secondary)]", accent: "#64748B" },
  { value: "Concluído", label: "Concluído", color: "bg-[var(--surface-success)] text-[var(--text-success)]", dot: "bg-[var(--text-success)]", accent: "#16A34A", isClosed: true },
];

// Cor de avatar/tag consistente por texto (mesmo nome/tag sempre com a
// mesma cor) — paleta com bom contraste em claro e escuro.
const PALETTE = [
  { bg: "bg-blue-100 dark:bg-blue-500/20", text: "text-blue-700 dark:text-blue-300" },
  { bg: "bg-purple-100 dark:bg-purple-500/20", text: "text-purple-700 dark:text-purple-300" },
  { bg: "bg-pink-100 dark:bg-pink-500/20", text: "text-pink-700 dark:text-pink-300" },
  { bg: "bg-emerald-100 dark:bg-emerald-500/20", text: "text-emerald-700 dark:text-emerald-300" },
  { bg: "bg-amber-100 dark:bg-amber-500/20", text: "text-amber-700 dark:text-amber-300" },
  { bg: "bg-cyan-100 dark:bg-cyan-500/20", text: "text-cyan-700 dark:text-cyan-300" },
  { bg: "bg-rose-100 dark:bg-rose-500/20", text: "text-rose-700 dark:text-rose-300" },
  { bg: "bg-indigo-100 dark:bg-indigo-500/20", text: "text-indigo-700 dark:text-indigo-300" },
];
function colorFor(text: string) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = text.charCodeAt(i) + ((hash << 5) - hash);
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

function Avatar({ name, avatarThumbUrl, size = 24 }: { name?: string | null; avatarThumbUrl?: string | null; size?: number }) {
  if (!name) {
    return (
      <div
        className="rounded-full bg-[var(--surface-pill)] border border-dashed border-[var(--border-default)] flex items-center justify-center text-[var(--text-tertiary)] shrink-0"
        style={{ width: size, height: size }}
        title="Não atribuído"
      >
        <UserIcon size={size * 0.55} />
      </div>
    );
  }
  if (avatarThumbUrl) {
    return (
      <img
        src={avatarThumbUrl}
        alt={name}
        title={name}
        className="rounded-full object-cover shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }
  const c = colorFor(name);
  return (
    <div
      className={cn("rounded-full flex items-center justify-center font-black shrink-0", c.bg, c.text)}
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      title={name}
    >
      {name.charAt(0).toUpperCase()}
    </div>
  );
}

function TagChip({ tag }: { tag: string }) {
  const c = colorFor(tag);
  return (
    <span className={cn("px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wide flex items-center gap-1", c.bg, c.text)}>
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" />
      {tag}
    </span>
  );
}

/**
 * Filtros da tela, guardados no navegador.
 *
 * Quem trabalha em ticket interno volta pra mesma fatia todo dia (a própria
 * equipe, quase sempre). Refazer a seleção a cada visita é atrito puro — e é o
 * que substituiu o antigo recorte automático por equipe: em vez de o sistema
 * decidir o que esconder, o usuário escolhe uma vez e a escolha persiste.
 *
 * Por usuário do navegador, não por conta: é preferência de tela, não dado de
 * negócio, e mandar isso pro banco custaria uma ida a mais em cada visita.
 *
 * O sufixo -v1 na chave é proposital: mudando o formato do que é salvo, basta
 * subir pra -v2 e as preferências antigas são ignoradas em vez de quebrarem a
 * tela com um formato que o código novo não entende.
 */
const FILTROS_STORAGE_KEY = 'internal-tickets-filtros-v1';

interface FiltrosSalvos {
  searchTerm: string;
  filterTeams: string[];
  filterAssignee: string;
  filterCreator: string;
  // Só tickets sem GUT (2026-12-04): os antigos e os criados por quem não
  // classifica — usam a nota provisória até o suporte definir o GUT.
  filterNoGut: boolean;
  filterStatus: string;
  filterPriority: string;
  dateFrom: string;
  dateTo: string;
  showClosed: boolean;
  // Preferência separada pro Kanban (2026-11-11, pedido do usuário): nasce
  // DESLIGADA (sem a coluna "Concluído") e NÃO é restaurada — toda entrada ou
  // recarga volta a esconder os encerrados. Tabela/Cards guardam a própria.
  showClosedKanban: boolean;
  quickFilter: "all" | "mine" | "unassigned" | "overdue" | "high";
  viewScope: ViewScope;
}

// Recorte principal da lista (2026-11-11, pedido do usuário): "Minha equipe"
// é o padrão; "Todos" e "Atribuído a mim" são as alternativas. Aplicado no
// SERVIDOR (parâmetro `scope` da action=board), porque a lista é paginada —
// diferente dos chips rápidos ao lado, que recortam só a página carregada.
type ViewScope = "team" | "all" | "assigned";

const FILTROS_PADRAO: FiltrosSalvos = {
  searchTerm: "",
  filterTeams: [],
  filterAssignee: "",
  filterCreator: "",
  filterNoGut: false,
  filterStatus: "",
  filterPriority: "",
  dateFrom: "",
  dateTo: "",
  showClosed: false,
  showClosedKanban: false,
  quickFilter: "all",
  viewScope: "team",
};

function carregarFiltros(): FiltrosSalvos {
  if (typeof window === 'undefined') return FILTROS_PADRAO;
  try {
    const raw = localStorage.getItem(FILTROS_STORAGE_KEY);
    if (!raw) return FILTROS_PADRAO;
    const p = JSON.parse(raw);
    // Campo a campo, checando tipo: o que está no localStorage veio de uma
    // versão anterior do código ou de edição manual, e um array onde se espera
    // string quebra a montagem da query silenciosamente.
    return {
      // A busca digitada NÃO volta (2026-11-24, pedido do usuário: "filtro de
      // texto precisa resetar quando muda de tela"). Os demais filtros seguem salvos.
      searchTerm: "",
      // Desde 2026-11-13 guarda ids de FILA (ou "none" = sem fila). Nomes de
      // equipe salvos antes são descartados — mandá-los como fila quebraria a busca.
      filterTeams: Array.isArray(p.filterTeams) ? p.filterTeams.filter((t: any) => typeof t === 'string' && (t === 'none' || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t))) : [],
      filterAssignee: typeof p.filterAssignee === 'string' ? p.filterAssignee : "",
      filterCreator: typeof p.filterCreator === 'string' ? p.filterCreator : "",
      filterNoGut: p.filterNoGut === true,
      filterStatus: typeof p.filterStatus === 'string' ? p.filterStatus : "",
      filterPriority: typeof p.filterPriority === 'string' ? p.filterPriority : "",
      dateFrom: typeof p.dateFrom === 'string' ? p.dateFrom : "",
      dateTo: typeof p.dateTo === 'string' ? p.dateTo : "",
      showClosed: p.showClosed === true,
      showClosedKanban: false, // nunca restaurado, ver FiltrosSalvos
      quickFilter: ["all", "mine", "unassigned", "overdue", "high"].includes(p.quickFilter) ? p.quickFilter : "all",
      // NÃO restaura (2026-11-11, pedido do usuário): toda entrada ou
      // recarga da tela abre em "Minha equipe", mesmo que a pessoa tenha
      // trocado pra "Todos" antes. Os demais filtros continuam salvos.
      viewScope: "team",
    };
  } catch {
    return FILTROS_PADRAO;
  }
}

// Default team options (will be replaced by DB values)
const DEFAULT_TEAM_OPTIONS = [
  { value: "Desenvolvimento", label: "Desenvolvimento", color: "bg-[var(--accent)]/20 text-[var(--accent-text)]" },
  { value: "Infraestrutura", label: "Infraestrutura", color: "bg-[var(--surface-success)] text-[var(--text-success)]" },
  { value: "QA / Testes", label: "QA / Testes", color: "bg-[var(--surface-warning)] text-[var(--text-warning)]" },
  { value: "Produto", label: "Produto", color: "bg-purple-100 dark:bg-purple-500/20 text-purple-700 dark:text-purple-300" },
];

export function InternalTicketsView({
  viewToggle,
  viewModeSwitcher,
  viewMode,
  openNewModal,
}: {
  viewToggle?: React.ReactNode;
  viewModeSwitcher?: React.ReactNode;
  viewMode: "cards" | "table" | "kanban";
  // Atalho do Dashboard (?new=1) — abre a criação direto, sem exigir um
  // segundo clique em "Novo Ticket" depois de chegar na lista.
  openNewModal?: boolean;
}) {
  const router = useRouter();
  const { currentUser, hasPermission, refreshTrigger, navBadges } = useApp();
  const openInternalTicket = useOpenInternalTicket();
  const [tickets, setTickets] = useState<InternalTicketItem[]>([]);
  // Só usado em <select> de filtro/responsável (sem avatar, ver componente
  // Avatar local — só aceita {name,size}) — via hook compartilhado "lite"
  // filtrado no client, mesmo papel (Equipe/Administrador) que a busca
  // direta trazia, sem pagar avatar_url de ninguém.
  const { data: profilesLiteData } = useProfilesLiteQuery();
  // Filtro "Responsável": mesmos papéis que podem ser responsáveis por ticket
  // interno (2026-11-18 — antes ficava de fora o "Time Interno", papel de quase
  // todo o Suporte, e o filtro não achava a Bianca, o Rafael etc.).
  const analysts = useMemo(
    () => ((profilesLiteData || []) as User[])
      .filter((u) => u.role === "Equipe" || u.role === "Administrador" || u.role === "Time Interno")
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR')),
    [profilesLiteData]
  );

  // Opções do seletor inline de responsável. Inclui "Time Interno", que atende
  // ticket interno — quem trabalha nesses tickets precisa poder ser atribuído a eles.
  // Mantém `internalTeamIds` (ao contrário da versão anterior, que descartava
  // no .map) — é o que `assignableUsersByTeam` (abaixo de `sortedInternalTeams`,
  // mais abaixo neste arquivo) usa pra escopar por equipe.
  const assignableUsers = useMemo(
    () => ((profilesLiteData || []) as any[])
      .filter((u) => ["Administrador", "Equipe", "Time Interno"].includes(u.role))
      .map((u) => ({ id: u.id, name: u.name, avatarThumbUrl: u.avatarThumbUrl, internalTeamIds: u.internalTeamIds || [] })),
    [profilesLiteData]
  );
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  // Edição em massa (2026-09-30, pedido do usuário) — seleção só na visão
  // Tabela (ver TicketTable). Campos editáveis em lote: Status, Responsável,
  // Equipe e Prioridade, mesmos 4 que o usuário pediu pra esta tela.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isBulkStatusOpen, setIsBulkStatusOpen] = useState(false);
  const [isBulkAssigneeOpen, setIsBulkAssigneeOpen] = useState(false);
  const [isBulkTeamOpen, setIsBulkTeamOpen] = useState(false);
  const [isBulkPriorityOpen, setIsBulkPriorityOpen] = useState(false);
  useEscapeToClose(isBulkStatusOpen, () => setIsBulkStatusOpen(false));
  useEscapeToClose(isBulkAssigneeOpen, () => setIsBulkAssigneeOpen(false));
  useEscapeToClose(isBulkTeamOpen, () => setIsBulkTeamOpen(false));
  useEscapeToClose(isBulkPriorityOpen, () => setIsBulkPriorityOpen(false));
  const [isBulkSaving, setIsBulkSaving] = useState(false);

// Filters
  const [searchTerm, setSearchTerm] = useState(FILTROS_PADRAO.searchTerm);
  // Busca só vai ao servidor 300ms depois da última tecla (2026-11-11,
  // análise de performance): antes cada letra digitada disparava uma carga
  // completa da lista. Mesmo intervalo do ModernSearchBar dos chamados.
  const [debouncedSearch, setDebouncedSearch] = useState(FILTROS_PADRAO.searchTerm);
  useEffect(() => {
    const h = setTimeout(() => setDebouncedSearch(searchTerm), 300);
    return () => clearTimeout(h);
  }, [searchTerm]);
  // Várias equipes de uma vez: o normal é acompanhar a própria E as vizinhas
  // com quem o trabalho cruza, não uma só.
  const [filterTeams, setFilterTeams] = useState<string[]>(FILTROS_PADRAO.filterTeams);
  const [filterAssignee, setFilterAssignee] = useState(FILTROS_PADRAO.filterAssignee);
  const [filterCreator, setFilterCreator] = useState(FILTROS_PADRAO.filterCreator);
  const [filterNoGut, setFilterNoGut] = useState(FILTROS_PADRAO.filterNoGut);
  const [filterStatus, setFilterStatus] = useState(FILTROS_PADRAO.filterStatus);
  const [filterPriority, setFilterPriority] = useState(FILTROS_PADRAO.filterPriority);
  const [dateFrom, setDateFrom] = useState(FILTROS_PADRAO.dateFrom);
  const [dateTo, setDateTo] = useState(FILTROS_PADRAO.dateTo);
  // Encerrados fora por padrão: abrir a tela carregando todo o histórico
  // concluído é justamente o que ninguém está procurando.
  const [showClosed, setShowClosed] = useState(FILTROS_PADRAO.showClosed);
  const [showClosedKanban, setShowClosedKanban] = useState(FILTROS_PADRAO.showClosedKanban);
  const isKanban = viewMode === "kanban";
  const effectiveShowClosed = isKanban ? showClosedKanban : showClosed;
  const setEffectiveShowClosed = isKanban ? setShowClosedKanban : setShowClosed;
  const [showFilters, setShowFilters] = useState(false);
  // Chips de atalho — a mesma ideia do "Minhas tarefas"/"Sem responsável"
  // que Jira/Linear/ClickUp sempre têm de cara, sem precisar abrir filtro
  // avançado pra isso.
  const [quickFilter, setQuickFilter] = useState<"all" | "mine" | "unassigned" | "overdue" | "high">(FILTROS_PADRAO.quickFilter);
  // Fila escolhida (2026-11-16, pedido do usuário): a tela abre na seleção de
  // filas (InternalQueuePicker) e só lista tickets depois que uma é escolhida.
  // Fica na URL (?fila=) — voltar/atualizar a página mantém a fila aberta.
  // Substitui os recortes "Minhas filas / Todos / Atribuído a mim".
  const searchParams = useSearchParams();
  const selectedQueue = searchParams?.get('fila') || null;
  const { allQueues: allInternalQueues, canSeeAll: canSeeAllQueues } = useVisibleInternalQueues();
  const openQueue = useCallback((key: string | null, qf?: InternalQueueQuickFilter) => {
    const params = new URLSearchParams(searchParams?.toString() || '');
    params.set('mode', 'internal');
    if (key) params.set('fila', key); else params.delete('fila');
    setQuickFilter(qf || 'all');
    router.replace(`/tickets?${params.toString()}`, { scroll: false });
  }, [router, searchParams]);
  const [totalCount, setTotalCount] = useState(0);
  // Carrega o recorte inteiro de uma vez (2026-11-11, pedido do usuário):
  // a tela antes mostrava só os 20 primeiros e depois tinha "Carregar mais".
  const { data: internalQueuesData } = useInternalTicketQueuesQuery();
  const internalQueues = useMemo(() => (internalQueuesData || []) as InternalTicketQueue[], [internalQueuesData]);

  // Restauração das preferências salvas.
  //
  // Feita depois da montagem, e não como valor inicial do useState, porque
  // este componente também é renderizado no servidor: ler localStorage no
  // primeiro render faz o HTML do servidor divergir do cliente. O `hidratado`
  // segura a primeira busca até a restauração terminar — sem ele a tela faria
  // duas requisições, uma com os filtros vazios e outra com os salvos, e a
  // lista piscaria o resultado errado no caminho.
  const [hidratado, setHidratado] = useState(false);
  useEffect(() => {
    const salvos = carregarFiltros();
    setSearchTerm(salvos.searchTerm);
    setDebouncedSearch(salvos.searchTerm);
    // Fila vem da seleção de filas (?fila=), não mais do filtro salvo.
    setFilterTeams([]);
    setFilterAssignee(salvos.filterAssignee);
    setFilterCreator(salvos.filterCreator);
    setFilterNoGut(salvos.filterNoGut);
    setFilterStatus(salvos.filterStatus);
    setFilterPriority(salvos.filterPriority);
    setDateFrom(salvos.dateFrom);
    setDateTo(salvos.dateTo);
    setShowClosed(salvos.showClosed);
    setQuickFilter(salvos.quickFilter);
    // Filtro avançado já aberto quando algum deles está valendo — senão a
    // lista volta recortada por um filtro invisível, que é o jeito mais rápido
    // de alguém achar que "sumiram tickets".
    const temFiltroAvancado = !!salvos.filterAssignee || !!salvos.filterCreator || salvos.filterNoGut
      || !!salvos.filterStatus || !!salvos.filterPriority || !!salvos.dateFrom || !!salvos.dateTo
      || salvos.showClosed;
    if (temFiltroAvancado) setShowFilters(true);
    setHidratado(true);
  }, []);

  useEffect(() => {
    if (!hidratado) return; // não sobrescrever o salvo com os padrões antes de ler
    const atual: FiltrosSalvos = {
      // Busca digitada não é guardada (reseta ao sair da tela, 2026-11-24).
      searchTerm: "", filterTeams, filterAssignee, filterCreator, filterNoGut, filterStatus,
      filterPriority, dateFrom, dateTo, showClosed, showClosedKanban: false, quickFilter, viewScope: "team"
    };
    try {
      localStorage.setItem(FILTROS_STORAGE_KEY, JSON.stringify(atual));
    } catch {
      // Sem espaço ou storage bloqueado: preferência de filtro não vale
      // interromper a tela.
    }
  }, [hidratado, filterTeams, filterAssignee, filterCreator, filterNoGut, filterStatus, filterPriority, dateFrom, dateTo, showClosed, quickFilter]);

  // Trocar de fila (ou voltar à seleção de filas) também limpa a busca digitada.
  useEffect(() => {
    setSearchTerm("");
    setDebouncedSearch("");
  }, [selectedQueue]);

  // Teams (dado de referência — via hook compartilhado, cache de 60s, em vez
  // de buscar internal_teams do zero toda vez que a tela monta).
  const { data: internalTeamsData } = useInternalTeamsQuery();
  const sortedInternalTeams = useMemo(
    () => [...(internalTeamsData || [])].sort((a: any, b: any) => a.name.localeCompare(b.name)),
    [internalTeamsData]
  );
  // O que aparece como "Fila" em cada ticket (2026-11-13): as filas, mais as
  // equipes antigas (só para os tickets que ainda não têm fila). O primeiro
  // item é o "Sem fila", usado quando nada casa.
  const queueOptions = useMemo(
    () => internalQueues.filter(q => q.isActive).map(q => ({
      value: q.id,
      label: q.name,
      color: "bg-[var(--accent)]/20 text-[var(--accent-text)]"
    })),
    [internalQueues]
  );
  const teams = useMemo(
    () => [
      { value: '', label: 'Sem fila', color: "bg-[var(--surface-pill)] text-[var(--text-tertiary)]" },
      ...internalQueues.map(q => ({ value: q.id, label: q.name, color: "bg-[var(--accent)]/20 text-[var(--accent-text)]" })),
      ...sortedInternalTeams.map((t: any) => ({
        value: `team:${t.name}`,
        label: `${t.name} (equipe)`,
        color: "bg-[var(--surface-pill)] text-[var(--text-secondary)]"
      })),
    ],
    [internalQueues, sortedInternalTeams]
  );

  // Pedido do usuário, 2026-11-08: o seletor de responsável (inline na
  // tabela/cards/kanban) mostrava TODO MUNDO (qualquer equipe), não só quem
  // pertence à equipe do próprio ticket — mesma correção já feita na criação
  // (components/new-internal-ticket-modal.tsx). `teamId` do ticket é o NOME
  // da equipe (mesmo valor de `teams[].value`, não o uuid), então resolve
  // pelo nome antes de filtrar por `internalTeamIds` (que são uuids).
  const assignableUsersByTeam = useMemo(() => {
    const map = new Map<string, typeof assignableUsers>();
    sortedInternalTeams.forEach((t: any) => {
      map.set(t.name, assignableUsers.filter(u => (u.internalTeamIds || []).includes(t.id)));
    });
    return map;
  }, [assignableUsers, sortedInternalTeams]);
  // Sem equipe reconhecida (ticket legado, ou equipe fora do cadastro atual)
  // cai pra lista inteira — melhor mostrar todo mundo do que não mostrar
  // ninguém nesse caso raro.
  // Recebe o groupKey do ticket: fila → membros dela; "team:<nome>" (ticket
  // antigo) → membros da equipe; sem nada → todo mundo.
  const getAssignableUsersForTeam = (groupKey?: string) => {
    if (!groupKey) return assignableUsers;
    if (groupKey.startsWith('team:')) return assignableUsersByTeam.get(groupKey.slice(5)) || assignableUsers;
    const members = new Set(internalQueues.find(q => q.id === groupKey)?.memberIds || []);
    return assignableUsers.filter(u => members.has(u.id));
  };

  // Status (fetched de config_statuses, scope=internal_ticket — cadastrados
  // em Configurações > Geral > Status) — DEFAULT_KANBAN_STATUSES só cobre o
  // primeiro render, antes do fetch resolver.
  const [statusConfigs, setStatusConfigs] = useState<StatusConfig[]>([]);
  // Status por fila (2026-11-24): dentro de uma fila, só os status que ela usa,
  // na ordem dela (colunas do Kanban e opções do lote). "Todas"/"Sem fila" = todos.
  const selectedQueueObj = useMemo(
    () => internalQueues.find(q => q.id === selectedQueue) || null,
    [internalQueues, selectedQueue]
  );
  const statuses = useMemo<KanbanStatusMeta[]>(() => {
    const topLevel = statusesForQueue(statusConfigs, selectedQueueObj).filter(s => !s.parentStatusId);
    if (topLevel.length === 0) return DEFAULT_KANBAN_STATUSES;
    return topLevel.map(s => {
      const c = findStatusColor(s.color);
      return { value: s.label, label: s.label, color: `${c.bg} ${c.text}`, dot: c.dot, accent: c.accent, isClosed: !!s.isClosed };
    });
  }, [statusConfigs, selectedQueueObj]);
  // Colunas do Kanban (2026-11-11, pedido do usuário): desmarcado, só as
  // colunas abertas; marcado, SÓ as fechadas (is_closed, ex.: "Concluído") —
  // nunca as duas juntas, mesmo padrão do Kanban de "Todos os Chamados". O
  // servidor também só devolve os encerrados nesse caso (closedOnly=1). Só o
  // Kanban: `statuses` continua completo pros seletores de status (lote, cards).
  // Exceção: com BUSCA (título ou número) todas as colunas aparecem — o
  // servidor devolve abertos e encerrados juntos nesse caso (ver
  // action=board), e sem a coluna o ticket encerrado achado ficaria invisível.
  const temBusca = debouncedSearch.trim().length > 0;
  const kanbanStatuses = useMemo(
    () => (temBusca ? statuses : statuses.filter((st) => (showClosedKanban ? !!st.isClosed : !st.isClosed))),
    [statuses, showClosedKanban, temBusca]
  );

// Modal states
  const [showNewModal, setShowNewModal] = useState(false);
  const [pickerRefresh, setPickerRefresh] = useState(0);

  // Mesma checagem de permissão do botão "Novo Ticket" abaixo — sem ela, o
  // link do Dashboard abriria o modal pra quem só tem permissão de VER
  // ticket interno, não de criar.
  useEffect(() => {
    if (openNewModal && hasPermission(Permission.INTERNAL_TICKETS_EDIT)) {
      setShowNewModal(true);
      router.replace(selectedQueue ? `/tickets?mode=internal&fila=${encodeURIComponent(selectedQueue)}` : '/tickets?mode=internal');
    }
  }, [openNewModal]);

  // View mode state
  const fetchTickets = useCallback(async (page = 1, isLoadMore = false) => {
    if (!currentUser || !selectedQueue) return;

    if (isLoadMore) setLoadingMore(true);
    else setLoading(true);

    try {
      // Uma chamada resolve página, total, responsáveis, vínculos e
      // contagem de comentários — antes eram cinco consultas encadeadas
      // saindo do navegador (ver action=board em app/api/internal-tickets).
      const qs = new URLSearchParams({ page: '1', pageSize: String(MAX_ITEMS) });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      // Recorte pela fila escolhida ('all' = todas). Tickets antigos (sem fila)
      // de quem não vê tudo: só os da própria equipe (scope=team, que no
      // servidor casa fila-da-pessoa OU equipe da pessoa para os sem fila).
      if (selectedQueue && selectedQueue !== 'all') qs.set('queueIds', selectedQueue);
      if (selectedQueue === 'none' && !canSeeAllQueues) qs.set('scope', 'team');
      if (filterAssignee) qs.set('assigneeId', filterAssignee);
      if (filterCreator) qs.set('creatorId', filterCreator);
      if (filterNoGut) qs.set('noGut', '1');
      if (filterStatus) qs.set('status', filterStatus);
      if (filterPriority) qs.set('priority', filterPriority);
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      // Marcado = só os encerrados, em qualquer visão (Tabela/Cards/Kanban).
      if (effectiveShowClosed) qs.set('closedOnly', '1');

      const boardRes = await fetch(`/api/internal-tickets?action=board&${qs}`);
      if (!boardRes.ok) throw new Error(`Falha ao carregar tickets internos (HTTP ${boardRes.status}).`);
      const board = await boardRes.json();

      const internalData = board.tickets || [];
      setTotalPages(Math.max(1, Math.ceil((board.total || 0) / ITEMS_PER_PAGE)));
      setTotalCount(board.total || 0);

      const assigneeMap = new Map<string, { name: string; avatarThumbUrl: string | null }>(
        Object.entries(board.assignees || {}) as any
      );
      const links = board.links || [];
      const ticketMap = new Map<string, string>(Object.entries(board.ticketLabels || {}) as any);
      const commentCountMap = new Map<string, number>(Object.entries(board.commentCounts || {}) as any);

      // Vínculos agrupados uma vez (antes: varrer a lista de vínculos inteira
      // para cada ticket).
      const linksByInternal = new Map<string, string[]>();
      for (const l of links as any[]) {
        const arr = linksByInternal.get(l.internal_ticket_id);
        if (arr) arr.push(l.ticket_id); else linksByInternal.set(l.internal_ticket_id, [l.ticket_id]);
      }

      setTickets(((internalData || []).map((it: any) => {
        const linkedIds = linksByInternal.get(it.id) || [];

        // Calculate SLA remaining
        let slaRemaining = null;
        if (it.sla_limit) {
          const slaDate = new Date(it.sla_limit);
          const now = new Date();
          const diff = slaDate.getTime() - now.getTime();
          const hours = Math.floor(diff / (1000 * 60 * 60));
          const days = Math.floor(hours / 24);
          if (diff > 0) {
            slaRemaining = days > 0 ? `${days}d ${hours % 24}h` : `${hours}h`;
          } else {
            slaRemaining = "Expirado";
          }
        }

        // Sempre INT-XXXX, vinculado ou não — o número vem da própria
        // sequência do ticket interno, nunca do chamado (ver
        // InternalTicketService.saveWithDetails), então não faz sentido
        // variar o formato dependendo do vínculo.
        const formattedId = `int-${it.internal_ticket_number?.toString().padStart(4, '0') || it.id.slice(0, 8)}`;

        return {
          ...it,
          uuid: it.id,
          id: formattedId,
          internalTicketNumber: it.internal_ticket_number,
          // O shim do Supabase devolve a linha crua (assignee_id/creator_id/
          // team_id) — sem esse mapeamento, o filtro "Meus" (usa
          // t.assigneeId/t.creatorId) nunca batia com nada, "Não atribuído"
          // mostrava todos os tickets, e o card sempre caía no fallback
          // teams[0] em vez da equipe real (ver linhas 673/773 embaixo).
          assigneeId: it.assignee_id || undefined,
          creatorId: it.creator_id || undefined,
          teamId: it.team_id || undefined,
          internalQueueId: it.internal_queue_id || null,
          groupKey: it.internal_queue_id || (it.team_id ? `team:${it.team_id}` : ''),
          parentTicketIds: linkedIds,
          linkedTicketTitles: linkedIds.map((id: string) => ticketMap.get(id) || "Ticket removido").filter(Boolean),
          assigneeName: it.assignee_id ? assigneeMap.get(it.assignee_id)?.name || null : null,
          creatorName: it.creator_id ? assigneeMap.get(it.creator_id)?.name || null : null,
          creatorAvatarThumbUrl: it.creator_id ? assigneeMap.get(it.creator_id)?.avatarThumbUrl || null : null,
          assigneeAvatarThumbUrl: it.assignee_id ? assigneeMap.get(it.assignee_id)?.avatarThumbUrl || null : null,
          slaRemaining,
          status: it.status || "Novo",
          tags: it.tags || [],
          commentCount: commentCountMap.get(it.id) || 0,
          // A linha vem em snake_case do servidor e a tabela lê estes quatro
          // em camelCase — sem o mapeamento as colunas Sub-status/Resolvido/
          // QA/Entrega ficavam sempre "-" (achado na análise de 2026-11-11).
          subStatus: it.sub_status ?? null,
          resolvedAt: it.resolved_at ?? null,
          qaRejected: !!it.qa_rejected,
          lateDelivery: !!it.late_delivery,
          // Ranking GUT (2026-12-04) — a ordem já vem do servidor.
          gutRanking: it.gut_ranking ?? null,
        };
      })));
    } catch (error) {
      console.error("Error loading tickets:", error);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
    // showClosed e filterStatus entram aqui: sem eles nas dependências, o
    // controle muda de estado mas a lista não recarrega, e o filtro parece
    // simplesmente não funcionar. filterStatus já estava faltando antes —
    // trocar o status no filtro avançado também não surtia efeito.
  }, [currentUser, debouncedSearch, selectedQueue, canSeeAllQueues, filterAssignee, filterCreator, filterNoGut, filterStatus, filterPriority, dateFrom, dateTo, effectiveShowClosed]);

  useEffect(() => {
    if (!hidratado) return; // espera a restauração dos filtros salvos
    fetchTickets(1);
  // refreshTrigger (o NÚMERO), não triggerRefresh (a função, que nunca muda):
  // com a função aqui, salvar algo no modal do ticket não recarregava a lista.
  }, [hidratado, fetchTickets, refreshTrigger]);

  // Edição em massa — troca o campo de todos os selecionados numa chamada só
  // (InternalTicketService.bulkUpdate → POST /api/internal-tickets,
  // action=update com `ids`) e recarrega a lista.
  const handleBulkFieldChange = async (fields: Partial<{ status: string; assigneeId: string; teamId: string; internalQueueId: string; priority: number }>, successMessage: string) => {
    if (selectedIds.length === 0) return;
    setIsBulkSaving(true);
    try {
      await InternalTicketService.bulkUpdate(selectedIds, fields);
      toast.success(successMessage);
      setSelectedIds([]);
      setIsBulkStatusOpen(false);
      setIsBulkAssigneeOpen(false);
      setIsBulkTeamOpen(false);
      setIsBulkPriorityOpen(false);
      fetchTickets(currentPage);
    } catch (error: any) {
      toast.error(error?.message || "Erro na atualização em massa.");
    } finally {
      setIsBulkSaving(false);
    }
  };

  // "Mudar Fila" em massa com status por fila (2026-11-24): os selecionados
  // cujo status não existe na fila de destino precisam de um status novo,
  // escolhido no mesmo modal antes de gravar.
  const [bulkQueueTarget, setBulkQueueTarget] = useState<{ id: string; label: string } | null>(null);
  useEffect(() => { if (!isBulkTeamOpen) setBulkQueueTarget(null); }, [isBulkTeamOpen]);
  const bulkQueueConflicts = useMemo(() => {
    if (!bulkQueueTarget) return [] as string[];
    const destino = internalQueues.find(q => q.id === bulkQueueTarget.id);
    return tickets
      .filter(t => t.uuid && selectedIds.includes(t.uuid) && !isStatusAllowedInQueue(statusConfigs, destino, t.status, t.subStatus))
      .map(t => t.uuid!);
  }, [bulkQueueTarget, internalQueues, tickets, selectedIds, statusConfigs]);
  const bulkQueueTargetStatuses = useMemo(
    () => bulkQueueTarget
      ? statusesForQueue(statusConfigs, internalQueues.find(q => q.id === bulkQueueTarget.id)).filter(s => !s.parentStatusId)
      : [],
    [bulkQueueTarget, statusConfigs, internalQueues]
  );
  const chooseBulkQueue = (queueId: string, label: string) => {
    const destino = internalQueues.find(q => q.id === queueId);
    const conflitos = tickets.some(t => t.uuid && selectedIds.includes(t.uuid) && !isStatusAllowedInQueue(statusConfigs, destino, t.status, t.subStatus));
    if (!queueId || !conflitos) {
      handleBulkFieldChange({ internalQueueId: queueId }, `${selectedIds.length} ticket(s) movido(s) para ${label}`);
      return;
    }
    setBulkQueueTarget({ id: queueId, label });
  };
  const applyBulkQueueWithStatus = async (status: string) => {
    if (!bulkQueueTarget) return;
    setIsBulkSaving(true);
    try {
      const conflitos = bulkQueueConflicts;
      const semConflito = selectedIds.filter(id => !conflitos.includes(id));
      // sub-status vazio: o antigo não existe na fila nova.
      if (conflitos.length) await InternalTicketService.bulkUpdate(conflitos, { internalQueueId: bulkQueueTarget.id, status, subStatus: '' });
      if (semConflito.length) await InternalTicketService.bulkUpdate(semConflito, { internalQueueId: bulkQueueTarget.id });
      toast.success(`${selectedIds.length} ticket(s) movido(s) para ${bulkQueueTarget.label}`);
      setSelectedIds([]);
      setBulkQueueTarget(null);
      setIsBulkTeamOpen(false);
      fetchTickets(currentPage);
    } catch (error: any) {
      toast.error(error?.message || 'Erro na atualização em massa.');
    } finally {
      setIsBulkSaving(false);
    }
  };

  const toggleSelectTicket = (uuid: string) => {
    setSelectedIds(prev => prev.includes(uuid) ? prev.filter(id => id !== uuid) : [...prev, uuid]);
  };
  const toggleSelectAllTickets = () => {
    setSelectedIds(prev => prev.length === displayTickets.length ? [] : displayTickets.map(t => t.uuid!).filter(Boolean));
  };

  // Troca de responsável direto no card, sem abrir o ticket. Otimista, com
  // desfazer em caso de recusa — mesma escolha da lista de chamados.
  // ATENÇÃO ao id: `ticket.id` neste componente é o número FORMATADO
  // ("int-0001"), usado só para exibir. O id real do banco é `ticket.uuid`
  // (ver o mapeamento em fetchTickets e handleStatusChange, que já fazia
  // assim). Mandar o formatado faz o UPDATE não encontrar nada e a rota
  // responder 404 — foi exatamente o que quebrou a primeira versão disto.
  const reassignInternalTicket = async (ticketUuid: string, assigneeId: string | null) => {
    const alvo = tickets.find(t => t.uuid === ticketUuid);
    const anterior = alvo?.assigneeId;
    const anteriorNome = alvo?.assigneeName;
    const anteriorAvatar = alvo?.assigneeAvatarThumbUrl;
    const novo = assignableUsers.find(u => u.id === assigneeId);

    setTickets(prev => prev.map(t => t.uuid === ticketUuid ? {
      ...t,
      assigneeId: assigneeId || undefined,
      assigneeName: novo?.name,
      assigneeAvatarThumbUrl: novo?.avatarThumbUrl
    } : t));

    try {
      const res = await fetch('/api/internal-tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update', id: ticketUuid, fields: { assigneeId } })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Erro ao trocar o responsável.');
      }
      toast.success(novo ? `Ticket atribuído a ${novo.name}.` : 'Responsável removido do ticket.');
    } catch (err: any) {
      setTickets(prev => prev.map(t => t.uuid === ticketUuid ? {
        ...t,
        assigneeId: anterior,
        assigneeName: anteriorNome,
        assigneeAvatarThumbUrl: anteriorAvatar
      } : t));
      toast.error(err?.message || 'Não foi possível trocar o responsável.');
    }
  };

  useEffect(() => {
    async function loadStatuses() {
      try {
        const data = await ConfigService.getStatuses('internal_ticket');
        setStatusConfigs(data);
      } catch (error) {
        console.error('Error loading internal ticket statuses:', error);
      }
    }
    loadStatuses();
  }, []);

  const resetFilters = () => {
    setSearchTerm("");
    setFilterTeams([]);
    setFilterAssignee("");
    setFilterCreator("");
    setFilterNoGut(false);
    setFilterStatus("");
    setFilterPriority("");
    setDateFrom("");
    setDateTo("");
    setShowClosed(false);
    setShowClosedKanban(true);
    setQuickFilter("all");
  };

  // Quantos filtros avançados estão valendo — vira o contador no botão
  // "Filtros". Filtro salvo que não se anuncia é filtro que some da vista:
  // com a barra fechada, a lista volta recortada sem nada explicando por quê.
  const filtrosAtivos = useMemo(() => (
    (filterAssignee ? 1 : 0) + (filterCreator ? 1 : 0) + (filterNoGut ? 1 : 0) + (filterStatus ? 1 : 0)
    + (filterPriority ? 1 : 0) + (dateFrom ? 1 : 0) + (dateTo ? 1 : 0)
    // Conta só quando difere do padrão da visão — senão o Kanban, que nasce
    // com encerrados ligados, abriria sempre anunciando um filtro "ativo".
    + (effectiveShowClosed !== (isKanban ? FILTROS_PADRAO.showClosedKanban : FILTROS_PADRAO.showClosed) ? 1 : 0)
  ), [filterAssignee, filterCreator, filterNoGut, filterStatus, filterPriority, dateFrom, dateTo, effectiveShowClosed, isKanban]);

  // Aplicado sobre o que já veio do servidor — os filtros avançados (equipe,
  // responsável, status, prioridade, data) já filtraram lá; os chips rápidos
  // são um recorte adicional client-side, então trocar de chip não recarrega
  // a lista inteira.
  const displayTickets = useMemo(() => {
    if (quickFilter === "all") return tickets;
    return tickets.filter((t) => {
      if (quickFilter === "mine") return t.assigneeId === currentUser?.id || t.creatorId === currentUser?.id;
      if (quickFilter === "unassigned") return !t.assigneeId;
      if (quickFilter === "overdue") return t.slaRemaining === "Expirado";
      if (quickFilter === "high") return (t.priority || 1) >= 3;
      return true;
    });
  }, [tickets, quickFilter, currentUser?.id]);

  const quickFilterCounts = useMemo(() => ({
    mine: tickets.filter(t => t.assigneeId === currentUser?.id || t.creatorId === currentUser?.id).length,
    unassigned: tickets.filter(t => !t.assigneeId).length,
    overdue: tickets.filter(t => t.slaRemaining === "Expirado").length,
    high: tickets.filter(t => (t.priority || 1) >= 3).length,
  }), [tickets, currentUser?.id]);

  // Exportação (pedido do usuário, 2026-11-18) — `displayTickets` já é a
  // lista filtrada inteira (filtros avançados no servidor + atalho rápido
  // client-side), sem paginação por cima: diferente de "Todos os Chamados",
  // aqui não precisa de uma busca própria.
  const fmtExportDateTime = (iso?: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const internalTicketExportColumns: ReportExportColumn<any>[] = [
    { key: 'ticket', label: 'Ticket' },
    { key: 'titulo', label: 'Título' },
    { key: 'fila', label: 'Fila' },
    { key: 'responsavel', label: 'Responsável' },
    { key: 'criador', label: 'Criador' },
    { key: 'status', label: 'Status' },
    { key: 'prioridade', label: 'Prioridade' },
    { key: 'vencimento', label: 'Vencimento' },
    { key: 'abertoEm', label: 'Aberto em' },
  ];

  const buildInternalTicketExportRows = () => displayTickets.map((it) => ({
    ticket: (it.id || it.uuid || '').toUpperCase(),
    titulo: it.title,
    fila: it.internalQueueId ? internalQueueLabel(it.internalQueueId, allInternalQueues) : 'Sem fila',
    responsavel: it.assigneeName || 'Sem responsável',
    criador: it.creatorName || '-',
    status: it.status || 'Novo',
    prioridade: priorityConfig[(it.priority || 1) as keyof typeof priorityConfig]?.label || 'Baixa',
    vencimento: it.slaRemaining || '',
    abertoEm: fmtExportDateTime(it.createdAt),
  }));

  const buildInternalExportFilterSummary = () => {
    const parts: string[] = [];
    parts.push(`Fila: ${internalQueueLabel(selectedQueue, allInternalQueues)}`);
    if (searchTerm) parts.push(`Busca: "${searchTerm}"`);
    if (filterStatus) parts.push(`Status: ${filterStatus}`);
    if (filterPriority) parts.push(`Prioridade: ${priorityConfig[Number(filterPriority) as keyof typeof priorityConfig]?.label || filterPriority}`);
    if (filterAssignee) parts.push(`Responsável: ${analysts.find(a => a.id === filterAssignee)?.name || filterAssignee}`);
    if (filterNoGut) parts.push('Só sem GUT');
    if (filterCreator) parts.push(`Criado por: ${analysts.find(a => a.id === filterCreator)?.name || filterCreator}`);
    if (dateFrom || dateTo) parts.push(`Período: ${dateFrom || '…'} a ${dateTo || '…'}`);
    if (effectiveShowClosed) parts.push('Incluindo concluídos');
    if (quickFilter !== 'all') parts.push(`Atalho: ${quickFilter === 'mine' ? 'Meus' : quickFilter === 'unassigned' ? 'Sem responsável' : quickFilter === 'overdue' ? 'Atrasados' : 'Alta prioridade'}`);
    return parts.join(' · ');
  };

const openEditModal = (ticket: InternalTicketItem) => {
     // Modal por cima da lista (?internalTicket=), não mais outra página.
     openInternalTicket(ticket.id || ticket.uuid || "");
   };

   const handleStatusChange = async (ticketUuid: string, newStatus: string) => {
     try {
       const previousStatus = tickets.find(t => t.uuid === ticketUuid)?.status || 'Novo';
       const res = await fetch('/api/internal-tickets', {
         method: 'POST',
         headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify({ action: 'update', id: ticketUuid, fields: { status: newStatus } })
       });
       if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Erro ao atualizar o status.');
       if (newStatus !== previousStatus) {
         await InternalTicketService.logEvent(ticketUuid, currentUser?.id, `Status alterado de "${previousStatus}" para "${newStatus}"`);
       }
       fetchTickets(1);
     } catch (error) {
       console.error('Error updating status:', error);
       toast.error((error as any)?.message || 'Erro ao atualizar o status.');
     }
   };

  // Nenhuma fila escolhida: a tela é a seleção de filas (cards por fila).
  if (!selectedQueue) {
    return (
      <div className="space-y-8">
        <div className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-3xl p-4 sm:p-6">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <h1 className="text-2xl font-black text-[var(--text-primary)]">Tickets Internos</h1>
              <p className="text-sm text-[var(--text-tertiary)] mt-1">Gerencie tickets internos de desenvolvimento e manutenção</p>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              {viewToggle}
              {hasPermission(Permission.INTERNAL_TICKETS_EDIT) && (
                <button
                  onClick={() => setShowNewModal(true)}
                  className="px-4 py-2 bg-[var(--text-warning-strong)] text-white rounded-xl text-xs font-semibold uppercase tracking-widest hover:bg-[var(--accent-warning-hover)] transition-all flex items-center gap-2 whitespace-nowrap"
                >
                  <Plus size={16} />
                  Novo Ticket
                </button>
              )}
            </div>
          </div>
        </div>
        <InternalQueuePicker onSelect={(key, qf) => openQueue(key, qf)} refreshKey={pickerRefresh} />
        <NewInternalTicketModal
          isOpen={showNewModal}
          onClose={() => setShowNewModal(false)}
          onCreated={() => setPickerRefresh(n => n + 1)}
        />
      </div>
    );
  }

  return (
    // Mesmo wrapper "space-y-8" solto de Chamados (tickets-view.tsx), sem
    // altura fixa nem scroll interno próprio — as duas telas rolam junto com
    // <main> (layout.tsx), senão o cabeçalho troca de posição/moldura ao
    // alternar entre elas (uma tinha m-6 + scroll aninhado, a outra não).
    <div className="space-y-8">
      {/* Header — mesmo cartão (borda nos 4 lados + cantos arredondados,
          sem margem extra) do cabeçalho de Chamados. */}
      <div className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-3xl p-4 sm:p-6">
        <div className="flex items-center justify-between mb-4 gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-black text-[var(--text-primary)]">Tickets Internos</h1>
            <p className="text-sm text-[var(--text-tertiary)] mt-1">Gerencie tickets internos de desenvolvimento e manutenção</p>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            {viewToggle}
            <TicketExportButton
              getRows={buildInternalTicketExportRows}
              columns={internalTicketExportColumns}
              title="Tickets Internos"
              filterSummary={buildInternalExportFilterSummary()}
              fileBase="tickets-internos"
            />
            {hasPermission(Permission.INTERNAL_TICKETS_EDIT) && (
              <button
                onClick={() => setShowNewModal(true)}
                className="px-4 py-2 bg-[var(--text-warning-strong)] text-white rounded-xl text-xs font-semibold uppercase tracking-widest hover:bg-[var(--accent-warning-hover)] transition-all flex items-center gap-2 whitespace-nowrap"
              >
                <Plus size={16} />
                Novo Ticket
              </button>
            )}
          </div>
        </div>

        {/* Search + View Switcher */}
        <div className="flex items-center gap-3 mb-4">
          <div className="flex-1 relative">
            <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <input
              type="text"
              placeholder="Buscar por título ou número (ex.: 37 ou int-0037)..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[var(--border-default)] focus:border-[var(--text-warning-strong)] outline-none text-sm font-medium"
            />
          </div>

          {/* View Switcher — compartilhado com a visão de Chamados, controlado pelo componente pai */}
          {viewModeSwitcher}

          <button
            onClick={() => setShowFilters(!showFilters)}
            className={cn(
              "px-4 py-2 rounded-xl text-xs font-semibold uppercase tracking-widest transition-all flex items-center gap-2",
              showFilters || filtrosAtivos > 0
                ? "bg-[var(--text-warning-strong)] text-white"
                : "bg-[var(--surface-pill)] text-[var(--text-secondary)] hover:bg-[var(--border-default)]"
            )}
          >
            <Filter size={16} />
            Filtros
            {filtrosAtivos > 0 && (
              <span className="px-1.5 rounded-full bg-white/25 text-[10px] leading-4">{filtrosAtivos}</span>
            )}
          </button>
        </div>

        {/* Fila aberta + recorte vindo do card (2026-11-16): substitui a linha
            "Minhas filas / Todos / Atribuído a mim" e os atalhos. */}
        <div className="flex items-center gap-2 flex-wrap mb-1">
          <button
            type="button"
            onClick={() => openQueue(null)}
            className="px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide border border-[var(--border-default)] text-[var(--text-secondary)] hover:border-[var(--text-warning-strong)]/40 flex items-center gap-1.5"
          >
            <ArrowLeftIcon size={11} /> Trocar fila
          </button>
          <span className="px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-[var(--text-warning-strong)] text-white flex items-center gap-1.5">
            {internalQueueLabel(selectedQueue, allInternalQueues)}
            {!loading && <span className="px-1.5 rounded-full text-[9px] bg-white/20">{totalCount}</span>}
          </span>
          {quickFilter !== "all" && (
            <button
              type="button"
              onClick={() => setQuickFilter("all")}
              title="Tirar este recorte"
              className="px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide border border-[var(--text-warning-strong)] text-[var(--text-warning)] flex items-center gap-1.5"
            >
              {({ mine: "Meus", unassigned: "Sem responsável", overdue: "Atrasados", high: "Alta prioridade" } as Record<string, string>)[quickFilter]}
              <span className="px-1.5 rounded-full text-[9px] bg-[var(--surface-pill)]">{(quickFilterCounts as any)[quickFilter]}</span>
              <X size={11} />
            </button>
          )}
        </div>

        {/* Advanced Filters */}
        <AnimatePresence>
          {showFilters && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 pt-3 border-t border-[var(--border-default)]">
                <StyledSelect
                  value={filterAssignee}
                  onChange={(e) => setFilterAssignee(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium bg-[var(--surface-card)]"
                >
                  <option value="">Todos Responsáveis</option>
                  {analysts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </StyledSelect>

                {/* Criador (2026-11-30): mesma lista do Responsável — só papéis
                    de equipe, nunca cliente. */}
                <StyledSelect
                  value={filterCreator}
                  onChange={(e) => setFilterCreator(e.target.value)}
                  aria-label="Filtrar por criador"
                  className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium bg-[var(--surface-card)]"
                >
                  <option value="">Todos Criadores</option>
                  {analysts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </StyledSelect>

                {/* Sem GUT (2026-12-04): tickets que ainda usam a nota provisória. */}
                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium bg-[var(--surface-card)] text-[var(--text-secondary)]">
                  <input type="checkbox" checked={filterNoGut} onChange={(e) => setFilterNoGut(e.target.checked)} />
                  Só sem GUT
                </label>

<StyledSelect
                   value={filterPriority}
                   onChange={(e) => setFilterPriority(e.target.value)}
                   className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium bg-[var(--surface-card)]"
                 >
                   <option value="">Todas Prioridades</option>
                   <option value="3">Alta</option>
                   <option value="2">Média</option>
                   <option value="1">Baixa</option>
                 </StyledSelect>

                 <StyledSelect
                   value={filterStatus}
                   onChange={(e) => setFilterStatus(e.target.value)}
                   className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium bg-[var(--surface-card)]"
                 >
                   <option value="">Todos Status</option>
                   {statuses.map((s) => (
                     <option key={s.value} value={s.value}>{s.label}</option>
                   ))}
                 </StyledSelect>

                 <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium"
                  placeholder="Data início"
                />

                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-sm font-medium"
                  placeholder="Data fim"
                />

                {/* Encerrados ficam fora por padrão (o servidor já os exclui,
                    ver app/api/internal-tickets/route.ts). Este é o caminho
                    para trazê-los de volta quando alguém realmente procura
                    histórico. */}
                <label className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[var(--border-default)] cursor-pointer select-none hover:bg-[var(--surface-pill)] transition-colors">
                  <input
                    type="checkbox"
                    checked={effectiveShowClosed}
                    onChange={(e) => setEffectiveShowClosed(e.target.checked)}
                    className="w-4 h-4 rounded border-[var(--border-default)] accent-[var(--accent)] cursor-pointer"
                  />
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Mostrar encerrados
                  </span>
                </label>

                {/* Saída única para voltar ao estado limpo. Ganhou importância
                    agora que os filtros ficam salvos: sem isto, desfazer uma
                    combinação antiga vira campo a campo. */}
                {(filtrosAtivos > 0 || searchTerm) && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="px-3 py-2 rounded-lg border border-[var(--border-default)] text-xs font-semibold uppercase tracking-wide text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] transition-colors"
                  >
                    Limpar filtros
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Content — sem wrapper de scroll próprio, mesmo padrão de Chamados
          (o conteúdo é filho direto do space-y-8, <main> que rola). */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-8 h-8 text-[var(--text-warning-strong)] animate-spin" />
        </div>
      ) : displayTickets.length === 0 ? (
        <div className="text-center py-20 bg-[var(--surface-card)] rounded-2xl border border-[var(--border-default)]">
          <Inbox size={48} className="mx-auto text-slate-300 mb-4" />
          <h3 className="text-lg font-bold text-[var(--text-secondary)] mb-2">Nenhum ticket interno encontrado</h3>
          <p className="text-[var(--text-tertiary)] text-sm">{tickets.length > 0 ? "Ajuste os filtros pra ver mais resultados." : "Crie um novo ticket ou ajuste os filtros."}</p>
        </div>
      ) : viewMode === "cards" ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {displayTickets.map((it) => (
            <TicketCard
              key={it.id}
              ticket={it}
              onEdit={() => openEditModal(it)}
              teams={teams}
              statuses={statuses}
              assignableUsers={assignableUsers}
              getAssignableUsersForTeam={getAssignableUsersForTeam}
              onReassign={reassignInternalTicket}
              unreadCount={navBadges.internalTicketsUnreadByTicket[it.uuid || ''] || 0}
            />
          ))}
        </div>
      ) : viewMode === "table" ? (
        <>
          {/* Barra de ações em massa — só aparece com algo selecionado, mesmo
              padrão de "Todos os Chamados" (tickets-view.tsx). */}
          {selectedIds.length > 0 && (
            <div className="flex items-center gap-3 bg-[var(--surface-card)] border border-[var(--accent)]/30 rounded-2xl px-4 py-3 flex-wrap">
              <span className="text-xs font-bold text-[var(--text-primary)] uppercase tracking-widest">
                {selectedIds.length} selecionado{selectedIds.length !== 1 ? "s" : ""}
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                <button onClick={() => setIsBulkStatusOpen(true)} className="px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] transition-all">
                  Alterar Status
                </button>
                <button onClick={() => setIsBulkAssigneeOpen(true)} className="px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] transition-all">
                  Transferir
                </button>
                <button onClick={() => setIsBulkTeamOpen(true)} className="px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] transition-all">
                  Mudar Fila
                </button>
                <button onClick={() => setIsBulkPriorityOpen(true)} className="px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--surface-pill)] transition-all">
                  Alterar Prioridade
                </button>
              </div>
              <button onClick={() => setSelectedIds([])} className="ml-auto p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-danger)] hover:bg-[var(--surface-danger)] transition-all" title="Limpar seleção">
                <X size={14} />
              </button>
            </div>
          )}
          <TicketTable
            tickets={displayTickets}
            onEdit={openEditModal}
            teams={teams}
            statuses={statuses}
            assignableUsers={assignableUsers}
            getAssignableUsersForTeam={getAssignableUsersForTeam}
            onReassign={reassignInternalTicket}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelectTicket}
            onToggleSelectAll={toggleSelectAllTickets}
            unreadByTicket={navBadges.internalTicketsUnreadByTicket}
          />
        </>
      ) : (
        <KanbanBoard tickets={displayTickets} onEdit={openEditModal} onStatusChange={handleStatusChange} statuses={kanbanStatuses} assignableUsers={assignableUsers} getAssignableUsersForTeam={getAssignableUsersForTeam} onReassign={reassignInternalTicket} />
      )}

      {!loading && tickets.length < totalCount && (
        <p className="text-center text-xs text-[var(--text-tertiary)]">
          Mostrando os {tickets.length} mais recentes de {totalCount} — refine os filtros para ver o restante.
        </p>
      )}

      {/* Modal - Only for creating new tickets */}
      <NewInternalTicketModal
        isOpen={showNewModal}
        onClose={() => setShowNewModal(false)}
        onCreated={() => fetchTickets(1)}
      />

      {/* Modais de edição em massa — mesmo padrão visual do "Alterar Status"
          de tickets-view.tsx: grid de opções, fecha ao clicar fora. */}
      {isBulkStatusOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4" onClick={() => setIsBulkStatusOpen(false)}>
          <div className="bg-[var(--surface-card)] rounded-2xl p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-[var(--text-primary)] mb-1 uppercase">Alterar Status</h3>
            <p className="text-sm text-[var(--text-tertiary)] mb-4">{selectedIds.length} ticket(s) selecionado(s)</p>
            <div className="grid grid-cols-2 gap-3">
              {statuses.map(s => (
                <button
                  key={s.value}
                  disabled={isBulkSaving}
                  onClick={() => handleBulkFieldChange({ status: s.value }, `${selectedIds.length} ticket(s) atualizado(s) para "${s.label}"`)}
                  className={cn("py-3 rounded-xl text-[10px] font-semibold uppercase tracking-widest border transition-all disabled:opacity-50", s.color)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {isBulkAssigneeOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4" onClick={() => setIsBulkAssigneeOpen(false)}>
          <div className="bg-[var(--surface-card)] rounded-2xl p-6 max-w-md w-full max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-[var(--text-primary)] mb-1 uppercase">Transferir</h3>
            <p className="text-sm text-[var(--text-tertiary)] mb-4">{selectedIds.length} ticket(s) selecionado(s)</p>
            <div className="flex-1 overflow-y-auto space-y-2">
              <button
                disabled={isBulkSaving}
                onClick={() => handleBulkFieldChange({ assigneeId: "" }, `${selectedIds.length} ticket(s) sem responsável`)}
                className="w-full p-3 text-left border border-[var(--border-default)] rounded-lg hover:bg-[var(--surface-pill)] transition-all text-sm font-bold text-[var(--text-tertiary)] disabled:opacity-50"
              >
                Não atribuído
              </button>
              {assignableUsers.map(u => (
                <button
                  key={u.id}
                  disabled={isBulkSaving}
                  onClick={() => handleBulkFieldChange({ assigneeId: u.id }, `${selectedIds.length} ticket(s) transferido(s) para ${u.name}`)}
                  className="w-full p-3 text-left border border-[var(--border-default)] rounded-lg hover:bg-[var(--surface-pill)] transition-all text-sm font-bold text-[var(--text-primary)] disabled:opacity-50"
                >
                  {u.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {isBulkTeamOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4" onClick={() => setIsBulkTeamOpen(false)}>
          <div className="bg-[var(--surface-card)] rounded-2xl p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-[var(--text-primary)] mb-1 uppercase">Mudar Fila</h3>
            <p className="text-sm text-[var(--text-tertiary)] mb-4">{selectedIds.length} ticket(s) selecionado(s)</p>
            {bulkQueueTarget ? (
              <div className="space-y-3">
                <p className="text-sm text-[var(--text-secondary)]">
                  {bulkQueueConflicts.length} ticket(s) estão num status que a fila <strong>{bulkQueueTarget.label}</strong> não usa. Escolha o status deles na fila nova
                  {selectedIds.length > bulkQueueConflicts.length ? ' (os demais mantêm o status)' : ''}:
                </p>
                <div className="grid grid-cols-2 gap-3 max-h-[50vh] overflow-y-auto">
                  {bulkQueueTargetStatuses.map(s => {
                    const c = findStatusColor(s.color);
                    return (
                      <button
                        key={s.id}
                        disabled={isBulkSaving}
                        onClick={() => applyBulkQueueWithStatus(s.label)}
                        className={cn("py-3 rounded-xl text-[10px] font-semibold uppercase tracking-widest border transition-all disabled:opacity-50", c.bg, c.text)}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </div>
                <button type="button" onClick={() => setBulkQueueTarget(null)} className="text-xs font-bold text-[var(--text-tertiary)] hover:underline">← Escolher outra fila</button>
              </div>
            ) : (
            <div className="grid grid-cols-2 gap-3 max-h-[60vh] overflow-y-auto">
              {queueOptions.map(t => (
                <button
                  key={t.value}
                  disabled={isBulkSaving}
                  onClick={() => chooseBulkQueue(t.value, t.label)}
                  className={cn("py-3 rounded-xl text-[10px] font-semibold uppercase tracking-widest border transition-all disabled:opacity-50", t.color)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            )}
          </div>
        </div>
      )}
      {isBulkPriorityOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[200] p-4" onClick={() => setIsBulkPriorityOpen(false)}>
          <div className="bg-[var(--surface-card)] rounded-2xl p-6 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-[var(--text-primary)] mb-1 uppercase">Alterar Prioridade</h3>
            <p className="text-sm text-[var(--text-tertiary)] mb-4">{selectedIds.length} ticket(s) selecionado(s)</p>
            <div className="grid grid-cols-2 gap-3">
              {[1, 2, 3, 4].map(p => (
                <button
                  key={p}
                  disabled={isBulkSaving}
                  onClick={() => handleBulkFieldChange({ priority: p }, `${selectedIds.length} ticket(s) com prioridade atualizada`)}
                  className="py-3 rounded-xl text-xs font-bold border border-[var(--border-default)] hover:bg-[var(--surface-pill)] transition-all flex items-center justify-center gap-1 disabled:opacity-50"
                >
                  <PriorityBars priority={p} />
                  <span>{priorityConfig[p as keyof typeof priorityConfig].label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
        </div>
      );
    }

// Ticket Card Component
function TicketCard({
  ticket, onEdit, teams = DEFAULT_TEAM_OPTIONS, statuses = DEFAULT_KANBAN_STATUSES,
  assignableUsers = [], getAssignableUsersForTeam, onReassign, unreadCount = 0
}: {
  ticket: InternalTicketItem;
  onEdit: () => void;
  teams?: typeof DEFAULT_TEAM_OPTIONS;
  statuses?: KanbanStatusMeta[];
  assignableUsers?: { id: string; name: string; avatarThumbUrl?: string | null }[];
  // Pedido do usuário, 2026-11-08: escopa `assignableUsers` pela equipe DESTE
  // ticket — sem isso, o seletor sempre mostrava todo mundo, de qualquer
  // equipe. Opcional (cai pra `assignableUsers` cru) pra não quebrar quem
  // ainda não passa a função.
  getAssignableUsersForTeam?: (teamName?: string) => typeof assignableUsers;
  onReassign?: (ticketId: string, assigneeId: string | null) => Promise<void>;
  unreadCount?: number;
}) {
  const teamOption = teams.find((t) => t.value === (ticket.groupKey || '')) || teams[0];
  const scopedAssignableUsers = getAssignableUsersForTeam ? getAssignableUsersForTeam(ticket.groupKey) : assignableUsers;
  const statusMeta = statuses.find(s => s.value === (ticket.status || "Novo")) || statuses[0];

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      whileHover={{ y: -2 }}
      className={cn("relative bg-[var(--surface-card)] rounded-2xl border border-[var(--border-default)] pl-5 pr-5 py-5 hover:shadow-lg hover:border-[var(--text-warning-strong)]/40 transition-all group cursor-pointer overflow-hidden")}
      onClick={onEdit}
    >
      <NotificationCountBadge count={unreadCount} />
      <div className="absolute left-0 top-0 bottom-0 w-1" style={{ backgroundColor: statusMeta.accent }} />

      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-semibold text-[var(--text-warning)] uppercase">{ticket.id?.startsWith("int-") ? ticket.id : `#${ticket.internalTicketNumber?.toString().padStart(4, "0")}`}</span>
          <PriorityBars priority={ticket.priority || 1} />
          <GutRankBadge info={ticket.gutRanking} compact />
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg hover:bg-[var(--surface-pill)] transition-all"
        >
          <Edit3 size={14} className="text-[var(--text-tertiary)]" />
        </button>
      </div>

      <h3 className="text-sm font-black text-[var(--text-primary)] mb-2 line-clamp-2">{ticket.title}</h3>

      <p className="text-xs text-[var(--text-tertiary)] mb-3 line-clamp-2">
        {(() => {
          const html = ticket.description || '';
          return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
        })() || "Sem descrição"}
      </p>

      {(ticket.tags && ticket.tags.length > 0) && (
        <div className="flex flex-wrap gap-1.5 mb-3">
          {ticket.tags.slice(0, 4).map(tag => <TagChip key={tag} tag={tag} />)}
        </div>
      )}

      <div className="flex items-center justify-between pt-3 border-t border-[var(--border-default)]">
        <div className="flex items-center gap-2">
          <span className={cn("px-2 py-1 rounded-full text-[9px] font-semibold uppercase", teamOption.color)}>
            {teamOption.label}
          </span>
          <span className={cn("px-2 py-1 rounded-full text-[9px] font-semibold uppercase flex items-center gap-1", statusMeta.color)}>
            <span className={cn("w-1.5 h-1.5 rounded-full", statusMeta.dot)} />
            {statusMeta.label}
          </span>
        </div>
        {/* Clicável quando a tela passa onReassign: troca o responsável sem
            abrir o ticket. Sem o callback (kanban, telas somente leitura)
            volta a ser só o avatar. */}
        {onReassign ? (
          <InlineAssigneePicker
            currentAssigneeId={ticket.assigneeId}
            options={scopedAssignableUsers}
            emptyLabel="Sem responsável"
            size={24}
            onChange={(id) => onReassign(ticket.uuid!, id)}
          />
        ) : (
          <Avatar name={ticket.assigneeName} avatarThumbUrl={ticket.assigneeAvatarThumbUrl} size={24} />
        )}
      </div>

      <div className="flex items-center gap-3 mt-3 text-[var(--text-tertiary)]">
        {ticket.slaRemaining && (
          <span className={cn("flex items-center gap-1 text-[10px] font-bold", ticket.slaRemaining === "Expirado" ? "text-[var(--text-danger)]" : "text-[var(--text-tertiary)]")}>
            <Clock size={11} />
            {ticket.slaRemaining}
          </span>
        )}
        {!!ticket.commentCount && (
          <span className="flex items-center gap-1 text-[10px] font-bold">
            <MessageCircle size={11} />
            {ticket.commentCount}
          </span>
        )}
        {ticket.linkedTicketTitles && ticket.linkedTicketTitles.length > 0 && (
          <span className="flex items-center gap-1 text-[10px] font-bold" title={ticket.linkedTicketTitles.join(", ")}>
            <Link2 size={11} />
            {ticket.linkedTicketTitles.length}
          </span>
        )}
      </div>
    </motion.div>
  );
}

// Ticket Table Component
function TicketTable({
  tickets, onEdit, teams = DEFAULT_TEAM_OPTIONS, statuses = DEFAULT_KANBAN_STATUSES,
  assignableUsers = [], getAssignableUsersForTeam, onReassign, selectedIds, onToggleSelect, onToggleSelectAll, unreadByTicket = {}
}: {
  tickets: InternalTicketItem[];
  onEdit: (t: InternalTicketItem) => void;
  teams?: typeof DEFAULT_TEAM_OPTIONS;
  statuses?: KanbanStatusMeta[];
  assignableUsers?: { id: string; name: string; avatarThumbUrl?: string | null }[];
  getAssignableUsersForTeam?: (teamName?: string) => typeof assignableUsers;
  onReassign?: (ticketUuid: string, assigneeId: string | null) => Promise<void>;
  unreadByTicket?: Record<string, number>;
  // Edição em massa (2026-09-30) — seleção fica só na visão Tabela, mesma
  // decisão de escopo do padrão já usado em "Todos os Chamados"
  // (tickets-view.tsx): é a visão de gestão em lista, onde selecionar linha a
  // linha faz sentido; Cards/Kanban continuam sem checkbox.
  selectedIds?: string[];
  onToggleSelect?: (uuid: string) => void;
  onToggleSelectAll?: () => void;
}) {
  return (
    <div className="bg-[var(--surface-card)] rounded-2xl border border-[var(--border-default)] overflow-hidden">
      {/* Responsiva (2026-12-08): com 14 colunas a tabela espremia e quebrava as
          colunas em telas menores. Agora tem largura mínima e rola na
          horizontal; título e fila cortam com reticências (texto completo no
          title). */}
      <div className="overflow-x-auto">
      <table className="w-full min-w-[1180px]">
        <thead className="bg-[var(--surface-card)]/50 border-b border-[var(--border-default)]">
          <tr>
            {onToggleSelect && (
              <th className="px-3 xl:px-4 py-3 w-10">
                <button onClick={(e) => { e.stopPropagation(); onToggleSelectAll?.(); }} className="flex items-center justify-center">
                  {selectedIds && selectedIds.length === tickets.length && tickets.length > 0 ? (
                    <CheckSquare size={16} className="text-[var(--accent-text)]" />
                  ) : (
                    <Square size={16} className="text-[var(--text-tertiary)]" />
                  )}
                </button>
              </th>
            )}
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Número</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Título</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Status</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Fila</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Prioridade</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap" title="Posição na fila do desenvolvimento (dentro da mesma estrela) e nota GUT">GUT / Posição</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Responsável</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Criador</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">SLA</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap" title="Entrega real do desenvolvimento">Entrega real</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">QA</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap">Atraso</th>
            <th className="px-3 xl:px-4 py-3 text-left text-[10px] font-semibold uppercase text-[var(--text-tertiary)] whitespace-nowrap"><MessageCircle size={12} /></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-default)]">
          {tickets.map((it) => {
            const teamOpt = teams.find((t) => t.value === (it.groupKey || '')) || teams[0];
            const statusMeta = statuses.find(s => s.value === (it.status || "Novo")) || statuses[0];
            const isSelected = !!selectedIds?.includes(it.uuid!);
            const scopedAssignableUsers = getAssignableUsersForTeam ? getAssignableUsersForTeam(it.groupKey) : assignableUsers;
            return (
              <tr key={it.id} className={cn("hover:bg-[var(--surface-card)]/50 transition-colors cursor-pointer group", isSelected && "bg-[var(--accent)]/5")} onClick={() => onEdit(it)}>
                {onToggleSelect && (
                  <td className="px-3 xl:px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => onToggleSelect(it.uuid!)} className="flex items-center justify-center">
                      {isSelected ? <CheckSquare size={16} className="text-[var(--accent-text)]" /> : <Square size={16} className="text-[var(--text-tertiary)]" />}
                    </button>
                  </td>
                )}
                <td className="px-3 xl:px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="w-1 h-4 rounded-full shrink-0" style={{ backgroundColor: statusMeta.accent }} />
                    <span className="text-[10px] font-semibold text-[var(--text-warning)] whitespace-nowrap">{it.id?.startsWith("int-") ? it.id : `#${it.internalTicketNumber?.toString().padStart(4, "0")}`}</span>
                  </div>
                </td>
                <td className="px-3 xl:px-4 py-3 text-sm font-bold text-[var(--text-primary)] group-hover:text-[var(--text-warning)] transition-colors min-w-[200px] max-w-[220px] xl:max-w-xs truncate" title={it.title}>
                  <div className="flex items-center gap-1.5">
                    <UnreadDot show={!!unreadByTicket[it.uuid || '']} />
                    <span className="truncate">{it.title}</span>
                  </div>
                </td>
                <td className="px-3 xl:px-4 py-3">
                  <span className={cn("text-[10px] font-semibold px-2 py-1 rounded-full uppercase flex items-center gap-1 w-fit whitespace-nowrap", statusMeta.color)}>
                    <span className={cn("w-1.5 h-1.5 rounded-full", statusMeta.dot)} />
                    {statusMeta.label}
                  </span>
                  {it.subStatus && (
                    <span className="block mt-1 text-[10px] text-[var(--text-tertiary)]">{it.subStatus}</span>
                  )}
                </td>
                <td className="px-3 xl:px-4 py-3">
                  <span title={teamOpt.label} className={cn("inline-block max-w-[160px] xl:max-w-[220px] truncate align-middle text-[10px] font-semibold px-2 py-1 rounded-full uppercase whitespace-nowrap", teamOpt.color)}>
                    {teamOpt.label}
                  </span>
                </td>
                <td className="px-3 xl:px-4 py-3"><PriorityBars priority={it.priority || 1} /></td>
                <td className="px-3 xl:px-4 py-3">{it.gutRanking && (it.gutRanking.inRanking || it.gutRanking.gutScore !== null) ? <GutRankBadge info={it.gutRanking} /> :<span className="text-[10px] text-[var(--text-tertiary)]">-</span>}</td>
                <td className="px-3 xl:px-4 py-3">
                  {/* Mesma troca inline da visão em cards — a tabela é a visão
                      padrão da tela, então era justamente onde mais faltava. */}
                  {onReassign ? (
                    <InlineAssigneePicker
                      currentAssigneeId={it.assigneeId}
                      options={scopedAssignableUsers}
                      emptyLabel="Não atribuído"
                      size={20}
                      className="max-w-[160px]"
                      onChange={(id) => onReassign(it.uuid!, id)}
                    />
                  ) : (
                    <div className="flex items-center gap-2">
                      <Avatar name={it.assigneeName} avatarThumbUrl={it.assigneeAvatarThumbUrl} size={20} />
                      <span className="text-sm text-[var(--text-secondary)] truncate max-w-[120px]">{it.assigneeName || "Não atribuído"}</span>
                    </div>
                  )}
                </td>
                <td className="px-3 xl:px-4 py-3">
                  {it.creatorName ? (
                    <div className="flex items-center gap-2" title={`Aberto por ${it.creatorName}`}>
                      <Avatar name={it.creatorName} avatarThumbUrl={it.creatorAvatarThumbUrl} size={20} />
                      <span className="text-sm text-[var(--text-secondary)] truncate max-w-[120px]">{it.creatorName}</span>
                    </div>
                  ) : (
                    <span className="text-[10px] text-[var(--text-tertiary)]">-</span>
                  )}
                </td>
                <td className={cn("px-3 xl:px-4 py-3 text-[10px] font-bold whitespace-nowrap",
                  it.slaRemaining === "Expirado" ? "text-[var(--text-danger)]" : "text-[var(--text-secondary)]")}>
                  {it.slaRemaining || "-"}
                </td>
                <td className="px-3 xl:px-4 py-3 text-[10px] font-bold whitespace-nowrap text-[var(--text-secondary)]">
                  {it.resolvedAt ? new Date(it.resolvedAt).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "-"}
                </td>
                <td className="px-3 xl:px-4 py-3">
                  {it.qaRejected ? (
                    <span className="text-[10px] font-semibold px-2 py-1 rounded-full uppercase bg-[var(--surface-danger)] text-[var(--text-danger)] whitespace-nowrap">Reprovado</span>
                  ) : "-"}
                </td>
                <td className="px-3 xl:px-4 py-3">
                  {!it.resolvedAt ? "-" : it.lateDelivery ? (
                    <span className="text-[10px] font-semibold px-2 py-1 rounded-full uppercase bg-[var(--surface-danger)] text-[var(--text-danger)] whitespace-nowrap">Com atraso</span>
                  ) : (
                    <span className="text-[10px] font-semibold px-2 py-1 rounded-full uppercase bg-[var(--surface-success)] text-[var(--text-success)] whitespace-nowrap">No prazo</span>
                  )}
                </td>
                <td className="px-3 xl:px-4 py-3 text-sm text-[var(--text-tertiary)]">
                  {it.commentCount ? (
                    <span className="flex items-center gap-1 text-[10px] font-bold"><MessageCircle size={11} />{it.commentCount}</span>
                  ) : "-"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
    </div>
  );
}

// Kanban Board Component
function KanbanBoard({
  tickets,
  onEdit,
  onStatusChange,
  statuses = DEFAULT_KANBAN_STATUSES,
  assignableUsers = [],
  getAssignableUsersForTeam,
  onReassign
}: {
  tickets: InternalTicketItem[];
  onEdit: (t: InternalTicketItem) => void;
  onStatusChange?: (ticketId: string, newStatus: string) => void;
  statuses?: KanbanStatusMeta[];
  assignableUsers?: { id: string; name: string; avatarThumbUrl?: string | null }[];
  getAssignableUsersForTeam?: (teamName?: string) => typeof assignableUsers;
  onReassign?: (ticketUuid: string, assigneeId: string | null) => Promise<void>;
}) {
  const { isCollapsed, toggleCollapsed } = useCollapsedKanbanColumns('internal-tickets');
  const [activeTicket, setActiveTicket] = useState<InternalTicketItem | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );

  const columns = statuses.map(status => ({
    ...status,
    tickets: tickets.filter(t => (t.status || "Novo") === status.value)
  }));

  const handleDragStart = (event: DragStartEvent) => {
    const ticket = tickets.find(t => t.uuid === event.active.id);
    setActiveTicket(ticket || null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveTicket(null);
    const { active, over } = event;
    if (!over || !onStatusChange) return;
    const ticket = tickets.find(t => t.uuid === active.id);
    const targetStatus = String(over.id);
    if (ticket && ticket.status !== targetStatus) {
      onStatusChange(String(active.id), targetStatus);
    }
  };

  return (
    <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className={KANBAN_BOARD_CLASS}>
        {columns.map((col) => (
          <KanbanColumn key={col.value} col={col} collapsed={isCollapsed(col.value)} onToggleCollapse={() => toggleCollapsed(col.value)} onEdit={onEdit} assignableUsers={assignableUsers} getAssignableUsersForTeam={getAssignableUsersForTeam} onReassign={onReassign} />
        ))}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.18, 0.67, 0.6, 1.22)' }}>
        {activeTicket && <KanbanCard ticket={activeTicket} onEdit={() => {}} dragging />}
      </DragOverlay>
    </DndContext>
  );
}

// Coluna do Kanban — área de soltar (droppable), com destaque visual
// enquanto um card é arrastado sobre ela.
function KanbanColumn({ col, onEdit, assignableUsers = [], getAssignableUsersForTeam, onReassign, collapsed = false, onToggleCollapse = () => {} }: { col: KanbanStatusMeta & { tickets: InternalTicketItem[] }; collapsed?: boolean; onToggleCollapse?: () => void; onEdit: (t: InternalTicketItem) => void; assignableUsers?: { id: string; name: string; avatarThumbUrl?: string | null }[]; getAssignableUsersForTeam?: (teamName?: string) => typeof assignableUsers; onReassign?: (ticketUuid: string, assigneeId: string | null) => Promise<void> }) {
  const { setNodeRef, isOver } = useDroppable({ id: col.value });
  if (collapsed) {
    return <KanbanCollapsedColumn ref={setNodeRef} label={col.label} count={col.tickets.length} accent={col.accent} dotClass={col.dot} isOver={isOver} onExpand={onToggleCollapse} />;
  }

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-2xl border-t-4 transition-all overflow-hidden", KANBAN_COLUMN_CLASS,
        isOver ? "bg-[var(--surface-pill)] ring-2 ring-[var(--text-warning-strong)]/30" : "bg-[var(--surface-card)]"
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

      {/* Scroll por coluna (2026-11-11, pedido do usuário) — mesmo padrão do
          Kanban do Dashboard: rolar uma coluna longa não arrasta a tela toda.
          Altura pela janela (não fixa) pra aproveitar telas maiores. */}
      <div className={cn("p-3 space-y-2.5 min-h-[120px]", KANBAN_COLUMN_BODY_CLASS)}>
        {col.tickets.length === 0 ? (
          <div className={cn("text-center py-8 rounded-xl border-2 border-dashed transition-colors", isOver ? "border-[var(--text-warning-strong)]/40" : "border-[var(--border-default)]")}>
            <p className="text-[10px] text-[var(--text-tertiary)] font-medium uppercase tracking-wide">Arraste um card aqui</p>
          </div>
        ) : (
          col.tickets.map((ticket) => (
            <DraggableKanbanCard key={ticket.uuid} ticket={ticket} onEdit={onEdit} assignableUsers={assignableUsers} getAssignableUsersForTeam={getAssignableUsersForTeam} onReassign={onReassign} />
          ))
        )}
      </div>
    </div>
  );
}

function DraggableKanbanCard({ ticket, onEdit, assignableUsers = [], getAssignableUsersForTeam, onReassign }: { ticket: InternalTicketItem; onEdit: (t: InternalTicketItem) => void; assignableUsers?: { id: string; name: string; avatarThumbUrl?: string | null }[]; getAssignableUsersForTeam?: (teamName?: string) => typeof assignableUsers; onReassign?: (ticketUuid: string, assigneeId: string | null) => Promise<void> }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: ticket.uuid || ticket.id || "" });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, opacity: isDragging ? 0.4 : 1 }}
      className="touch-none"
    >
      <KanbanCard ticket={ticket} onEdit={onEdit} assignableUsers={assignableUsers} getAssignableUsersForTeam={getAssignableUsersForTeam} onReassign={onReassign} />
    </div>
  );
}

// KanbanCard Component
function KanbanCard({ ticket, onEdit, dragging = false, assignableUsers = [], getAssignableUsersForTeam, onReassign }: { ticket: InternalTicketItem; onEdit: (t: InternalTicketItem) => void; dragging?: boolean; assignableUsers?: { id: string; name: string; avatarThumbUrl?: string | null }[]; getAssignableUsersForTeam?: (teamName?: string) => typeof assignableUsers; onReassign?: (ticketUuid: string, assigneeId: string | null) => Promise<void> }) {
  // useApp() direto aqui (em vez de perfurar DndContext → KanbanColumn →
  // DraggableKanbanCard) — menos props pra manter em sincronia, mesmo
  // indicativo de "notas novas" de TicketCard/TicketTable (2026-10-21).
  const { navBadges } = useApp();
  const unreadCount = navBadges.internalTicketsUnreadByTicket[ticket.uuid || ''] || 0;
  const scopedAssignableUsers = getAssignableUsersForTeam ? getAssignableUsersForTeam(ticket.groupKey) : assignableUsers;
  return (
    <div
      onClick={() => !dragging && onEdit(ticket)}
      className={cn(
        "relative bg-[var(--surface-card)] rounded-xl p-3.5 border border-[var(--border-default)] transition-all group",
        dragging ? "shadow-2xl rotate-2 cursor-grabbing" : "hover:shadow-md hover:border-[var(--text-warning-strong)]/40 cursor-grab active:cursor-grabbing"
      )}
    >
      <NotificationCountBadge count={unreadCount} />
      <div className="flex items-start justify-between mb-2">
        <span className="text-[10px] font-semibold text-[var(--text-warning)]">
          {ticket.id?.startsWith("int-") ? ticket.id : `#${ticket.internalTicketNumber?.toString().padStart(4, "0")}`}
        </span>
        <div className="flex items-center gap-1.5">
          <GutRankBadge info={ticket.gutRanking} compact />
          <PriorityBars priority={ticket.priority || 1} />
        </div>
      </div>

      <h4 className="font-bold text-[var(--text-primary)] text-sm mb-2 line-clamp-2 leading-snug" title={ticket.title}>
        {ticket.title}
      </h4>

      {ticket.tags && ticket.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-2.5">
          {ticket.tags.slice(0, 3).map(tag => <TagChip key={tag} tag={tag} />)}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5 text-[var(--text-tertiary)]">
          {!!ticket.commentCount && (
            <span className="flex items-center gap-1 text-[10px] font-bold">
              <MessageCircle size={11} />
              {ticket.commentCount}
            </span>
          )}
          {ticket.linkedTicketTitles && ticket.linkedTicketTitles.length > 0 && (
            <span className="flex items-center gap-1 text-[10px] font-bold" title={ticket.linkedTicketTitles.join(", ")}>
              <Link2 size={11} />
              {ticket.linkedTicketTitles.length}
            </span>
          )}
          {ticket.slaRemaining && (
            <span className={cn("flex items-center gap-1 text-[10px] font-bold", ticket.slaRemaining === "Expirado" ? "text-[var(--text-danger)]" : "")}>
              <Clock size={11} />
              {ticket.slaRemaining}
            </span>
          )}
        </div>
        {/* Trocar responsável sem sair do board. `dragging` é o card fantasma
            do DragOverlay: ali o seletor não pode ser interativo, senão o
            clique cairia num elemento que está sendo arrastado.
            O seletor barra o pointerdown (ver inline-assignee-picker.tsx), o
            que impede o dnd-kit de iniciar arraste ao pressioná-lo. */}
        {onReassign && !dragging ? (
          <InlineAssigneePicker
            currentAssigneeId={ticket.assigneeId}
            options={scopedAssignableUsers}
            emptyLabel=""
            size={22}
            onChange={(id) => onReassign(ticket.uuid!, id)}
          />
        ) : (
          <Avatar name={ticket.assigneeName} avatarThumbUrl={ticket.assigneeAvatarThumbUrl} size={22} />
        )}
      </div>
    </div>
  );
}
