// Exportação da aba Triagem de Sugestões (2026-12-11, pedido do usuário:
// "botão para exportar XLS ou PDF, design elegante, organizado, completo").
//
// - XLSX montado à mão (JSZip, já dependência do projeto) em vez do `xlsx`
//   community usado em lib/export/table-export.ts: aquele não grava estilo,
//   e aqui o pedido é planilha com cabeçalho na cor da marca, painel
//   congelado, filtro automático, datas de verdade (DD/MM/AAAA HH:mm, no
//   horário de Brasília) e uma aba de resumo.
// - PDF no mesmo desenho do relatório de Sugestões (lib/export/suggestions-pdf.js,
//   função `triagem`): capa, indicadores, distribuições e uma ficha por item.
//
// Exporta exatamente a lista que a triagem mostra (mesmos filtros e ordem):
// quem tem suggestions:manage já vê tudo isso na tela, então não há
// permissão própria (mesma regra do botão Exportar das listas de chamados).
// Client-safe: roda só no navegador.

import {
  SUGGESTION_IMPACTS,
  SUGGESTION_PRIORITIES,
  SUGGESTION_STATUSES,
  suggestionStatusLabel,
} from '@/lib/suggestions';
import type { SuggestionItem } from '@/components/suggestions/suggestions-client';

const TZ = 'America/Sao_Paulo';

export interface TriageExportRow {
  number: number;
  type: 'ideia' | 'erro';
  typeLabel: string;
  title: string;
  status: string;
  statusLabel: string;
  statusGroup: 'aberta' | 'andamento' | 'incluida' | 'encerrada';
  priorityLabel: string;
  module: string;
  impactLabel: string;
  votes: number;
  authorName: string;
  authorEmail: string;
  anonymous: boolean;
  favorite: boolean;
  hidden: boolean;
  duplicateOfNumber: number | null;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
  repliedAt: string | null;
  description: string;
  publicReply: string;
  internalNote: string;
  links: string[];
  attachments: string[];
}

export function toTriageExportRows(items: SuggestionItem[]): TriageExportRow[] {
  return items.map(i => ({
    number: i.number,
    type: i.type,
    typeLabel: i.type === 'erro' ? 'Erro' : 'Ideia',
    title: i.title,
    status: i.status,
    statusLabel: suggestionStatusLabel(i.status, i.type),
    statusGroup: SUGGESTION_STATUSES.find(s => s.id === i.status)?.group || 'aberta',
    priorityLabel: SUGGESTION_PRIORITIES.find(p => p.id === i.priority)?.label || '',
    module: i.module || '',
    impactLabel: SUGGESTION_IMPACTS.find(x => x.id === i.impact)?.label || '',
    votes: i.votes || 0,
    authorName: i.authorName || '',
    authorEmail: i.authorEmail || '',
    anonymous: !!i.anonymous,
    favorite: !!i.favorite,
    hidden: !!i.hidden,
    duplicateOfNumber: i.duplicateOfNumber ?? null,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
    doneAt: i.doneAt,
    repliedAt: i.repliedAt,
    description: i.description || '',
    publicReply: i.publicReply || '',
    internalNote: i.internalNote || '',
    links: i.links || [],
    attachments: (i.attachments || []).map(a => a.name || 'arquivo'),
  }));
}

/** Data para nome de arquivo: DD-MM-AAAA (padrão brasileiro, sem barra). */
export function exportDateSlug(d = new Date()): string {
  const p = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  return p.replace(/\//g, '-');
}

function brDateTime(iso: string): string {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `${date} às ${time}`;
}

// ---------------------------------------------------------------- contagens
export interface TriageCount { label: string; count: number }

function countBy<T>(rows: T[], key: (r: T) => string, order?: string[]): TriageCount[] {
  const m = new Map<string, number>();
  rows.forEach(r => { const k = key(r); m.set(k, (m.get(k) || 0) + 1); });
  const list = [...m.entries()].map(([label, count]) => ({ label, count }));
  if (order) return list.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
  return list.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'pt-BR'));
}

