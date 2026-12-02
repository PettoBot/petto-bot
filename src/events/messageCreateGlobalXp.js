"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Account-wide chat XP. This runs independently from the server's optional leveling system and never sends level-up announcements.
// Written in TypeScript: `npm run build:ts` compiles it over events/messageCreateGlobalXp.js.
const discord_js_1 = require("discord.js");
const globalLeveling_1 = require("../db/globalLeveling");
const voteBoost_1 = require("../utils/voteBoost");
const logger = require('../utils/logger');
const premium = require('../db/premium');
const cooldowns = new Map();
const guildPlans = new Map();
const PLAN_MULTIPLIERS = { bronze: 1.05, silver: 1.1, gold: 1.15 };
const MAX_MULTIPLIER = 1.5;
function meaningfulLength(content) {
    return content
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/<a?:\w+:\d+>/g, '')
        .replace(/<(?:@[!&]?|#)\d+>/g, '')
        .replace(/\s+/g, '')
        .length;
}
async function planMultiplier(guildId) {
    const now = Date.now();
    const cached = guildPlans.get(guildId);
    if (cached && cached.until > now)
        return cached.pending ?? cached.multiplier;
    const pending = premium.getGuildPremium(guildId)
        .then((plan) => plan?.active ? PLAN_MULTIPLIERS[String(plan.planKey ?? '').toLowerCase()] ?? 1.1 : 1)
        .catch(() => 1);
    guildPlans.set(guildId, { until: now + 5 * 60_000, multiplier: 1, pending });
    const multiplier = await pending;
    guildPlans.set(guildId, { until: Date.now() + 5 * 60_000, multiplier });
    if (guildPlans.size > 10_000)
        for (const [id, entry] of guildPlans)
            if (entry.until <= Date.now())
                guildPlans.delete(id);
    return multiplier;
}
async function messageMultiplier(message) {
    let multiplier = 1;
    if (message.guild?.features.includes('PARTNERED'))
        multiplier *= 1.1;
    multiplier *= await planMultiplier(message.guild.id);
    const vote = await (0, voteBoost_1.getVoteBoost)(message.author.id).catch(() => null);
    if (vote)
        multiplier *= 1 + vote.percent / 100;
    return Math.min(MAX_MULTIPLIER, multiplier);
}
module.exports = {
    name: discord_js_1.Events.MessageCreate,
    async execute(message) {
        if (!message.guild || message.author.bot || message.webhookId || message.system || meaningfulLength(message.content) < 5)
            return;
        const userId = message.author.id;
        const now = Date.now();
        const previous = cooldowns.get(userId) ?? 0;
        if (now - previous < globalLeveling_1.GLOBAL_XP_COOLDOWN_MS)
            return;
        cooldowns.set(userId, now);
        if (cooldowns.size > 50_000)
            for (const [id, at] of cooldowns)
                if (now - at > globalLeveling_1.GLOBAL_XP_COOLDOWN_MS * 2)
                    cooldowns.delete(id);
        try {
            const base = 15 + Math.floor(Math.random() * 11);
            const xp = Math.round(base * await messageMultiplier(message));
            const avatar = message.author.displayAvatarURL({ extension: 'png', size: 128 });
            await (0, globalLeveling_1.awardGlobalXp)(userId, xp, message.author.globalName ?? message.author.username, message.author.username, avatar);
        }
        catch (error) {
            if (cooldowns.get(userId) === now)
                cooldowns.delete(userId);
            logger.error(`Global XP grant failed for message ${message.id}:`, error);
        }
    },
};
