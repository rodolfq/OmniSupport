import { spawn, fork, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import ffmpegPath from 'ffmpeg-static';
import { query } from '@/lib/db';
import { emitChatEvent, excludeActiveViewers } from '@/lib/chat-events';
import { getTeamUserIds } from '@/lib/services/notification-recipients';
import { notifyUser } from '@/lib/services/push-service';
import type { Attachment } from '@/lib/types';
import { attachmentPathFromUrl, parseDataUrl, readAttachmentFile } from '@/lib/services/attachment-storage';

// Transcrição de áudio 100% local (Whisper open-source rodando no próprio
// servidor via @huggingface/transformers + onnxruntime), sem API paga nem
// gasto por uso — só o processamento da própria máquina. Desligada por
// padrão (ENABLE_AUDIO_TRANSCRIPTION) porque depende de baixar um modelo
// (~150MB na primeira transcrição) e rodar um binário de ffmpeg. No container
// o download vai pro volume `models` (HF_HOME=/data/models); sem esse volume
// cada restart rebaixa o modelo inteiro.
const ENABLED = process.env.ENABLE_AUDIO_TRANSCRIPTION === 'true';
const MODEL_NAME = process.env.TRANSCRIPTION_MODEL || 'Xenova/whisper-base';
// HF_HOME quando
// existir (volume `models` no container), ./.cache fora dele. O caminho fixo
// em process.cwd() falhava com EACCES dentro do container e ainda perdia o
// download a cada restart, por não estar em volume.
const CACHE_DIR = process.env.HF_HOME
  ? path.join(process.env.HF_HOME, 'transcription-models')
  : path.resolve(process.cwd(), '.cache', 'transcription-models');

// Mensagem devolvida (em vez de null/erro) quando o áudio está mudo/vazio ou
// quando o Whisper "alucina" em cima de silêncio/ruído — problema conhecido
// do modelo, que sem fala real para transcrever entra em loop repetindo a
// mesma frase curta centenas de vezes. Ambos os casos são tratados como
// "sem fala identificada" em vez de mostrar o texto em loop ou um erro.
const NO_SPEECH_TEXT = '[Áudio sem fala identificada]';

// A checagem de silêncio (RMS abaixo de ~-48 dBFS: nem roda o Whisper) mora
// em scripts/transcription-worker.mjs, junto com a leitura do PCM.

// Heurística para detectar o loop de alucinação do Whisper: quando o texto
// tem muitas palavras mas pouquíssimas são únicas (ex.: "o que é" repetido
// 80 vezes), é sinal de que não havia fala real para transcrever.
const MIN_UNIQUE_WORD_RATIO = 0.2;

// Teto de duração: acima disso o ffmpeg simplesmente para de decodificar
// (-t), então um áudio de 20min só vira 10min de PCM — bounded o pior caso
// de tempo de processamento (a fila só roda 1 transcrição por vez) sem
// rejeitar o áudio inteiro.
const MAX_DURATION_SECONDS = 600; // 10 minutos

// A decodificação normalmente leva segundos, não minutos — se passar disso é
// sinal de arquivo corrompido/travado, não de áudio longo (esse caso já é
// limitado pelo MAX_DURATION_SECONDS acima).
const FFMPEG_TIMEOUT_MS = 60_000;

// Orçamento de tempo pra inferência do Whisper: uma base generosa (cobre
// baixar/carregar o modelo na primeíssima transcrição do servidor) mais uma
// margem por segundo de áudio já limitado pelo teto de duração.
const TRANSCRIBE_BASE_TIMEOUT_MS = 300_000; // 5 minutos
const TRANSCRIBE_PER_SECOND_BUDGET_MS = 4_000;

function looksLikeHallucinatedLoop(text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 20) return false;
  const uniqueWords = new Set(words);
  return uniqueWords.size / words.length < MIN_UNIQUE_WORD_RATIO;
}

export function isTranscriptionEnabled(): boolean {
  return ENABLED;
}