export function triageSummary(rows: TriageExportRow[]) {
  const statusOrder = SUGGESTION_STATUSES.flatMap(s => s.labelErro ? [s.label, s.labelErro] : [s.label]);
  return {
    total: rows.length,
    ideias: rows.filter(r => r.type === 'ideia').length,
    erros: rows.filter(r => r.type === 'erro').length,
    emAberto: rows.filter(r => r.statusGroup === 'aberta' || r.statusGroup === 'andamento').length,
    semPrioridade: rows.filter(r => !r.priorityLabel).length,
    votos: rows.reduce((a, r) => a + (r.type === 'ideia' ? r.votes : 0), 0),
    favoritas: rows.filter(r => r.favorite).length,
    ocultas: rows.filter(r => r.hidden).length,
    porTipo: countBy(rows, r => r.typeLabel, ['Ideia', 'Erro']),
    porStatus: countBy(rows, r => r.statusLabel, statusOrder),
    porPrioridade: countBy(rows, r => r.priorityLabel || 'Sem prioridade', [...SUGGESTION_PRIORITIES.map(p => p.label).reverse(), 'Sem prioridade']),
    porModulo: countBy(rows, r => r.module || 'Sem módulo'),
    porImpacto: countBy(rows.filter(r => r.type === 'erro'), r => r.impactLabel || 'Não informado', [...SUGGESTION_IMPACTS.map(i => i.label).reverse(), 'Não informado']),
  };
}

// ---------------------------------------------------------------- XLSX
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
function xmlText(s: string): string {
  return s.replace(XML_INVALID, '')
    .slice(0, 32000) // limite de 32.767 caracteres por célula do Excel
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function colName(i: number): string {
  let n = i + 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// Número de série do Excel no horário de Brasília (o Excel não tem fuso:
// grava-se a hora "de parede" que a pessoa deve ver).
function excelSerial(iso: string): number | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(p => [p.type, p.value]));
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return wall / 86400000 + 25569;
}

// Índices de estilo (cellXfs de STYLES_XML, na mesma ordem).
const S = {
  header: 1, text: 2, datetime: 3, int: 4, title: 5, muted: 6, bold: 7,
  label: 8, number: 9, percent: 10, center: 11, sectionHead: 12,
} as const;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy hh:mm"/></numFmts>
<fonts count="7">
<font><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="18"/><color rgb="FF081F3B"/><name val="Calibri"/><family val="2"/></font>
<font><sz val="10"/><color rgb="FF5B6B80"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF026357"/><name val="Calibri"/><family val="2"/></font>
<font><sz val="10"/><color rgb="FF026357"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="4">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF0FA694"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF2FBF9"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFE2E7EE"/></left><right style="thin"><color rgb="FFE2E7EE"/></right><top style="thin"><color rgb="FFE2E7EE"/></top><bottom style="thin"><color rgb="FFE2E7EE"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="13">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>
<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
<xf numFmtId="3" fontId="4" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
<xf numFmtId="9" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>
<xf numFmtId="0" fontId="5" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

type Cell = { v: string | number | null; s: number; date?: boolean } | null;

function rowXml(r: number, cells: Cell[], height?: number): string {
  const body = cells.map((c, i) => {
    if (!c) return '';
    const ref = `${colName(i)}${r}`;
    if (c.v === null || c.v === '') return `<c r="${ref}" s="${c.s}"/>`;
    if (typeof c.v === 'number') return `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>`;
    return `<c r="${ref}" s="${c.s}" t="inlineStr"><is><t xml:space="preserve">${xmlText(c.v)}</t></is></c>`;
  }).join('');
  return `<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ''}>${body}</row>`;
}

