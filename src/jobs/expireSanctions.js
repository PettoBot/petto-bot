const { getExpiredSanctions, deactivateCase, createCase } = require('../db/modActions');
const { getExpiredJails, removeJailed, clearJailExpiry } = require('../db/jail');
const { getExpiredTempRoles, removeTempRole } = require('../db/tempRoles');
const { unjailMember, JailError } = require('../utils/jail');
const { sanctionDM } = require('../utils/sanctionTemplates');
const { logSanction } = require('../utils/caseLog');
const logger = require('../utils/logger');
const config = require('../config');
const { forEachWithConcurrency, exclusiveTask } = require('../utils/concurrency');
const { t, guildLanguage, runWithLanguage } = require('../i18n');
const { sendDm } = require('../utils/dmOrigin');

const POLL_INTERVAL_MS = 60_000;
// Stop retrying expired sanctions that cannot be lifted after 2 attempts.
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 10 * 60_000;
const sanctionAttempts = new Map();
const jailAttempts = new Map();
const tempRoleAttempts = new Map();
const caseKey = (sanction) => `${sanction.guild_id}:${sanction.case_number}`;
const jailKey = (jail) => `${jail.guild_id}:${jail.user_id}`;
const tempRoleKey = (row) => `${row.guild_id}:${row.user_id}:${row.role_id}`;
const missingPermission = (error) => [50001, 50013].includes(Number(error?.code)) || Number(error?.status) === 403;
// i18n-ignore: saved as the reason of the case in English, like before; caseFormat.displayReason translates it when shown
const EXPIRY_REASON = 'Automatic expiry';

/** A minimal mention-able stand-in for a User/GuildMember, for cases where the member may have left. */
function userMention(userId) {
  return { id: userId, toString: () => `<@${userId}>` };
}

/**
 * The person the log is about, with their name and avatar: a member who left or a banned user is not in the cache, so the user is asked to
 * Discord. Only when Discord cannot answer (the account is gone) the stand-in with the ID is used.
 */
async function resolveTarget(client, userId) {
  const user = await client.users.fetch(userId).catch(() => null);
  return user ?? userMention(userId);
}

async function processExpiredSanctions(client) {
  const expired = await getExpiredSanctions();
  const pendingKeys = new Set(expired.map(caseKey));
  for (const key of sanctionAttempts.keys()) if (!pendingKeys.has(key)) sanctionAttempts.delete(key);

  await forEachWithConcurrency(expired, async (sanction) => {
    const key = caseKey(sanction);
    const state = sanctionAttempts.get(key);
    if (state?.terminal) {
      try {
        await deactivateCase(sanction.guild_id, sanction.case_number);
        sanctionAttempts.delete(key);
        logger.warn(`Expired sanction stopped after ${state.attempts} attempts (case #${sanction.case_number}, guild ${sanction.guild_id}). Marked inactive.`);
      } catch (dbErr) {
        logger.error(`Failed to persist inactive state for expired sanction (case #${sanction.case_number}, guild ${sanction.guild_id}):`, dbErr);
      }
      return;
    }
    if (state && state.at > Date.now()) return;
    try {
      const guild = await client.guilds.fetch(sanction.guild_id).catch((error) => { if (Number(error?.code) === 10004) return null; throw error; });
      if (!guild) {
        await deactivateCase(sanction.guild_id, sanction.case_number);
        sanctionAttempts.delete(key);
        return;
      }
      // A job runs outside of any server: what it writes (audit log, sanction log) uses the server's language.
      const lang = await guildLanguage(guild.id);
      await runWithLanguage(lang, () => expireSanction(client, guild, sanction, lang));
      sanctionAttempts.delete(key);
    } catch (err) {
      const attempts = (state?.attempts ?? 0) + 1;
      if (attempts >= MAX_ATTEMPTS) {
        sanctionAttempts.set(key, { attempts, at: 0, terminal: true });
        try {
          await deactivateCase(sanction.guild_id, sanction.case_number);
          sanctionAttempts.delete(key);
          logger.warn(`Expired sanction stopped after ${attempts} attempts (case #${sanction.case_number}, guild ${sanction.guild_id}): ${err?.message || err}. Marked inactive.`);
        } catch (dbErr) {
          logger.error(`Expired sanction stopped after ${attempts} attempts (case #${sanction.case_number}, guild ${sanction.guild_id}), but failed to mark inactive; will retry DB write:`, dbErr);
        }
      } else {
        const delay = missingPermission(err) ? RETRY_DELAY_MS : POLL_INTERVAL_MS;
        sanctionAttempts.set(key, { attempts, at: Date.now() + delay });
        if (missingPermission(err)) {
          logger.warn(`Expired sanction attempt ${attempts}/${MAX_ATTEMPTS} failed (case #${sanction.case_number}, guild ${sanction.guild_id}): missing Discord permissions or role hierarchy; final retry in ${Math.round(delay / 60_000)} minutes.`);
        } else {
          logger.error(`Expired sanction attempt ${attempts}/${MAX_ATTEMPTS} failed (case #${sanction.case_number}, guild ${sanction.guild_id}):`, err);
        }
      }
    }
  }, config.jobConcurrency);
}

