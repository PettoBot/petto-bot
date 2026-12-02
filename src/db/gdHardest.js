"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getHardestConfig = getHardestConfig;
exports.saveHardestConfig = saveHardestConfig;
const { getPrimaryPool } = require('./postgres');
const EMPTY_CONFIG = {
    channelId: null,
    logChannelId: null,
    topChannelId: null,
    topMessageId: null,
    entries: [],
    pending: {},
};
const keyFor = (guildId) => `gd_hardest:${guildId}`;
async function getHardestConfig(guildId) {
    try {
        const { rows } = await getPrimaryPool().query('select value from global_stats where key = $1', [keyFor(guildId)]);
        const raw = rows[0]?.value;
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : (raw && typeof raw === 'object' ? raw : null);
        if (!parsed)
            return { ...EMPTY_CONFIG, entries: [], pending: {} };
        return {
            channelId: typeof parsed.channelId === 'string' ? parsed.channelId : null,
            logChannelId: typeof parsed.logChannelId === 'string' ? parsed.logChannelId : null,
            topChannelId: typeof parsed.topChannelId === 'string' ? parsed.topChannelId : null,
            topMessageId: typeof parsed.topMessageId === 'string' ? parsed.topMessageId : null,
            entries: Array.isArray(parsed.entries) ? parsed.entries : [],
            pending: parsed.pending && typeof parsed.pending === 'object' ? parsed.pending : {},
        };
    }
    catch {
        return { ...EMPTY_CONFIG, entries: [], pending: {} };
    }
}
async function saveHardestConfig(guildId, config) {
    await getPrimaryPool().query(`insert into global_stats (key, value, updated_at) values ($1, $2::jsonb, now())
     on conflict (key) do update set value = excluded.value, updated_at = now()`, [keyFor(guildId), JSON.stringify(config)]);
}
