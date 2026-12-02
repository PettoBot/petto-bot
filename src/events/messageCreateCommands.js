const { isPermissionError, permissionHelp } = require('../utils/permissionErrors');
const { isPayloadError } = require('../utils/payloadFallback');
const { Events, MessageFlags, PermissionsBitField } = require('discord.js');
const { plainMessage } = require('../utils/cardService');
const { ensureGuild } = require('../db/guilds');
const { buildInteractionFromMessage, tokenize } = require('../handlers/prefixInteraction');
const { unknownSubcommandCard, subcommandListCard, missingOptionCard } = require('../utils/usageCard');
const commandAliasesDb = require('../db/commandAliases');
const { getRemainingCooldownShared } = require('../utils/sharedCooldown');
const permissionsDb = require('../db/permissions');
const customCommandsDb = require('../db/customCommands');
const commandScope = require('../utils/commandScope');
const { getTemplate } = require('../db/embedTemplates');
const { build } = require('../utils/embedBuilder');
const { resolve } = require('../utils/embedVariables');
const { extractReactReplies, extractReactRepliesFromTemplate, applyReactReplies } = require('../utils/messageFlags');
const { textCard } = require('../utils/caseCard');
const { EMOJI } = require('../utils/emojis');
const moderationPermissions = require('../utils/moderationPermissions');
const { controlAction } = require('../utils/autoModControl');
const { applyWordRoute } = require('../utils/commandRestrictions');
const commandRules = require('../utils/commandRules');
const logger = require('../utils/logger');
const perf = require('../utils/perf');
const { commandLimiter, isStaffMember } = require('../utils/rateLimits');
const { logCommandUse } = require('../logging/extraLog');
const { recordCommandUse } = require('../db/commandUsage');
const { runCodeCommand } = require('../utils/codeCommands');
const { findTrigger } = require('../utils/codeTriggers');
const { peekGuildLanguage, t, formatDecimal } = require('../i18n');
const guildPrefixes = require('../utils/guildPrefixes');
const { isCommonWord } = require('../utils/commonWords');
const { isHiddenFrom, isHiddenWordFor, commandOfWord } = require('../utils/hiddenCommands');
// The team directory authorizes the team index and diagnostics; other tools retain their own operator checks.
async function hiddenFor(command, userId) {
  if (['team', 'guilddebug'].includes(command?.data?.name)) return !await require('../utils/userPrefixAccess').inTeamDirectory(String(userId ?? ''));
  return isHiddenFrom(command, userId);
}
async function hiddenWordFor(client, word, userId) {
  const command = commandOfWord(client, word);
  if (['team', 'guilddebug'].includes(command?.data?.name)) return hiddenFor(command, userId);
  if (!isHiddenWordFor(client, word, userId)) return false;
  return hiddenFor(command, userId);
}
// Loaded when a message comes in: it reaches for the configuration and the database, which the checks do without.
const activeUserPrefix = async (...args) => require('../utils/userPrefixAccess').activeUserPrefix(...args);

const DEFAULT_COOLDOWN_MS = 3000;
const UNKNOWN_COMMAND_DELETE_MS = 10_000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const prefixCache = new Map(); // guildId -> { prefixes, expiresAt }

function normalizePrefix(prefix) {
  const value = typeof prefix === 'string' ? prefix.trim() : '';
  return value || '!';
}

/** A prefix, a list of them or a server row as a clean list (never empty: `!` is the last resort). */
function normalizePrefixes(value) {
  if (Array.isArray(value)) {
    const list = guildPrefixes.prefixesOf({ prefixes: value });
    return list;
  }
  if (value && typeof value === 'object') return guildPrefixes.prefixesOf(value);
  return [normalizePrefix(value)];
}

function prefixMatches(content, prefix) {
  if (typeof content !== 'string' || !prefix || content.length < prefix.length) return false;
  return content.slice(0, prefix.length).toLocaleLowerCase() === prefix.toLocaleLowerCase();
}

