import { promises as fs } from 'fs';
import path from 'path';
import crypto from 'crypto';
import os from 'os';
import { spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import type { Attachment } from '@/lib/types';

// Armazenamento físico de anexos.
//
// Até aqui todo anexo era gravado como `data:` URL dentro do próprio Postgres
// (chat_messages.metadata, tickets/ticket_messages.attachments_data, ...): um
// arquivo de 8MB virava ~11MB de base64 dentro de um JSONB, carregado inteiro
// em toda listagem de conversa. Agora o binário vai para o disco (volume do
// container, ver ATTACHMENTS_DIR no docker-compose.yml) e no banco fica só uma
// URL curta servida por app/api/files/[...path]/route.ts.
//
// Sem tabela de índice de propósito: o caminho relativo do arquivo ESTÁ na
// URL, e o nome original/tipo/tamanho continuam no mesmo JSON de sempre
// (Attachment). Um anexo a menos no banco não deixa arquivo órfão perigoso —
// no máximo lixo em disco, que um faxineiro futuro pode varrer.

// Fora do container (dev local) grava em ./data/attachments, que o .gitignore
// já cobre por ser diretório de dados, não de código.
const DEFAULT_DIR = path.join(process.cwd(), 'data', 'attachments');

export function getAttachmentsDir(): string {
  return process.env.ATTACHMENTS_DIR || DEFAULT_DIR;
}

export const ATTACHMENT_URL_PREFIX = '/api/files/';

// Mesma resolução de binário de lib/services/transcription-service.ts.
const FFMPEG_BIN = process.env.FFMPEG_PATH || (ffmpegPath as unknown as string) || 'ffmpeg';
const REMUX_TIMEOUT_MS = 15000;

// Áudio de voz que chega de fora (WhatsApp via Pyvon) às vezes vem num
// OGG/Opus sem cabeçalho de duração/posição de busca corretos — o Chrome não
// sabe pular/voltar dentro dele (mesmo bug relatado pro player de vídeo em
// 2026-09-29, mas ali o problema era o SERVIDOR não aceitar Range; aqui o
// servidor já aceita — ver app/api/files/[...path]/route.ts —, o problema é
// o ARQUIVO em si não ter posição de granule/duração que o navegador
// consiga usar pra calcular onde buscar). Reencodar com ffmpeg SEMPRE
// finaliza esse cabeçalho direito, resolvendo na raiz em vez de só mascarar
// sintoma (o "truque" em components/audio-player.tsx de forçar a duração
// buscando pro fim do arquivo continua existindo como rede de segurança,
// mas some de fato em áudio remuxado por aqui).
//
// Falha graciosamente: ffmpeg ausente/travado ou áudio corrompido devolve
// null, e quem chama grava o buffer ORIGINAL — o áudio chega com o bug de
// busca de sempre, mas a mensagem nunca deixa de ser salva por causa disto.
export async function remuxAudioForSeeking(buffer: Buffer): Promise<Buffer | null> {
  if (FFMPEG_BIN !== 'ffmpeg') {
    try {
      await fs.access(FFMPEG_BIN);
    } catch {
      console.error(`[attachment-storage] ffmpeg não encontrado em ${FFMPEG_BIN} — áudio salvo sem remux (busca pode não funcionar).`);
      return null;
    }
  }

  const tmpDir = os.tmpdir();
  const jobId = crypto.randomUUID();
  const inputPath = path.join(tmpDir, `remux-in-${jobId}`);
  const outputPath = path.join(tmpDir, `remux-out-${jobId}.ogg`);

  await fs.writeFile(inputPath, buffer);

  try {
    await new Promise<void>((resolve, reject) => {
      const ffmpeg = spawn(FFMPEG_BIN, [
        '-hide_banner', '-loglevel', 'error',
        '-y',
        '-i', inputPath,
        '-c:a', 'libopus',
        '-b:a', '32k',
        outputPath
      ]);
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        ffmpeg.kill('SIGKILL');
        reject(new Error(`ffmpeg excedeu ${REMUX_TIMEOUT_MS / 1000}s remuxando o áudio`));
      }, REMUX_TIMEOUT_MS);

      ffmpeg.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      ffmpeg.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      ffmpeg.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg saiu com código ${code}: ${stderr.slice(0, 500)}`));
      });
    });

    return await fs.readFile(outputPath);
  } catch (error) {
    console.error('[attachment-storage] Falha ao remuxar áudio, salvando original:', error);
    return null;
  } finally {
    await Promise.all([
      fs.unlink(inputPath).catch(() => {}),
      fs.unlink(outputPath).catch(() => {})
    ]);
  }
}

// ---------------------------------------------------------------------------
// Vídeo H.265 (HEVC) → H.264 (2026-11-25, pedido do usuário). Vídeo exportado
// de DVR/câmera costuma vir em HEVC, que o navegador só toca quando o
// computador tem decodificação por hardware pra ele (Firefox nunca toca): o
// mesmo anexo dava play numa máquina e não em outra (caso do #int-11253).
// H.264 toca em qualquer navegador. A conversão acontece AO GRAVAR, antes de
// a URL existir — assim nenhum navegador chega a guardar em cache a versão
// que não toca (o /api/files responde com cache "immutable").
//
// Só converte o que é HEVC de verdade (a checagem lê o cabeçalho, é rápida);
// outro vídeo passa direto. Uma conversão por vez e no máximo 2 threads: o
// ffmpeg é outro processo (não trava o Node), mas a VPS tem 4 núcleos e
// divide com Postgres e com o resto. Falhou, travou ou passou do tempo →
// devolve null e o arquivo ORIGINAL é gravado, como sempre foi.
const VIDEO_PROBE_TIMEOUT_MS = 15_000;
const VIDEO_TRANSCODE_TIMEOUT_MS = 5 * 60_000;
const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|mkv|webm|avi|3gp|hevc|h265)$/i;
let videoQueue: Promise<unknown> = Promise.resolve();

function runFfmpeg(args: string[], timeoutMs: number): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, args);
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      reject(new Error(`ffmpeg excedeu ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    proc.stderr.on('data', (chunk) => { if (stderr.length < 20_000) stderr += chunk.toString(); });
    proc.on('error', (err) => { if (settled) return; settled = true; clearTimeout(timer); reject(err); });
    proc.on('close', (code) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ code, stderr }); });
  });
}

