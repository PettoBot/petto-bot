"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const serverEconomySlash_1 = require("../../utils/serverEconomySlash");
module.exports = (0, serverEconomySlash_1.serverEconomyCommand)('withdraw', 'withdraw', 'Move bank currency into your server wallet', (builder) => builder.addIntegerOption((option) => option.setName('amount').setDescription('Amount to withdraw').setRequired(true).setMinValue(1)));
