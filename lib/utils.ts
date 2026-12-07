import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { htmlLinksToText } from "./rich-link"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Opções oferecíveis num seletor a partir de uma lista de configuração
// arquivável (categoria, tipo de solicitação, produto, esforço, desfecho).
//
// A rota devolve arquivados junto de propósito (ver app/api/config/route.ts):
// esconder no servidor faria o chamado antigo, classificado com uma opção já
// aposentada, aparecer com o campo em branco. Quem filtra é o seletor — e
// sempre preservando o item JÁ SELECIONADO, senão abrir um chamado antigo e
// salvar qualquer outro campo apagaria a classificação dele sem ninguém pedir.
export function selectableOptions<T extends { id: string; isArchived?: boolean }>(
  items: T[],
  selectedId?: string | null
): T[] {
  return items.filter(item => !item.isArchived || item.id === selectedId);
}

export function normalizeString(str: string) {
  // trim() primeiro: espa\u00e7o no in\u00edcio/fim \u00e9 comum ao colar um nome/telefone
  // ou s\u00f3 por h\u00e1bito de digita\u00e7\u00e3o \u2014 sem isso, "jo\u00e3o " buscado contra "jo\u00e3o"
  // batia por acidente s\u00f3 quando o lado comparado tamb\u00e9m tinha o espa\u00e7o
  // (raro), mas a busca digitada com espa\u00e7o sobrando contra listas sem
  // espa\u00e7o simplesmente n\u00e3o achava nada (pedido do usu\u00e1rio, 2026-10-12: todo
  // campo de busca deve ignorar espa\u00e7o nas pontas).
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, "");
}

// Slug legível (idCentral + nome) pra montar um link "bonito" pra tela
// dedicada da empresa, em vez do UUID interno cru. idCentral NÃO é único
// (duas empresas podem compartilhar o mesmo, quando são marcas/CNPJs
// diferentes na mesma conta central — confirmado nos dados reais: 9 grupos/
// 19 empresas em 2026-10-28) — por isso o slug sempre leva idCentral + nome
// juntos: o nome desempata nos poucos casos de colisão, sem exigir troca na
// forma como o resto do sistema já referencia a empresa pelo id interno.
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

// Link da tela dedicada da empresa (app/(portal)/customers/[id]/page.tsx) —
// usa o slug "idCentral-nome" quando a empresa tem idCentral cadastrado
// (a maioria: 434 de 449 hoje), senão cai no UUID interno como sempre foi.
// A rota aceita os dois formatos (ver resolveCompanySlugParam ali).
export function companyDetailHref(company: { id: string; idCentral?: string | null; name: string }): string {
  if (company.idCentral) {
    return `/customers/${company.idCentral}-${slugify(company.name)}`;
  }
  return `/customers/${company.id}`;
}

export function normalizePhone(phone: string) {
  if (!phone) return "";
  return phone.replace(/\D/g, "");
}

// Alguns contatos digitam um "0" de tronco antes do DDD (convenção antiga
// de discagem, ex.: "021991778567", "(021) 99177-8567") — nenhum DDD
// brasileiro de verdade começa com 0 (vão de 11 a 99), então um "0" líder
// aqui só pode ser esse prefixo, nunca parte do DDD. Removido antes de
// decidir se falta o "55" na frente (ver resolveChatSessionForPhone em
// lib/services/chat-service.ts e phoneLookupVariants em
// app/api/chats/route.ts) — sem isso, o número normalizado ficava com um
// dígito a mais e nunca batia com o telefone de verdade cadastrado.
export function stripTrunkPrefix(digits: string): string {
  if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) {
    return digits.slice(1);
  }
  return digits;
}

// Forma canônica de um telefone brasileiro pra busca/criação de conversa —
// sempre "55" + DDD(2) + assinante(8 ou 9), a partir de dígitos já
// limpos (ver normalizePhone). Junta duas correções, nessa ordem:
// 1) stripTrunkPrefix (o "0" de tronco antes do DDD).
// 2) Dígitos a mais logo depois do "55" — alguém copia/cola um número já
//    com DDI e ainda sobra um DDD/prefixo redundante na frente (ex.:
//    "551121991778567" → o número de verdade é só os últimos 11 dígitos,
//    "21991778567"). Só corrige até 4 dígitos de excesso (total ≤ 17): além
//    disso é bem mais provável ser outra coisa (ID interno do WhatsApp,
//    protocolo) do que telefone de verdade, então preferimos deixar
//    "grande demais" pro chamador rejeitar em vez de inventar um número.
// Quando ainda não tem "55" e cabe em 11 dígitos (DDD+assinante sozinho),
// completa o prefixo.
export function normalizeBrazilianPhoneDigits(rawDigits: string): string {
  let digits = stripTrunkPrefix(rawDigits);

  if (digits.startsWith('55') && digits.length > 13 && digits.length <= 17) {
    const excess = digits.length - 13;
    digits = `55${digits.slice(2 + excess)}`;
  }

  if (digits.length <= 11 && !digits.startsWith('55')) {
    digits = `55${digits}`;
  }

  return digits;
}