function parsePrefixCommand(content, prefix) {
  if (!prefixMatches(content, prefix)) return null;

  const withoutPrefix = content.slice(prefix.length).trim();
  if (!withoutPrefix) return null;

  // Accept `p!help`, `p! help`, tabs, and repeated whitespace while keeping
  // the rest of the argument text intact for the existing tokenizer.
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(withoutPrefix);
  if (!match) return null;

  return {
    typedPrefix: content.slice(0, prefix.length),
    commandName: match[1].toLowerCase(),
    argText: match[2] ?? '',
  };
}

function permissionKey(json) {
  const raw = json.default_member_permissions;
  if (raw == null) return 'n/a';
  const bits = BigInt(raw);
  const names = Object.entries(PermissionsBitField.Flags)
    .filter(([, flag]) => flag !== 0n && (bits & flag) === flag)
    .map(([name]) => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase());
  return names.join(', ') || 'n/a';
}

/** `color` null: the same card with no colored side bar (the "command is turned off" notice). */
function warningPayload(message, text, color = 0xfed53c) {
  return {
    components: [textCard(`${EMOJI.WARNING} ${message.author}: ${text}`, color)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { repliedUser: false, parse: [] },
  };
}

/** The prefixes of a server, the main one first. */
async function getPrefixes(guildId) {
  const cached = prefixCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.prefixes;
  const guild = await ensureGuild(guildId);
  const prefixes = normalizePrefixes(guild);
  prefixCache.set(guildId, { prefixes, expiresAt: Date.now() + CACHE_TTL_MS });
  return prefixes;
}

/** The main prefix of a server (the first of its list). */
async function getPrefix(guildId) {
  return (await getPrefixes(guildId))[0];
}

/** Called by !prefix and the dashboard right after a successful change (one prefix or the whole list), so it takes effect immediately instead of waiting out the cache TTL. */
function setCachedPrefix(guildId, prefixes) {
  prefixCache.set(guildId, { prefixes: normalizePrefixes(prefixes), expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * Whether a word is something Petto answers in this server: a command, an alias, a route, a server alias or a custom command
 * that starts with the prefix. A word prefix (`petto help`) only starts a command when this is true.
 */
function knownNameChecker(client, guildId, userId = null) {
  return async (name) => {
    // A word of a command that is hidden everywhere (`/music`) is not a command for anybody outside the Petto team: `petto play` is chat.
    if (await hiddenWordFor(client, name, userId)) return false;
    // `/me` is a command, but also Spanish for "me": `petto me ayudas` is chat. With a symbol prefix (`!me`) it is the command.
    if (client.commands?.has(name)) return !isCommonWord(name);
    // An everyday word (`is`, `si`, `um`) that is also a short alias is a command with a symbol prefix (`!is`) but chat after a word
    // prefix: `petto is the best` is not `!image sepia`. A server alias or a custom command was chosen by the server, so it stays.
    if (client.commandAliases?.has(name) || client.commandRoutes?.has(name)) return !isCommonWord(name);
    if (await commandAliasesDb.get(guildId, name).catch(() => null)) return true;
    const row = await customCommandsDb.getCommand(guildId, name).catch(() => null);
    return Boolean(row && (!row.trigger_type || row.trigger_type === 'command'));
  };
}

/** Whether the server has an alias or a custom command with this word (they win over the short aliases, which are Petto's own). */
async function serverUsesWord(guildId, name) {
  if (await commandAliasesDb.get(guildId, name).catch(() => null)) return true;
  const row = await customCommandsDb.getCommand(guildId, name).catch(() => null);
  return Boolean(row && (!row.trigger_type || row.trigger_type === 'command'));
}

/**
 * How a message starts a command, or null: an @mention of the bot (always works), or a prefix of the server (any of its list) or the
 * personal prefix of the author. See guildPrefixes.matchPrefix for the rules; `main` and `word` tell if an unknown word may be answered.
 */
async function findPrefixWay(message) {
  const botId = message.client.user?.id;
  const mention = botId ? [`<@${botId}>`, `<@!${botId}>`].find((p) => message.content.startsWith(p)) : null;
  if (mention) {
    const parsed = parsePrefixCommand(message.content, mention);
    return parsed ? { ...parsed, source: 'mention', main: true, word: false, mention: true } : null;
  }
  const prefixes = await getPrefixes(message.guild.id).catch(() => ['!']);
  const personal = await activeUserPrefix(message.client, message.author.id).catch(() => null);
  const way = await guildPrefixes.matchPrefix(message.content, { prefixes, personal, isKnown: knownNameChecker(message.client, message.guild.id, message.author.id) });
  return way ? { ...way, mention: false } : null;
}

/** Whether the member has the permission a command declares (nothing declared: everybody). A member without readable permissions is a member who may not. */
function checkDefaultPermission(json, member) {
  if (json.default_member_permissions == null) return true;
  const permissions = member?.permissions;
  return typeof permissions?.has === 'function' && permissions.has(BigInt(json.default_member_permissions)) === true;
}

function effectiveCommandData(command, argText) {
  const json = command.data.toJSON();
  const firstToken = tokenize(argText)[0]?.toLowerCase();
  const override = command.prefixPermissionOverrides?.[firstToken];
  if (override === undefined) return json;
  return { ...json, default_member_permissions: String(override) };
}

function containsArgumentVariable(value) {
  if (typeof value === 'string') return /\{(?:args(?:_raw)?|arguments|arg_count|arg\d{1,2}|args_from:\d{1,2})\}/i.test(value);
  if (Array.isArray(value)) return value.some((item) => containsArgumentVariable(item));
  if (value && typeof value === 'object') return Object.values(value).some((item) => containsArgumentVariable(item));
  return false;
}

/** Falls back here whenever `commandName` doesn't match a real command — tries a guild's admin-defined custom commands before giving up silently. */
async function runCustomCommand(message, commandName, argText = '', prefix = '!') {
  const row = await customCommandsDb.getCommand(message.guild.id, commandName).catch(() => null);
  // A command that has its own trigger is only set off by that trigger, not by the prefix of Petto.
  if (!row || (row.trigger_type && row.trigger_type !== 'command')) return false;
  return runCustomCommandRow(message, row, commandName, argText, prefix);
}

/** Runs a custom command that was already found: its code, its saved embed or its text. */
async function runCustomCommandRow(message, row, commandName, argText = '', prefix = '!', serverPrefix = prefix) {
  if (row.code) return runCodeCommand(message, row, argText, prefix, serverPrefix);
  // A command that is not for this member or this channel (the channels and roles it is allowed in or blocked from, NSFW) stays quiet, like any word that is not a command.
  if (!commandScope.allows(row.options, message.member, message.channel)) return true;
  // A restricted command answers a member who is not a moderator in the channel the server chose, not where it was used.
  const redirect = commandScope.redirectChannel(row.options, message.member, message.guild);
  const answer = (payload) => (redirect
    ? redirect.send({ ...payload, content: `<@${message.author.id}>${payload.content ? ` ${payload.content}` : ''}`, allowedMentions: { parse: [], users: [message.author.id], repliedUser: false } })
    : message.reply(payload));
  message.channel.sendTyping().catch(() => {});

  const argTokens = tokenize(argText);
  const ctx = {
    member: message.member,
    guild: message.guild,
    channel: message.channel,
    message,
    args: argText,
    argTokens,
    commandName,
    prefix,
  };
  const { text: cleanedResponse, emojis: reactReplies } = extractReactReplies(row.response ?? '');
  const allowedMentions = { parse: [], users: [message.author.id], repliedUser: false };

  try {
    const doc = row.embed_template ? await getTemplate(message.guild.id, row.embed_template) : null;
    const needsArgs = containsArgumentVariable(row.response ?? '') || containsArgumentVariable(doc?.data);
    if (needsArgs && !argText.trim()) {
      const lang = (message.pettoLang ?? peekGuildLanguage(message.guild.id));
      await message.reply(warningPayload(message, t(lang, 'core.customCommand.needsText', { prefix, command: commandName }))).catch(() => {});
      return true;
    }

    if (doc) {
      const templateReactReplies = [];
      const templateData = extractReactRepliesFromTemplate(doc.data, templateReactReplies);
      const payload = await build(templateData, ctx);
      const sent = await answer({ content: payload.content, embeds: payload.embeds, components: payload.components, files: payload.files, allowedMentions }).catch(() => null);
      if (sent && (reactReplies.length || templateReactReplies.length)) await applyReactReplies(sent, [...reactReplies, ...templateReactReplies]);
      return true;
    }
    if (cleanedResponse) {
      const plain = await plainMessage(cleanedResponse, ctx);
      const sent = await answer({ ...plain, allowedMentions }).catch(() => null);
      if (sent && reactReplies.length) await applyReactReplies(sent, reactReplies);
    } else if (reactReplies.length) {
      await applyReactReplies(message, reactReplies);
    }
  } catch (err) {
    logger.error(`Failed to run custom command "${commandName}" in guild ${message.guild.id}:`, err);
  }
  return true;
}

/**
 * The next question of a conversation with `ask`, as the command it stands for, or null. It is only that for a reply to one of the AI answers of this bot
 * written by the member who asked it (utils/askAi.js `isFollowUp`), and only where `ask` may be used by that member: a rule of the server (turned off here,
 * restricted to roles, a permission level) makes it plain chat again, with no notice. A server that uses the word `ask` for its own alias or custom command
 * keeps it. Any other message costs nothing: a message that is not a reply returns at once.
 */
async function askFollowUp(message, mainPrefix) {
  if (!message.reference?.messageId || typeof message.content !== 'string') return null;
  const askAi = require('../utils/askAi');
  if (!await askAi.isFollowUp(message)) return null;
  const route = message.client.commandRoutes?.get('ask');
  const command = route ? message.client.commands?.get(route.command) : null;
  if (!command || await serverUsesWord(message.guild.id, 'ask')) return null;
  const names = commandRules.ruleNames(command, { route, subcommand: 'ask' });
  if (await commandRules.disabledFor(message.guild.id, names, message.channel.id, undefined, commandRules.categoriesOf(message.channel))) return null;
  if (await commandRules.restrictedForNames(message.guild.id, names, message.member).catch(() => ({}))) return null;
  for (const name of commandRules.permissionNames(command, { subcommand: 'ask' })) {
    if (!await permissionsDb.hasCommandPermission(message.guild.id, name, message.member).catch(() => false)) return null;
  }
  return { typedPrefix: mainPrefix, commandName: 'ask', argText: message.content, source: 'ask-follow-up', main: true, word: false, mention: false };
}

/**
 * True when the message is a command for the bot: it starts with the server prefix (or an @mention of the bot) and the
 * first word is a command, an alias or a server alias. Other features use it to leave command messages alone, so a
 * word inside the command text does not set off an autoresponder.
 */
async function isCommandMessage(message) {
  if (!message.guild || typeof message.content !== 'string') return false;
  const parsed = await findPrefixWay(message);
  if (!parsed) return false;
  const name = parsed.commandName;
  // The words of a command hidden everywhere are not commands for everybody outside the team (another bot's `!play` is just a message).
  if (await hiddenWordFor(message.client, name, message.author.id)) return false;
  if (message.client.commands?.has(name) || message.client.commandAliases?.has(name) || message.client.commandRoutes?.has(name)) return true;
  const alias = await commandAliasesDb.get(message.guild.id, name).catch(() => null);
  return Boolean(alias);
}

module.exports = {
  name: Events.MessageCreate,
  isCommandMessage,
  knownNameChecker,
  setCachedPrefix,
  getPrefixes,
  normalizePrefix,
  prefixMatches,
  parsePrefixCommand,
  async execute(message) {
    // The cheapest checks first, before anything is read or looked up: bots, webhooks and system messages never start a command.
    if (message.author.bot || message.webhookId || message.system || !message.guild) return;

    // An @mention of the bot always works, so a server can never get locked out if it forgets its prefixes. Then the prefixes of the
    // server (any of the list, the longest first) and the personal one of the author (boosters, Premium, partners, the team).
    let parsed = await findPrefixWay(message);
    const mainPrefix = await getPrefix(message.guild.id).catch(() => '!');
    if (!parsed) {
      // Not a command of Petto: it may still set off a custom command that has its own prefix or words.
      const trigger = await findTrigger(message.guild.id, message.content).catch(() => null);
      if (trigger) { await runCustomCommandRow(message, trigger.row, trigger.row.name, trigger.args, trigger.prefix, mainPrefix); return; }
      // A reply to one of the answers of `ask` written by the member who asked it is their next question (no command word): it goes on as `!ask <text>`.
      parsed = await askFollowUp(message, mainPrefix);
      if (!parsed) return;
    }

    // The limits of the commands (utils/rateLimits.js): a bucket for each person and each server, checked here, before any lookup. A command that is dropped
    // says so once (a small reaction, at most once for a person every 30 seconds), never once for each message. The team is never limited; staff get more.
    const limiter = commandLimiter();
    const staff = isStaffMember(message.member);
    const verdict = limiter.check({ userId: message.author.id, guildId: message.guild.id, staff });
    if (!verdict.ok) {
      if (limiter.shouldNotify(message.author.id)) message.react('\u23F3').catch(() => {});
      return;
    }

    const prefix = parsed.typedPrefix;
    const lang = (message.pettoLang ?? peekGuildLanguage(message.guild.id));
    let commandName = parsed.commandName;
    let argText = parsed.argText;

    // Server-defined aliases are prefix-only, matching the rest of Petto's configurable
    // command surface. `{0}`, `{1}`, ... refer to arguments supplied after the alias.
    // A short alias (`!is`) never takes a word from the server: an alias or a custom command the server wrote with that word wins.
    // A word of a command hidden everywhere (`/music`: `!music`, `!play`, `!skip`...) is not a command for anybody outside the Petto team: like a short alias it
    // gives way to a word the server chose, and otherwise the message is not a command at all (no answer, not even "unknown command").
    let hiddenWord = await hiddenWordFor(message.client, commandName, message.author.id);
    const shortRoute = message.client.commandRoutes?.get(commandName)?.short || message.client.commandRoutes?.get(commandName)?.yieldsToServer ? message.client.commandRoutes.get(commandName) : null;
    const serverOwnsIt = (shortRoute || hiddenWord) ? await serverUsesWord(message.guild.id, commandName) : false;
    if (hiddenWord && !serverOwnsIt) {
      const trigger = await findTrigger(message.guild.id, message.content).catch(() => null);
      if (trigger) await runCustomCommandRow(message, trigger.row, trigger.row.name, trigger.args, trigger.prefix, mainPrefix);
      return;
    }
    if (serverOwnsIt || (!message.client.commands.has(commandName) && !message.client.commandAliases.has(commandName) && !message.client.commandRoutes?.has(commandName))) {
      const configuredAlias = await commandAliasesDb.get(message.guild.id, commandName).catch(() => null);
      if (configuredAlias) {
        const targetTokens = tokenize(configuredAlias.command);
        const inputTokens = tokenize(argText);
        const expanded = targetTokens.flatMap((token) => {
          const match = /^\{(\d+)\}$/.exec(token);
          if (match) return inputTokens[Number(match[1])] === undefined ? [] : [inputTokens[Number(match[1])]];
          return [token.replace(/\{(\d+)\}/g, (_, index) => inputTokens[Number(index)] ?? '')];
        });
        commandName = (expanded.shift() ?? '').toLowerCase();
        argText = expanded.join(' ');
      }
    }

    // `!clear names|nicknames|all` deletes your saved history; `!clear 100` and the rest stay the channel's clear.
    if (commandName === 'clear' && /^(names?|nicknames?|nicks?|all|history)(\s|$)/i.test(argText.trim())) {
      const what = argText.trim().split(/\s+/)[0].toLowerCase();
      commandName = 'profilehistory';
      argText = `clear ${/^name/.test(what) ? 'names' : /^nick/.test(what) ? 'nicknames' : 'all'}`;
    }

    const prefixRoute = serverOwnsIt ? undefined : message.client.commandRoutes?.get(commandName);
    if (prefixRoute) {
      // A route can send some first words elsewhere: `!forcenick list` is `!nickname forced`, `!forcenick @a b` is `!nickname force @a b`.
      const word = applyWordRoute(prefixRoute.words, prefixRoute.command, argText);
      commandName = prefixRoute.command;
      argText = word ? word.argText : [...prefixRoute.args, argText].filter(Boolean).join(' ');
    }

    let canonicalName = message.client.commandAliases.get(commandName) ?? commandName;
    let command = message.client.commands.get(canonicalName);
    // A command can send a first word to another command (`!timeout list` is `!mute list`, `!hardban list` is `!ban list hard`).
    const wordRoute = command ? applyWordRoute(command.prefixWords, canonicalName, argText) : null;
    // An umbrella that sends its first word to the command it wraps (`!config prefix set` is `!prefix set`): the rules of the umbrella still apply.
    // (and the names the rules of the umbrella were saved under before, `community` for what is `/suggest` and `/request` now)
    const viaUmbrella = wordRoute && (command.umbrella || command.rulesViaWords) ? [command.data.name, ...(command.legacyRuleNames ?? [])] : null;
    if (wordRoute) {
      canonicalName = message.client.commandAliases.get(wordRoute.commandName) ?? wordRoute.commandName;
      command = message.client.commands.get(canonicalName);
      argText = wordRoute.argText;
    }
    // Shorter ways of writing a command (`!purge bots 50`), turned into its usual form before it is read.
    if (typeof command?.prefixArgs === 'function') argText = command.prefixArgs(argText);
    const automodControlAction = canonicalName === 'automod' ? controlAction(argText) : null;
    const hiddenAutomodControl = Boolean(automodControlAction && automodControlAction !== 'invalid');
    if (hiddenAutomodControl) argText = `control ${automodControlAction}`;
    // The same for a way in that was not the typed word (a server alias, a first word sent on): a hidden command does not exist for the people outside the team.
    if (await hiddenFor(command, message.author.id)) { command = null; hiddenWord = true; }
    // Slash-only commands can open native Discord modals and must not be
    // executed through the pseudo-interaction used by prefix commands.
    if (command?.slashOnly) return;
    if (!command || !command.data || (command.data.toJSON().type ?? 1) !== 1) {
      let handled = await runCustomCommand(message, canonicalName, argText, prefix);
      if (!handled) {
        // A prefix of its own that starts like the prefix of Petto, such as !! next to !
        const trigger = await findTrigger(message.guild.id, message.content).catch(() => null);
        if (trigger) { await runCustomCommandRow(message, trigger.row, trigger.row.name, trigger.args, trigger.prefix, mainPrefix); handled = true; }
      }
      // Only the main prefix of the server answers "I don't know that command", and only to something written like a command
      // (`!es el mejor`). The other prefixes, the word ones (`petto es el mejor`), the personal one and a lone symbol are chat.
      if (!handled && !hiddenWord && (parsed.mention || guildPrefixes.answersUnknown(parsed))) {
        // A typo gets the closest commands (the same suggestions `!help <word>` gives): `!bna` answers "Did you mean `!ban`?".
        // (A nicety: if it ever fails, the plain answer still goes out.)
        let close = '';
        try { close = require('../commands/utility/help').suggestCommands(message.client, canonicalName).map((name) => `\`${prefix}${name}\``).join(', '); } catch { /* the plain answer */ }
        const warning = await message
          .reply({ components: [textCard(t(lang, close ? 'core.unknownCommandSuggest' : 'core.unknownCommand', { emoji: EMOJI.WARNING, command: canonicalName, prefix, suggestions: close }))], flags: MessageFlags.IsComponentsV2, allowedMentions: { repliedUser: false } })
          .catch(() => null);
        // Matches bli: the "unknown command" nudge clears itself out instead of cluttering chat.
        if (warning) setTimeout(() => warning.delete().catch(() => {}), UNKNOWN_COMMAND_DELETE_MS);
      }
      return;
    }

    // A route can stand for one action of a command (`!hug` is `/action` hug): `!disablecommand hug` turns off that action only, and
    // turning off the whole command (`!disablecommand act`, or its category) turns off every action too. The slash command asks
    // the same function (utils/commandRules.js).
    const ruleNames = commandRules.ruleNames(command, { route: prefixRoute, subcommand: commandRules.subcommandOfText(command, argText), group: commandRules.groupOfText(command, argText), via: viaUmbrella });
    const found = hiddenAutomodControl ? null : await commandRules.disabledFor(message.guild.id, ruleNames, message.channel.id, undefined, commandRules.categoriesOf(message.channel));
    const disabled = found?.row ?? null;
    const disableName = found?.name ?? canonicalName;
    if (disabled) {
      // The usual warning card (the warning icon and who asked) with no colored side bar, that clears itself out like the
      // "unknown command" one. The icon comes from warningPayload, so the text goes without its own.
      const text = disabled.channel_id
        ? t(lang, 'core.disabled.channel', { emoji: '', command: `${prefix}${disableName}`, channel: `<#${disabled.channel_id}>` })
        : t(lang, 'core.disabled.server', { emoji: '', command: `${prefix}${disableName}` });
      const notice = await message.reply(warningPayload(message, text.trim(), null)).catch(() => null);
      if (notice) setTimeout(() => notice.delete().catch(() => {}), UNKNOWN_COMMAND_DELETE_MS);
      return;
    }

    // Real command, actually going to run now — the "Bot is typing..." indicator is the only
    // feedback a message-based command can give before its reply lands, so fire it as early as
    // possible instead of leaving the channel silent through cooldown/permission/arg-parsing
    // checks and the command's own DB/Discord API calls.
    message.channel.sendTyping().catch(() => {});

    const cooldownMs = command.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    const remaining = await getRemainingCooldownShared(canonicalName, message.author.id, cooldownMs);
    if (remaining > 0) {
      await message.reply(warningPayload(message, t(lang, 'core.cooldown', { seconds: formatDecimal(lang, remaining / 1000), prefix, command: canonicalName }))).catch(() => {});
      return;
    }

    perf.setCommand(`${prefix}${canonicalName}`);
    // What only reads (the configured role, the levels and the restrictions) is asked at the same time: the member waits for the slowest read and
    // not for the sum of all of them; the answers are looked at in the same order as always.
    const roleCheck = command.category === 'moderation'
      ? moderationPermissions.hasConfiguredRole(message.guild.id, canonicalName, message.member).catch((err) => {
        logger.error('Error checking configured moderation role:', err);
        return false;
      })
      : null;
    const levelChecks = hiddenAutomodControl ? null : Promise.allSettled(commandRules.permissionNames(command, { subcommand: commandRules.subcommandOfText(command, argText), group: commandRules.groupOfText(command, argText), via: viaUmbrella })
      .map((name) => permissionsDb.hasCommandPermission(message.guild.id, name, message.member)));
    // !restrictcommand: only the roles chosen for this command (administrators always can).
    const restrictedCheck = hiddenAutomodControl ? null : commandRules.restrictedForNames(message.guild.id, ruleNames, message.member).catch((err) => {
      logger.error('Error checking restricted command:', err);
      return null;
    });
    levelChecks?.catch?.(() => {});
    restrictedCheck?.catch?.(() => {});

    const moderationRoleOverride = roleCheck ? await roleCheck : false;

    const permissionData = effectiveCommandData(command, argText);
    if (!hiddenAutomodControl && !moderationRoleOverride && !checkDefaultPermission(permissionData, message.member)) {
      await message.reply(warningPayload(message, t(lang, 'core.missingPermission', { permission: permissionKey(permissionData) }))).catch(() => {});
      return;
    }

    // The level set for the command, and for the old command a subcommand of an umbrella wraps (`!server info` asks for `serverinfo` too).
    if (levelChecks && !moderationRoleOverride) {
      for (const outcome of await levelChecks) {
        if (outcome.status === 'rejected') {
          logger.error('Error checking custom command permission level:', outcome.reason);
          break;
        }
        if (!outcome.value) {
          await message.reply(warningPayload(message, t(lang, 'core.missingLevel', { prefix, command: canonicalName }))).catch(() => {});
          return;
        }
      }
    }

    const restricted = restrictedCheck ? await restrictedCheck : null;
    if (restricted) {
      await message.reply(warningPayload(message, t(lang, 'core.restricted', { command: restricted.name, roles: restricted.roles.map((id) => `<@&${id}>`).join(', ') }))).catch(() => {});
      return;
    }

    let interaction;
    try {
      interaction = await buildInteractionFromMessage(message, command, argText);
    } catch (err) {
      // Something specific that the parser said (a role that was not found...) is told as it is; a missing option, or a way of
      // writing it that cannot be read, gets a card with how to write it.
      if (err.userFacing && !err.missingOption) {
        await message.reply(warningPayload(message, err.message)).catch(() => {});
        return;
      }
      await message.reply(missingOptionCard({ command, prefix, name: canonicalName, argText, missing: err.missingOption ?? null, lang })).catch(() => {});
      return;
    }

    if (!interaction) {
      // `!mod` alone is not a mistake: it lists what the command does.
      if (command.listSubcommandsWhenEmpty && !tokenize(argText).length) {
        await message.reply(subcommandListCard({ command, prefix, name: canonicalName, lang })).catch(() => {});
        return;
      }
      await message.reply(unknownSubcommandCard({ command, prefix, name: canonicalName, typed: tokenize(argText)[0] ?? '', lang })).catch(() => {});
      return;
    }

    interaction.typedPrefix = prefix;
    // The language of the server, found once here so the command does not look it up again.
    interaction.pettoLang = lang;
    interaction.pettoModerationRoleAllowed = moderationRoleOverride;
    interaction.pettoAutomodControl = hiddenAutomodControl;

    // The `commands` log category: the name of the command only, and only when a channel is set for it.
    if (!hiddenAutomodControl) logCommandUse({ guild: message.guild, user: message.author, channel: message.channel, name: canonicalName, prefix, subcommand: interaction.options.getSubcommand(false) }, message.client);
    // Counted for /topcommands (in memory; written in batches, so it never slows the command).
    if (!hiddenAutomodControl) recordCommandUse(canonicalName);

    // At most a few commands run at once in the whole bot (the line is short and bounded; staff and the team have a share kept for them).
    const slot = await limiter.acquire({ userId: message.author.id, staff });
    if (!slot.ok) {
      if (limiter.shouldNotify(message.author.id)) message.react('\u23F3').catch(() => {});
      return;
    }
    if (message.guild?.id && message.author?.id && message.guild.ownerId !== message.author.id) {
      const { checkModCommandLimit, formatModLimitMessage } = require('../db/ag1ModExtras');
      const limitCheck = await checkModCommandLimit(message.guild.id, message.author.id, canonicalName).catch(() => ({ allowed: true }));
      if (!limitCheck.allowed) {
        await message.reply(warningPayload(message, formatModLimitMessage(lang, limitCheck.limit, limitCheck.windowSeconds))).catch(() => {});
        return;
      }
    }
    try {
      await command.execute(interaction, message.client);
    } catch (err) {
      // A missing permission is the server's to fix: it is told in plain words and kept out of the channel of errors.
      // Something the member did (a missing argument...) is not a bug: it is told to them, with how to write it, and kept out of the error channel.
      if (isPermissionError(err)) logger.warn(`Missing permission running ${prefix}${canonicalName}: ${err.message} (code ${err.code})`);
      else if (err.userFacing) logger.info(`${prefix}${canonicalName}: ${err.message}`);
      else logger.error(`Error executing ${prefix}${canonicalName}:`, err);
      const errorReply = err.missingOption
        ? missingOptionCard({ command, prefix, name: canonicalName, argText, missing: err.missingOption, lang })
        : warningPayload(message, err.userFacing ? err.message : isPermissionError(err) ? permissionHelp(err, lang, { guild: message.guild, feature: `command:${canonicalName}` }) : isPayloadError(err) ? t(lang, 'core.replyTooLong') : t(lang, 'core.error'));
      if (interaction.deferred || interaction.replied) await interaction.editReply(errorReply).catch(() => {});
      else await interaction.reply(errorReply).catch(() => {});
    } finally {
      slot.release();
    }
  },
};
