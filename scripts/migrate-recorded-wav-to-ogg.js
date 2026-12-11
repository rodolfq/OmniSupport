#!/usr/bin/env node
/**
 * Converte as gravações de voz ANTIGAS do widget de chat (WAV sem compressão,
 * ~6 MB/min) para OGG/Opus 32 kbps — 2026-12-08, economia de espaço na VPS:
 * eram 540 arquivos / ~2 GB no volume de anexos. Desde 2026-12-04 a gravação
 * nova já é convertida no upload (`recordedAudio=1`), então isto só cuida do
 * passado.
 *
 * Só mexe em GRAVAÇÃO do próprio widget (nome `audio-<timestamp>.wav`, gerado
 * por components/chat-widget.tsx). Arquivo .wav que alguém ANEXOU fica como
 * veio — regra do "anexo original" (CLAUDE.md, 2026-12-04).
 *
 * Mesmos parâmetros de remuxAudioForSeeking (lib/services/attachment-storage.ts).
 * O .ogg fica na mesma pasta, com o mesmo nome base; o JSON do anexo em
 * chat_messages.metadata.attachments passa a apontar para ele (url, name,
 * type, size). A transcrição já gravada no anexo é mantida.
 *
 * Etapas (rode DENTRO do container, que enxerga o volume e tem o ffmpeg):
 *   docker exec ssx_desk-app-1 node scripts/migrate-recorded-wav-to-ogg.js --dry-run
 *   docker exec ssx_desk-app-1 node scripts/migrate-recorded-wav-to-ogg.js
 *   docker exec ssx_desk-app-1 node scripts/migrate-recorded-wav-to-ogg.js --delete-wav
 * A 2ª converte e atualiza o banco, sem apagar nada. A 3ª apaga o .wav só
 * depois de confirmar que NENHUMA linha do banco ainda cita o endereço dele.
 *
 * Seguro com a aplicação no ar e idempotente: o UPDATE só acontece se o
 * metadata ainda for o que foi lido (md5); .ogg já existente é reaproveitado.
 * ATENÇÃO: reescreve dados. Faça o dump do banco antes.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DRY_RUN = process.argv.includes('--dry-run');
const DELETE_WAV = process.argv.includes('--delete-wav');
const ATTACHMENTS_DIR = path.resolve(process.env.ATTACHMENTS_DIR || path.join(process.cwd(), 'data', 'attachments'));
const URL_PREFIX = '/api/files/';
const RECORDING_NAME = /^audio-\d+\.wav$/i;

let FFMPEG_BIN = process.env.FFMPEG_PATH || 'ffmpeg';
try { FFMPEG_BIN = process.env.FFMPEG_PATH || require('ffmpeg-static') || 'ffmpeg'; } catch { /* usa o do sistema */ }

// Tabelas/colunas que guardam anexos (mesmas de persistAttachments).
const ATTACHMENT_COLUMNS = [
  ['chat_messages', 'metadata'],
  ['internal_chat_messages', 'metadata'],
  ['ticket_messages', 'attachments_data'],
  ['internal_ticket_messages', 'attachments_data'],
  ['tickets', 'attachments_data'],
];

function resolveFromUrl(url) {
  let rel = url.slice(URL_PREFIX.length);
  try { rel = decodeURIComponent(rel); } catch { /* usa como veio */ }
  const full = path.resolve(ATTACHMENTS_DIR, rel);
  if (!full.startsWith(ATTACHMENTS_DIR + path.sep)) return null;
  return full;
}

function convert(wavPath, oggPath) {
  const tmp = path.join(os.tmpdir(), `wav2ogg-${crypto.randomUUID()}.ogg`);
  const r = spawnSync(FFMPEG_BIN, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wavPath, '-c:a', 'libopus', '-b:a', '32k', tmp], { timeout: 120000 });
  if (r.status !== 0) {
    try { fs.unlinkSync(tmp); } catch { /* nada */ }
    throw new Error(`ffmpeg falhou (${r.status}): ${String(r.stderr || r.error || '').slice(0, 300)}`);
  }
  fs.copyFileSync(tmp, oggPath);
  fs.unlinkSync(tmp);
  try {
    const st = fs.statSync(wavPath);
    fs.chownSync(oggPath, st.uid, st.gid);
  } catch { /* sem permissão para chown: fica com o dono do processo */ }
}