export function isVideoUpload(mimeType: string, originalName?: string): boolean {
  return /^video\//i.test(mimeType || '') || (!!originalName && VIDEO_EXTENSIONS.test(originalName));
}

/** Converte HEVC para H.264 (MP4). Devolve null quando não é HEVC ou quando falha. */
export async function transcodeHevcVideoIfNeeded(buffer: Buffer): Promise<Buffer | null> {
  const job = videoQueue.then(() => transcodeHevcNow(buffer), () => transcodeHevcNow(buffer));
  videoQueue = job.catch(() => null);
  return job;
}

async function transcodeHevcNow(buffer: Buffer): Promise<Buffer | null> {
  if (FFMPEG_BIN !== 'ffmpeg') {
    try { await fs.access(FFMPEG_BIN); } catch { return null; }
  }
  const jobId = crypto.randomUUID();
  const inputPath = path.join(os.tmpdir(), `video-in-${jobId}`);
  const outputPath = path.join(os.tmpdir(), `video-out-${jobId}.mp4`);
  await fs.writeFile(inputPath, buffer);
  try {
    // Sem arquivo de saída o ffmpeg só lê o cabeçalho e lista os streams
    // (sai com código 1, o que é esperado aqui).
    const probe = await runFfmpeg(['-hide_banner', '-i', inputPath], VIDEO_PROBE_TIMEOUT_MS);
    if (!/Video:\s*hevc/i.test(probe.stderr)) return null;

    const started = Date.now();
    const encode = (withAudio: boolean) => runFfmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inputPath,
      '-map', '0:v:0', ...(withAudio ? ['-map', '0:a?'] : []),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
      ...(withAudio ? ['-c:a', 'aac', '-b:a', '96k'] : ['-an']),
      // moov no início: o player começa a tocar antes de baixar tudo.
      '-movflags', '+faststart',
      '-threads', '2',
      outputPath
    ], VIDEO_TRANSCODE_TIMEOUT_MS);

    let result = await encode(true);
    let audioDropped = false;
    if (result.code !== 0) {
      // Gravador de câmera/DVR costuma mandar uma trilha de áudio corrompida
      // (caso real do #int-11253: nenhum pacote AAC decodificável, e o ffmpeg
      // desiste do arquivo inteiro). Melhor o vídeo tocando sem som do que
      // não tocando: tenta de novo só com a imagem.
      result = await encode(false);
      audioDropped = true;
    }
    if (result.code !== 0) throw new Error(`ffmpeg saiu com código ${result.code}: ${result.stderr.slice(0, 500)}`);

    const out = await fs.readFile(outputPath);
    console.log(`[attachment-storage] vídeo HEVC convertido para H.264 em ${Date.now() - started} ms (${buffer.byteLength} → ${out.byteLength} bytes)${audioDropped ? ' — sem o áudio, que estava corrompido' : ''}`);
    return out;
  } catch (error) {
    console.error('[attachment-storage] Falha ao converter vídeo HEVC, salvando original:', error);
    return null;
  } finally {
    await Promise.all([fs.unlink(inputPath).catch(() => {}), fs.unlink(outputPath).catch(() => {})]);
  }
}

