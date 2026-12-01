"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const serverEconomySlash_1 = require("../../utils/serverEconomySlash");
module.exports = (0, serverEconomySlash_1.serverEconomyCommand)('buy', 'buy', 'Buy an item from this server’s economy shop', (builder) => builder.addIntegerOption((option) => option.setName('item_id').setDescription('Item ID').setRequired(true).setMinValue(1))
    .addStringOption((option) => option.setName('coupon').setDescription('Optional discount code')));
