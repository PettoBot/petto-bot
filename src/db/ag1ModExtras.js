const database = require('./database');

const CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 2_000;
const MAX_HIT_ENTRIES = 5_000;
const cache = new Map();

const DEFAULT_EXTRAS = {
  hideModInDm: false,
  hideModInReply: false,
  confirmRecentMinutes: 0,
  cmdLimitMax: 0,
  cmdLimitWindow: 60,
  predefinedReasons: [],
};

const modCmdHits = new Map();

function pruneMap(map, limit) {
  if (map.size <= limit) return;
  const excess = map.size - limit;
  let i = 0;
  for (const key of map.keys()) {
    map.delete(key);
    if (++i >= excess) break;
  }
}

function sanitizeExtras(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_EXTRAS, predefinedReasons: [] };
  const list = Array.isArray(raw.predefinedReasons) ? raw.predefinedReasons : [];
  const seen = new Set();
  const predefinedReasons = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const alias = String(item.alias ?? '').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 24);
    const text = String(item.text ?? '').replace(/\r\n?/g, ' ').trim().slice(0, 300);
    if (!alias || !text || seen.has(alias)) continue;
    seen.add(alias);
    predefinedReasons.push({ alias, text });
    if (predefinedReasons.length >= 25) break;
  }
  const mins = Math.floor(Number(raw.confirmRecentMinutes) || 0);
  const cmdMax = Math.floor(Number(raw.cmdLimitMax) || 0);
  const cmdWin = Math.floor(Number(raw.cmdLimitWindow) || 60);
  return {
    hideModInDm: Boolean(raw.hideModInDm),
    hideModInReply: Boolean(raw.hideModInReply),
    confirmRecentMinutes: Number.isFinite(mins) ? Math.min(60, Math.max(0, mins)) : 0,
    cmdLimitMax: Number.isFinite(cmdMax) ? Math.min(50, Math.max(0, cmdMax)) : 0,
    cmdLimitWindow: Number.isFinite(cmdWin) ? Math.min(3600, Math.max(10, cmdWin)) : 60,
    predefinedReasons,
  };
}

async function getAg1ModExtras(guildId) {
  if (!guildId) return { ...DEFAULT_EXTRAS, predefinedReasons: [] };
  const hit = cache.get(guildId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  try {
    const { data, error } = await database
      .from('global_stats')
      .select('data')
      .eq('id', `ag1_mod_extras:${guildId}`)
      .maybeSingle();
    if (error) return { ...DEFAULT_EXTRAS, predefinedReasons: [] };
    const parsed = typeof data?.data === 'string' ? JSON.parse(data.data) : data?.data;
    const value = sanitizeExtras(parsed);
    cache.set(guildId, { value, at: Date.now() });
    pruneMap(cache, MAX_CACHE_ENTRIES);
    return value;
  } catch {
    return { ...DEFAULT_EXTRAS, predefinedReasons: [] };
  }
}

/**
 * Expands a short predefined reason alias (e.g. "spam" or "t1") into the server's full reason text.
 * If the input is not an alias, returns the original reason untouched.
 */
async function resolvePredefinedReason(guildId, rawReason) {
  if (!rawReason || typeof rawReason !== 'string') return rawReason ?? null;
  const trimmed = rawReason.trim();
  if (!trimmed || trimmed.includes(' ') || trimmed.length > 24) return rawReason;
  const extras = await getAg1ModExtras(guildId);
  const key = trimmed.toLowerCase();
  const match = extras.predefinedReasons.find((r) => r.alias === key);
  return match ? match.text : rawReason;
}

const MOD_LIMITED_COMMANDS = new Set(['ban', 'tempban', 'softban', 'hardban', 'kick', 'mute', 'tempmute', 'warn', 'jail']);

/**
 * Checks per-moderator sanction command rate limits (Vetox Command Limits / Wick Mod Abuse guard).
 * Returns `{ allowed: true }` or `{ allowed: false, limit, windowSeconds }`.
 */
async function checkModCommandLimit(guildId, moderatorId, commandName) {
  if (!guildId || !moderatorId || !MOD_LIMITED_COMMANDS.has(String(commandName || '').toLowerCase())) {
    return { allowed: true };
  }
  const extras = await getAg1ModExtras(guildId);
  if (!extras.cmdLimitMax || extras.cmdLimitMax <= 0) return { allowed: true };
  const now = Date.now();
  const winMs = extras.cmdLimitWindow * 1000;
  const key = `${guildId}:${moderatorId}`;
  const recent = (modCmdHits.get(key) || []).filter((ts) => now - ts < winMs);
  if (recent.length >= extras.cmdLimitMax) {
    modCmdHits.set(key, recent);
    return { allowed: false, limit: extras.cmdLimitMax, windowSeconds: extras.cmdLimitWindow };
  }
  recent.push(now);
  modCmdHits.set(key, recent);
  pruneMap(modCmdHits, MAX_HIT_ENTRIES);
  return { allowed: true };
}

function formatModLimitMessage(lang, limit, windowSeconds) {
  if (lang === 'es') return `Motor AG1: límite de sanciones alcanzado (${limit} sanciones en ${windowSeconds}s). Espera un momento antes de volver a sancionar.`;
  if (lang === 'pt-BR') return `Motor AG1: limite de punições atingido (${limit} punições em ${windowSeconds}s). Aguarde um momento antes de punir novamente.`;
  return `AG1 Engine: sanction rate limit reached (${limit} sanctions in ${windowSeconds}s). Wait a moment before punishing again.`;
}

function invalidateAg1ModExtras(guildId) {
  cache.delete(guildId);
}

module.exports = { getAg1ModExtras, resolvePredefinedReason, checkModCommandLimit, formatModLimitMessage, invalidateAg1ModExtras, sanitizeExtras };