// Extensão a partir do MIME, com fallback pelo nome original. Só é usada pra
// deixar o arquivo reconhecível em disco — quem manda no Content-Type servido
// é o `type` guardado no JSON do anexo.
function extensionFor(mime: string, originalName?: string): string {
  const fromName = originalName ? path.extname(originalName).replace('.', '') : '';
  if (fromName && /^[a-z0-9]{1,8}$/i.test(fromName)) return fromName.toLowerCase();
  const subtype = mime.split('/')[1]?.split(';')[0] || 'bin';
  const cleaned = subtype.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  return cleaned || 'bin';
}

export interface StoredFile {
  // Caminho relativo dentro de ATTACHMENTS_DIR (ex.: '2026/12/<uuid>/Relatório.pdf').
  relativePath: string;
  // URL pública (autenticada) do ARQUIVO ORIGINAL, byte a byte como chegou.
  url: string;
  size: number;
  // URL de uma cópia só para tocar no navegador, quando o original não toca
  // (vídeo H.265, áudio de voz sem posição de busca). Ausente = toca o original.
  playbackUrl?: string;
}

// Nome original como nome de arquivo em disco: tira só o que nenhum sistema
// de arquivos aceita (separadores, caracteres de controle, \/:*?"<>|) e
// limita o tamanho preservando a extensão. Sem nome (mídia do WhatsApp que
// chega sem nome, imagem colada): "arquivo.<ext do tipo>".
function safeOriginalFileName(originalName: string | undefined, mimeType: string): string {
  let name = (originalName || '').split(/[\\/]/).pop() || '';
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').normalize('NFC');
  if (!name || name === '.' || name === '..') {
    name = /octet-stream/i.test(mimeType) ? 'arquivo.bin' : `arquivo.${extensionFor(mimeType)}`;
  }
  // 200 bytes deixa folga no limite de 255 dos sistemas de arquivos (UTF-8:
  // acento ocupa 2 bytes). Corta o nome, nunca a extensão.
  if (Buffer.byteLength(name) > 200) {
    const ext = path.extname(name).slice(0, 16);
    let base = name.slice(0, name.length - ext.length);
    while (Buffer.byteLength(base + ext) > 200) base = base.slice(0, -1);
    name = base + ext;
  }
  return name;
}

function urlFor(relativePath: string): string {
  return ATTACHMENT_URL_PREFIX + relativePath.split('/').map(encodeURIComponent).join('/');
}

/**
 * Caminho em disco a partir da URL de um anexo (/api/files/...). Os anexos
 * gravados desde 2026-12-04 têm o NOME ORIGINAL na URL, codificado (espaço,
 * acento) — quem lê o arquivo pelo caminho precisa decodificar. URL antiga
 * (uuid.ext) passa igual. Devolve null se não for URL de anexo em disco.
 */