async function main() {
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL não definida.'); process.exit(1); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  console.log(`Diretório de anexos: ${ATTACHMENTS_DIR}${DRY_RUN ? '  (DRY-RUN: nada será gravado)' : ''}${DELETE_WAV ? '  (apagando .wav já migrados)' : ''}`);

  if (DELETE_WAV) {
    // Apaga cada .wav de gravação cujo .ogg existe e que nenhum registro cita mais.
    const wavs = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.wav$/i.test(e.name) && fs.existsSync(p.replace(/\.wav$/i, '.ogg'))) wavs.push(p);
      }
    })(ATTACHMENTS_DIR);
    let removed = 0, kept = 0, bytes = 0;
    for (const p of wavs) {
      const rel = path.relative(ATTACHMENTS_DIR, p).split(path.sep).join('/');
      const encoded = rel.split('/').map(encodeURIComponent).join('/');
      let cited = false;
      for (const [table, col] of ATTACHMENT_COLUMNS) {
        const { rows } = await pool.query(
          `SELECT 1 FROM public.${table} WHERE ${col}::text LIKE $1 OR ${col}::text LIKE $2 LIMIT 1`,
          [`%${rel}%`, `%${encoded}%`]
        );
        if (rows.length) { cited = true; break; }
      }
      if (cited) { kept++; continue; }
      bytes += fs.statSync(p).size;
      fs.unlinkSync(p);
      removed++;
    }
    console.log(`.wav apagados: ${removed} (${(bytes / 1048576).toFixed(1)} MB); mantidos por ainda serem citados: ${kept}`);
    await pool.end();
    return;
  }

  const { rows } = await pool.query(
    `SELECT id, metadata, md5(metadata::text) AS h FROM public.chat_messages WHERE metadata::text LIKE '%.wav%'`
  );

  // 1) Arquivos a converter (url antiga -> dados do .ogg).
  const plan = new Map();
  for (const row of rows) {
    for (const a of Array.isArray(row.metadata?.attachments) ? row.metadata.attachments : []) {
      if (typeof a?.url !== 'string' || !a.url.startsWith(URL_PREFIX) || !/\.wav$/i.test(a.url)) continue;
      if (!RECORDING_NAME.test(String(a.name || ''))) continue;
      if (!plan.has(a.url)) plan.set(a.url, null);
    }
  }

  let converted = 0, reused = 0, failed = 0, wavBytes = 0, oggBytes = 0;
  for (const url of plan.keys()) {
    const wavPath = resolveFromUrl(url);
    const oggPath = wavPath && wavPath.replace(/\.wav$/i, '.ogg');
    if (!wavPath || !fs.existsSync(wavPath)) {
      if (oggPath && fs.existsSync(oggPath)) {
        plan.set(url, { newUrl: url.replace(/\.wav$/i, '.ogg'), size: fs.statSync(oggPath).size });
        reused++;
      } else { failed++; console.warn(`arquivo não encontrado: ${url}`); }
      continue;
    }
    wavBytes += fs.statSync(wavPath).size;
    if (DRY_RUN) { plan.set(url, { newUrl: url.replace(/\.wav$/i, '.ogg'), size: 0 }); continue; }
    try {
      if (fs.existsSync(oggPath)) reused++;
      else { convert(wavPath, oggPath); converted++; }
      const size = fs.statSync(oggPath).size;
      oggBytes += size;
      plan.set(url, { newUrl: url.replace(/\.wav$/i, '.ogg'), size });
    } catch (err) {
      failed++;
      console.warn(`falhou ${url}: ${err.message}`);
    }
  }

  // 2) Banco: troca url/name/type/size dos anexos convertidos.
  let updated = 0, skipped = 0;
  for (const row of rows) {
    const meta = JSON.parse(JSON.stringify(row.metadata));
    let changed = false;
    for (const a of Array.isArray(meta?.attachments) ? meta.attachments : []) {
      const target = typeof a?.url === 'string' ? plan.get(a.url) : null;
      if (!target) continue;
      a.url = target.newUrl;
      if (a.playbackUrl && /\.wav$/i.test(a.playbackUrl)) delete a.playbackUrl;
      a.name = String(a.name).replace(/\.wav$/i, '.ogg');
      a.type = 'audio/ogg';
      if (target.size) a.size = target.size;
      changed = true;
    }
    if (!changed) continue;
    if (DRY_RUN) { updated++; continue; }
    const res = await pool.query(
      `UPDATE public.chat_messages SET metadata = $1::jsonb WHERE id = $2 AND md5(metadata::text) = $3`,
      [JSON.stringify(meta), row.id, row.h]
    );
    if (res.rowCount) updated++; else skipped++;
  }

  console.log(`Gravações WAV encontradas: ${plan.size} (${(wavBytes / 1048576).toFixed(1)} MB)`);
  if (!DRY_RUN) console.log(`Convertidas: ${converted}; .ogg já existentes: ${reused}; falhas: ${failed}; tamanho em OGG: ${(oggBytes / 1048576).toFixed(1)} MB`);
  console.log(`Mensagens ${DRY_RUN ? 'a atualizar' : 'atualizadas'}: ${updated}${skipped ? `; puladas (mudaram durante a execução — rode de novo): ${skipped}` : ''}`);
  if (!DRY_RUN) console.log('Os .wav continuam no disco. Confira e depois rode com --delete-wav.');
  await pool.end();
}

main().catch((err) => { console.error(err); process.exit(1); });
