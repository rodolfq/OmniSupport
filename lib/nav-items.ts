import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard,
  Ticket,
  Users,
  PieChart,
  Settings,
  MessageSquare,
  UserCircle,
  MessageCircle,
  History,
  BarChart3,
  Sparkles
} from 'lucide-react';
import { Permission, UserRole, User } from './types';

export interface NavItem {
  name: string;
  icon: LucideIcon;
  href?: string;
  // Array = "qualquer uma delas" — usado por Chamados, que agora reúne
  // Chamados e Tickets Internos numa única tela (ver /tickets): quem tem só
  // uma das duas permissões ainda precisa enxergar o item no menu.
  permission?: Permission | Permission[];
  action?: () => void;
  subItems?: NavItem[];
  // Chave do contador "stackado" (ver NavBadges em app/app-context.tsx) que
  // este item deve exibir, se houver — Chat Interno (mensagens não lidas) e
  // Meus Chamados (modificações/notas pendentes nos chamados atribuídos ao
  // usuário) são os dois casos hoje.
  badgeKey?: 'chatInternalUnread' | 'myTicketsUnread';
}

// Mesma árvore de navegação usada pela sidebar desktop e pelo menu "Mais" do
// shell mobile — uma única fonte de verdade para as regras de role/permissão.
// "Alterar Senha" não é mais item de menu à parte: fica dentro de
// Configurações > Segurança (ver app/(portal)/settings/page.tsx).
export function getNavItems(currentUser: User | null): NavItem[] {
  const isCustomer = [UserRole.CUSTOMER, UserRole.EMPLOYEE].includes(currentUser?.role as UserRole);

  if (isCustomer) {
    return [
      {
        name: 'Chamados',
        icon: Ticket,
        subItems: [
          { name: 'Meus Chamados', icon: UserCircle, href: '/my-tickets' },
        ]
      },
      // Cliente e Funcionário — os dois precisam chegar na ficha da própria
      // empresa (é onde a logo é trocada); dentro da tela, quem pode criar/
      // editar FUNCIONÁRIO continua só o Cliente (ver isCustomerAdmin em
      // app/(portal)/customers/page.tsx).
      { name: 'Empresa', icon: Users, href: '/customers' },
      // Configurações virou uma tela única com menus internos (Perfil,
      // Segurança/Alterar Senha etc. já estão lá dentro) — o item do menu é
      // um link direto, sem submenu duplicando o que já está em /settings.
      { name: 'Configurações', icon: Settings, href: '/settings' },
    ];
  }

  return [
    {
      name: 'Dashboard',
      icon: LayoutDashboard,
      permission: Permission.DASHBOARD_VIEW,
      subItems: [
        { name: 'Geral', icon: LayoutDashboard, href: '/dashboard', permission: Permission.DASHBOARD_VIEW },
        // Etapa 3 do roadmap "Time x Gerencial" ainda não existe — rota fica
        // reservada aqui, mas só fica visível pra quem tiver
        // DASHBOARD_MANAGEMENT (ninguém, fora de concessão manual, até essa
        // etapa entregar a tela).
        { name: 'Gerencial', icon: BarChart3, href: '/dashboard/management', permission: Permission.DASHBOARD_MANAGEMENT },
        { name: 'Relatórios', icon: PieChart, href: '/reports', permission: Permission.REPORTS_READ },
      ]
    },
    {
      name: 'Chamados',
      icon: Ticket,
      // Chamados e Tickets Internos foram unificados em /tickets (chave de
      // troca no topo da tela) — o grupo do menu precisa aparecer pra quem
      // tem qualquer uma das duas, não só tickets:read.
      permission: [Permission.TICKETS_READ, Permission.INTERNAL_TICKETS_VIEW],
      subItems: [
        { name: 'Todos os Chamados', icon: Ticket, href: '/tickets', permission: [Permission.TICKETS_READ, Permission.INTERNAL_TICKETS_VIEW] },
        { name: 'Meus Chamados', icon: UserCircle, href: '/my-tickets', badgeKey: 'myTicketsUnread' },
        { name: 'Painel Chat', icon: MessageSquare, href: '/chat-management', permission: Permission.OUTSIDE_QUEUE_VIEW },
        { name: 'Histórico de Conversas', icon: History, href: '/chat-history', permission: Permission.CHAT_HISTORY_VIEW },
      ]
    },
    { name: 'Chat Interno', icon: MessageCircle, href: '/chat-internal', permission: Permission.CHAT_INTERNAL_VIEW, badgeKey: 'chatInternalUnread' },
    { name: 'Clientes', icon: Users, href: '/customers', permission: Permission.CUSTOMERS_READ },
    // Configurações virou uma tela única com menus internos (Equipe, Filas,
    // Giro, Hotfixes, WhatsApp, Alterar Senha etc. já estão lá dentro, ver
    // app/(portal)/settings/page.tsx) — o item do menu é um link direto, sem
    // submenu duplicando o que já está em /settings.
    { name: 'Configurações', icon: Settings, href: '/settings' },
    // Novidades (2026-12-03): só a equipe — este ramo do menu já é só dela
    // (Cliente/Funcionário caem no return de cima). Sem Permission própria
    // de propósito: o público é estrutural, ver app/api/release-notes/route.ts.
    { name: 'Novidades', icon: Sparkles, href: '/novidades' },
  ];
}

export function getUserPermissions(currentUser: User | null): Permission[] {
  if (!currentUser) return [];
  if (currentUser.role === UserRole.ADMIN) {
    return Object.values(Permission);
  }
  return currentUser.permissions || [];
}

// item.permission em array = "qualquer uma delas" já basta pra mostrar o
// item; um único Permission continua exigindo exatamente aquela. Exportada
// porque a sidebar (components/sidebar.tsx) faz sua própria checagem
// inline em vez de usar filterVisibleNavItems — mesma regra, uma fonte só.
export function matchesPermission(required: Permission | Permission[] | undefined, userPermissions: Permission[]): boolean {
  if (!required) return true;
  if (Array.isArray(required)) return required.some(p => userPermissions.includes(p));
  return userPermissions.includes(required);
}

// Filtra a árvore de navegação pelas permissões do usuário, preservando um
// item pai se ao menos um sub-item continuar visível (mesma regra usada hoje
// só dentro da sidebar).
export function filterVisibleNavItems(items: NavItem[], userPermissions: Permission[]): NavItem[] {
  return items.reduce<NavItem[]>((acc, item) => {
    const hasPermission = matchesPermission(item.permission, userPermissions);
    const visibleSubItems = item.subItems
      ? item.subItems.filter(sub => matchesPermission(sub.permission, userPermissions))
      : undefined;

    if (!hasPermission) {
      if (visibleSubItems && visibleSubItems.length > 0) {
        acc.push({ ...item, subItems: visibleSubItems });
      }
      return acc;
    }

    acc.push(visibleSubItems ? { ...item, subItems: visibleSubItems } : item);
    return acc;
  }, []);
}
