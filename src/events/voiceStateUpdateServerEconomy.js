"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.name = void 0;
exports.execute = execute;
// Voice rewards use one cancellable timer per active speaker, never a full-server scan.
const discord_js_1 = require("discord.js");
const economy = require('../db/serverEconomy');
const timers = new Map();
const timerKey = (guildId, userId) => `${guildId}:${userId}`;
exports.name = discord_js_1.Events.VoiceStateUpdate;
async function execute(oldState, newState) {
    const guild = newState.guild ?? oldState.guild;
    const member = newState.member ?? oldState.member;
    if (!guild || !member || member.user.bot)
        return;
    const key = timerKey(guild.id, member.id);
    if (!newState.channelId) {
        const timer = timers.get(key);
        if (timer)
            clearTimeout(timer);
        timers.delete(key);
        return;
    }
    if (timers.has(key))
        return;
    const schedule = (delay) => {
        const timer = setTimeout(async () => {
            timers.delete(key);
            try {
                const { enabled, settings } = await economy.getEconomySettings(guild.id);
                const rule = settings.passive.voice;
                if (!member.voice.channelId)
                    return;
                if (!enabled || !rule.enabled) {
                    schedule(5 * 60_000);
                    return;
                }
                const roleIds = member.roles.cache.map((role) => role.id).filter((id) => id !== guild.id);
                if (settings.access.blockedChannelIds.includes(member.voice.channelId)) {
                    schedule(5 * 60_000);
                    return;
                }
                const configured = settings.access.blockedRoleIds;
                const roleAllowed = settings.access.mode === 'restricted' ? configured.some((id) => roleIds.includes(id)) : !configured.some((id) => roleIds.includes(id));
                if (!roleAllowed || member.voice.selfDeaf || member.voice.serverDeaf) {
                    schedule(5 * 60_000);
                    return;
                }
                const amount = Math.floor(Math.random() * (Math.max(rule.min, rule.max) - rule.min + 1)) + rule.min;
                await economy.awardPassive(guild.id, member.id, 'voice', amount);
                schedule(Math.max(60, rule.intervalSeconds) * 1000);
            }
            catch {
                schedule(5 * 60_000);
            }
        }, delay);
        timer.unref?.();
        timers.set(key, timer);
    };
    schedule(300_000);
}
