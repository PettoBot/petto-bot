// The messages of a sanction, with the server's own design when it chose one: the DM the member receives, what is posted
// where the command was used, and the entry of the sanctions log. Each one falls back to the usual message when the
// server has no template for it, or the template cannot be built.
const { EMOJI, TYPE_EMOJI } = require('./emojis');
const { buildSanctionDM } = require('./sanctionMessage');
const { buildCaseCard } = require('./caseCard');
const { templatePayload } = require('./templatedMessage');
const { resolve: resolveVars } = require('./embedVariables');
const { sendAs } = require('./senderIdentity');
const senderIdentities = require('../db/senderIdentities');
const { templateFor } = require('../db/sanctionTemplates');
const { parseDuration } = require('./duration');
const { MessageFlags } = require('discord.js');
const logger = require('./logger');
const { t, currentLanguage, guildLanguage, languageOf } = require('../i18n');
const { displayReason } = require('./caseFormat');
const { withOrigin } = require('./dmOrigin');
const { getAg1ModExtras } = require('../db/ag1ModExtras');
const ANON_MOD = { id: '0', username: 'Staff', displayName: 'Staff', tag: 'Staff', toString: () => 'Staff' };

// What `{case.action}` says for each sanction and `{case.source}` for who applied it, in the server's language.
const ACTION_TYPES = ['ban', 'hardban', 'tempban', 'softban', 'unban', 'kick', 'mute', 'tempmute', 'unmute', 'warn', 'jail', 'unjail'];
const SOURCE_TYPES = ['moderator', 'automod', 'honeypot', 'escalation', 'expiry', 'antinuke', 'roletrigger'];

/** `{case.action}` of a sanction type, like `temporarily muted`. */
function actionText(type, lang = currentLanguage()) {
  return t(lang, `moderation.template.action.${ACTION_TYPES.includes(type) ? type : 'unknown'}`);
}

/** `{case.source}`: who or what applied a sanction. Sources Petto does not name are shown as they are. */
function sourceText(source, lang = currentLanguage()) {
  return SOURCE_TYPES.includes(source) ? t(lang, `moderation.template.source.${source}`) : source;
}

/** The appeal link of a sanction for `{case.appeal}`, or null when there is none (appeals off, or a sanction that cannot be appealed). */
async function appealUrlOf(guildId, type) {
  try { return await require('./appeals').appealLinkFor(guildId, type); } catch { return null; }
}

function person(value) {
  if (!value) return null;
  const id = value.id ?? String(value);
  return {
    id,
    name: value.displayName ?? value.globalName ?? value.username ?? value.name ?? String(id),
    avatar: value.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? value.avatar ?? '',
  };
}

/**
 * The context a sanction template is built with. `user` is the sanctioned member, `moderator` who applied it (the bot
 * itself for the automatic ones). `durationText` is something like `2 hours`; `expiresAt` overrides what it gives.
 */
function sanctionContext({ type, guild, user, member = null, moderator, reason, durationText = null, expiresAt = null, caseNumber = null, source = 'moderator', channel = null, appealUrl = null, lang = currentLanguage() }) {
  const durationMs = durationText ? parseDuration(durationText) : null;
  const end = expiresAt ? new Date(expiresAt) : durationMs ? new Date(Date.now() + durationMs) : null;
  return {
    guild,
    member: member ?? undefined,
    user,
    channel: channel ?? undefined,
    sanction: {
      type,
      action: actionText(type, lang),
      emoji: TYPE_EMOJI[type] ?? EMOJI.ALERT ?? '',
      caseNumber,
      reason: displayReason(reason, lang) ?? '',
      durationText,
      expiresUnix: end && Number.isFinite(end.getTime()) ? Math.floor(end.getTime() / 1000) : null,
      source: sourceText(source, lang),
      moderator: person(moderator),
      target: person(user),
      appealUrl: appealUrl ?? '',
    },
  };
}

/** Resolves either a plain-text custom sanction message (`text:...`) or a saved Embed template by name. */
async function resolveSlotPayload(guildId, rawValue, ctx) {
  if (!rawValue) return null;
  if (rawValue.startsWith('text:')) {
    const body = rawValue.slice(5).trim();
    if (!body) return null;
    const resolved = (await resolveVars(body, ctx)).trim();
    if (!resolved) return null;
    return { content: resolved.slice(0, 2000), allowedMentions: { parse: [] } };
  }
  return templatePayload(guildId, rawValue, ctx);
}

/**
 * What the sanctioned member is sent: the server's DM template or plain-text message when it has one, the usual text otherwise. Meant to go
 * straight into `.send(...)`, which takes either. Petto's own text is in the server's language.
 */
async function composeSanctionDM({ type, guild, client, reason, duration, user = null, member = null, moderator = null, source = 'moderator', caseNumber = null }) {
  const lang = await guildLanguage(guild.id);
  let appealUrl = null;
  let appealNote = null;
  // The one place every sanction DM learns about appeals (the server chooses if and for which sanctions the link goes, and its own line).
  try { ({ url: appealUrl, note: appealNote } = await require('./appeals').appealDmFor(guild.id, type)); } catch { /* No appeal link: the sanction DM still goes out. */ }
  const fallback = () => buildSanctionDM({ type, guild, client, reason, duration, caseNumber, appealUrl, appealNote, lang });
  try {
    const name = await templateFor(guild.id, type, 'dm');
    if (!name) return fallback();
    const extras = await getAg1ModExtras(guild.id).catch(() => null);
    const visibleMod = extras?.hideModInDm ? ANON_MOD : (moderator ?? client.user);
    const target = user ?? member?.user ?? null;
    const ctx = sanctionContext({ type, guild, user: target, member, moderator: visibleMod, reason, durationText: duration, source, caseNumber, appealUrl, lang });
    return (await resolveSlotPayload(guild.id, name, ctx)) ?? fallback();
  } catch (error) {
    logger.warn({ guildId: guild?.id, action: 'sanction-dm' }, `The sanction DM template failed: ${error.message}`);
    return fallback();
  }
}

