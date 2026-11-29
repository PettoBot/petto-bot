"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.name = void 0;
exports.execute = execute;
// Reaction rewards use cached guild members only, so they never turn emoji reactions into member-fetch traffic.
const discord_js_1 = require("discord.js");
const economy = require('../db/serverEconomy');
const settingsCache = new Map();
exports.name = discord_js_1.Events.MessageReactionAdd;
async function execute(reaction, user) {
    const message = reaction.message;
    const guild = message.guild;
    if (!guild || user.bot || message.partial || reaction.partial || !message.guildId || message.author?.id === user.id)
        return;
    const member = guild.members.cache.get(user.id);
    if (!member)
        return;
    let state = settingsCache.get(guild.id)?.value;
    if (!state || (settingsCache.get(guild.id)?.expiresAt ?? 0) <= Date.now()) {
        state = await economy.getEconomySettings(guild.id).catch(() => undefined);
        if (!state)
            return;
        if (settingsCache.size > 2000)
            for (const [id, cached] of settingsCache)
                if (cached.expiresAt <= Date.now())
                    settingsCache.delete(id);
        settingsCache.set(guild.id, { value: state, expiresAt: Date.now() + 45_000 });
    }
    if (!state.enabled)
        return;
    const settings = state.settings;
    const rule = settings.passive.reactions;
    if (!rule.enabled || settings.access.blockedChannelIds.includes(message.channelId))
        return;
    const roleIds = member.roles.cache.map((role) => role.id).filter((id) => id !== guild.id);
    const selected = settings.access.blockedRoleIds;
    const roleAllowed = settings.access.mode === 'restricted' ? selected.some((id) => roleIds.includes(id)) : !selected.some((id) => roleIds.includes(id));
    if (!roleAllowed)
        return;
    const amount = Math.floor(Math.random() * (Math.max(rule.min, rule.max) - rule.min + 1)) + rule.min;
    await economy.awardPassive(guild.id, user.id, 'reactions', amount).catch(() => { });
}