export function attachmentPathFromUrl(url: string | null | undefined): string | null {
  if (!url || !url.startsWith(ATTACHMENT_URL_PREFIX)) return null;
  const raw = url.slice(ATTACHMENT_URL_PREFIX.length).split(/[?#]/)[0];
  try {
    return raw.split('/').map(decodeURIComponent).join('/');
  } catch {
    return raw;
  }
}

// Grava o binário e devolve a URL. Particionado por ano/mês pra nenhum
// diretório acumular dezenas de milhares de entradas — ls/backup em diretório
// gigante é dolorido em qualquer filesystem.
//
// ORIGINAL INTACTO, COM O NOME ORIGINAL (2026-12-04, pedido do usuário):
// antes o arquivo virava "<uuid>.<ext>" e o vídeo H.265 era SUBSTITUÍDO pela
// versão H.264 (e o áudio de voz do Pyvon pela versão reencodada) — quem
// baixava recebia outro nome e, nesses casos, outro arquivo, o que atrapalhava
// análise (metadados do DVR, por exemplo). Agora cada envio ganha uma pasta
// "<ano>/<mês>/<uuid>/" (o uuid evita colisão de nomes iguais e mantém o
// caminho impossível de adivinhar) com o arquivo exatamente como chegou, com
// o nome original; a cópia para tocar no navegador, quando precisa, fica na
// mesma pasta como "reproducao.<ext>" e só os players a usam (playbackUrl).
// O Content-Disposition de /api/files usa o nome do arquivo em disco, então o
// download sai com o nome original sem nenhum parâmetro extra.
export async function storeAttachmentBuffer(
  buffer: Buffer,
  mimeType: string,
  originalName?: string,
  opts?: { playbackBuffer?: Buffer | null; playbackExt?: string }
): Promise<StoredFile> {
  const now = new Date();
  const folder = [String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), crypto.randomUUID()].join('/');
  const absoluteDir = path.join(getAttachmentsDir(), ...folder.split('/'));
  await fs.mkdir(absoluteDir, { recursive: true });

  const fileName = safeOriginalFileName(originalName, mimeType);
  await fs.writeFile(path.join(absoluteDir, fileName), buffer);
  const relativePath = `${folder}/${fileName}`;

  // Cópia para tocar: a que o chamador já tem (áudio do Pyvon) ou a conversão
  // de vídeo H.265 (ver transcodeHevcVideoIfNeeded). Falha aqui nunca derruba
  // o envio: sem cópia, o player usa o original, como antes.
  let playbackBuffer = opts?.playbackBuffer || null;
  let playbackExt = opts?.playbackExt || '';
  if (!playbackBuffer && isVideoUpload(mimeType, originalName)) {
    playbackBuffer = await transcodeHevcVideoIfNeeded(buffer);
    playbackExt = 'mp4';
  }
  let playbackUrl: string | undefined;
  if (playbackBuffer && playbackExt) {
    try {
      const playbackName = `reproducao.${playbackExt}`;
      // Arquivo original que já se chama "reproducao.<ext>" não é sobrescrito.
      if (playbackName !== fileName) {
        await fs.writeFile(path.join(absoluteDir, playbackName), playbackBuffer);
        playbackUrl = urlFor(`${folder}/${playbackName}`);
      }
    } catch (error) {
      console.error('[attachment-storage] Falha ao gravar a cópia de reprodução, segue só com o original:', error);
    }
  }

  return { relativePath, url: urlFor(relativePath), size: buffer.byteLength, playbackUrl };
}

/**
 * Foto de perfil em ARQUIVO, não mais em base64 dentro de profiles.avatar_url
 * (2026-11-12, economia de espaço: eram ~65 MB de fotos no banco, que também
 * pesavam todo dump/backup).
 *
 * O nome do arquivo é o hash do CONTEÚDO (`avatars/<sha1>.<ext>`), não um
 * uuid como nos anexos: a sincronização do Bitrix24 baixa a foto de todo
 * mundo de novo a cada execução e o perfil pode ser salvo várias vezes com a
 * mesma foto — com nome aleatório cada uma dessas vezes deixaria uma cópia
 * órfã no disco. Mesmo conteúdo = mesmo arquivo, gravado uma vez só.
 *
 * Devolve a URL (/api/files/avatars/...) ou null se o valor não for uma
 * imagem em `data:` URL. Quem lê continua sendo /api/users/<id>/avatar.
 */
export async function storeAvatarDataUrl(dataUrl: string | null | undefined): Promise<string | null> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
  const parsed = parseDataUrl(dataUrl);
  if (!parsed || parsed.buffer.byteLength === 0) return null;
  const hash = crypto.createHash('sha1').update(parsed.buffer).digest('hex');
  const relativePath = `avatars/${hash}.${extensionFor(parsed.mimeType)}`;
  const absolute = path.join(getAttachmentsDir(), 'avatars', `${hash}.${extensionFor(parsed.mimeType)}`);
  try {
    await fs.access(absolute);
  } catch {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, parsed.buffer);
  }
  return `${ATTACHMENT_URL_PREFIX}${relativePath}`;
}

