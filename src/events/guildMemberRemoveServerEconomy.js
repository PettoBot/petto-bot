"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.name = void 0;
exports.execute = execute;
// Applies each server's Reset on Leave option without affecting the account-wide currency.
const discord_js_1 = require("discord.js");
const economy = require('../db/serverEconomy');
exports.name = discord_js_1.Events.GuildMemberRemove;
async function execute(member) {
    if (member.user.bot)
        return;
    await economy.memberLeft(member.guild.id, member.id);
}
