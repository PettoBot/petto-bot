"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.name = void 0;
exports.execute = execute;
// Claims a single random-drop reward through the atomic server economy ledger.
const discord_js_1 = require("discord.js");
const economy = require('../db/serverEconomy');
exports.name = discord_js_1.Events.InteractionCreate;
async function execute(interaction) {
    if (!interaction.isButton() || !interaction.customId.startsWith('server-economy:drop:'))
        return;
    const dropId = interaction.customId.slice('server-economy:drop:'.length);
    if (!interaction.guildId || !/^[0-9a-f-]{30,40}$/i.test(dropId)) {
        await interaction.reply({ content: 'This reward is no longer available.', flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    const result = await economy.claimDrop(interaction.guildId, interaction.user.id, dropId);
    if (!result.ok) {
        await interaction.reply({ content: 'This reward was already claimed or has expired.', flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    await interaction.reply({ content: `You claimed **${result.amount}** server economy coins.`, flags: discord_js_1.MessageFlags.Ephemeral });
    await interaction.message.edit({ content: `This server economy reward was claimed by <@${interaction.user.id}>.`, components: [] }).catch(() => { });
}