export function isAudioAttachment(attachment: Pick<Attachment, 'type' | 'name' | 'url'>): boolean {
  return !!attachment.type?.startsWith('audio/') || /\.(webm|ogg|opus|mp3|m4a|wav|aac)$/i.test(attachment.name || attachment.url || '');
}

// Fila simples com no máximo 1 transcrição rodando por vez — CPU-bound e sem
// GPU, então processar várias ao mesmo tempo só disputaria os mesmos núcleos
// e deixaria o resto do servidor mais lento. Chamadas extras esperam a vez.
let queueTail: Promise<unknown> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = queueTail.catch(() => {}).then(job);
  queueTail = run.catch(() => {});
  return run;
}

// Threads do onnxruntime (2026-11-18, lentidão em produção): sem limite cada
// sessão usa TODOS os núcleos da máquina, disputando CPU com o próprio Node
// (que atende todas as requisições numa thread só) e com o Postgres, que roda
// na mesma VPS. Com 1 thread a inferência demora um pouco mais, mas nunca
// tira a máquina do resto da aplicação. Ajustável por env (ML_THREADS).
const ML_THREADS = Math.max(1, Number(process.env.ML_THREADS) || 1);

// O Whisper roda num PROCESSO SEPARADO (scripts/transcription-worker.mjs),
// desde 2026-12-04. Dentro do processo da aplicação, parte do trabalho dele é
// JavaScript puro e travava a única thread que atende todas as requisições —
// em produção, 8,8 s parado num áudio de ~90 s, exatamente quando o Pyvon
// tentava baixar esse áudio para mandar ao cliente (recebia zero bytes,
// desistia, e a mensagem aparecia "não enviada"). O processo fica no ar e
// carrega o modelo uma vez; estourou o prazo, é encerrado de verdade (antes a
// inferência seguia rodando sem como cancelar) e outro sobe no próximo áudio.
// A fila (enqueue) continua: 1 transcrição por vez.
const WORKER_SCRIPT = path.join(process.cwd(), 'scripts', 'transcription-worker.mjs');

type WorkerReply = { id: string; text?: string; silent?: boolean; error?: string };
let worker: ChildProcess | null = null;
const pending = new Map<string, { resolve: (r: WorkerReply) => void; reject: (e: Error) => void }>();

function getWorker(): ChildProcess {
  if (worker && worker.connected) return worker;
  const child = fork(WORKER_SCRIPT, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: process.env });
  child.on('message', (msg: WorkerReply) => {
    const entry = msg?.id ? pending.get(msg.id) : undefined;
    if (!entry) return;
    pending.delete(msg.id);
    entry.resolve(msg);
  });
  child.on('exit', (code, signal) => {
    if (worker === child) worker = null;
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.reject(new Error(`Processo de transcrição encerrou (${signal || `código ${code}`})`));
    }
  });
  child.on('error', (err) => console.error('[transcription] Erro no processo de transcrição:', err));
  worker = child;
  return child;
}

