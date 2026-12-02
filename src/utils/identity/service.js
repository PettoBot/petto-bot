// Runs the Vanity and Server Tag rules for members: builds what is known about a member from Discord, loads the rules of the
// server and hands both to the engine. Every change to one member goes through a lock of its own, so events that arrive
// together (an update and a presence change) are handled one after the other.
const { GuildFeature } = require('discord.js');
const { evaluate } = require('./engine');
const db = require('../../db/identity');
const { emitAction, emitNotification } = require('./emit');
const logger = require('../logger');
const { t, currentLanguage, guildLanguage } = require('../../i18n');

const LOCKS = 64;
const queues = Array.from({ length: LOCKS }, () => Promise.resolve());

function lockIndex(guildId, userId) {
  let hash = 0;
  for (const char of `${guildId}:${userId}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % LOCKS;
}

/** Runs `task` after the earlier ones of the same member, whatever they did. */
function withMemberLock(guildId, userId, task) {
  const index = lockIndex(guildId, userId);
  const run = queues[index].then(task, task);
  queues[index] = run.catch(() => {});
  return run;
}

/** The custom status text of a member, from their presence ('' when they have none). */
function customStatusOf(presence) {
  const activity = presence?.activities?.find((entry) => entry.type === 4);
  return activity?.state?.trim() ?? '';
}

/**
 * What the rules need to know about a guild member. `customStatus` is only known when Discord gave the bot a real presence for
 * them. Without one, or when the member is offline or invisible (Discord sends no activities for them, so their Custom Status
 * is not "empty", it is hidden), it is marked unknown and the rules that read it leave their grants as they were.
 */
function memberIdentity(member, { primary, presenceComplete = false } = {}) {
  const user = member.user;
  const identity = {
    guildId: member.guild.id,
    userId: user.id,
    isBot: Boolean(user.bot),
    username: user.username ?? '',
    globalName: user.globalName ?? '',
    guildNickname: member.nickname ?? '',
    displayName: member.displayName ?? '',
    avatarUrl: member.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? '',
    customStatus: '',
    unknownSources: new Set(['custom_status']),
    primaryGuild: primary !== undefined ? primary : primaryGuildOf(user),
    roleIds: new Set(member.roles.cache.keys()),
    // Discord itself said they are offline: a presence with that status, or no presence in an answer of Discord that carried every presence
    // (a sweep that asked for them). Not the bot simply having no presence for them, which is not knowing.
    knownOffline: member.presence?.status === 'offline' || (presenceComplete && !member.presence),
  };
  if (member.presence && member.presence.status !== 'offline') {
    identity.customStatus = customStatusOf(member.presence);
    identity.unknownSources.delete('custom_status');
  }
  return identity;
}

/** The Server Tag of a user: `null` when Discord says there is none, `undefined`-like unknown data is also given as null (no rule can match it). */
function primaryGuildOf(user) {
  const primary = user.primaryGuild;
  if (!primary) return null;
  return { identityGuildId: primary.identityGuildId ?? '', identityEnabled: primary.identityEnabled ?? null, tag: primary.tag ?? '', badge: primary.badge ?? '' };
}

function roleClient(guild, lang = currentLanguage()) {
  const reason = t(lang, 'identity.auditReason');
  return {
    add: (guildId, userId, roleId) => guild.members.addRole({ user: userId, role: roleId, reason }),
    remove: (guildId, userId, roleId) => guild.members.removeRole({ user: userId, role: roleId, reason }),
  };
}

const SETTINGS_TTL_MS = 30_000;
const settingsCache = new Map();
/** The settings of the rules of a server, kept for a few seconds so a burst of presence changes does not ask the database each time. */
async function settingsOf(guildId) {
  const hit = settingsCache.get(guildId);
  if (hit && hit.until > Date.now()) return hit.value;
  let value = { offlineMode: db.DEFAULT_OFFLINE_MODE ?? 'remove' };
  try { value = await db.getSettings(guildId); } catch { /* the default is used */ }
  settingsCache.set(guildId, { value, until: Date.now() + SETTINGS_TTL_MS });
  if (settingsCache.size > 2_000) settingsCache.delete(settingsCache.keys().next().value);
  return value;
}
const forgetSettings = (guildId) => settingsCache.delete(guildId);

/** Which sources to evaluate: `vanity`, `guildtag`, or both. Rules are read once per call. */
async function loadRules(guildId, source) {
  const [vanity, guildtag] = await Promise.all([
    source === 'guildtag' ? null : db.listVanityRules(guildId),
    source === 'vanity' ? null : db.listGuildTagRules(guildId),
  ]);
  return { vanity, guildtag };
}

/**
 * Whether the server can have a Server Tag right now: Discord gives it the GUILD_TAGS feature while it has the improvement (the boosts) that allows it, and takes it
 * away when it loses it. When the features are not known the answer is yes: nothing is taken away on a guess.
 */
function serverTagsAvailable(guild) {
  return !Array.isArray(guild?.features) || guild.features.includes(GuildFeature.GuildTags);
}

/** A rule that asks whether the member shows THIS server's tag (`is_guild_id` with the id of the server). */
function ownTagRule(rule, guildId) {
  return rule?.condition === 'is_guild_id' && String(rule.value ?? '').trim() === String(guildId);
}

/**
 * A server that lost its Server Tag has nobody showing it any more, but no event comes for each member (Discord can keep what each member chose), so the roles given for
 * showing the tag would stay for good. While the server cannot have the tag, its own-tag rules are marked: they match nobody, and the engine takes those roles away (only
 * the ones it gave itself, as always) and gives them back when the improvement returns.
 */
function withServerTagState(rules, guild) {
  if (!rules?.guildtag?.length || serverTagsAvailable(guild)) return rules;
  return { ...rules, guildtag: rules.guildtag.map((rule) => (ownTagRule(rule, guild.id) ? { ...rule, tagUnavailable: true } : rule)) };
}

/** Evaluates one member for the chosen source (both by default). Errors are logged, never thrown, so an event handler cannot break on it. */
async function evaluateMember(member, { source = null, rules = null, primary, presenceComplete = false } = {}) {
  if (!member || member.user?.bot) return [];
  const guildId = member.guild.id;
  try {
    return await withMemberLock(guildId, member.id, async () => {
      const loaded = withServerTagState(rules ?? await loadRules(guildId, source), member.guild);
      const active = (loaded.vanity?.length ?? 0) + (loaded.guildtag?.length ?? 0);
      if (!active && !(await db.hasActiveRules(guildId))) return [];
      // A change of a user reaches every server they share with Petto, so each server's language is looked up here.
      const lang = await guildLanguage(guildId);
      const settings = await settingsOf(guildId);
      return evaluate(memberIdentity(member, { primary, presenceComplete }), loaded, {
        lang,
        offlineMode: settings.offlineMode,
        roles: roleClient(member.guild, lang),
        onAction: (action) => emitAction(member.guild, action, lang).catch((error) => logger.warn({ guildId }, `Identity log failed: ${error.message}`)),
        onNotify: (action) => emitNotification(member.guild, member, action, lang).catch((error) => logger.warn({ guildId }, `Identity notification failed: ${error.message}`)),
      });
    });
  } catch (error) {
    const msg = String(error?.message ?? error);
    const transient = /\b(502|503|504|bad gateway|timed?\s*out|econnreset|fetch failed)\b/i.test(msg);
    if (transient) logger.warn({ guildId, userId: member.id, action: 'identity-evaluate' }, `Vanity evaluation skipped (transient bridge error): ${msg}`);
    else logger.error({ guildId, userId: member.id, action: 'identity-evaluate' }, `Vanity evaluation failed: ${msg}`);
    return [];
  }
}

module.exports = { serverTagsAvailable, ownTagRule, withServerTagState, forgetSettings, settingsOf, evaluateMember, memberIdentity, primaryGuildOf, customStatusOf, loadRules, withMemberLock, roleClient };