export function parseDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string } | null {
  if (!dataUrl?.startsWith('data:')) return null;
  const commaIndex = dataUrl.indexOf(',');
  if (commaIndex < 0) return null;
  const header = dataUrl.slice(5, commaIndex);
  const payload = dataUrl.slice(commaIndex + 1);
  const isBase64 = /;base64/i.test(header);
  const mimeType = header.split(';')[0] || 'application/octet-stream';
  const buffer = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf-8');
  return { buffer, mimeType };
}

// Converte um anexo que chegou como `data:` URL num anexo apontando pro disco.
// Anexo que já veio com URL (http, /api/files/...) passa direto — a função é
// idempotente de propósito, pra poder ser chamada em qualquer ponto de escrita
// sem o chamador precisar saber a procedência do anexo.
export async function persistAttachment(attachment: Attachment): Promise<Attachment> {
  const parsed = attachment?.url ? parseDataUrl(attachment.url) : null;
  if (!parsed) return attachment;

  const stored = await storeAttachmentBuffer(parsed.buffer, parsed.mimeType, attachment.name);
  return {
    ...attachment,
    url: stored.url,
    ...(stored.playbackUrl ? { playbackUrl: stored.playbackUrl } : {}),
    type: attachment.type || parsed.mimeType,
    size: attachment.size || stored.size
  };
}

// Versão em lote, tolerante a falha: se a gravação de UM anexo falhar, ele
// continua como `data:` URL (comportamento antigo) em vez de a mensagem
// inteira não ser enviada. Perder o anexo seria pior do que o banco crescer.
export async function persistAttachments(attachments?: Attachment[] | null): Promise<Attachment[]> {
  if (!attachments?.length) return attachments || [];
  return Promise.all(
    attachments.map(async attachment => {
      try {
        return await persistAttachment(attachment);
      } catch (err) {
        console.error('[attachment-storage] Falha ao gravar anexo em disco, mantendo inline:', err);
        return attachment;
      }
    })
  );
}

