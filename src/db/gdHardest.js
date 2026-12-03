"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getHardestConfig = getHardestConfig;
exports.saveHardestConfig = saveHardestConfig;
exports.removeHardestPending = removeHardestPending;
const { getPrimaryPool } = require('./postgres');
const EMPTY_CONFIG = {
    channelId: null,
    logChannelId: null,
    topChannelId: null,
    topMessageId: null,
    entries: [],
    pending: {},
};
let ready = false;
async function ensureTable() {
    if (ready)
        return;
    await getPrimaryPool().query(`
    CREATE TABLE IF NOT EXISTS gd_hardest_config (
      guild_id       TEXT PRIMARY KEY,
      channel_id     TEXT,
      log_channel_id TEXT,
      top_channel_id TEXT,
      top_message_id TEXT,
      entries        JSONB NOT NULL DEFAULT '[]'::jsonb,
      pending        JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
    ready = true;
}
async function getHardestConfig(guildId) {
    try {
        await ensureTable();
        const { rows } = await getPrimaryPool().query('SELECT * FROM gd_hardest_config WHERE guild_id = $1', [String(guildId)]);
        const row = rows[0];
        if (!row)
            return { ...EMPTY_CONFIG, entries: [], pending: {} };
        const entries = typeof row.entries === 'string' ? JSON.parse(row.entries) : row.entries;
        const pending = typeof row.pending === 'string' ? JSON.parse(row.pending) : row.pending;
        return {
            channelId: typeof row.channel_id === 'string' ? row.channel_id : null,
            logChannelId: typeof row.log_channel_id === 'string' ? row.log_channel_id : null,
            topChannelId: typeof row.top_channel_id === 'string' ? row.top_channel_id : null,
            topMessageId: typeof row.top_message_id === 'string' ? row.top_message_id : null,
            entries: Array.isArray(entries) ? entries : [],
            pending: pending && typeof pending === 'object' ? pending : {},
        };
    }
    catch {
        return { ...EMPTY_CONFIG, entries: [], pending: {} };
    }
}
async function saveHardestConfig(guildId, config) {
    await ensureTable();
    await getPrimaryPool().query(`INSERT INTO gd_hardest_config (guild_id, channel_id, log_channel_id, top_channel_id, top_message_id, entries, pending, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       channel_id     = EXCLUDED.channel_id,
       log_channel_id = EXCLUDED.log_channel_id,
       top_channel_id = EXCLUDED.top_channel_id,
       top_message_id = EXCLUDED.top_message_id,
       entries        = EXCLUDED.entries,
       pending        = EXCLUDED.pending,
       updated_at     = NOW()`, [
        String(guildId),
        config.channelId ?? null,
        config.logChannelId ?? null,
        config.topChannelId ?? null,
        config.topMessageId ?? null,
        JSON.stringify(Array.isArray(config.entries) ? config.entries : []),
        JSON.stringify(config.pending && typeof config.pending === 'object' ? config.pending : {}),
    ]);
}
/** Atomically removes a single pending submission key from JSONB without overwriting concurrent config updates. */
async function removeHardestPending(guildId, entryId) {
    await ensureTable();
    await getPrimaryPool().query(`UPDATE gd_hardest_config SET pending = pending - $2, updated_at = NOW() WHERE guild_id = $1`, [String(guildId), String(entryId)]);
}
