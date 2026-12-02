// Converts prefix messages into the interaction shape used by command modules.
const { ApplicationCommandOptionType, MessageFlags } = require('discord.js');
const ms = require('ms');
const { resolveRole } = require('../utils/roleResolve');
const { resolveUser } = require('../utils/userResolve');
const { dropTokens, channelByName } = require('../utils/codeArgs');
const { looksLikeScript } = require('../utils/embedScript');
const { t, currentLanguage } = require('../i18n');
const { sendWithPlainFallback } = require('../utils/payloadFallback');

/** Splits a command's argument text into tokens, treating "quoted strings" and 'single-quoted' as one token each. */
function tokenize(content) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(content))) tokens.push(m[1] ?? m[2] ?? m[3]);
  return tokens;
}

/**
 * The words typed after a command, with the old ways of writing the first one turned into what the command has now: a word that stands for a
 * subcommand (`prefixSubcommandAliases`: `!role in` is `members`) and a path of two words that moved (`prefixPathAliases`: `!boosterrole admin base` is
 * `settings base-role`). Pure; the same reading is used to run the command, to find its rules and to explain how to write it.
 */
function normalizeTokens(command, tokens) {
  const normalized = [...tokens];
  const paths = command.prefixPathAliases;
  if (paths && normalized.length >= 2) {
    const moved = paths[`${normalized[0]} ${normalized[1]}`.toLowerCase()];
    if (moved) return [...moved.split(' '), ...normalized.slice(2)];
  }
  if (normalized[0]) normalized[0] = command.prefixSubcommandAliases?.[normalized[0].toLowerCase()] ?? normalized[0];
  return normalized;
}

/**
 * Walks a command's `.data.toJSON()` shape to find which (sub)command the first
 * one or two tokens select, returning its declared options (still ordered
 * required-first, same as Discord enforces when the SlashCommandBuilder was built)
 * and the remaining tokens meant for those options. Returns null if the tokens
 * don't match any known subcommand (caller should show usage/help).
 */
function resolveSubcommandOptions(json, tokens) {
  const topOptions = json.options ?? [];
  const hasSub = topOptions.some((o) => o.type === ApplicationCommandOptionType.Subcommand || o.type === ApplicationCommandOptionType.SubcommandGroup);

  if (!hasSub) {
    return { subcommand: null, subcommandGroup: null, optionDefs: topOptions, remainingTokens: tokens };
  }

  const first = tokens[0]?.toLowerCase();
  const groupEntry = topOptions.find((o) => o.type === ApplicationCommandOptionType.SubcommandGroup && o.name === first);

  if (groupEntry) {
    const second = tokens[1]?.toLowerCase();
    const subEntry = groupEntry.options?.find((o) => o.type === ApplicationCommandOptionType.Subcommand && o.name === second);
    if (!subEntry) return null;
    return { subcommand: subEntry.name, subcommandGroup: groupEntry.name, optionDefs: subEntry.options ?? [], remainingTokens: tokens.slice(2) };
  }

  const subEntry = topOptions.find((o) => o.type === ApplicationCommandOptionType.Subcommand && o.name === first);
  if (subEntry) {
    return { subcommand: subEntry.name, subcommandGroup: null, optionDefs: subEntry.options ?? [], remainingTokens: tokens.slice(1) };
  }

  return null;
}

