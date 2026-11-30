'use strict';
/**
 * Generated results kept by a hash of what produced them (kind, model, parameters, note text). The same note with the same
 * parameters gives the same stored result instead of a new model call.
 *
 * RESULT_CACHE = off | report | on   (default report)
 *   report  look up and store, count would-be hits, but ALWAYS call the model (nothing a user sees changes)
 *   on      serve a stored result when there is one
 * The key holds no user id: two accounts with identical text share a result, which only ever repeats text the caller supplied.
 * Entries expire after RESULT_CACHE_DAYS (default 30). If the table (scripts/cost-guard-2026-11-30.sql) is missing the cache turns
 * itself off for the process and logs once.
 */
const crypto = require('crypto');
const { logger } = require('../utils/logger');

const cacheMode = (env = process.env) => {
  const v = String(env.RESULT_CACHE ?? '').trim().toLowerCase();
  return ['off', 'on', 'report'].includes(v) ? v : 'report';
};

const stats = { lookups: 0, hits: 0, stores: 0, errors: 0 };
let disabled = false;
let injected = null;
const setDb = (db) => { injected = db; disabled = false; };
const db = () => injected || require('../config/supabase').supabaseAdmin;

/** sha256 over a canonical encoding of the parts that decide the output. */
function keyFor(kind, parts) {
  return crypto.createHash('sha256').update(JSON.stringify([kind, ...parts])).digest('hex');
}

/** The stored value, or null. In report mode a hit is counted but null is returned so the model is still called. */
async function lookup(key, { env = process.env, now = Date.now() } = {}) {
  const mode = cacheMode(env);
  if (mode === 'off' || disabled) return null;
  stats.lookups += 1;
  try {
    const days = Number(env.RESULT_CACHE_DAYS) > 0 ? Number(env.RESULT_CACHE_DAYS) : 30;
    const { data, error } = await db().from('ai_result_cache').select('value, created_at').eq('key', key).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data || now - Date.parse(data.created_at) > days * 86_400_000) return null;
    stats.hits += 1;
    return mode === 'on' ? data.value : null;
  } catch (e) { return fail(e); }
}

async function store(key, kind, value, { env = process.env } = {}) {
  if (cacheMode(env) === 'off' || disabled) return;
  try {
    const { error } = await db().from('ai_result_cache').upsert({ key, kind, value, created_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw new Error(error.message);
    stats.stores += 1;
  } catch (e) { fail(e); }
}

function fail(e) {
  stats.errors += 1;
  if (/does not exist|schema cache|relation/i.test(String(e.message))) {
    disabled = true; logger.warn('result cache turned off for this process: table missing', { error: e.message });
  } else logger.warn('result cache error', { error: e.message });
  return null;
}

module.exports = { cacheMode, keyFor, lookup, store, stats, setDb };
