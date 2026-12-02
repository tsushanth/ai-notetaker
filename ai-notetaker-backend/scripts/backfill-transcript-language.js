#!/usr/bin/env node
'use strict';
/**
 * Fixes YouTube notes whose stored transcript is English while the video is not (the vendor handed back an English track).
 *
 *   node scripts/backfill-transcript-language.js                 dry run: counts and lists candidates, calls nobody
 *   node scripts/backfill-transcript-language.js --apply         re-fetch and replace (needs SUPADATA_API_KEY, Supabase and, for the
 *                                                                formatted copy, ANTHROPIC_API_KEY: run it where the backend runs)
 *   --days N (default 60)   --limit N (default 25, apply only)   --delay-ms N (default 2000)   --id <note id> (repeatable)
 *   --backup <file>         JSON lines with each replaced note's old content, written before the replacement
 *
 * A note is a candidate when: video note, transcript from the vendor's captions, not fixed before, its body reads as English and its
 * title clearly reads as another language. The track in the title's language must exist (and read as that language) or the note is
 * left alone. Idempotent: a fixed note carries metadata.transcript_refetched_at and is skipped. One vendor credit per candidate; the
 * formatted copy costs one model call.
 */
const { detectLanguage, decodeEntities } = require('../src/utils/languageDetect');

const TITLE_MIN_LETTERS = 12;
const titleLanguage = (title) => {
  const f = detectLanguage(title);
  return f.code && f.confidence >= 0.7 && f.letters >= TITLE_MIN_LETTERS ? f.code : null;
};

/** Rows that need a re-fetch: [{ id, user_id, videoId, wanted, title }]. */
function selectCandidates(rows) {
  const out = [];
  for (const r of rows) {
    const m = r.metadata || {};
    if (r.source_type !== 'video' || m.transcript_source !== 'supadata_native' || m.transcript_refetched_at || !m.video_id) continue;
    const wanted = titleLanguage(r.title);
    if (!wanted || wanted === 'en') continue;
    if (detectLanguage(r.content).code !== 'en') continue;
    out.push({ id: r.id, user_id: r.user_id, videoId: m.video_id, wanted, title: r.title });
  }
  return out;
}

async function fetchRows(db, sinceIso, ids) {
  const rows = [];
  for (let from = 0; ; from += 500) {
    let q = db.from('notes').select('id, user_id, title, content, source_type, metadata, created_at')
      .eq('source_type', 'video').order('created_at', { ascending: true }).range(from, from + 499);
    q = ids.length ? q.in('id', ids) : q.gte('created_at', sinceIso);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}

async function run({ db, supadata, format, argv = [], log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => new Date(), writeBackup = () => {} }) {
  const flag = (n) => argv.includes(n);
  const val = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const ids = argv.flatMap((a, i) => (a === '--id' ? [argv[i + 1]] : []));
  const days = Number(val('--days', 60));
  const limit = Number(val('--limit', 25));
  const delay = Number(val('--delay-ms', 2000));
  const apply = flag('--apply');

  const rows = await fetchRows(db, new Date(now().getTime() - days * 86_400_000).toISOString(), ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const candidates = selectCandidates(rows);
  const byLang = {};
  for (const c of candidates) byLang[c.wanted] = (byLang[c.wanted] || 0) + 1;
  log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', video_notes_scanned: rows.length, candidates: candidates.length, users: new Set(candidates.map((c) => c.user_id)).size, wanted_language: byLang }));
  for (const c of candidates) log(`candidate ${c.id} user ${String(c.user_id).slice(0, 6)} video ${c.videoId} wants ${c.wanted}`);
  if (!apply) return { candidates, fixed: [], skipped: [] };

  const fixed = [];
  const skipped = [];
  for (const c of candidates.slice(0, limit)) {
    const row = byId.get(c.id);
    try {
      const r = await supadata.transcript(c.videoId, 'native', { lang: c.wanted });
      const text = decodeEntities(r.content || '');
      if (!text.trim() || detectLanguage(text).code !== c.wanted) { skipped.push({ id: c.id, reason: 'no track in the title language' }); log(`skip ${c.id}: no ${c.wanted} track`); continue; }
      writeBackup({ id: c.id, content: row.content, metadata: row.metadata });
      const formatted = await format(text, 'video', row.title);
      const { error } = await db.from('notes').update({
        content: text,
        formatted_content: formatted,
        formatting_status: 'completed',
        metadata: { ...row.metadata, transcript_language: c.wanted, transcript_refetched_at: now().toISOString(), transcript_replaced_from: 'en' },
        updated_at: now().toISOString(),
      }).eq('id', c.id).eq('user_id', c.user_id);
      if (error) throw new Error(error.message);
      fixed.push(c.id);
      log(`fixed ${c.id} (${c.wanted}, ${text.length} chars)`);
    } catch (e) {
      skipped.push({ id: c.id, reason: e.message });
      log(`skip ${c.id}: ${e.message}`);
    }
    await sleep(delay);
  }
  log(JSON.stringify({ fixed: fixed.length, skipped: skipped.length }));
  return { candidates, fixed, skipped };
}

module.exports = { run, selectCandidates, titleLanguage };

if (require.main === module) {
  (async () => {
    const { supabaseAdmin } = require('../src/config/supabase');
    const { createSupadataClient } = require('../src/services/supadataClient');
    const argv = process.argv.slice(2);
    const backupPath = argv.includes('--backup') ? argv[argv.indexOf('--backup') + 1] : null;
    const fs = require('fs');
    const apply = argv.includes('--apply');
    const format = apply ? (...a) => require('../src/services/formattingService').formatNoteContent(...a) : null;
    await run({
      db: supabaseAdmin, supadata: apply ? createSupadataClient() : null, format, argv,
      writeBackup: (row) => { if (backupPath) fs.appendFileSync(backupPath, `${JSON.stringify(row)}\n`); },
    });
    process.exit(0);
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
