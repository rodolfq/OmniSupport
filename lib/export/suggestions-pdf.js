// Gerador dos PDFs do relatório de Sugestões (2026-12-11): "Relatório em PDF"
// (gerencial) e "Novidades para divulgar". Porte fiel de public/pdf.js do site
// externo de Sugestões (implementação de referência), mantido em JavaScript
// de propósito para não reescrever o desenho já validado: só mudaram a origem
// do jsPDF (pacote do próprio Desk, carregado sob demanda) e do ícone
// (/branding/icon.png). Fontes Inter (OFL) em public/fonts/, baixadas só ao
// gerar o PDF. Entrada: o modelo de lib/suggestions-report-model.ts.
// Nunca recebe descrição de erro (a rota de relatório não a devolve).
/* Origem: SSX desk — Sugestões. Geração de PDF no navegador (relatório gerencial e
 * novidades para divulgação). Carregado só quando o admin exporta.
 * Tudo vetorial: texto selecionável, gráficos nítidos em qualquer zoom.
 * Dependências locais: /vendor/jspdf.umd.min.js (MIT) e fonte Inter (OFL). */


  const TZ = 'America/Sao_Paulo';
  const FONTS = [['Inter-400Regular.ttf', 'normal'], ['Inter-600SemiBold.ttf', 'semibold'], ['Inter-700Bold.ttf', 'bold'], ['Inter-800ExtraBold.ttf', 'extrabold']];

  // Paleta (o PDF é sempre claro). Grupos: mesmas cores validadas da tela.
  const C = {
    navy: '#081F3B', navy2: '#0B3A5E', teal: '#0FA694', tealLight: '#5FE3CC', tealDark: '#026357',
    ink: '#0B1220', ink2: '#33475B', muted: '#5B6B80', line: '#E2E7EE', soft: '#F3F6F9', white: '#FFFFFF',
    warn: '#B45309', warnBg: '#FFF6E0', grid: '#E7EBF0', axis: '#C2CAD4',
  };
  const G = {
    novas: '#f2a600', analise: '#ee7fac', aprovadas: '#6a4ce2', entregues: '#00b894',
    recusadas: '#ec4647', sem_acao: '#257de0', recebidas: '#f47230',
  };
  const DARK_LABEL = new Set(['novas']); // rótulo escuro sobre o amarelo

  const PAGE_W = 210, PAGE_H = 297, M = 16, CW = PAGE_W - 2 * M, BOTTOM = PAGE_H - 18;
  const PT = 0.3528; // 1 pt em mm

  // ---------------------------------------------------------------- recursos
  let assets = null;
  let jspdfModule = null;
  function toBase64(buf) {
    const u8 = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function fetchBuf(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Não foi possível carregar os arquivos do PDF. Verifique a conexão.');
    return r.arrayBuffer();
  }
  async function ensureAssets() {
    if (assets) return assets;
    if (!jspdfModule) jspdfModule = await import('jspdf');
    const [fonts, icon] = await Promise.all([
      Promise.all(FONTS.map(async ([file]) => toBase64(await fetchBuf(`/fonts/${file}`)))),
      fetchBuf('/branding/icon.png').then((b) => `data:image/png;base64,${toBase64(b)}`).catch(() => null),
    ]);
    assets = { fonts, icon };
    return assets;
  }

  // ---------------------------------------------------------------- utilidades
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return x.map((v, i) => Math.round(v + (y[i] - v) * t)); };
  const nf = (n) => Number(n || 0).toLocaleString('pt-BR');
  const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;
  const pct = (v) => (v == null ? '—' : new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 }).format(v));
  const days = (d) => (d == null ? '—' : `${Number(d).toLocaleString('pt-BR', { maximumFractionDigits: d < 10 ? 1 : 0 })} ${Number(d) === 1 ? 'dia' : 'dias'}`);
  const dateBr = (iso) => (iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso)) : '');
  const timeBr = (iso) => new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // Só caracteres que a Inter desenha (emoji e símbolos raros sairiam em branco).
  const clean = (s) => String(s || '').normalize('NFC').replace(/\r/g, '')
    .replace(/[^\n\t -ɏͰ-ϿЀ-ӿ‐-‧‰-⁞₠-⃀℀-⅏←-⇿−]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : s);
  const initials = (name) => clean(name).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';

  function newDoc(title, subject) {
    const { jsPDF } = jspdfModule;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    FONTS.forEach(([file, style], i) => {
      doc.addFileToVFS(file, assets.fonts[i]);
      doc.addFont(file, 'Inter', style);
    });
    doc.setFont('Inter', 'normal');
    doc.setProperties({ title, subject, author: 'SSX desk', creator: 'SSX desk · Sugestões', keywords: 'SSX desk, sugestões, relatório' });
    if (doc.setLanguage) doc.setLanguage('pt-BR');
    return doc;
  }

  // ---------------------------------------------------------------- desenho
  function fill(doc, color) { doc.setFillColor(...(Array.isArray(color) ? color : rgb(color))); }
  function stroke(doc, color, w = 0.2) { doc.setDrawColor(...(Array.isArray(color) ? color : rgb(color))); doc.setLineWidth(w); }
  function alpha(doc, a) { doc.setGState(new doc.GState({ opacity: a, 'stroke-opacity': a })); }
  // Recorta o desenho a uma área (decoração não vaza da faixa).
  function clipped(doc, x, y, w, h, draw) {
    doc.saveGraphicsState();
    doc.rect(x, y, w, h, null);
    doc.clip();
    doc.discardPath();
    draw();
    doc.restoreGraphicsState();
  }

  // Texto com quebra: y é o topo do bloco. Devolve a altura usada.
  function text(doc, str, x, y, o = {}) {
    const size = o.size || 10;
    doc.setFont('Inter', o.weight || 'normal');
    doc.setFontSize(size);
    doc.setTextColor(...rgb(o.color || C.ink));
    const lh = size * PT * (o.lh || 1.4);
    let lines = o.maxW ? doc.splitTextToSize(clean(str), o.maxW) : [clean(str)];
    if (o.maxLines && lines.length > o.maxLines) {
      lines = lines.slice(0, o.maxLines);
      lines[lines.length - 1] = `${lines[lines.length - 1].replace(/\s+\S*$/, '')}…`;
    }
    if (o.opacity != null) alpha(doc, o.opacity);
    lines.forEach((ln, i) => doc.text(ln, x, y + size * PT * 0.8 + i * lh, { align: o.align || 'left', charSpace: o.charSpace || 0 }));
    if (o.opacity != null) alpha(doc, 1);
    return lines.length * lh;
  }
  function textW(doc, str, size, weight = 'normal') {
    doc.setFont('Inter', weight);
    doc.setFontSize(size);
    return doc.getTextWidth(clean(str));
  }
  function measure(doc, str, size, weight, maxW, lh = 1.4) {
    doc.setFont('Inter', weight || 'normal');
    doc.setFontSize(size);
    return doc.splitTextToSize(clean(str), maxW).length * size * PT * lh;
  }

  function gradient(doc, x, y, w, h, from, to, steps = 90) {
    for (let i = 0; i < steps; i++) {
      fill(doc, mix(from, to, i / (steps - 1)));
      const top = y + (h * i) / steps;
      doc.rect(x, top, w, Math.min(h / steps + 0.8, y + h - top), 'F');
    }
  }
  function orbs(doc, list) {
    for (const [cx, cy, r, color, a] of list) { alpha(doc, a); fill(doc, color); doc.circle(cx, cy, r, 'F'); }
    alpha(doc, 1);
  }
  function card(doc, x, y, w, h, o = {}) {
    if (o.shadow !== false) {
      fill(doc, C.navy);
      alpha(doc, 0.035); doc.roundedRect(x - 0.4, y + 0.2, w + 0.8, h + 1.1, 3.4, 3.4, 'F');
      alpha(doc, 0.045); doc.roundedRect(x - 0.1, y + 0.5, w + 0.2, h + 0.5, 3.1, 3.1, 'F');
      alpha(doc, 1);
    }
    fill(doc, o.fill || C.white);
    if (o.border) { stroke(doc, o.border, 0.25); doc.roundedRect(x, y, w, h, 3, 3, 'FD'); } else doc.roundedRect(x, y, w, h, 3, 3, 'F');
  }
  function pill(doc, str, x, y, o = {}) {
    const size = o.size || 7.5;
    const w = textW(doc, str, size, o.weight || 'semibold') + 5;
    const h = size * PT + 3;
    fill(doc, o.bg || C.soft);
    doc.roundedRect(o.alignRight ? x - w : x, y, w, h, h / 2, h / 2, 'F');
    text(doc, str, (o.alignRight ? x - w : x) + 2.5, y + 1.45, { size, weight: o.weight || 'semibold', color: o.color || C.tealDark });
    return w;
  }
  function brand(doc, x, y, light = true) {
    if (assets.icon) doc.addImage(assets.icon, 'PNG', x, y - 0.5, 8, 8);
    text(doc, 'SSX desk', x + 10, y - 0.2, { size: 11, weight: 'extrabold', color: light ? C.white : C.navy });
    text(doc, 'Sugestões', x + 10, y + 4.4, { size: 7.5, color: light ? '#A9B8CC' : C.muted });
  }
  // Barra com ponta arredondada e base reta.
  function colBar(doc, x, yBase, w, h, color) {
    if (h <= 0.05) return;
    fill(doc, color);
    const r = Math.min(1.1, w / 2, h);
    doc.roundedRect(x, yBase - h, w, h, r, r, 'F');
    doc.rect(x, yBase - Math.min(h, r), w, Math.min(h, r), 'F');
  }
  function rowBar(doc, x, y, w, h, color) {
    if (w <= 0.05) return;
    fill(doc, color);
    const r = Math.min(1.1, h / 2, w);
    doc.roundedRect(x, y, w, h, r, r, 'F');
    doc.rect(x, y, Math.min(w, r), h, 'F');
  }

  // ---------------------------------------------------------------- páginas
  // Fluxo com quebra automática, cabeçalho nas páginas seguintes e rodapé no fim.
  function flow(doc, docTitle) {
    const f = {
      doc, y: M,
      newPage() {
        doc.addPage();
        brand(doc, M, 11, false);
        text(doc, docTitle, PAGE_W - M, 12.2, { size: 8, color: C.muted, align: 'right' });
        stroke(doc, C.line, 0.25); doc.line(M, 21, PAGE_W - M, 21);
        f.y = 28;
      },
      need(h) { if (f.y + h > BOTTOM) f.newPage(); },
    };
    return f;
  }
  function footers(doc, generatedAt, { skipFirst = false } = {}) {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      if (skipFirst && i === 1) continue;
      doc.setPage(i);
      stroke(doc, C.line, 0.25); doc.line(M, PAGE_H - 12, PAGE_W - M, PAGE_H - 12);
      text(doc, `Gerado em ${dateBr(generatedAt)} às ${timeBr(generatedAt)}`, M, PAGE_H - 10, { size: 7.5, color: C.muted });
      text(doc, `Página ${i} de ${n}`, PAGE_W - M, PAGE_H - 10, { size: 7.5, color: C.muted, align: 'right' });
    }
  }
  function sectionTitle(f, title, sub, follow = 12) {
    const { doc } = f;
    f.need((sub ? 18 : 12) + follow);
    fill(doc, C.teal); doc.roundedRect(M, f.y + 1, 1.6, 5, 0.8, 0.8, 'F');
    text(doc, title, M + 4.5, f.y, { size: 12.5, weight: 'bold', color: C.ink });
    f.y += 7;
    if (sub) { f.y += text(doc, sub, M + 4.5, f.y, { size: 8.5, color: C.muted }) + 1; }
    f.y += 3;
  }
  function legend(doc, items, x, y, maxW = CW) {
    let cx = x, cy = y;
    for (const [color, label] of items) {
      const w = textW(doc, label, 7.5) + 7;
      if (cx + w > x + maxW) { cx = x; cy += 5; }
      fill(doc, color); doc.roundedRect(cx, cy + 0.6, 2.6, 2.6, 0.6, 0.6, 'F');
      text(doc, label, cx + 4, cy, { size: 7.5, color: C.ink2 });
      cx += w + 3;
    }
    return cy + 5 - y;
  }

  // ================================================================= RELATÓRIO
  export async function relatorio(model) {
    await ensureAssets();
    const title = `Relatório de sugestões e erros · ${model.periodLabel}`;
    const doc = newDoc(title, 'Relatório gerencial do espaço de sugestões do SSX desk');
    const f = flow(doc, `Relatório · ${model.periodLabel}`);

    // Capa em faixa
    gradient(doc, 0, 0, PAGE_W, 96, C.navy, C.navy2);
    clipped(doc, 0, 0, PAGE_W, 96, () => orbs(doc, [[196, 6, 58, C.teal, 0.16], [168, 92, 30, C.tealLight, 0.10], [12, 100, 26, C.teal, 0.08]]));
    brand(doc, M, 14);
    text(doc, 'RELATÓRIO DE GESTÃO', M, 36, { size: 8.5, weight: 'bold', color: C.tealLight, charSpace: 0.8 });
    text(doc, 'Sugestões e erros', M, 42, { size: 28, weight: 'extrabold', color: C.white });
    text(doc, model.periodLabel, M, 56, { size: 14, weight: 'semibold', color: '#CFE0F2' });
    text(doc, 'O que chegou, o que foi decidido e o que já foi entregue.', M, 64, { size: 9.5, color: '#A9B8CC' });

    // Indicadores
    const p = model.participation;
    const kpis = [
      ['Recebidas', nf(model.received.ideia + model.received.erro), `${plural(model.received.ideia, 'ideia', 'ideias')} · ${plural(model.received.erro, 'erro', 'erros')}`],
      ['Entregues', nf(model.delivered.ideia.length + model.delivered.erro.length), `${plural(model.delivered.ideia.length, 'melhoria', 'melhorias')} · ${plural(model.delivered.erro.length, 'correção', 'correções')}`],
      ['Aprovação das ideias', pct(model.approval), 'das que já tiveram decisão'],
      ['Do pedido à entrega', days(model.lead.median), model.lead.count ? `mediana de ${plural(model.lead.count, 'entrega', 'entregas')}` : 'sem entregas no período'],
      ['Até a primeira análise', days(model.firstReview.median), 'mediana'],
      ['Participação', nf(p.votos), `votos de ${plural(p.votantes, 'pessoa', 'pessoas')}`],
    ];
    const kw = (CW - 8) / 3, kh = 25;
    kpis.forEach(([label, value, sub], i) => {
      const x = M + (i % 3) * (kw + 4), y = 80 + Math.floor(i / 3) * (kh + 4);
      card(doc, x, y, kw, kh);
      fill(doc, C.teal); doc.circle(x + 5, y + 6.4, 0.9, 'F');
      text(doc, label, x + 7.5, y + 4.6, { size: 7.5, weight: 'semibold', color: C.muted });
      text(doc, value, x + 4, y + 9.2, { size: 19, weight: 'extrabold', color: C.ink });
      text(doc, sub, x + 4, y + 19, { size: 7, color: C.muted, maxW: kw - 8, maxLines: 1 });
    });
    f.y = 80 + 2 * (kh + 4) + 6;

    // Resumo
    const bullets = model.summary.map((s) => clean(s));
    const sumH = bullets.reduce((a, s) => a + measure(doc, s, 9.5, 'normal', CW - 18) + 1.6, 0) + 15;
    f.need(sumH);
    card(doc, M, f.y, CW, sumH, { fill: '#F2FBF9', shadow: false });
    fill(doc, C.teal); doc.rect(M, f.y, 1.4, sumH, 'F');
    text(doc, 'Resumo do período', M + 6, f.y + 4.5, { size: 11, weight: 'bold', color: C.tealDark });
    let by = f.y + 11.5;
    for (const s of bullets) {
      fill(doc, C.teal); doc.circle(M + 8, by + 1.9, 0.75, 'F');
      by += text(doc, s, M + 11, by, { size: 9.5, color: C.ink2, maxW: CW - 18 }) + 1.6;
    }
    f.y += sumH + 8;

    // Situação do que chegou
    sectionTitle(f, 'Situação do que chegou no período', 'Cada item recebido, pela situação em que está hoje', 34);
    f.need(34);
    for (const [type, label] of [['ideia', 'Ideias'], ['erro', 'Erros']]) {
      const total = model.received[type];
      text(doc, label, M, f.y + 0.6, { size: 9.5, weight: 'bold' });
      text(doc, nf(total), M, f.y + 5, { size: 8, color: C.muted });
      const bx = M + 24, bw = CW - 24, bh = 8;
      if (!total) {
        stroke(doc, C.axis, 0.25); doc.setLineDashPattern([1, 1], 0); doc.roundedRect(bx, f.y, bw, bh, 1.2, 1.2, 'S'); doc.setLineDashPattern([], 0);
        text(doc, 'Nada recebido no período', bx + bw / 2, f.y + 2.4, { size: 8, color: C.muted, align: 'center' });
      } else {
        const parts = model.groups.filter((g) => model.cohort[type][g.id] > 0);
        const gap = 0.6, avail = bw - gap * (parts.length - 1);
        let x = bx;
        for (const g of parts) {
          const v = model.cohort[type][g.id], w = Math.max(0.8, (v / total) * avail);
          fill(doc, G[g.id]); doc.roundedRect(x, f.y, w, bh, 1.1, 1.1, 'F');
          const lbl = nf(v);
          if (w > textW(doc, lbl, 8, 'bold') + 3.5) text(doc, lbl, x + 2, f.y + 2.3, { size: 8, weight: 'bold', color: DARK_LABEL.has(g.id) ? '#0b0b0b' : C.white });
          x += w + gap;
        }
      }
      f.y += 12;
    }
    f.y += legend(doc, model.groups.map((g) => [G[g.id], g.label]), M + 24, f.y, CW - 24) + 6;

    // Recebidas × entregues
    const ch = 58;
    sectionTitle(f, `Recebidas e entregues por ${model.period.unit === 'mes' ? 'mês' : 'semana'}`, 'Ideias e erros somados', ch + 14);
    f.need(ch + 14);
    {
      const S = model.series, L = M + 9, W = CW - 9, top = f.y + 2, base = top + ch - 8;
      const max = niceMax(Math.max(1, ...S.map((x) => Math.max(x.recebidas, x.entregues))));
      const yv = (v) => base - (v / max) * (base - top);
      for (let i = 0; i <= 4; i++) {
        const v = (max / 4) * i;
        stroke(doc, i ? C.grid : C.axis, 0.2); doc.line(L, yv(v), L + W, yv(v));
        text(doc, nf(v), L - 2, yv(v) - 1.6, { size: 6.5, color: C.muted, align: 'right' });
      }
      const band = W / Math.max(1, S.length), bw = Math.max(1.2, Math.min(5, (band - 3) / 2));
      const every = Math.ceil(S.length / 14);
      S.forEach((x, i) => {
        const cx = L + band * i + band / 2;
        colBar(doc, cx - bw - 0.3, base, bw, base - yv(x.recebidas), G.recebidas);
        colBar(doc, cx + 0.3, base, bw, base - yv(x.entregues), G.entregues);
        if (i % every === 0) text(doc, x.label, cx, base + 1.4, { size: 6.5, color: C.muted, align: 'center' });
      });
      f.y = base + 7;
      f.y += legend(doc, [[G.recebidas, 'Recebidas'], [G.entregues, 'Entregues']], L, f.y) + 6;
    }

    // Decisões | Módulos (lado a lado)
    {
      const colW = (CW - 8) / 2;
      const decH = model.decisions.length * 6.2 + 26;
      const modRows = model.modules.slice(0, 8);
      const modH = Math.max(1, modRows.length) * 9.4 + 26;
      f.need(Math.max(decH, modH) + 4);
      const y0 = f.y;
      hbarBlock(doc, M, y0, colW, 'Decisões tomadas no período', model.decisions.map((d) => ({ label: d.label, bars: [[G[d.group], d.value]] })), 4.2,
        model.groups.filter((g) => model.decisions.some((d) => d.group === g.id)).map((g) => [G[g.id], g.label]));
      hbarBlock(doc, M + colW + 8, y0, colW, 'Por módulo',
        modRows.length ? modRows.map((m) => ({ label: m.module, bars: [[G.recebidas, m.recebidos], [G.entregues, m.entregues]] })) : [],
        3, [[G.recebidas, 'Recebidas'], [G.entregues, 'Entregues']]);
      f.y = y0 + Math.max(decH, modH) + 4;
    }

    // Ideias mais votadas
    sectionTitle(f, 'Ideias em aberto mais votadas', 'Onde está a maior demanda agora, independente do período');
    if (!model.topIdeas.length) { f.y += text(doc, 'Nenhuma ideia em aberto.', M, f.y, { size: 9, color: C.muted }) + 6; }
    const maxV = Math.max(1, ...model.topIdeas.map((x) => x.votes));
    model.topIdeas.forEach((x, i) => {
      f.need(12);
      const y = f.y;
      fill(doc, i < 3 ? C.navy : C.soft); doc.roundedRect(M, y, 6, 6, 1.4, 1.4, 'F');
      text(doc, String(i + 1), M + 3, y + 1.2, { size: 8, weight: 'bold', color: i < 3 ? C.white : C.ink2, align: 'center' });
      text(doc, x.title, M + 9, y - 0.2, { size: 9.5, weight: 'semibold', maxW: CW - 40, maxLines: 1 });
      text(doc, `${x.module || 'Sem módulo'} · ${x.statusLabel}`, M + 9, y + 4.2, { size: 7.5, color: C.muted });
      fill(doc, C.soft); doc.roundedRect(M + 9, y + 8.4, CW - 40, 1.1, 0.55, 0.55, 'F');
      fill(doc, C.teal); doc.roundedRect(M + 9, y + 8.4, Math.max(1.1, ((CW - 40) * x.votes) / maxV), 1.1, 0.55, 0.55, 'F');
      text(doc, plural(x.votes, 'voto', 'votos'), PAGE_W - M, y + 0.4, { size: 9, weight: 'bold', color: C.ink2, align: 'right' });
      f.y += 12.5;
    });
    f.y += 4;

    // Erros em aberto por tempo
    sectionTitle(f, 'Erros em aberto por tempo de espera', model.urgentOld ? `${plural(model.urgentOld, 'erro', 'erros')} de impacto alto ou crítico há mais de 7 dias` : 'Situação no dia da geração', 22);
    f.need(22);
    {
      const a = model.aging, cells = [[a.ate7, 'até 7 dias', false], [a.ate30, '7 a 30 dias', true], [a.ate90, '30 a 90 dias', true], [a.mais90, 'mais de 90 dias', true]];
      const w = (CW - 9) / 4;
      cells.forEach(([v, label, warn], i) => {
        const x = M + i * (w + 3), on = warn && v > 0;
        card(doc, x, f.y, w, 17, { shadow: false, fill: on ? C.warnBg : C.white, border: on ? '#F3C77A' : C.line });
        text(doc, nf(v), x + 4, f.y + 2.4, { size: 16, weight: 'extrabold', color: on ? C.warn : C.ink });
        text(doc, on ? `! ${label}` : label, x + 4, f.y + 11, { size: 7.5, weight: on ? 'semibold' : 'normal', color: on ? C.warn : C.muted });
      });
      f.y += 25;
    }

    // Como ler
    sectionTitle(f, 'Como ler os grupos');
    for (const g of model.groups) {
      f.need(6);
      fill(doc, G[g.id]); doc.roundedRect(M, f.y + 0.7, 2.8, 2.8, 0.6, 0.6, 'F');
      text(doc, g.label, M + 5, f.y, { size: 8.5, weight: 'semibold' });
      text(doc, g.hint, M + 5 + textW(doc, g.label, 8.5, 'semibold') + 2, f.y, { size: 8.5, color: C.muted });
      f.y += 5.4;
    }

    footers(doc, model.generatedAt);
    const name = `relatorio-sugestoes-${slug(model.periodSlug)}.pdf`;
    doc.save(name);
    return name;
  }

  function niceMax(v) {
    if (v <= 4) return 4;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  function hbarBlock(doc, x, y, w, title, rows, barH, legendItems) {
    fill(doc, C.teal); doc.roundedRect(x, y + 1, 1.6, 5, 0.8, 0.8, 'F');
    text(doc, title, x + 4.5, y, { size: 12.5, weight: 'bold' });
    let cy = y + 10;
    if (!rows.length) { text(doc, 'Sem movimento no período.', x, cy, { size: 8.5, color: C.muted }); return; }
    const labelW = 30, trackW = w - labelW - 9;
    const max = Math.max(1, ...rows.flatMap((r) => r.bars.map((b) => b[1])));
    for (const r of rows) {
      const rowH = r.bars.length * (barH + 1.2);
      text(doc, clip(clean(r.label), 24), x, cy + rowH / 2 - 2.1, { size: 7.5, color: C.ink2 });
      r.bars.forEach(([color, v], i) => {
        const by = cy + i * (barH + 1.2);
        const bw = (v / max) * trackW;
        rowBar(doc, x + labelW, by, bw, barH, color);
        text(doc, nf(v), x + labelW + bw + 1.4, by + barH / 2 - 1.3, { size: 6.5, color: C.ink2 });
      });
      cy += rowH + (r.bars.length > 1 ? 2.6 : 2);
    }
    legend(doc, legendItems, x, cy + 1.5, w);
  }

  // ================================================================= NOVIDADES
  export async function novidades(model) {
    await ensureAssets();
    const items = model.items.map((x) => ({ ...x, title: clean(x.title), text: clean(x.public_reply) || clean(x.description) }));
    const title = `Novidades do SSX desk · ${model.periodLabel}`;
    const doc = newDoc(title, 'Melhorias entregues a partir das ideias da equipe');
    const f = flow(doc, `Novidades · ${model.periodLabel}`);
    const votes = items.reduce((a, x) => a + x.votes, 0);

    // ---- Capa inteira
    gradient(doc, 0, 0, PAGE_W, PAGE_H, C.navy, '#0A3150', 140);
    orbs(doc, [[205, 30, 80, C.teal, 0.14], [170, 120, 38, C.tealLight, 0.08], [-10, 250, 70, C.teal, 0.10], [120, 300, 40, C.tealLight, 0.06]]);
    alpha(doc, 0.16); stroke(doc, C.tealLight, 0.3);
    for (let i = 0; i < 6; i++) doc.circle(232, 8, 88 + i * 7, 'S');
    alpha(doc, 1);
    brand(doc, M + 2, 20);
    text(doc, 'NOVIDADES', M + 2, 92, { size: 10, weight: 'bold', color: C.tealLight, charSpace: 1.4 });
    const th = text(doc, 'O que mudou\nno SSX desk', M + 2, 99, { size: 36, weight: 'extrabold', color: C.white, maxW: 150, lh: 1.12 });
    text(doc, model.periodLabel, M + 2, 103 + th, { size: 17, weight: 'semibold', color: C.tealLight });
    if (model.intro) text(doc, model.intro, M + 2, 118 + th, { size: 11, color: '#D5E2F0', maxW: 150, lh: 1.5, maxLines: 7 });

    const stats = [[items.length, items.length === 1 ? 'melhoria entregue' : 'melhorias entregues'], [votes, votes === 1 ? 'voto atendido' : 'votos atendidos'], [model.bugs.total, model.bugs.total === 1 ? 'erro corrigido' : 'erros corrigidos']];
    const sw = (CW - 4) / 3;
    stats.forEach(([v, label], i) => {
      const x = M + 2 + i * sw;
      if (i) { alpha(doc, 0.35); stroke(doc, C.tealLight, 0.3); doc.line(x - 4, 222, x - 4, 246); alpha(doc, 1); }
      text(doc, nf(v), x, 220, { size: 34, weight: 'extrabold', color: C.white });
      text(doc, label, x, 238, { size: 10, color: '#BFD0E3' });
    });
    alpha(doc, 0.25); stroke(doc, C.white, 0.25); doc.line(M + 2, 262, PAGE_W - M - 2, 262); alpha(doc, 1);
    text(doc, 'Feito a partir das ideias e dos votos de vocês.', M + 2, 266, { size: 9, weight: 'semibold', color: C.white });
    text(doc, `Envie a sua: ${model.siteUrl}`, M + 2, 271.5, { size: 9, color: '#BFD0E3' });

    // ---- Melhorias
    f.newPage();
    if (items.length) {
      sectionTitle(f, 'Melhorias entregues', 'Ideias enviadas pela equipe que já estão no sistema');
      const maxVotes = Math.max(...items.map((x) => x.votes));
      items.forEach((x) => {
        const innerW = CW - 14;
        const body = clip(x.text, 700);
        const bodyH = measure(doc, body, 9.5, 'normal', innerW, 1.5);
        const titleH = measure(doc, x.title, 13, 'bold', innerW - 4, 1.25);
        const h = 9 + titleH + 3 + bodyH + 15;
        f.need(h + 5);
        const y = f.y;
        card(doc, M, y, CW, h, { border: C.line });
        fill(doc, C.teal); doc.roundedRect(M, y, 1.6, h, 0.8, 0.8, 'F'); doc.rect(M + 0.8, y, 0.8, h, 'F');
        let px = M + 7;
        px += pill(doc, (x.module || 'Geral').toUpperCase(), px, y + 5, { size: 6.5, weight: 'bold' }) + 2;
        if (x.votes === maxVotes && maxVotes > 1 && items.length > 1) pill(doc, 'MAIS VOTADA', px, y + 5, { size: 6.5, weight: 'bold', bg: '#FFF1D6', color: '#8A5A00' });
        text(doc, `Entregue em ${dateBr(x.done_at)}`, PAGE_W - M - 6, y + 5.4, { size: 7.5, color: C.muted, align: 'right' });
        let cy = y + 12;
        cy += text(doc, x.title, M + 7, cy, { size: 13, weight: 'bold', maxW: innerW - 4, lh: 1.25 }) + 2.5;
        cy += text(doc, body, M + 7, cy, { size: 9.5, color: C.ink2, maxW: innerW, lh: 1.5 }) + 3;
        stroke(doc, C.line, 0.2); doc.line(M + 7, cy, PAGE_W - M - 6, cy);
        cy += 3;
        if (x.author_name) {
          fill(doc, '#E6F7F4'); doc.circle(M + 9.5, cy + 2.4, 2.5, 'F');
          text(doc, initials(x.author_name), M + 9.5, cy + 1.15, { size: 6.5, weight: 'bold', color: C.tealDark, align: 'center' });
          text(doc, `Sugerida por ${clean(x.author_name)}${x.author_area ? ` · ${clean(x.author_area)}` : ''}`, M + 13.5, cy + 0.9, { size: 8, weight: 'semibold', color: C.ink2 });
        } else {
          text(doc, 'Sugestão da equipe', M + 7, cy + 0.9, { size: 8, weight: 'semibold', color: C.ink2 });
        }
        const vt = plural(x.votes, 'voto', 'votos');
        const vw = textW(doc, vt, 8, 'bold');
        fill(doc, C.teal); doc.triangle(PAGE_W - M - 8 - vw - 3.4, cy + 3.3, PAGE_W - M - 8 - vw - 0.6, cy + 3.3, PAGE_W - M - 8 - vw - 2, cy + 1.1, 'F');
        text(doc, vt, PAGE_W - M - 7, cy + 0.9, { size: 8, weight: 'bold', color: C.tealDark, align: 'right' });
        f.y += h + 5;
      });
    }

    // ---- Correções
    if (model.bugs.total) {
      f.y += 2;
      sectionTitle(f, 'Correções', `${plural(model.bugs.total, 'erro relatado pela equipe foi corrigido', 'erros relatados pela equipe foram corrigidos')} no período`);
      f.need(12);
      let px = M, py = f.y;
      for (const [mod, n] of model.bugs.byModule) {
        const label = `${clean(mod)} · ${nf(n)}`;
        const w = textW(doc, label, 8, 'semibold') + 5;
        if (px + w > PAGE_W - M) { px = M; py += 7.5; f.need(8); }
        pill(doc, label, px, py, { size: 8 });
        px += w + 2.5;
      }
      f.y = py + 10;
      if (model.bugs.titles) {
        for (const b of model.bugs.titles) {
          const t = `${clean(b.title)}${b.module ? ` (${clean(b.module)})` : ''}`;
          const hh = measure(doc, t, 9, 'normal', CW - 6);
          f.need(hh + 2);
          fill(doc, C.teal); doc.circle(M + 1.2, f.y + 1.9, 0.7, 'F');
          f.y += text(doc, t, M + 4, f.y, { size: 9, color: C.ink2, maxW: CW - 6 }) + 1.6;
        }
        f.y += 4;
      }
    }

    // ---- Agradecimento
    const names = [...new Set(items.filter((x) => x.author_name).map((x) => clean(x.author_name)))];
    if (names.length) {
      f.y += 2;
      sectionTitle(f, 'Quem fez parte', 'Obrigado a quem sugeriu as melhorias deste período');
      f.need(12);
      let px = M, py = f.y;
      for (const n of names) {
        const w = textW(doc, n, 8.5, 'semibold') + 11;
        if (px + w > PAGE_W - M) { px = M; py += 9; f.need(10); }
        fill(doc, C.soft); doc.roundedRect(px, py, w, 6.6, 3.3, 3.3, 'F');
        fill(doc, C.teal); doc.circle(px + 3.4, py + 3.3, 1.9, 'F');
        text(doc, initials(n).slice(0, 1), px + 3.4, py + 2.2, { size: 6, weight: 'bold', color: C.white, align: 'center' });
        text(doc, n, px + 6.6, py + 1.6, { size: 8.5, weight: 'semibold', color: C.ink2 });
        px += w + 2.5;
      }
      f.y = py + 14;
    }

    // ---- Chamada final
    f.need(34);
    fill(doc, C.navy); doc.roundedRect(M, f.y, CW, 30, 3.5, 3.5, 'F');
    orbs(doc, [[PAGE_W - M - 16, f.y + 15, 11, C.teal, 0.22], [PAGE_W - M - 30, f.y + 22, 5, C.tealLight, 0.18]]);
    text(doc, 'Tem uma ideia para o SSX desk?', M + 8, f.y + 7, { size: 14, weight: 'extrabold', color: C.white });
    text(doc, 'Envie em poucos minutos e vote nas ideias dos colegas: as mais votadas ganham prioridade.', M + 8, f.y + 14.5, { size: 9, color: '#CFE0F2', maxW: CW - 52 });
    text(doc, model.siteUrl, M + 8, f.y + 21.5, { size: 9.5, weight: 'bold', color: C.tealLight });
    doc.link(M, f.y, CW, 30, { url: model.siteUrl });
    f.y += 36;

    footers(doc, model.generatedAt, { skipFirst: true });
    const name = `novidades-ssx-desk-${slug(model.periodSlug)}.pdf`;
    doc.save(name);
    return name;
  }


  // ================================================================= TRIAGEM
  // Exportação da aba Triagem (2026-12-11): capa, indicadores, distribuições
  // e uma ficha por item — exatamente a lista filtrada da tela. Entrada
  // montada por lib/export/suggestions-triage-export.ts (rótulos prontos).
  const STATUS_GROUP_COLOR = { aberta: G.novas, andamento: G.aprovadas, incluida: G.entregues, encerrada: '#8A97A8' };
  const TYPE_COLOR = { ideia: C.teal, erro: G.recusadas };
  const PRIORITY_COLOR = { 'Crítica': G.recusadas, Alta: G.recebidas, 'Média': G.novas, Baixa: G.sem_acao };
  const hex = (arr) => `#${arr.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const tint = (color) => hex(mix(color, '#FFFFFF', 0.86));
  const deep = (color) => hex(mix(color, '#000000', 0.38));
  const fullDate = (iso) => (iso ? `${dateBr(iso)} ${timeBr(iso)}` : '');

  // Lista ranqueada com barrinha: título, depois "rótulo ...... n" e a barra.
  function rankList(doc, x, y, w, title, entries, colorOf) {
    text(doc, title, x, y, { size: 9, weight: 'bold', color: C.ink });
    let cy = y + 6;
    const max = Math.max(1, ...entries.map((e) => e.count));
    for (const e of entries) {
      text(doc, e.label, x, cy, { size: 8, color: C.ink2, maxW: w - 14, maxLines: 1 });
      text(doc, nf(e.count), x + w, cy, { size: 8, weight: 'bold', color: C.ink, align: 'right' });
      fill(doc, C.soft); doc.roundedRect(x, cy + 4.3, w, 1.5, 0.75, 0.75, 'F');
      rowBar(doc, x, cy + 4.3, Math.max(1.5, (e.count / max) * w), 1.5, colorOf(e.label));
      cy += 8.2;
    }
    return cy - y;
  }

  function itemCardHeight(doc, r, iw) {
    let h = 5 + 6; // margem + linha das etiquetas
    h += measure(doc, r.title, 11, 'bold', iw, 1.3) + 1.5;
    h += 5; // linha de dados
    if (r.description) h += Math.min(measure(doc, r.description, 8.5, 'normal', iw), 10 * 8.5 * PT * 1.4) + 2;
    if (r.links.length || r.attachments.length) h += 5;
    if (r.publicReply) h += Math.min(measure(doc, r.publicReply, 8.2, 'normal', iw - 8), 6 * 8.2 * PT * 1.4) + 10;
    if (r.internalNote) h += Math.min(measure(doc, r.internalNote, 8.2, 'normal', iw - 8), 6 * 8.2 * PT * 1.4) + 10;
    // As somas acima já incluem o respiro depois de cada bloco: tira o do
    // último para o rodapé do cartão ficar igual ao topo (4 mm).
    return h - 1.5;
  }

  function noteBox(doc, x, y, w, label, body, bg, labelColor, bar) {
    const bh = Math.min(measure(doc, body, 8.2, 'normal', w - 8), 6 * 8.2 * PT * 1.4) + 8.5;
    fill(doc, bg); doc.roundedRect(x, y, w, bh, 2, 2, 'F');
    fill(doc, bar); doc.rect(x, y + 1.5, 0.9, bh - 3, 'F');
    text(doc, label, x + 4, y + 1.8, { size: 7, weight: 'bold', color: labelColor, charSpace: 0.3 });
    text(doc, body, x + 4, y + 5.6, { size: 8.2, color: C.ink2, maxW: w - 8, maxLines: 6 });
    return bh + 1.5;
  }

  export async function triagem(data) {
    await ensureAssets();
    const { rows, summary: s, filterSummary, generatedAt, fileName } = data;
    const docTitle = 'Triagem de sugestões e erros';
    const doc = newDoc(docTitle, 'Exportação da triagem de sugestões do SSX desk');
    const f = flow(doc, docTitle);

    // ---- Capa em faixa
    gradient(doc, 0, 0, PAGE_W, 74, C.navy, C.navy2);
    clipped(doc, 0, 0, PAGE_W, 74, () => orbs(doc, [[194, 4, 50, C.teal, 0.16], [166, 74, 26, C.tealLight, 0.10], [10, 80, 22, C.teal, 0.08]]));
    brand(doc, M, 14);
    text(doc, 'TRIAGEM', M, 33, { size: 8.5, weight: 'bold', color: C.tealLight, charSpace: 0.8 });
    text(doc, 'Sugestões e erros', M, 38.5, { size: 26, weight: 'extrabold', color: C.white });
    text(doc, `${plural(s.total, 'item', 'itens')} · exportado em ${dateBr(generatedAt)} às ${timeBr(generatedAt)}`, M, 51, { size: 11, weight: 'semibold', color: '#CFE0F2' });
    text(doc, `Filtros: ${filterSummary || 'nenhum — toda a triagem'}`, M, 58.5, { size: 8.5, color: '#A9B8CC', maxW: CW, maxLines: 2 });

    // ---- Indicadores
    const kpis = [
      ['Itens', nf(s.total), `${plural(s.ideias, 'ideia', 'ideias')} · ${plural(s.erros, 'erro', 'erros')}`],
      ['Em aberto', nf(s.emAberto), 'novas e em andamento'],
      ['Sem prioridade', nf(s.semPrioridade), s.semPrioridade ? 'aguardando definição' : 'todas priorizadas'],
      ['Votos nas ideias', nf(s.votos), 'soma dos votos'],
      ['Favoritas', nf(s.favoritas), 'marcadas pela triagem'],
      ['Ocultas', nf(s.ocultas), 'fora da lista pública'],
    ];
    const kw = (CW - 8) / 3, kh = 23;
    kpis.forEach(([label, value, sub], i) => {
      const x = M + (i % 3) * (kw + 4), y = 64 + Math.floor(i / 3) * (kh + 4);
      card(doc, x, y, kw, kh);
      fill(doc, C.teal); doc.circle(x + 5, y + 6.4, 0.9, 'F');
      text(doc, label, x + 7.5, y + 4.6, { size: 7.5, weight: 'semibold', color: C.muted });
      text(doc, value, x + 4, y + 8.8, { size: 18, weight: 'extrabold', color: C.ink });
      text(doc, sub, x + 4, y + 17.6, { size: 7, color: C.muted, maxW: kw - 8, maxLines: 1 });
    });
    f.y = 64 + 2 * (kh + 4) + 6;

    // ---- Situação (barra empilhada por grupo)
    sectionTitle(f, 'Situação', 'Onde cada item está hoje', 26);
    {
      const groups = [['aberta', 'Novas'], ['andamento', 'Em andamento'], ['incluida', 'Incluídas / corrigidas'], ['encerrada', 'Encerradas sem entrega']];
      const counts = groups.map(([id]) => rows.filter((r) => r.statusGroup === id).length);
      const total = counts.reduce((a, b) => a + b, 0);
      const bh = 8;
      let x = M;
      const parts = groups.map((g, i) => [g, counts[i]]).filter(([, c]) => c > 0);
      const gap = 0.6, avail = CW - gap * (parts.length - 1);
      for (const [[id], c] of parts) {
        const w = Math.max(0.8, (c / total) * avail);
        fill(doc, STATUS_GROUP_COLOR[id]); doc.roundedRect(x, f.y, w, bh, 1.1, 1.1, 'F');
        const lbl = nf(c);
        if (w > textW(doc, lbl, 8, 'bold') + 3.5) text(doc, lbl, x + 2, f.y + 2.3, { size: 8, weight: 'bold', color: id === 'aberta' ? '#0b0b0b' : C.white });
        x += w + gap;
      }
      f.y += bh + 3;
      f.y += legend(doc, groups.map(([id, label], i) => [STATUS_GROUP_COLOR[id], `${label} (${nf(counts[i])})`]), M, f.y) + 6;
    }

    // ---- Distribuições em duas colunas
    const colW = (CW - 10) / 2;
    const pairs = [
      [['Por situação', s.porStatus, () => C.teal], ['Por prioridade', s.porPrioridade, (l) => PRIORITY_COLOR[l] || C.axis]],
      [['Por módulo', s.porModulo.slice(0, 10), () => G.sem_acao], ['Erros por impacto', s.porImpacto, () => G.recusadas]],
    ];
    sectionTitle(f, 'Distribuição', 'Quantidade de itens em cada grupo', 30);
    for (const pair of pairs) {
      const hs = pair.map(([, list]) => (list.length ? 6 + list.length * 8.2 : 0));
      const h = Math.max(...hs);
      if (!h) continue;
      f.need(h + 4);
      pair.forEach(([title, list, colorOf], i) => {
        if (list.length) rankList(doc, M + i * (colW + 10), f.y, colW, title, list, colorOf);
      });
      f.y += h + 4;
    }

    // ---- Fichas
    f.newPage();
    sectionTitle(f, 'Itens', `${plural(s.total, 'item', 'itens')}, na mesma ordem da tela`, 30);
    const iw = CW - 10;
    for (const r of rows) {
      const h = itemCardHeight(doc, r, iw);
      f.need(h + 4);
      const x = M, y = f.y;
      card(doc, x, y, CW, h, { border: C.line, shadow: false });
      fill(doc, TYPE_COLOR[r.type]); doc.roundedRect(x, y, 1.6, h, 0.8, 0.8, 'F');
      const x0 = x + 5;
      let cy = y + 4;

      // Etiquetas
      let px = x0;
      text(doc, `#${r.number}`, px, cy + 0.4, { size: 8.5, weight: 'bold', color: C.muted });
      px += textW(doc, `#${r.number}`, 8.5, 'bold') + 3;
      const tags = [
        [r.typeLabel, TYPE_COLOR[r.type]],
        [r.statusLabel, STATUS_GROUP_COLOR[r.statusGroup]],
        r.priorityLabel ? [`Prioridade ${r.priorityLabel.toLowerCase()}`, PRIORITY_COLOR[r.priorityLabel] || C.axis] : ['Sem prioridade', '#8A97A8'],
        r.type === 'erro' && r.impactLabel ? [`Impacto ${r.impactLabel.toLowerCase()}`, G.recusadas] : null,
        r.favorite ? ['Favorita', G.novas] : null,
        r.hidden ? ['Oculta', '#8A97A8'] : null,
        r.duplicateOfNumber ? [`Duplicada de #${r.duplicateOfNumber}`, '#8A97A8'] : null,
      ].filter(Boolean);
      for (const [label, color] of tags) {
        const w = textW(doc, label, 7, 'semibold') + 5;
        if (px + w > x0 + iw - 18) break;
        px += pill(doc, label, px, cy, { size: 7, bg: tint(color), color: deep(color) }) + 1.8;
      }
      if (r.type === 'ideia') text(doc, plural(r.votes, 'voto', 'votos'), x0 + iw, cy + 0.4, { size: 8, weight: 'bold', color: C.tealDark, align: 'right' });
      cy += 6;

      cy += text(doc, r.title, x0, cy, { size: 11, weight: 'bold', color: C.ink, maxW: iw, lh: 1.3 }) + 1.5;

      const meta = [
        r.authorName ? `Por ${r.authorName}${r.anonymous ? ' (enviada como anônima)' : ''}` : 'Autor removido',
        r.module,
        `Enviada em ${fullDate(r.createdAt)}`,
        r.doneAt ? `Concluída em ${dateBr(r.doneAt)}` : `Atualizada em ${dateBr(r.updatedAt)}`,
      ].filter(Boolean).join('  ·  ');
      text(doc, meta, x0, cy, { size: 7.5, color: C.muted, maxW: iw, maxLines: 1 });
      cy += 5;

      if (r.description) cy += text(doc, r.description, x0, cy, { size: 8.5, color: C.ink2, maxW: iw, maxLines: 10 }) + 2;
      if (r.links.length || r.attachments.length) {
        const extra = [r.links.length ? plural(r.links.length, 'link', 'links') : '', r.attachments.length ? `${plural(r.attachments.length, 'anexo', 'anexos')}: ${r.attachments.join(', ')}` : ''].filter(Boolean).join('  ·  ');
        text(doc, extra, x0, cy, { size: 7.5, color: C.tealDark, maxW: iw, maxLines: 1 });
        cy += 5;
      }
      if (r.publicReply) cy += noteBox(doc, x0, cy, iw, `RESPOSTA PÚBLICA${r.repliedAt ? ` · ${dateBr(r.repliedAt)}` : ''}`, r.publicReply, '#F2FBF9', C.tealDark, C.teal);
      if (r.internalNote) cy += noteBox(doc, x0, cy, iw, 'NOTA INTERNA · só a triagem vê', r.internalNote, C.warnBg, C.warn, '#F59E0B');

      f.y += h + 4;
    }

    footers(doc, generatedAt);
    doc.save(fileName);
    return fileName;
  }