/**
 * The sanctions that remove the member (ban, kick, softban) message them BEFORE they go, when the case does not exist yet. Once it does, the message that was sent is edited to
 * carry the case number (`dm` is the message `sendDm` returned, or nothing when it could not be sent). A failure here never matters: the message stays as it was.
 */
async function updateSanctionDm(dm, options) {
  if (!dm || typeof dm.edit !== 'function') return;
  try {
    const { decorate } = require('./dmOrigin');
    await dm.edit(decorate(await sanctionDM(options)));
  } catch (error) {
    logger.warn({ action: 'sanction-dm' }, `The case number could not be added to the sanction DM: ${error.message}`);
  }
}

/** The message of a sanction, told where it comes from (the server and "a moderation action"): `sendDm` adds the line and the buttons with it. */
async function sanctionDM(options) {
  return withOrigin(await composeSanctionDM(options), { guild: options.guild, kind: 'sanction' });
}

/**
 * Answers the command that applied a sanction: the case card, or the server's own message. The reply was deferred as a
 * Components V2 message, which cannot hold an embed, so a custom message replaces it: the deferred reply is removed and
 * the message is sent as a follow-up (or posted in the channel when that fails).
 */
async function sanctionReply(interaction, { type, modCase, target, moderator, reason, duration }) {
  const lang = await languageOf(interaction);
  const extras = interaction.guild ? await getAg1ModExtras(interaction.guild.id).catch(() => null) : null;
  const visibleMod = extras?.hideModInReply ? ANON_MOD : moderator;
  const card = () => buildCaseCard({ caseNumber: modCase.case_number, type, target, moderator: visibleMod, reason, duration, lang });
  const showCard = () => interaction.editReply({ components: [card()], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
  let payload = null;
  try {
    const name = await templateFor(interaction.guild.id, type, 'reply');
    if (name) {
      const member = interaction.guild.members.cache.get(target.id) ?? null;
      const ctx = sanctionContext({ type, guild: interaction.guild, user: target, member, moderator: visibleMod, reason, durationText: duration, expiresAt: modCase.expires_at, caseNumber: modCase.case_number, channel: interaction.channel, appealUrl: await appealUrlOf(interaction.guild.id, type), lang });
      payload = await resolveSlotPayload(interaction.guild.id, name, ctx);
    }
  } catch (error) {
    logger.warn({ guildId: interaction.guild?.id, action: 'sanction-reply' }, `The sanction reply template failed: ${error.message}`);
  }
  if (!payload) return showCard();

  if (typeof interaction.deleteReply === 'function') {
    try {
      await interaction.deleteReply();
      // A server that gave its sanction messages their own name and picture gets them through its webhook instead of as a reply.
      const identity = interaction.channel && interaction.guild ? await senderIdentities.get(interaction.guild.id, 'sanctions').catch(() => null) : null;
      if (identity?.name || identity?.avatar_url) await sendAs(interaction.channel, 'sanctions', payload);
      else await interaction.followUp(payload);
      return undefined;
    } catch (error) {
      logger.warn({ guildId: interaction.guild?.id, action: 'sanction-reply' }, `The custom sanction reply could not be sent as a follow-up: ${error.message}`);
      try { if (interaction.channel) await sendAs(interaction.channel, 'sanctions', payload); return undefined; } catch { /* Fall through to nothing: the sanction itself is already done. */ }
      return undefined;
    }
  }
  return interaction.editReply(payload);
}

/** The embed of a sanctions log entry from the server's template, or null to keep the usual one. */
async function sanctionLogEmbed({ modCase, guild, target, moderator, reason, duration, source = 'moderator', lang = currentLanguage() }) {
  try {
    const name = await templateFor(guild.id, modCase.type, 'log');
    if (!name) return null;
    const member = guild.members.cache.get(target.id) ?? null;
    const ctx = sanctionContext({ type: modCase.type, guild, user: target, member, moderator, reason, durationText: duration, expiresAt: modCase.expires_at, caseNumber: modCase.case_number, source, appealUrl: await appealUrlOf(guild.id, modCase.type), lang });
    if (name.startsWith('text:')) {
      const resolved = (await resolveVars(name.slice(5).trim(), ctx)).trim();
      return resolved ? { description: resolved.slice(0, 4000) } : null;
    }
    const payload = await templatePayload(guild.id, name, ctx);
    const embed = payload?.embeds?.[0];
    if (!embed) return null;
    const json = embed.toJSON();
    if (payload.content) json.description = json.description ? `${payload.content}\n${json.description}` : payload.content;
    return json;
  } catch (error) {
    logger.warn({ guildId: guild?.id, action: 'sanction-log' }, `The sanction log template failed: ${error.message}`);
    return null;
  }
}

module.exports = { actionText, sourceText, sanctionContext, sanctionDM, sanctionReply, sanctionLogEmbed, updateSanctionDm };
