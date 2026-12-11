'use client';

import React from 'react';
import Link from 'next/link';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { TrendingUp, Clock, Calendar, Users, ThumbsUp, ThumbsDown, MessageSquareText, Lock, Star, History, Search, ChevronLeft, ChevronRight, PlusCircle, Pencil, Trash2, Rocket, Download, Gauge, Building2, Ticket, Lightbulb } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTheme } from '@/app/theme-provider';
import { useApp } from '@/app/app-context';
import { Permission } from '@/lib/types';

interface SurveyResponse {
  id: string;
  customerName: string;
  ticketNumber: number | null;
  rating: number;
  finishedAt: string;
}

interface SurveyReport {
  total: number;
  satisfied: number;
  toImprove: number;
  satisfactionRate: number;
  responses: SurveyResponse[];
}

interface AuditLogEntry {
  id: string;
  actorId: string | null;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  changes: Record<string, unknown> | null;
  createdAt: string;
}

const ENTITY_TYPE_LABELS: Record<string, string> = {
  company: 'Empresa',
  user: 'Usuário',
  queue: 'Fila',
  hotfix: 'Hotfix',
  access_profile: 'Perfil de Acesso',
  employee: 'Funcionário',
  report: 'Relatório',
  ticket: 'Chamado'
};

const ACTION_ICON: Record<string, React.ReactNode> = {
  create: <PlusCircle size={14} className="text-[var(--text-success)]" />,
  update: <Pencil size={14} className="text-[var(--accent-text)]" />,
  delete: <Trash2 size={14} className="text-[var(--text-danger)]" />,
  publish: <Rocket size={14} className="text-[var(--text-warning)]" />,
  export: <Download size={14} className="text-[var(--accent-text)]" />
};

const ACTION_LABELS: Record<string, string> = {
  create: 'Criou',
  update: 'Editou',
  delete: 'Excluiu',
  publish: 'Publicou',
  export: 'Exportou'
};

const REPORT_LINKS: { href: string; title: string; description: string; icon: React.ReactNode; permission?: Permission }[] = [
  { href: '/reports/overview', title: 'Atendimento — Visão Geral', description: 'Volume, 1ª resposta, duração, abandono e quebra por fila/instância/canal/empresa.', icon: <TrendingUp size={18} /> },
  { href: '/reports/analysts', title: 'Desempenho por Analista', description: 'Chats por hora online, tempo de resposta, satisfação — sempre contra a mediana do time.', icon: <Users size={18} /> },
  { href: '/reports/capacity', title: 'Carga e Capacidade', description: 'A escala cobre a demanda? Carga simultânea x analistas online, por faixa horária.', icon: <Gauge size={18} /> },
  { href: '/reports/satisfaction', title: 'Satisfação e Qualidade', description: 'Avaliações negativas com link pra conversa, tendência e cruzamento com tempo de resposta.', icon: <Star size={18} /> },
  { href: '/reports/accounts', title: 'Conta/Cliente', description: 'Visão comercial da carteira — recorrência, minutos consumidos e sinal de risco por empresa.', icon: <Building2 size={18} /> },
  { href: '/reports/hotfixes', title: 'Hotfixes', description: 'Janela de release: publicado no prazo ou com atraso, responsável, anotações e chamados que cada hotfix carregava.', icon: <Rocket size={18} /> },
  { href: '/reports/workload', title: 'Carga e Complexidade', description: 'Tickets internos: carga ponderada por esforço, índice objetivo de complexidade e taxa de defeito de produto.', icon: <Gauge size={18} /> },
  { href: '/reports/internal-tickets', title: 'Tickets Internos', description: 'Entrega no prazo, atrasos, reprovações de QA e a regra de 2 dias do time de desenvolvimento.', icon: <Ticket size={18} />, permission: Permission.REPORTS_INTERNAL },
  { href: '/reports/ticket-evaluations', title: 'Avaliação do Chamado', description: 'Bom ou Ruim + comentário enviado pelo cliente depois do chamado Concluído — uma avaliação por chamado.', icon: <ThumbsUp size={18} /> },
  { href: '/reports/suggestions', title: 'Sugestões e Melhorias', description: 'Ideias e erros enviados pela equipe: o que chegou, o que foi decidido e entregue, erros em aberto e PDF de novidades para divulgar.', icon: <Lightbulb size={18} />, permission: Permission.REPORTS_SUGGESTIONS }
];

const dataByDay = [
  { name: 'Seg', total: 40 },
  { name: 'Ter', total: 30 },
  { name: 'Qua', total: 60 },
  { name: 'Qui', total: 45 },
  { name: 'Sex', total: 70 },
  { name: 'Sab', total: 20 },
  { name: 'Dom', total: 15 },
];