// <img src="data:image/...;base64,..."> DENTRO de um texto rico (descrição de
// chamado/ticket interno, nota) — o atributo src com a imagem embutida.
// Alcance limitado antes do src (`{0,2000}`) pra regex nunca varrer o texto
// inteiro a partir de um "<img" sem fechamento.
const INLINE_DATA_IMAGE_RE = /(<img\b[^>]{0,2000}?\bsrc\s*=\s*)(["'])(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*)\2/gi;

/**
 * Tira imagens embutidas em base64 de um HTML de texto rico, gravando cada uma
 * no volume de anexos e trocando o src pelo link (/api/files/...). Achado em
 * 2026-11-11: uma imagem colada numa nota de ticket interno ficou gravada como
 * 448 mil caracteres de base64 DENTRO do texto e travou o servidor de produção
 * em 100% de CPU (no indexador de embeddings, removido em 2026-12-04). Na
 * varredura do mesmo dia havia ainda 50 descrições de chamado (25,8 MB) e 4 de
 * ticket interno no mesmo formato. O editor (components/rich-editor.tsx) já
 * envia a imagem como arquivo, mas isto cobre o resto: HTML colado de outro
 * site/app com imagem embutida, aba com a versão antiga aberta, integração.
 *
 * Mesmas garantias de persistAttachments: idempotente (texto sem data: passa
 * igual) e tolerante a falha (se a gravação de UMA imagem falhar, ela fica
 * inline como antes — perder a imagem seria pior que o banco crescer).
 */
export async function externalizeInlineImages<T extends string | null | undefined>(html: T): Promise<T> {
  if (typeof html !== 'string' || !html.includes('data:image/')) return html;

  const matches = [...html.matchAll(INLINE_DATA_IMAGE_RE)];
  if (matches.length === 0) return html;

  let result = '';
  let cursor = 0;
  for (const m of matches) {
    const [whole, prefix, quote, dataUrl] = m;
    const start = m.index ?? 0;
    result += html.slice(cursor, start);
    let replacement = whole;
    try {
      const parsed = parseDataUrl(dataUrl.replace(/\s+/g, ''));
      if (parsed && parsed.buffer.byteLength > 0) {
        const stored = await storeAttachmentBuffer(parsed.buffer, parsed.mimeType, `imagem-colada.${extensionFor(parsed.mimeType)}`);
        replacement = `${prefix}${quote}${stored.url}${quote}`;
      }
    } catch (err) {
      console.error('[attachment-storage] Falha ao gravar imagem embutida no texto, mantendo inline:', err);
    }
    result += replacement;
    cursor = start + whole.length;
  }
  result += html.slice(cursor);
  return result as T;
}

// Mesma conversão, mas sobre um registro cru de tabela (as duas formas que o
// projeto usa: coluna `attachments_data` e `metadata.attachments`). Existe pro
// tradutor do shim Supabase (app/api/compat/supabase/route.ts), por onde ainda
// passam escritas antigas — ex.: mensagem de ticket interno em
// lib/services/ticket-service.ts. Sem isso essas rotas continuariam gravando
// base64 no banco, e o ganho da migração seria parcial.
export async function persistAttachmentsInRecord<T extends Record<string, any>>(record: T): Promise<T> {
  if (!record || typeof record !== 'object') return record;
  let result = record;

  if (Array.isArray(result.attachments_data)) {
    result = { ...result, attachments_data: await persistAttachments(result.attachments_data) };
  }
  if (result.metadata && typeof result.metadata === 'object' && Array.isArray(result.metadata.attachments)) {
    result = {
      ...result,
      metadata: { ...result.metadata, attachments: await persistAttachments(result.metadata.attachments) }
    };
  }
  return result;
}

// Resolve um caminho vindo da URL para um caminho absoluto dentro do
// diretório de anexos. Devolve null pra qualquer tentativa de sair dele
// ('../../etc/passwd'), que é o risco clássico de servir arquivo por path na
// URL — a checagem é feita depois de resolver, não por blacklist de '..'.
export function resolveAttachmentPath(relativePath: string): string | null {
  const root = path.resolve(getAttachmentsDir());
  const absolute = path.resolve(root, relativePath);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return null;
  return absolute;
}

/**
 * Tamanho do arquivo no disco, sem carregar o conteúdo — quem serve o anexo
 * por streaming, com suporte a Range (ver app/api/files/[...path]/route.ts),
 * precisa saber o tamanho total ANTES de decidir o trecho a devolver.
 */
export async function statAttachmentFile(relativePath: string): Promise<{ absolutePath: string; size: number } | null> {
  const absolute = resolveAttachmentPath(relativePath);
  if (!absolute) return null;
  try {
    const stats = await fs.stat(absolute);
    return { absolutePath: absolute, size: stats.size };
  } catch {
    return null;
  }
}

export async function readAttachmentFile(relativePath: string): Promise<Buffer | null> {
  const absolute = resolveAttachmentPath(relativePath);
  if (!absolute) return null;
  try {
    return await fs.readFile(absolute);
  } catch {
    return null;
  }
}