/** Lifts one timed ban or mute whose time is up and writes the case of it. */
async function expireSanction(client, guild, sanction, lang) {
  if (sanction.type === 'tempban') {
    try {
      await guild.members.unban(sanction.user_id, t(lang, 'moderation.expiry.audit.tempban'));
    } catch (err) {
      // Already unbanned is a successful final state. Other errors must
      // leave the case active so the next poll can retry it.
      if (err.code !== 10026) throw err;
    }
  } else if (sanction.type === 'tempmute') {
    const member = await guild.members.fetch(sanction.user_id).catch((error) => { if (Number(error?.code) === 10007) return null; throw error; });
    if (member) await member.timeout(null, t(lang, 'moderation.expiry.audit.tempmute'));
  }

  await deactivateCase(sanction.guild_id, sanction.case_number);

  const reverseType = sanction.type === 'tempban' ? 'unban' : 'unmute';
  const modCase = await createCase({
    guildId: sanction.guild_id,
    userId: sanction.user_id,
    moderatorId: client.user.id,
    type: reverseType,
    reason: EXPIRY_REASON,
    source: 'expiry',
  });

  await logSanction(client, guild, { modCase, target: await resolveTarget(client, sanction.user_id), moderator: client.user, reason: EXPIRY_REASON, source: 'expiry' });
}

/** Releases members whose jail timer has run out and gives their roles back. */
async function processExpiredJails(client) {
  const expired = await getExpiredJails();
  const pendingKeys = new Set(expired.map(jailKey));
  for (const key of jailAttempts.keys()) if (!pendingKeys.has(key)) jailAttempts.delete(key);

  await forEachWithConcurrency(expired, async (jail) => {
    const key = jailKey(jail);
    const state = jailAttempts.get(key);
    if (state?.terminal) {
      try {
        await clearJailExpiry?.(jail.guild_id, jail.user_id);
        jailAttempts.delete(key);
        logger.warn(`Expired jail release stopped after ${state.attempts} attempts (user ${jail.user_id}, guild ${jail.guild_id}). Cleared auto-expiry and preserved saved roles for manual unjail.`);
      } catch (dbErr) {
        logger.error(`Failed to clear auto-expiry for expired jail (user ${jail.user_id}, guild ${jail.guild_id}):`, dbErr);
      }
      return;
    }
    try {
      const guild = await client.guilds.fetch(jail.guild_id).catch(() => null);
      if (!guild) {
        await removeJailed(jail.guild_id, jail.user_id);
        jailAttempts.delete(key);
        return;
      }

      const lang = await guildLanguage(guild.id);
      const result = await runWithLanguage(lang, () => unjailMember({ guild, userId: jail.user_id, moderator: client.user, reason: EXPIRY_REASON, source: 'expiry' }));
      jailAttempts.delete(key);
      if (!result.ok) return;

      await logSanction(client, guild, { modCase: result.modCase, target: await resolveTarget(client, jail.user_id), moderator: client.user, reason: EXPIRY_REASON, source: 'expiry' });
      await sendDm(result.member, await sanctionDM({ type: 'unjail', guild, client, reason: EXPIRY_REASON, member: result.member, caseNumber: result.modCase.case_number, source: 'expiry' }))
        .catch(() => {});
    } catch (err) {
      const attempts = (state?.attempts ?? 0) + 1;
      if (attempts >= MAX_ATTEMPTS) {
        jailAttempts.set(key, { attempts, terminal: true });
        try {
          await clearJailExpiry?.(jail.guild_id, jail.user_id);
          jailAttempts.delete(key);
          logger.warn(`Expired jail release stopped after ${attempts} attempts (user ${jail.user_id}, guild ${jail.guild_id}): ${err?.message || err}. Cleared auto-expiry and preserved saved roles for manual unjail.`);
        } catch (dbErr) {
          logger.error(`Expired jail release stopped after ${attempts} attempts (user ${jail.user_id}, guild ${jail.guild_id}), but failed to clear auto-expiry; will retry DB write:`, dbErr);
        }
      } else {
        jailAttempts.set(key, { attempts, terminal: false });
        if (err instanceof JailError) logger.warn(`Jail release attempt ${attempts}/${MAX_ATTEMPTS} postponed for ${jail.user_id} in guild ${jail.guild_id}: ${err.message}`);
        else logger.error(`Failed to release expired jail attempt ${attempts}/${MAX_ATTEMPTS} (user ${jail.user_id}, guild ${jail.guild_id}):`, err);
      }
    }
  }, config.jobConcurrency);
}