function sheetXml(opts: {
  rows: string[]; widths: number[]; lastRef: string;
  freeze?: { col: number; row: number }; autoFilter?: string; landscape?: boolean;
}): string {
  const { rows, widths, lastRef, freeze, autoFilter, landscape } = opts;
  const pane = freeze
    ? `<pane${freeze.col ? ` xSplit="${freeze.col}"` : ''} ySplit="${freeze.row}" topLeftCell="${colName(freeze.col)}${freeze.row + 1}" activePane="${freeze.col ? 'bottomRight' : 'bottomLeft'}" state="frozen"/><selection pane="${freeze.col ? 'bottomRight' : 'bottomLeft'}" activeCell="${colName(freeze.col)}${freeze.row + 1}" sqref="${colName(freeze.col)}${freeze.row + 1}"/>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${lastRef}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0">${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
${autoFilter ? `<autoFilter ref="${autoFilter}"/>` : ''}
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="${landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

const yesNo = (b: boolean) => (b ? 'Sim' : 'Não');

export async function buildTriageXlsx(rows: TriageExportRow[], filterSummary: string, generatedAt = new Date()): Promise<Blob> {
  const sum = triageSummary(rows);

  // ---- Aba 1: Resumo
  const r1: string[] = [];
  let n = 1;
  r1.push(rowXml(n++, [{ v: 'Triagem de sugestões e erros', s: S.title }], 30));
  r1.push(rowXml(n++, [{ v: `SSX Desk · exportado em ${brDateTime(generatedAt.toISOString())}`, s: S.muted }]));
  r1.push(rowXml(n++, [{ v: `Filtros: ${filterSummary || 'nenhum (toda a triagem)'}`, s: S.muted }]));
  n++;
  const kpis: [string, number][] = [
    ['Itens exportados', sum.total], ['Ideias', sum.ideias], ['Erros', sum.erros],
    ['Em aberto (novas e em andamento)', sum.emAberto], ['Sem prioridade definida', sum.semPrioridade],
    ['Votos nas ideias', sum.votos], ['Favoritas', sum.favoritas], ['Ocultas', sum.ocultas],
  ];
  r1.push(rowXml(n++, [{ v: 'Indicadores', s: S.sectionHead }, { v: '', s: S.sectionHead }, { v: '', s: S.sectionHead }]));
  kpis.forEach(([label, v]) => r1.push(rowXml(n++, [{ v: label, s: S.label }, { v, s: S.number }, { v: null, s: S.label }])));
  const blocks: [string, TriageCount[]][] = [
    ['Por situação', sum.porStatus], ['Por tipo', sum.porTipo], ['Por prioridade', sum.porPrioridade],
    ['Por módulo', sum.porModulo], ['Erros por impacto', sum.porImpacto],
  ];
  for (const [title, list] of blocks) {
    if (!list.length) continue;
    n++;
    const base = list.reduce((a, x) => a + x.count, 0) || 1;
    r1.push(rowXml(n++, [{ v: title, s: S.header }, { v: 'Itens', s: S.header }, { v: '% do total', s: S.header }], 20));
    list.forEach(x => r1.push(rowXml(n++, [{ v: x.label, s: S.label }, { v: x.count, s: S.number }, { v: x.count / base, s: S.percent }])));
  }
  const sheet1 = sheetXml({ rows: r1, widths: [42, 12, 12], lastRef: `C${n}` });

  // ---- Aba 2: Itens (uma linha por sugestão, todas as colunas)
  const cols: { label: string; width: number; cell: (r: TriageExportRow) => Cell }[] = [
    { label: 'Nº', width: 8, cell: r => ({ v: r.number, s: S.int }) },
    { label: 'Tipo', width: 9, cell: r => ({ v: r.typeLabel, s: S.center }) },
    { label: 'Título', width: 44, cell: r => ({ v: r.title, s: S.bold }) },
    { label: 'Situação', width: 20, cell: r => ({ v: r.statusLabel, s: S.text }) },
    { label: 'Prioridade', width: 12, cell: r => ({ v: r.priorityLabel || 'Sem prioridade', s: S.text }) },
    { label: 'Módulo', width: 20, cell: r => ({ v: r.module, s: S.text }) },
    { label: 'Impacto', width: 10, cell: r => ({ v: r.type === 'erro' ? (r.impactLabel || 'Não informado') : '', s: S.text }) },
    { label: 'Votos', width: 8, cell: r => ({ v: r.type === 'ideia' ? r.votes : null, s: S.int }) },
    { label: 'Autor', width: 22, cell: r => ({ v: r.authorName, s: S.text }) },
    { label: 'E-mail do autor', width: 28, cell: r => ({ v: r.authorEmail, s: S.text }) },
    { label: 'Anônima', width: 10, cell: r => ({ v: r.type === 'ideia' ? yesNo(r.anonymous) : '', s: S.center }) },
    { label: 'Favorita', width: 10, cell: r => ({ v: yesNo(r.favorite), s: S.center }) },
    { label: 'Oculta', width: 9, cell: r => ({ v: yesNo(r.hidden), s: S.center }) },
    { label: 'Duplicada de', width: 12, cell: r => ({ v: r.duplicateOfNumber ? `#${r.duplicateOfNumber}` : '', s: S.center }) },
    { label: 'Enviada em', width: 17, cell: r => ({ v: excelSerial(r.createdAt), s: S.datetime }) },
    { label: 'Atualizada em', width: 17, cell: r => ({ v: excelSerial(r.updatedAt), s: S.datetime }) },
    { label: 'Concluída em', width: 17, cell: r => ({ v: r.doneAt ? excelSerial(r.doneAt) : null, s: S.datetime }) },
    { label: 'Respondida em', width: 17, cell: r => ({ v: r.repliedAt ? excelSerial(r.repliedAt) : null, s: S.datetime }) },
    { label: 'Descrição', width: 60, cell: r => ({ v: r.description, s: S.text }) },
    { label: 'Resposta pública', width: 45, cell: r => ({ v: r.publicReply, s: S.text }) },
    { label: 'Nota interna', width: 45, cell: r => ({ v: r.internalNote, s: S.text }) },
    { label: 'Links', width: 40, cell: r => ({ v: r.links.join('\n'), s: S.text }) },
    { label: 'Anexos', width: 30, cell: r => ({ v: r.attachments.join('\n'), s: S.text }) },
  ];
  const r2: string[] = [rowXml(1, cols.map(c => ({ v: c.label, s: S.header })), 30)];
  rows.forEach((row, i) => r2.push(rowXml(i + 2, cols.map(c => c.cell(row)))));
  const lastCol = colName(cols.length - 1);
  const lastRow = rows.length + 1;
  const sheet2 = sheetXml({
    rows: r2, widths: cols.map(c => c.width), lastRef: `${lastCol}${lastRow}`,
    freeze: { col: 3, row: 1 }, autoFilter: `A1:${lastCol}${lastRow}`, landscape: true,
  });

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView activeTab="1"/></bookViews>
<sheets><sheet name="Resumo" sheetId="1" r:id="rId1"/><sheet name="Itens" sheetId="2" r:id="rId2"/></sheets>
<definedNames>
<definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">Itens!$A$1:$${lastCol}$${lastRow}</definedName>
<definedName name="_xlnm.Print_Titles" localSheetId="1">Itens!$1:$1</definedName>
</definedNames>
</workbook>`;

  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`);
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>Triagem de sugestões e erros</dc:title><dc:creator>SSX Desk</dc:creator><dc:language>pt-BR</dc:language>
<dcterms:created xsi:type="dcterms:W3CDTF">${generatedAt.toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>
</cp:coreProperties>`);
  zip.file('xl/workbook.xml', workbook);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
  zip.file('xl/styles.xml', STYLES_XML);
  zip.file('xl/worksheets/sheet1.xml', sheet1);
  zip.file('xl/worksheets/sheet2.xml', sheet2);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE' });
}
