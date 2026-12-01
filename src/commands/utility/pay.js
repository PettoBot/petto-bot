"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const serverEconomySlash_1 = require("../../utils/serverEconomySlash");
module.exports = (0, serverEconomySlash_1.serverEconomyCommand)('pay', 'pay', 'Send server currency to another member', (builder) => builder.addUserOption((option) => option.setName('member').setDescription('Recipient').setRequired(true))
    .addIntegerOption((option) => option.setName('amount').setDescription('Amount to send').setRequired(true).setMinValue(1)));