/** Takes away the temporary roles (!role temp) whose time is up. A member who left, or a role that is gone, just ends the row. */
async function processExpiredTempRoles(client) {
  const expired = await getExpiredTempRoles();
  const pendingKeys = new Set(expired.map(tempRoleKey));
  for (const key of tempRoleAttempts.keys()) if (!pendingKeys.has(key)) tempRoleAttempts.delete(key);

  await forEachWithConcurrency(expired, async (row) => {
    const key = tempRoleKey(row);
    const state = tempRoleAttempts.get(key);
    if (state?.terminal) {
      try {
        await removeTempRole(row.guild_id, row.user_id, row.role_id);
        tempRoleAttempts.delete(key);
        logger.warn(`Temporary role removal stopped after ${state.attempts} attempts (role ${row.role_id}, user ${row.user_id}, guild ${row.guild_id}). Removed pending row.`);
      } catch (dbErr) {
        logger.error(`Failed to remove pending temporary role row (role ${row.role_id}, user ${row.user_id}, guild ${row.guild_id}):`, dbErr);
      }
      return;
    }
    try {
      const guild = await client.guilds.fetch(row.guild_id).catch(() => null);
      const member = guild ? await guild.members.fetch(row.user_id).catch(() => null) : null;
      if (member?.roles.cache.has(row.role_id)) {
        const lang = await guildLanguage(guild.id);
        await member.roles.remove(row.role_id, t(lang, 'moderation.role.audit.tempEnded'));
      }
      await removeTempRole(row.guild_id, row.user_id, row.role_id);
      tempRoleAttempts.delete(key);
    } catch (err) {
      const attempts = (state?.attempts ?? 0) + 1;
      if (attempts >= MAX_ATTEMPTS) {
        tempRoleAttempts.set(key, { attempts, terminal: true });
        try {
          await removeTempRole(row.guild_id, row.user_id, row.role_id);
          tempRoleAttempts.delete(key);
          logger.warn(`Temporary role removal stopped after ${attempts} attempts (role ${row.role_id}, user ${row.user_id}, guild ${row.guild_id}): ${err?.message || err}. Removed pending row.`);
        } catch (dbErr) {
          logger.error(`Temporary role removal stopped after ${attempts} attempts (role ${row.role_id}, user ${row.user_id}, guild ${row.guild_id}), but failed to remove pending row; will retry DB write:`, dbErr);
        }
      } else {
        tempRoleAttempts.set(key, { attempts, terminal: false });
        logger.warn(`Temporary role attempt ${attempts}/${MAX_ATTEMPTS} failed (role ${row.role_id}, user ${row.user_id}, guild ${row.guild_id}): ${err.message}`);
      }
    }
  }, config.jobConcurrency);
}

function startExpiryJob(client) {
  const run = exclusiveTask(async () => {
    await processExpiredSanctions(client);
    await processExpiredJails(client);
    await processExpiredTempRoles(client).catch((err) => logger.error('Temporary role expiry error:', err));
  });
  setInterval(() => run().catch((err) => logger.error('Expiry job error:', err)), POLL_INTERVAL_MS).unref?.();
  logger.info('Sanction expiry job started (checking every 60s).');
}

module.exports = { startExpiryJob, processExpiredSanctions, processExpiredJails, processExpiredTempRoles };
