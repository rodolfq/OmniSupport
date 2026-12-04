// Processo separado da transcrição de áudio (Whisper) — 2026-12-04.
//
// Por que existe: o Whisper rodava DENTRO do processo da aplicação. Parte do
// trabalho dele (preparar o áudio, montar o espectrograma, o laço de geração
// de texto) é JavaScript puro e ocupava a única thread que atende TODAS as
// requisições. Em produção, num áudio de ~90 s o processo ficou travado por
// 8,8 s (monitor [event-loop], 2026-12-04 13:40 UTC) — bem na hora em que o
// Pyvon tentava baixar esse mesmo áudio para entregá-lo no WhatsApp: ele
// recebia zero bytes, desistia, e o envio aparecia como "não enviada".
//
// Aqui o modelo roda num processo à parte (child_process.fork, aberto por
// lib/services/transcription-service.ts), que fica no ar e carrega o modelo
// uma vez só. Recebe pela IPC o caminho de um arquivo PCM 16 kHz mono s16le
// (o ffmpeg já converteu) e devolve { id, text } | { id, silent } | { id, error }.
// O áudio NUNCA passa pela IPC (seriam milhões de números em JSON).
//
// Arquivo .mjs fora do bundle do Next de propósito: vai para a imagem pelo
// COPY de scripts/ no Dockerfile e resolve @huggingface/transformers no
// node_modules da própria aplicação.

import { readFile } from 'fs/promises';

// Abaixo desse RMS (~-48 dBFS) o áudio é silêncio: nem roda o Whisper, que
// tende a "alucinar" em cima disso.
const SILENCE_RMS_THRESHOLD = 0.004;

let transcriberPromise = null;

function getTranscriber({ model, cacheDir, threads }) {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = cacheDir;
      return pipeline('automatic-speech-recognition', model, {
        dtype: 'q8',
        session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
      });
    })();
    // Falha ao carregar o modelo não pode ficar "presa": a próxima tenta de novo.
    transcriberPromise.catch(() => { transcriberPromise = null; });
  }
  return transcriberPromise;
}

async function handle(msg) {
  const pcm = await readFile(msg.pcmPath);
  const samples = new Float32Array(Math.floor(pcm.length / 2));
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = pcm.readInt16LE(i * 2) / 32768;
    samples[i] = v;
    sumSquares += v * v;
  }
  if (samples.length === 0 || Math.sqrt(sumSquares / samples.length) < SILENCE_RMS_THRESHOLD) {
    return { silent: true };
  }
  const transcriber = await getTranscriber(msg);
  const result = await transcriber(samples, {
    language: 'portuguese',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  const text = (Array.isArray(result) ? result[0]?.text : result?.text)?.trim() || '';
  return { text };
}

process.on('message', (msg) => {
  if (!msg || msg.type !== 'transcribe') return;
  handle(msg)
    .then((out) => process.send?.({ id: msg.id, ...out }))
    .catch((err) => process.send?.({ id: msg.id, error: err?.message || String(err) }));
});

// O pai morreu (reinício do container, por exemplo): não ficar órfão.
process.on('disconnect', () => process.exit(0));
