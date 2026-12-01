"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.data = exports.guildScoped = exports.registerSlash = void 0;
exports.execute = execute;
// A direct /work entry point for the server economy.
const discord_js_1 = require("discord.js");
const economyCommand = require('./economy');
exports.registerSlash = true;
exports.guildScoped = true;
exports.data = new discord_js_1.SlashCommandBuilder().setName('work').setDescription('Earn server currency by working');
async function execute(interaction) {
    await economyCommand.execute(interaction, 'work');
}