function transcribeInWorker(pcmPath: string, timeoutMs: number): Promise<WorkerReply> {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const child = getWorker();
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      child.kill('SIGKILL'); // cancela de verdade; o próximo áudio sobe outro processo
      reject(new Error(`Transcrição excedeu ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (r) => { clearTimeout(timer); resolve(r); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.send({ type: 'transcribe', id, pcmPath, model: MODEL_NAME, cacheDir: CACHE_DIR, threads: ML_THREADS });
  });
}

// ---------------------------------------------------------------- Gemini
// Provedor da transcrição (2026-12-04, pedido do usuário: "as transcrições são
// horríveis" com o Whisper local; o Radar, outra aplicação da empresa, usa o
// Gemini e fica bom). TRANSCRIPTION_PROVIDER=gemini|local; sem a variável,
// usa o Gemini quando há GEMINI_API_KEY e o Whisper local quando não há.
// ENABLE_AUDIO_TRANSCRIPTION continua sendo o liga/desliga geral.
// ATENÇÃO: com o Gemini, o áudio (de clientes inclusive) é enviado ao Google.
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_TRANSCRIPTION_MODEL || 'gemini-2.5-flash';
const PROVIDER: 'gemini' | 'local' =
  process.env.TRANSCRIPTION_PROVIDER === 'local' ? 'local'
    : process.env.TRANSCRIPTION_PROVIDER === 'gemini' || GEMINI_API_KEY ? 'gemini'
      : 'local';
const GEMINI_TIMEOUT_MS = 120_000;
// O que o modelo responde quando não há fala — vira NO_SPEECH_TEXT.
const GEMINI_NO_SPEECH = '[SEM_FALA]';
const GEMINI_PROMPT = [
  'Transcreva este áudio fielmente, palavra por palavra, em português do Brasil.',
  'É um atendimento de suporte técnico (rastreamento veicular, câmeras, DVR, aplicativo). Mantenha nomes, números, placas e termos técnicos como foram falados.',
  'Não resuma, não traduza, não corrija o que a pessoa disse e não acrescente comentários.',
  'Responda somente com o texto transcrito, sem marcação de tempo nem identificação de quem fala.',
  `Se não houver fala (silêncio, ruído ou só música), responda exatamente ${GEMINI_NO_SPEECH}.`,
].join(' ');

async function transcribeWithGemini(ogg: Buffer): Promise<string> {
  if (!GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY não está definida — configure a chave no .env ou use TRANSCRIPTION_PROVIDER=local.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`,
      {
        method: 'POST',
        // Chave no cabeçalho, não na URL: URL costuma ir parar em log.
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: GEMINI_PROMPT },
              { inline_data: { mime_type: 'audio/ogg', data: ogg.toString('base64') } },
            ],
          }],
          generationConfig: { temperature: 0 },
        }),
      }
    );
    const body: any = await res.json().catch(() => null);
    if (!res.ok) {
      const reason = body?.error?.message || `HTTP ${res.status}`;
      throw new Error(`Gemini (HTTP ${res.status}): ${reason}`);
    }
    const parts: any[] = body?.candidates?.[0]?.content?.parts || [];
    const text = parts.map(p => p?.text || '').join('').trim();
    if (!text) {
      const why = body?.candidates?.[0]?.finishReason || body?.promptFeedback?.blockReason || 'resposta vazia';
      throw new Error(`Gemini não devolveu texto (${why})`);
    }
    return text;
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error(`Gemini excedeu ${GEMINI_TIMEOUT_MS / 1000}s transcrevendo o áudio`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// Lê o áudio de onde ele estiver: anexo novo mora em disco (/api/files/...,
// ver lib/services/attachment-storage.ts), anexo antigo ainda é data: URL no
// banco enquanto a migração não passa por ele.
async function loadAudioBuffer(url: string): Promise<Buffer> {
  const parsed = parseDataUrl(url);
  if (parsed) return parsed.buffer;

  if (attachmentPathFromUrl(url)) {
    const buffer = await readAttachmentFile(attachmentPathFromUrl(url)!);
    if (buffer) return buffer;
    throw new Error('Arquivo de áudio não encontrado no volume de anexos');
  }

  throw new Error('URL de áudio inválida (esperado data: URL ou anexo em disco)');
}

// Decodifica um áudio (qualquer formato que o ffmpeg entenda — wav do gravador
// do widget, ogg/opus do WhatsApp, etc.) para PCM float32 mono 16kHz, o
// formato que o Whisper espera. Usa arquivos temporários em vez de pipe porque
// o ffmpeg-static no Windows lida melhor com arquivo do que com stdin/stdout
// binário.
// Caminho do ffmpeg. FFMPEG_PATH primeiro (escape para quem já tem o binário
// no sistema), depois o do ffmpeg-static, e por último o PATH.
const FFMPEG_BIN = process.env.FFMPEG_PATH || (ffmpegPath as unknown as string) || 'ffmpeg';

// Converte o áudio com o ffmpeg e devolve o CAMINHO do arquivo gerado (quem
// chama apaga depois). 'pcm' = PCM 16 kHz mono s16le, para o Whisper local;
// 'ogg' = OGG/Opus 16 kHz mono 24 kbps, para o Gemini (10 min ≈ 1,8 MB, cabe
// inteiro na requisição).
async function convertAudio(audioUrl: string, format: 'pcm' | 'ogg'): Promise<string> {
  const buffer = await loadAudioBuffer(audioUrl);

  // Falta do binário é erro de EMPACOTAMENTO, não do áudio: o ENOENT cru
  // ("spawn .../ffmpeg ENOENT") chegava ao usuário como "não foi possível
  // transcrever", que manda procurar no lugar errado. Ver a cópia explícita do
  // binário no Dockerfile — o tracing do standalone não o leva sozinho.
  if (FFMPEG_BIN !== 'ffmpeg') {
    try {
      await fs.access(FFMPEG_BIN);
    } catch {
      throw new Error(
        `ffmpeg não encontrado em ${FFMPEG_BIN} — o binário do ffmpeg-static não foi para a imagem. ` +
        'Reconstrua a imagem (docker compose up -d --build) ou aponte FFMPEG_PATH para um ffmpeg instalado.'
      );
    }
  }

  const tmpDir = os.tmpdir();
  const jobId = randomUUID();
  const inputPath = path.join(tmpDir, `transcribe-in-${jobId}`);
  const outputPath = path.join(tmpDir, `transcribe-out-${jobId}.${format}`);

  await fs.writeFile(inputPath, buffer);

  try {
    await new Promise<void>((resolve, reject) => {
      const ffmpeg = spawn(FFMPEG_BIN, [
        '-hide_banner', '-loglevel', 'error',
        '-y',
        '-i', inputPath,
        '-t', String(MAX_DURATION_SECONDS),
        '-ar', '16000',
        '-ac', '1',
        ...(format === 'pcm' ? ['-f', 's16le'] : ['-c:a', 'libopus', '-b:a', '24k']),
        outputPath
      ]);
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        ffmpeg.kill('SIGKILL');
        reject(new Error(`ffmpeg excedeu ${FFMPEG_TIMEOUT_MS / 1000}s decodificando o áudio (processo encerrado)`));
      }, FFMPEG_TIMEOUT_MS);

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

    return outputPath;
  } catch (error) {
    await fs.unlink(outputPath).catch(() => {});
    throw error;
  } finally {
    await fs.unlink(inputPath).catch(() => {});
  }
}

// Transcreve um áudio (URL do anexo: /api/files/... em disco, ou data: URL
// legado) e devolve o texto, ou null se a transcrição estiver desligada.
// Diferente de antes, um erro real (ffmpeg travado, timeout na inferência,
// etc.) agora é relançado em vez de virar `null` silencioso — quem chama
// (transcribeMessageAudio) decide como alertar.
export async function transcribeAudio(audioUrl: string): Promise<string | null> {
  if (!ENABLED) return null;

  return enqueue(async () => {
    if (PROVIDER === 'gemini') {
      const oggPath = await convertAudio(audioUrl, 'ogg');
      try {
        const text = await transcribeWithGemini(await fs.readFile(oggPath));
        if (!text || text === GEMINI_NO_SPEECH) return NO_SPEECH_TEXT;
        return looksLikeHallucinatedLoop(text) ? NO_SPEECH_TEXT : text;
      } finally {
        await fs.unlink(oggPath).catch(() => {});
      }
    }

    const pcmPath = await convertAudio(audioUrl, 'pcm');
    try {
      // 16 kHz × 2 bytes por amostra.
      const durationSeconds = (await fs.stat(pcmPath)).size / 32000;
      const inferenceTimeoutMs = TRANSCRIBE_BASE_TIMEOUT_MS + durationSeconds * TRANSCRIBE_PER_SECOND_BUDGET_MS;
      const reply = await transcribeInWorker(pcmPath, inferenceTimeoutMs);
      if (reply.error) throw new Error(reply.error);
      if (reply.silent) return NO_SPEECH_TEXT;
      const text = reply.text?.trim();
      if (!text) return null;
      return looksLikeHallucinatedLoop(text) ? NO_SPEECH_TEXT : text;
    } finally {
      await fs.unlink(pcmPath).catch(() => {});
    }
  });
}

// Avisa a equipe (push) quando uma transcrição falha de verdade (erro ou
// timeout — nunca pra "desligado" ou "sem fala identificada", que não são
// falhas). Quem já está com essa conversa aberta agora recebe o aviso via
// SSE (transcription-error, ver emitChatEvent logo abaixo) e fica de fora do
// push — mesma regra de excludeActiveViewers já usada pras notificações de
// mensagem nova.
async function alertTranscriptionFailure(params: {
  sessionId: string;
  messageId: string;
  attachment: Attachment;
  error: unknown;
}) {
  try {
    const { sessionId, messageId, attachment, error } = params;
    const reason = error instanceof Error ? error.message : 'Erro desconhecido';
    const teamIds = await getTeamUserIds();
    const toNotify = await excludeActiveViewers(sessionId, teamIds);
    await Promise.all(toNotify.map(id => notifyUser(id, {
      title: 'Falha ao transcrever áudio',
      body: `"${attachment.name || 'áudio'}" não pôde ser transcrito: ${reason}`,
      url: `/chat?chat=${sessionId}`,
      tag: `transcription_error:${messageId}:${attachment.id}`
    })));
  } catch (err) {
    console.error('[transcription-service] Falha ao enviar alerta de erro de transcrição:', err);
  }
}

// Ponto de integração: transcreve o anexo de áudio de uma mensagem já salva,
// grava o texto de volta no metadata (mesmo anexo, campo `transcription`) e
// avisa quem estiver com a conversa aberta agora via SSE. Disparado
// automaticamente logo após qualquer mensagem de áudio ser salva (ver
// app/api/chats/route.ts ação `push-message` e
// lib/services/whatsapp-service.ts `processIncomingMessage`) — o botão
// "Transcrever" no player de áudio (chat-widget.tsx) chama a mesma função
// como fallback manual, caso a automática não tenha rodado ou tenha falhado.
// Devolve o texto pra quem chamou poder responder na hora, sem precisar
// esperar o SSE.
export async function transcribeMessageAudio(params: {
  messageId: string;
  sessionId: string;
  attachment: Attachment;
  /**
   * Relança o erro em vez de devolver null. Usado pelo botão "Transcrever":
   * ali existe alguém esperando resposta na tela, e um null vira sempre a
   * mesma frase genérica ("não foi possível transcrever"), que esconde a causa
   * real — o ffmpeg ausente na imagem passou despercebido exatamente assim.
   * O disparo automático continua com null: não há a quem responder, e o
   * alerta por push/SSE já cobre o caso.
   */
  throwOnError?: boolean;
}): Promise<string | null> {
  if (!ENABLED) return null;
  const { messageId, sessionId, attachment } = params;
  if (!isAudioAttachment(attachment) || !attachment.url) return null;

  let text: string | null;
  try {
    text = await transcribeAudio(attachment.url);
  } catch (err) {
    console.error('[transcription-service] Falha ao transcrever áudio:', err);
    emitChatEvent(sessionId, { type: 'transcription-error', sessionId, messageId, attachmentId: attachment.id });
    await alertTranscriptionFailure({ sessionId, messageId, attachment, error: err });
    if (params.throwOnError) throw err;
    return null;
  }
  if (!text) return null;

  try {
    const res = await query('SELECT metadata FROM public.chat_messages WHERE id = $1', [messageId]);
    const row = res.rows[0];
    if (!row) return text;

    const metadata = row.metadata || {};
    const attachments: Attachment[] = metadata.attachments || [];
    const updatedAttachments = attachments.map(a => a.id === attachment.id ? { ...a, transcription: text } : a);

    await query('UPDATE public.chat_messages SET metadata = $1 WHERE id = $2', [
      JSON.stringify({ ...metadata, attachments: updatedAttachments }),
      messageId
    ]);

    emitChatEvent(sessionId, {
      type: 'transcription',
      sessionId,
      messageId,
      attachmentId: attachment.id,
      transcription: text
    });

    return text;
  } catch (err) {
    console.error('[transcription-service] Falha ao salvar transcrição:', err);
    return text;
  }
}