export function matchPhones(p1: string | undefined, p2: string | undefined): boolean {
  if (!p1 || !p2) return false;
  
  const n1 = normalizePhone(p1);
  const n2 = normalizePhone(p2);
  
  if (n1 === n2) return true;
  
  // Handle Brazilian 55 prefix differences
  const s1 = n1.startsWith('55') ? n1.slice(2) : n1;
  const s2 = n2.startsWith('55') ? n2.slice(2) : n2;
  
  if (s1 === s2) return true;

  // Handle 9-digit mobile vs 8-digit landline (common in Brazil)
  // If one has 11 digits (DD9XXXXXXXX) and other has 10 (DDXXXXXXXX)
  if (s1.length === 11 && s2.length === 10) {
    return s1.slice(0, 2) === s2.slice(0, 2) && s1.slice(3) === s2.slice(2);
  }
  if (s2.length === 11 && n1.length === 10) {
    return s2.slice(0, 2) === s1.slice(0, 2) && s2.slice(3) === s1.slice(2);
  }

  return false;
}

export function maskPhone(value: string) {
  if (!value) return ""
  let v = value.replace(/\D/g, "")
  if (v.length > 11) v = v.slice(0, 11)
  
  if (v.length <= 10) {
    v = v.replace(/^(\d{2})(\d)/g, "($1) $2")
    v = v.replace(/(\d{4})(\d)/, "$1-$2")
  } else {
    v = v.replace(/^(\d{2})(\d)/g, "($1) $2")
    v = v.replace(/(\d{5})(\d)/, "$1-$2")
  }
  return v
}

