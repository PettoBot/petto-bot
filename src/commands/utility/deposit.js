"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const serverEconomySlash_1 = require("../../utils/serverEconomySlash");
module.exports = (0, serverEconomySlash_1.serverEconomyCommand)('deposit', 'deposit', 'Move wallet currency into your server bank', (builder) => builder.addIntegerOption((option) => option.setName('amount').setDescription('Amount to deposit').setRequired(true).setMinValue(1)));