const SNOWFLAKE_RE = /^\d{15,25}$/;
const MENTION_OR_ID_RE = /^(<@!?\d+>|<@&\d+>|<#\d+>|\d{15,25})$/;
// Broader than MENTION_OR_ID_RE (any-length \d+, not just snowflakes) — for options that are
// genuinely lists of short tokens (case/warn numbers), not just mentions/IDs.
const LIST_TOKEN_RE = /^(<@!?\d+>|<@&\d+>|<#\d+>|\d+)$/;
const LIST_OPTION_NAMES = new Set(['users', 'roles', 'cases', 'channels']);

function resolveRoleToken(guild, token) {
  return resolveRole(guild, token);
}

function resolveChannelToken(guild, token) {
  if (!token) return null;
  const channelName = token.startsWith('#') ? token.slice(1) : token;
  const id = channelName.replace(/[<#>]/g, '');
  if (SNOWFLAKE_RE.test(id)) return guild.channels.cache.get(id) ?? null;
  // The exact name first, then the same letters without the emojis and signs servers put around names (`📢・anuncios`).
  return guild.channels.cache.find((c) => c.name.toLowerCase() === channelName.toLowerCase()) ?? channelByName(guild, channelName);
}

function parseBoolToken(token) {
  if (!token) return null;
  const t = token.toLowerCase();
  if (['true', 'on', 'yes', 'enable', 'enabled', '1'].includes(t)) return true;
  if (['false', 'off', 'no', 'disable', 'disabled', '0'].includes(t)) return false;
  return null;
}

/** Converts one raw token into the value type a given option definition expects, or null if it doesn't fit. */
async function convertToken(message, def, token, resolveContext = {}) {
  if (token === undefined) return null;
  switch (def.type) {
    case ApplicationCommandOptionType.User:
      return resolveUser(message.client, token, message.guild, resolveContext);
    case ApplicationCommandOptionType.Role:
      return resolveRoleToken(message.guild, token);
    case ApplicationCommandOptionType.Channel:
      return resolveChannelToken(message.guild, token);
    case ApplicationCommandOptionType.Integer:
    case ApplicationCommandOptionType.Number: {
      const n = Number(token);
      return Number.isNaN(n) ? null : n;
    }
    case ApplicationCommandOptionType.Boolean: {
      const value = parseBoolToken(token);
      // A command that reads bare words (`prefixBareFlags`): the name of the option alone turns it on (`!role all @Role remove preview`).
      if (value === null && resolveContext.bareFlags && token.toLowerCase().replaceAll('-', '_') === def.name) return true;
      return value;
    }
    // A file is the one sent with the message (see getAttachment); a word typed there belongs to the next option.
    case ApplicationCommandOptionType.Attachment:
      return null;
    case ApplicationCommandOptionType.String:
    default:
      return token;
  }
}

const FLAG_RE = /^--([a-z_-]+)$/i;

async function extractFlags(message, tokens, optionDefs, resolveContext) {
  const defByName = new Map(optionDefs.map((d) => [d.name, d]));
  const remaining = [];
  const flagValues = {};

  for (let i = 0; i < tokens.length; i++) {
    const match = FLAG_RE.exec(tokens[i]);
    const flagName = match ? match[1].toLowerCase().replace(/-/g, '_') : null;
    const def = flagName ? defByName.get(flagName) : null;
    if (def && tokens[i + 1] !== undefined) {
      const value = await convertToken(message, def, tokens[i + 1], resolveContext);
      if (value !== null) {
        flagValues[def.name] = value;
        i++;
        continue;
      }
    }
    // `--preview` with no value after it is on, for the commands that read bare words.
    if (def && resolveContext.bareFlags && def.type === ApplicationCommandOptionType.Boolean) {
      flagValues[def.name] = true;
      continue;
    }
    remaining.push(tokens[i]);
  }

  return { remaining, flagValues };
}

/**
 * Fills option values positionally, in the order Discord already requires (required
 * options before optional ones). Non-last STRING options greedily consume consecutive
 * mention/ID-shaped tokens (covers "users"/"roles"-style multi-target lists); otherwise
 * they fall back to a single token, so a multi-word value needs "quotes" unless it's the
 * command's final option (which always consumes every remaining token as free text).
 * Optional User/Role/Channel/Integer/Boolean tokens that don't fit their slot are left
 * for the next option instead of being force-consumed, so skipping an optional works
 * as long as what follows unambiguously resolves to a different type.
 */
async function parsePositional(message, optionDefs, tokens, resolveContext, { greedyStringOption = null } = {}) {
  const values = {};
  let i = 0;

  for (let idx = 0; idx < optionDefs.length; idx++) {
    const def = optionDefs[idx];
    const isLast = idx === optionDefs.length - 1;
    // Only reserve room for options after this one that are actually required — an optional
    // one can simply end up unset if the message runs out of tokens, same as slash commands.
    const defsAfter = optionDefs.slice(idx + 1).filter((d) => d.required).length;
    if (i >= tokens.length) continue;

    if (def.type === ApplicationCommandOptionType.String) {
      if (def.name === greedyStringOption) {
        const takeUntil = Math.max(i, tokens.length - defsAfter);
        if (takeUntil > i) {
          values[def.name] = tokens.slice(i, takeUntil).join(' ');
          i = takeUntil;
        }
        continue;
      }

      if (isLast) {
        values[def.name] = tokens.slice(i).join(' ');
        i = tokens.length;
        continue;
      }

      // "duration" is the other common non-last optional string (e.g. /case edit <case> [duration] [reason])
      // — validate its shape instead of blindly grabbing a token, so a quoted reason meant for a later
      // slot doesn't get misread as the duration and vice versa.
      if (def.name === 'duration') {
        if (typeof ms(tokens[i]) === 'number') {
          values[def.name] = tokens[i];
          i++;
        }
        continue;
      }

      const listRe = LIST_OPTION_NAMES.has(def.name) ? LIST_TOKEN_RE : MENTION_OR_ID_RE;
      const consumed = [];
      while (i < tokens.length && listRe.test(tokens[i]) && tokens.length - i > defsAfter) {
        consumed.push(tokens[i]);
        i++;
      }
      if (!consumed.length) {
        consumed.push(tokens[i]);
        i++;
      }
      values[def.name] = consumed.join(' ');
      continue;
    }

    const value = await convertToken(message, def, tokens[i], resolveContext);
    if (value !== null) {
      values[def.name] = value;
      i++;
    }
  }

  return values;
}

async function parseOptions(message, optionDefs, tokens, resolveContext, parseConfig = {}) {
  const { remaining, flagValues } = await extractFlags(message, tokens, optionDefs, resolveContext);
  // The options a command only takes by name (`--joined_after 30d`) are not filled by position: a word that is not for them goes to the next option.
  const flagOnly = new Set(parseConfig.flagOnlyOptions ?? []);
  const unfilledDefs = optionDefs.filter((d) => !(d.name in flagValues) && !flagOnly.has(d.name));
  const positionalValues = await parsePositional(message, unfilledDefs, remaining, resolveContext, parseConfig);
  return { ...flagValues, ...positionalValues };
}

function missingArgError(name) {
  const err = new Error(t(currentLanguage(), 'core.missingArgument', { name }));
  err.userFacing = true;
  err.missingOption = name;
  return err;
}

function getOpt(values, name, required) {
  const v = values[name];
  if (v === undefined || v === null) {
    if (required) throw missingArgError(name);
    return null;
  }
  return v;
}

/** Strips the Ephemeral flag (meaningless for a plain message reply) while preserving everything else, e.g. IsComponentsV2. */
function sanitizePayload(payload) {
  if (!payload || typeof payload !== 'object' || typeof payload.flags !== 'number') return payload;
  const flags = payload.flags & ~MessageFlags.Ephemeral;
  return { ...payload, flags: flags || undefined };
}

/**
 * Builds an object shaped enough like a discord.js ChatInputCommandInteraction that
 * every existing command's execute(interaction) runs unmodified: same .options.getX(),
 * .member/.guild/.user/.client/.channel, and reply()/deferReply()/editReply()/followUp()
 * — reply()/editReply() both just resolve to a real message send under the hood, since a
 * prefix command has no 3-second ack window or ephemeral concept to route around.
 */
/** The channel of the message while it still exists (a deleted channel leaves `message.channel` empty). */
function liveChannel(message) {
  return message.channel ?? message.client?.channels?.cache?.get(message.channelId) ?? null;
}

/** Discord refuses a reply to a message that no longer exists: 10008 (unknown message) or 50035 about the message reference. */
function isUnknownReference(error) {
  if (!error) return false;
  if (error.code === 10008) return true;
  return error.code === 50035 && /message_reference|message reference|MESSAGE_REFERENCE_UNKNOWN_MESSAGE|Unknown message/i.test(`${error.message ?? ''} ${JSON.stringify(error.rawError ?? '')}`);
}

function buildPseudoInteraction(message, { commandName, subcommand, subcommandGroup, values }) {
  let repliedMessage = null;
  let deferredFlag = false;
  // An answer that Discord refuses for its size is told once as a short text (the language is set by the dispatcher after this is built).
  const fallback = (send, payload) => sendWithPlainFallback(send, sanitizePayload(payload), { lang: () => pseudo.pettoLang, context: `!${commandName}` });
  // Every answer of a prefix command is a reply to the message that typed it (so it is clear who ran it); when that message is already gone
  // (Discord says the reference is unknown) the answer goes to the channel instead of being lost.
  const answer = (payload) => fallback((options) => message.reply(options).catch((error) => {
    const channel = liveChannel(message);
    if (channel && isUnknownReference(error)) return channel.send(options);
    throw error;
  }), payload);

  const pseudo = {
    isChatInputCommand: () => true,
    isMessageContextMenuCommand: () => false,
    inGuild: () => Boolean(message.guild && message.guild.id),
    inCachedGuild: () => Boolean(message.guild),
    commandName,
    guild: message.guild,
    guildId: message.guild.id,
    channel: message.channel,
    channelId: message.channel.id,
    member: message.member,
    user: message.author,
    client: message.client,
    // The real discord.js Message driving this command — real slash interactions have no
    // equivalent (nothing they're "in reply to"), but a few prefix-only commands genuinely
    // need it (e.g. /steal reading message.reference/message.stickers for a replied-to sticker).
    rawMessage: message,
    // True for a command typed with the prefix (a real slash command has none): what is shown to the member can differ, for
    // example a mention is not repeated when the message that was typed already shows it.
    fromPrefix: true,
    options: {
      getSubcommand: (required = true) => {
        if (!subcommand && required) throw missingArgError('subcommand');
        return subcommand;
      },
      getSubcommandGroup: (required = false) => {
        if (!subcommandGroup && required) throw missingArgError('subcommand group'); // i18n-ignore: an internal name, shown translated by the usage card
        return subcommandGroup ?? null;
      },
      getString: (name, required) => getOpt(values, name, required),
      getInteger: (name, required) => getOpt(values, name, required),
      getNumber: (name, required) => getOpt(values, name, required),
      getBoolean: (name, required) => getOpt(values, name, required),
      getUser: (name, required) => getOpt(values, name, required),
      getRole: (name, required) => getOpt(values, name, required),
      getChannel: (name, required) => getOpt(values, name, required),
      getMentionable: (name, required) => getOpt(values, name, required),
      // A file option is the file sent with the message (`!case evidence 12` with a screenshot attached).
      getAttachment: (name, required) => {
        const file = message.attachments?.first?.() ?? null;
        if (!file && required) throw missingArgError(name);
        return file;
      },
    },
    get deferred() {
      return deferredFlag;
    },
    get replied() {
      return repliedMessage !== null;
    },
    async deferReply() {
      deferredFlag = true;
    },
    async reply(payload) {
      repliedMessage = await answer(payload);
      return repliedMessage;
    },
    async editReply(payload) {
      if (repliedMessage) return fallback((options) => repliedMessage.edit(options), payload);
      // A command that deletes its own channel (nuke) leaves no channel to answer in: there is nobody to tell, so it is not an error.
      if (!liveChannel(message)) return null;
      repliedMessage = await answer(payload);
      return repliedMessage;
    },
    async followUp(payload) {
      return liveChannel(message) ? answer(payload) : null;
    },
    async fetchReply() {
      return repliedMessage;
    },
  };
  return pseudo;
}

/**
 * An option with fixed choices only takes one of them, as in slash commands: a word that is not one (`!xpn tets` for `off`, `reply`, `channel`, `dm`)
 * is told with the valid ones instead of going to the command as it is (which could end in a database refusal and a generic error). The case does not
 * count, and the name of a choice is accepted as well as its value; the value is what the command gets.
 */
function applyChoices(optionDefs, values) {
  for (const def of optionDefs) {
    if (def.type !== ApplicationCommandOptionType.String || !Array.isArray(def.choices) || !def.choices.length) continue;
    const typed = values[def.name];
    if (typeof typed !== 'string') continue;
    const key = typed.trim().toLowerCase();
    const found = def.choices.find((choice) => String(choice.value).toLowerCase() === key || String(choice.name).toLowerCase() === key);
    if (!found) {
      const err = new Error(t(currentLanguage(), 'core.prefix.badChoice', {
        option: def.name,
        value: typed.length > 40 ? `${typed.slice(0, 39)}…` : typed,
        choices: def.choices.map((choice) => `\`${choice.value}\``).join(', '),
      }));
      err.userFacing = true;
      throw err;
    }
    values[def.name] = found.value;
  }
  return values;
}

/**
 * End-to-end: given a loaded command (with its original SlashCommandBuilder `.data`
 * still attached, used purely for introspection here — nothing about it gets deployed
 * to Discord anymore) and the raw text typed after the prefix, returns a ready-to-call
 * pseudo-interaction, or null if the subcommand didn't match anything declared.
 */
async function buildInteractionFromMessage(message, command, argText) {
  const tokens = tokenize(argText);
  const json = command.data.toJSON();
  const normalizedTokens = normalizeTokens(command, tokens);

  // The subcommand to use when the first word is not one: a name, or a function of the words typed (`!github PettoBot/petto-bot`
  // is `repo`, `!github octocat` is `user`) that returns a name or null.
  const defaultSubcommand = typeof command.prefixDefaultSubcommand === 'function' ? command.prefixDefaultSubcommand(normalizedTokens) : command.prefixDefaultSubcommand;
  const resolved = resolveSubcommandOptions(json, normalizedTokens) ?? (
    defaultSubcommand
      ? resolveSubcommandOptions(json, [defaultSubcommand, ...normalizedTokens])
      : null
  );
  if (!resolved) return null;

  // Commands that take an embed code read the raw text, the usual reader would drop its line breaks and quotes.
  const raw = command.prefixRawOptions?.[resolved.subcommand ?? '_'];
  if (raw) {
    const consumed = normalizedTokens.length - resolved.remainingTokens.length;
    return buildPseudoInteraction(message, { commandName: json.name, subcommand: resolved.subcommand, subcommandGroup: resolved.subcommandGroup, values: raw(dropTokens(argText, consumed), message) });
  }

  // A command that takes a message (`!welcome setup #general {embed}$v{...}`) reads an embed code whole, after the channel or
  // other mentions that come first: the usual reader would take the first word of the code as the name of a saved embed.
  const codeOption = command.prefixCodeOptions?.[resolved.subcommand ?? '_'];
  const afterCommand = dropTokens(argText, normalizedTokens.length - resolved.remainingTokens.length);
  if (codeOption && looksLikeScript(afterCommand)) {
    const codeValues = {};
    let rest = afterCommand;
    for (const def of resolved.optionDefs) {
      if (def.type === ApplicationCommandOptionType.String) continue;
      const token = /^\s*(\S+)/.exec(rest)?.[1];
      if (!token || token.startsWith('{')) break;
      const value = await convertToken(message, def, token, {});
      if (value === null) continue;
      codeValues[def.name] = value;
      rest = rest.replace(/^\s*\S+/, '').trim();
    }
    codeValues[codeOption] = rest.trim();
    return buildPseudoInteraction(message, { commandName: json.name, subcommand: resolved.subcommand, subcommandGroup: resolved.subcommandGroup, values: codeValues });
  }

  const values = await parseOptions(
    message,
    resolved.optionDefs,
    resolved.remainingTokens,
    {
      includeBans: json.name === 'unban' || (json.name === 'ban' && resolved.subcommand === 'remove') || Boolean(command.prefixIncludeBans?.includes(resolved.subcommand)),
      bareFlags: Boolean(command.prefixBareFlags),
    },
    {
      greedyStringOption: command.prefixGreedyStringOptions?.[resolved.subcommand ?? '_'] ?? null,
      flagOnlyOptions: command.prefixFlagOnlyOptions ?? [],
    },
  );
  applyChoices(resolved.optionDefs, values);
  return buildPseudoInteraction(message, { commandName: json.name, subcommand: resolved.subcommand, subcommandGroup: resolved.subcommandGroup, values });
}

module.exports = { normalizeTokens, applyChoices, tokenize, resolveSubcommandOptions, parseOptions, buildPseudoInteraction, buildInteractionFromMessage };