// Nota longa de ticket interno no aviso (2026-11-23, pedido do usuário): o
// toast, a notificação do Windows, o sininho e Atividades mostram só o começo
// e um "Ver mais" que abre o ticket. Corta no último espaço antes do limite
// para não partir palavra.
export const NOTIFICATION_PREVIEW_CHARS = 180;
export function truncateNotificationText(value: string, max = NOTIFICATION_PREVIEW_CHARS): { text: string; truncated: boolean } {
  const clean = (value || '').trim();
  if (clean.length <= max) return { text: clean, truncated: false };
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return { text: (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + '…', truncated: true };
}

/**
 * "Nome do ticket (int-11227)" — título de e-mail e de aviso (2026-12-07,
 * pedido do usuário: só o número não diz do que o ticket trata; o nome vem
 * primeiro e o número fica no fim, para quem quiser buscar). Nome longo é
 * cortado; sem nome, fica só o número.
 */
export function ticketHeadline(title: string | null | undefined, label: string, max = 90): string {
  const name = stripNotificationHtml(title || '').replace(/\s+/g, ' ').trim();
  if (!name) return label;
  return `${truncateNotificationText(name, max).text} (${label})`;
}

export function stripNotificationHtml(value: string) {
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

// HTML (negrito/itálico + parágrafos — é só o que o RichEditor em modo
// "simple" produz, ver components/rich-editor.tsx) para texto puro já na
// sintaxe de formatação do próprio WhatsApp: *negrito*, _itálico_. O
// WhatsApp interpreta isso de verdade no celular do cliente — diferente de
// stripNotificationHtml (que descarta toda formatação), aqui ela sobrevive.
// Ordem importa: negrito/itálico primeiro (funciona mesmo aninhado, porque
// processa o texto original antes de tirar as tags de parágrafo/quebra) e só
// depois vira quebra de linha de verdade — nunca colapsa tudo num espaço só
// como o stripNotificationHtml faz, senão perde as linhas da nota.
export function htmlToWhatsAppText(html: string): string {
  if (!html) return '';
  // Link vira "texto (endereço)" antes de as tags sumirem (2026-11-25) —
  // senão o cliente recebia só o texto, sem o destino.
  return htmlLinksToText(html)
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, '_$2_')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p>/gi, '\n')
    .replace(/<\/?p>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .trim();
}

// Linha em branco do editor rico continua em branco fora dele (2026-11-29,
// pedido do usuário). O editor não dá margem a parágrafo, então a linha vazia
// que a pessoa vê digitando é um <p></p> (Enter) ou um <br> no fim do
// parágrafo (Shift+Enter): dentro do editor o ProseMirror dá altura aos dois,
// mas no HTML exibido fora dele o navegador os colapsa e a nota aparece
// "grudada". Usado em toda exibição de texto rico (classe .rich-html). A
// ordem importa: o <br> final é dobrado ANTES de o parágrafo vazio ganhar o
// seu <br>, senão a linha vazia contaria duas vezes.
export function preserveBlankLines(html: string): string {
  if (!html) return html;
  return html
    .replace(/<br\s*\/?>(\s*)<\/p>/gi, '<br><br>$1</p>')
    .replace(/<p(\s[^>]*)?>\s*<\/p>/gi, '<p$1><br></p>');
}

// Vira link clicável qualquer URL solta no meio de HTML (usado antes de
// dangerouslySetInnerHTML) — necessário pra conteúdo que não passou pelo
// RichEditor (que já converte link digitado em <a> de verdade), como as
// notas internas importadas em lote (ver scripts de migração do Bitrix/Odoo).
// Separa por <a>...</a> já existente pra nunca aninhar link dentro de link.
// Corta a URL em ] [ < > " ' de propósito: sobra de BBCode de export antigo
// (ex.: "https://...]https://...[/URL]") vira dois links limpos em vez de um
// só gigante que engole o `]`/`[/URL]` junto.
// Também separa TODA tag (2026-11-25): antes só <a> era pulado, e a URL
// dentro de um atributo (<img src="https://...">, imagem colada de outro site)
// virava um <a> no meio da tag, quebrando a imagem. Só o texto ENTRE tags é
// transformado.
export function linkifyPlainUrls(html: string) {
  const urlPattern = /https?:\/\/[^\s<>"'\[\]]+/g;
  return html
    .split(/(<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>)/gi)
    .map(part => (
      part.startsWith('<')
        ? part
        : part.replace(urlPattern, url => `<a href="${url}" target="_blank" rel="noopener noreferrer" class="text-[var(--accent-text)] underline break-all">${url}</a>`)
    ))
    .join('');
}

export function safeJsonStringify(obj: any) {
  const cache = new Set();
  try {
    return JSON.stringify(obj, (key, value) => {
      if (typeof value === 'object' && value !== null) {
        // 1. Handle circular references first
        if (cache.has(value)) {
          return '[Circular]';
        }
        
        // 2. Filter out DOM nodes, react internal keys, and Event objects
        try {
          // Identify if it's a DOM element or React internal node
          const isDom = typeof value.nodeType === 'number' && typeof value.nodeName === 'string';
          const isReactInternal = typeof key === 'string' && (
            key.startsWith('__reactFiber') || 
            key.startsWith('__reactProps') || 
            key.startsWith('__reactInternal') ||
            key.startsWith('_react') ||
            key === 'stateNode'
          );
          
          if (isDom || isReactInternal) {
            return isDom ? `[DOM ${value.nodeName}]` : '[React Internal]';
          }
          
          // Constructor check
          if (value.constructor && typeof value.constructor.name === 'string') {
            const name = value.constructor.name;
            if (['FiberNode', 'HTMLElement', 'HTMLDivElement', 'Window', 'Document', 'Event'].some(n => name.includes(n))) {
              return `[${name}]`;
            }
          }
        } catch (e) {
          return '[Unsafe Object]';
        }
        
        // 3. Mark as visited
        cache.add(value);
      }
      return value;
    });
  } catch (err) {
    console.error('safeJsonStringify failed:', err);
    return '"[Serialization Failed]"';
  }
}

// Texto rico (HTML do editor) tem conteúdo de verdade? `<p></p>`, `<p><br></p>`
// e espaços contam como vazio; imagem colada conta como conteúdo. Usado para
// não desenhar balão vazio quando a nota é só anexo.
export function htmlHasContent(html: string | null | undefined): boolean {
  if (!html) return false;
  if (/<img\b/i.test(html)) return true;
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim().length > 0;
}
