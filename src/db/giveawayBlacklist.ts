const CHECK_TTL_MS = 5_000;
const CHECK_CACHE_LIMIT = 5_000;
const memberCheckCache = new Map<string, { expiresAt: number; blocked: boolean }>();
const getDatabase = () => require('./database');

function cacheMemberCheck(key: string, blocked: boolean): void {
  if (memberCheckCache.size >= CHECK_CACHE_LIMIT) {
    const oldest = memberCheckCache.keys().next().value;
    if (oldest) memberCheckCache.delete(oldest);
  }
  memberCheckCache.set(key, { expiresAt: Date.now() + CHECK_TTL_MS, blocked });
}

export interface GiveawayBlacklistEntry {
  guild_id: string;
  user_id: string;
  reason: string | null;
  added_by: string | null;
  added_at: string;
}

export async function listGiveawayBlacklist(guildId: string): Promise<GiveawayBlacklistEntry[]> {
  const database = getDatabase();
  const { data, error } = await database.from('giveaway_blacklist').select('*').eq('guild_id', guildId).order('added_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function isGiveawayBlacklisted(guildId: string, userId: string): Promise<boolean> {
  const key = `${guildId}:${userId}`;
  const cached = memberCheckCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.blocked;
  const database = getDatabase();
  const { data, error } = await database.from('giveaway_blacklist').select('user_id').eq('guild_id', guildId).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  const blocked = Boolean(data);
  cacheMemberCheck(key, blocked);
  return blocked;
}

export async function addGiveawayBlacklist(guildId: string, userId: string, reason: string | null, addedBy: string | null): Promise<void> {
  const database = getDatabase();
  const { error } = await database.from('giveaway_blacklist').upsert({ guild_id: guildId, user_id: userId, reason, added_by: addedBy }, { onConflict: 'guild_id,user_id' });
  if (error) throw error;
  memberCheckCache.delete(`${guildId}:${userId}`);
}

export async function removeGiveawayBlacklist(guildId: string, userId: string): Promise<boolean> {
  const database = getDatabase();
  const { data, error } = await database.from('giveaway_blacklist').delete().eq('guild_id', guildId).eq('user_id', userId).select('user_id');
  if (error) throw error;
  memberCheckCache.delete(`${guildId}:${userId}`);
  return (data ?? []).length > 0;
}
