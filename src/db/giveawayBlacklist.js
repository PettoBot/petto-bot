"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listGiveawayBlacklist = listGiveawayBlacklist;
exports.isGiveawayBlacklisted = isGiveawayBlacklisted;
exports.addGiveawayBlacklist = addGiveawayBlacklist;
exports.removeGiveawayBlacklist = removeGiveawayBlacklist;
const CHECK_TTL_MS = 5_000;
const CHECK_CACHE_LIMIT = 5_000;
const memberCheckCache = new Map();
const getDatabase = () => require('./database');
function cacheMemberCheck(key, blocked) {
    if (memberCheckCache.size >= CHECK_CACHE_LIMIT) {
        const oldest = memberCheckCache.keys().next().value;
        if (oldest)
            memberCheckCache.delete(oldest);
    }
    memberCheckCache.set(key, { expiresAt: Date.now() + CHECK_TTL_MS, blocked });
}
async function listGiveawayBlacklist(guildId) {
    const database = getDatabase();
    const { data, error } = await database.from('giveaway_blacklist').select('*').eq('guild_id', guildId).order('added_at', { ascending: false });
    if (error)
        throw error;
    return data ?? [];
}
async function isGiveawayBlacklisted(guildId, userId) {
    const key = `${guildId}:${userId}`;
    const cached = memberCheckCache.get(key);
    if (cached && cached.expiresAt > Date.now())
        return cached.blocked;
    const database = getDatabase();
    const { data, error } = await database.from('giveaway_blacklist').select('user_id').eq('guild_id', guildId).eq('user_id', userId).maybeSingle();
    if (error)
        throw error;
    const blocked = Boolean(data);
    cacheMemberCheck(key, blocked);
    return blocked;
}
async function addGiveawayBlacklist(guildId, userId, reason, addedBy) {
    const database = getDatabase();
    const { error } = await database.from('giveaway_blacklist').upsert({ guild_id: guildId, user_id: userId, reason, added_by: addedBy }, { onConflict: 'guild_id,user_id' });
    if (error)
        throw error;
    memberCheckCache.delete(`${guildId}:${userId}`);
}
async function removeGiveawayBlacklist(guildId, userId) {
    const database = getDatabase();
    const { data, error } = await database.from('giveaway_blacklist').delete().eq('guild_id', guildId).eq('user_id', userId).select('user_id');
    if (error)
        throw error;
    memberCheckCache.delete(`${guildId}:${userId}`);
    return (data ?? []).length > 0;
}