const dataByCategory = [
  { name: 'Mobile', value: 400, color: '#4f46e5' },
  { name: 'Desktop', value: 300, color: '#6366f1' },
  { name: 'Hardware', value: 300, color: '#818cf8' },
  { name: 'Server', value: 200, color: '#a5b4fc' },
];

export default function ReportsPage() {
  const { hasPermission } = useApp();
  const { theme } = useTheme();
  const axisColor = theme === 'dark' ? '#94a3b8' : '#64748b';
  const tooltipStyle = theme === 'dark'
    ? { borderRadius: '12px', border: '1px solid #334155', background: '#1e293b', color: '#e2e8f0', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.3)' }
    : { borderRadius: '12px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)' };

  const [surveyReport, setSurveyReport] = React.useState<SurveyReport | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    fetch('/api/reports/survey', { signal: controller.signal })
      .then(res => res.json())
      .then(data => setSurveyReport(data))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // Log de Alterações — só quem administra o sistema vê (checagem própria,
  // mais restrita que o REPORTS_READ que libera o resto desta página; a API
  // reforça o mesmo limite do lado do servidor).
  const canReadAuditLog = hasPermission(Permission.REPORTS_AUDIT_LOG) || hasPermission(Permission.SETTINGS_SYSTEM);
  const AUDIT_PAGE_SIZE = 15;
  const [auditEntries, setAuditEntries] = React.useState<AuditLogEntry[]>([]);
  const [auditTotal, setAuditTotal] = React.useState(0);
  const [auditLoading, setAuditLoading] = React.useState(false);
  const [auditSearch, setAuditSearch] = React.useState('');
  const [auditEntityType, setAuditEntityType] = React.useState('');
  const [auditOffset, setAuditOffset] = React.useState(0);

  React.useEffect(() => {
    if (!canReadAuditLog) return;
    const controller = new AbortController();
    setAuditLoading(true);
    const params = new URLSearchParams({ limit: String(AUDIT_PAGE_SIZE), offset: String(auditOffset) });
    if (auditSearch.trim()) params.set('search', auditSearch.trim());
    if (auditEntityType) params.set('entityType', auditEntityType);
    fetch(`/api/reports/audit-log?${params}`, { signal: controller.signal })
      .then(res => res.json())
      .then(data => {
        setAuditEntries(data.data || []);
        setAuditTotal(data.meta?.total ?? 0);
      })
      .catch(() => {})
      .finally(() => setAuditLoading(false));
    return () => controller.abort();
  }, [canReadAuditLog, auditSearch, auditEntityType, auditOffset]);

  const surveyPieData = surveyReport ? [
    { name: 'Satisfeitos', value: surveyReport.satisfied, color: '#22c55e' },
    { name: 'A Melhorar', value: surveyReport.toImprove, color: '#ef4444' },
  ] : [];

  if (!hasPermission(Permission.REPORTS_READ)) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center p-8 bg-[var(--surface-card)] rounded-2xl shadow-lg border border-[var(--border-default)]">
          <Lock size={48} className="mx-auto text-slate-300 mb-4" />
          <h2 className="text-xl font-bold text-[var(--text-secondary)] mb-2">Acesso Negado</h2>
          <p className="text-[var(--text-tertiary)]">Você não tem permissão para visualizar relatórios.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex justify-between items-center">
        <h1 className="text-3xl font-black text-[var(--text-primary)] tracking-tight">Performance Analítica</h1>
        <button className="bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white px-6 py-2 rounded-lg font-bold shadow-md transition-colors">Exportar PDF</button>
      </div>

      {/* Roadmap "Time x Gerencial" — os 5 relatórios (R1-R5), até aqui só
          alcançáveis por URL direta. Cada card leva pra sua própria página,
          com filtro, exportação e drill-down próprios. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {REPORT_LINKS.filter((r) => !r.permission || hasPermission(r.permission)).map((r) => (
          <Link
            key={r.href}
            href={r.href}
            className="flex items-start gap-3 p-5 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] shadow-sm hover:border-[var(--accent)]/40 hover:shadow-md transition-all"
          >
            <div className="p-2.5 rounded-xl bg-[var(--accent)]/10 text-[var(--accent-text)] shrink-0">{r.icon}</div>
            <div className="min-w-0">
              <p className="text-sm font-black text-[var(--text-primary)]">{r.title}</p>
              <p className="text-xs text-[var(--text-tertiary)] mt-0.5">{r.description}</p>
            </div>
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <MetricCard label="Satisfação" value="4.7" icon={<TrendingUp size={24} className="text-white" />} accent />
        <MetricCard label="Tempo Médio" value="2.4h" icon={<Clock className="text-[var(--accent-text)]" />} />
        <MetricCard label="SLA" value="98.2%" icon={<Calendar className="text-[var(--accent-text)]" />} />
        <MetricCard label="Analistas" value="12" icon={<Users className="text-[var(--accent-text)]" />} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="bg-[var(--surface-card)] p-8 rounded-2xl border border-[var(--border-default)] shadow-sm">
          <h3 className="font-bold mb-8 uppercase text-[10px] tracking-[0.2em] text-[var(--text-tertiary)]">Volume de Atendimentos</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dataByDay}>
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 10, fill: axisColor}} />
                <YAxis axisLine={false} tickLine={false} tick={{fontSize: 10, fill: axisColor}} />
                <Tooltip contentStyle={tooltipStyle} />
                <Area type="monotone" dataKey="total" stroke="#4f46e5" fill="#4f46e5" fillOpacity={0.1} strokeWidth={3} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="bg-[var(--surface-card)] p-8 rounded-2xl border border-[var(--border-default)] shadow-sm">
          <h3 className="font-bold mb-8 uppercase text-[10px] tracking-[0.2em] text-[var(--text-tertiary)]">Distribuição</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={dataByCategory} innerRadius={60} outerRadius={80} paddingAngle={8} dataKey="value" stroke="none">
                  {dataByCategory.map((e: any, i: number) => <Cell key={i} fill={e.color} />)}
                </Pie>
                <Tooltip contentStyle={tooltipStyle} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="space-y-6">
        <h2 className="text-xl font-black text-[var(--text-primary)] tracking-tight">Pesquisa de Satisfação</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <MetricCard label="Respostas" value={String(surveyReport?.total ?? 0)} icon={<MessageSquareText className="text-[var(--accent-text)]" />} />
          <MetricCard label="% Satisfação" value={surveyReport ? `${Math.round(surveyReport.satisfactionRate * 100)}%` : '0%'} icon={<ThumbsUp size={24} className="text-white" />} accent />
          <MetricCard label="A Melhorar" value={String(surveyReport?.toImprove ?? 0)} icon={<ThumbsDown className="text-[var(--accent-text)]" />} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-[var(--surface-card)] p-8 rounded-2xl border border-[var(--border-default)] shadow-sm">
            <h3 className="font-bold mb-8 uppercase text-[10px] tracking-[0.2em] text-[var(--text-tertiary)]">Satisfeitos x A Melhorar</h3>
            <div className="h-64">
              {surveyReport && surveyReport.total > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={surveyPieData} innerRadius={60} outerRadius={80} paddingAngle={8} dataKey="value" stroke="none">
                      {surveyPieData.map((e, i) => <Cell key={i} fill={e.color} />)}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} />
                  </PieChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-sm text-[var(--text-tertiary)]">Nenhuma resposta ainda</div>
              )}
            </div>
          </div>

          <div className="bg-[var(--surface-card)] p-8 rounded-2xl border border-[var(--border-default)] shadow-sm">
            <h3 className="font-bold mb-4 uppercase text-[10px] tracking-[0.2em] text-[var(--text-tertiary)]">Respostas Recentes</h3>
            <div className="h-64 overflow-y-auto space-y-2">
              {surveyReport?.responses.length ? surveyReport.responses.map(r => (
                <div key={r.id} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[var(--border-default)] text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-[var(--text-primary)] truncate">{r.customerName || 'Cliente'}</p>
                    <p className="text-[10px] text-[var(--text-tertiary)] uppercase tracking-widest">
                      {r.ticketNumber ? `Conversa #${String(r.ticketNumber).padStart(4, '0')}` : ''} · {new Date(r.finishedAt).toLocaleDateString('pt-BR')}
                    </p>
                  </div>
                  {r.rating === 1 ? (
                    <ThumbsUp size={16} className="text-[var(--text-success)] shrink-0" />
                  ) : (
                    <ThumbsDown size={16} className="text-[var(--text-danger)] shrink-0" />
                  )}
                </div>
              )) : (
                <div className="h-full flex items-center justify-center text-sm text-[var(--text-tertiary)]">Nenhuma resposta ainda</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Seção "Avaliação de Clientes" removida em 2026-11-24 junto com a tela
          de avaliações (pedido do usuário). */}

      {/* Log de Alterações — quem mudou o quê no sistema (empresas, usuários,
          filas, hotfixes, perfis de acesso). Ver lib/audit-log.ts. */}
      {canReadAuditLog && (
        <div className="space-y-6">
          <div>
            <h2 className="text-xl font-black text-[var(--text-primary)] tracking-tight flex items-center gap-2">
              <History size={20} className="text-[var(--accent-text)]" /> Log de Alterações
            </h2>
            <p className="text-xs text-[var(--text-tertiary)] font-medium mt-1">Quem criou, editou ou excluiu o quê — visível só pra quem administra o sistema.</p>
          </div>

          <div className="bg-[var(--surface-card)] border border-[var(--border-default)] rounded-2xl shadow-sm overflow-hidden">
            <div className="p-5 border-b border-[var(--border-default)] flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
                <input
                  value={auditSearch}
                  onChange={(e) => { setAuditOffset(0); setAuditSearch(e.target.value); }}
                  placeholder="Buscar por quem fez ou nome do item..."
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[var(--border-default)] text-sm bg-[var(--surface-card)] focus:ring-2 focus:ring-[var(--accent)]/20 outline-none"
                />
              </div>
              <select
                value={auditEntityType}
                onChange={(e) => { setAuditOffset(0); setAuditEntityType(e.target.value); }}
                className="px-3 py-2.5 rounded-xl border border-[var(--border-default)] text-sm bg-[var(--surface-card)] focus:ring-2 focus:ring-[var(--accent)]/20 outline-none"
              >
                <option value="">Todos os tipos</option>
                {Object.entries(ENTITY_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>

            {auditLoading ? (
              <div className="p-10 text-center text-sm text-[var(--text-tertiary)]">Carregando...</div>
            ) : auditEntries.length === 0 ? (
              <div className="p-10 text-center text-sm text-[var(--text-tertiary)]">Nenhum registro encontrado.</div>
            ) : (
              <div className="divide-y divide-[var(--border-default)]">
                {auditEntries.map(entry => (
                  <div key={entry.id} className="flex items-start gap-3 p-4">
                    <div className="w-8 h-8 rounded-lg bg-[var(--surface-pill)] flex items-center justify-center shrink-0 mt-0.5">
                      {ACTION_ICON[entry.action] || <History size={14} className="text-[var(--text-tertiary)]" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-[var(--text-primary)]">
                        <span className="font-bold">{entry.actorName}</span>{' '}
                        <span className="text-[var(--text-tertiary)]">{(ACTION_LABELS[entry.action] || entry.action).toLowerCase()}</span>{' '}
                        <span className="font-semibold">{ENTITY_TYPE_LABELS[entry.entityType] || entry.entityType}</span>
                        {entry.entityLabel && <> — <span className="italic">{entry.entityLabel}</span></>}
                      </p>
                      <p className="text-[10px] text-[var(--text-tertiary)] font-medium uppercase tracking-widest mt-1">
                        {new Date(entry.createdAt).toLocaleString('pt-BR')}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {auditTotal > AUDIT_PAGE_SIZE && (
              <div className="p-4 border-t border-[var(--border-default)] flex items-center justify-between text-xs font-bold text-[var(--text-tertiary)]">
                <span>{auditOffset + 1}–{Math.min(auditOffset + AUDIT_PAGE_SIZE, auditTotal)} de {auditTotal}</span>
                <div className="flex gap-2">
                  <button
                    onClick={() => setAuditOffset(Math.max(0, auditOffset - AUDIT_PAGE_SIZE))}
                    disabled={auditOffset === 0}
                    className="p-2 rounded-lg border border-[var(--border-default)] disabled:opacity-40 hover:bg-[var(--surface-pill)] transition-all"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    onClick={() => setAuditOffset(auditOffset + AUDIT_PAGE_SIZE)}
                    disabled={auditOffset + AUDIT_PAGE_SIZE >= auditTotal}
                    className="p-2 rounded-lg border border-[var(--border-default)] disabled:opacity-40 hover:bg-[var(--surface-pill)] transition-all"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

    </div>
  );
}

function MetricCard({ label, value, icon, accent }: { label: string, value: string, icon: React.ReactNode, accent?: boolean }) {
  return (
    <div className={cn(
      "p-6 rounded-2xl flex flex-col items-center shadow-sm transition-all",
      accent ? "bg-[var(--accent)] text-white shadow-indigo-200" : "bg-[var(--surface-card)] border border-[var(--border-default)]"
    )}>
      <div className={cn("p-3 rounded-xl mb-4", accent ? "bg-white/20" : "bg-[var(--surface-card)]")}>{icon}</div>
      <p className={cn("text-[10px] font-semibold uppercase tracking-widest mb-1", accent ? "opacity-70" : "text-[var(--text-tertiary)]")}>{label}</p>
      <p className="text-2xl font-black">{value}</p>
    </div>
  );
}
