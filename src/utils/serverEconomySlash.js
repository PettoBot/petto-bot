"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serverEconomyCommand = serverEconomyCommand;
const discord_js_1 = require("discord.js");
const economy = require('../commands/utility/economy');
function serverEconomyCommand(name, action, description, configure) {
    const data = new discord_js_1.SlashCommandBuilder().setName(name).setDescription(description);
    if (configure)
        configure(data);
    return {
        registerSlash: true,
        guildScoped: true,
        data,
        async execute(interaction) {
            await economy.execute(interaction, action);
        },
    };
}
