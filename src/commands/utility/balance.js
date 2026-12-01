"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const serverEconomySlash_1 = require("../../utils/serverEconomySlash");
module.exports = (0, serverEconomySlash_1.serverEconomyCommand)('balance', 'balance', 'Check a member’s server wallet and bank balance', (builder) => builder.addUserOption((option) => option.setName('member').setDescription('Member to check')));
