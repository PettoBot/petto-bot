import { serverEconomyCommand } from '../../utils/serverEconomySlash';

module.exports = serverEconomyCommand('buy', 'buy', 'Buy an item from this server’s economy shop',
  (builder) => builder.addIntegerOption((option) => option.setName('item_id').setDescription('Item ID').setRequired(true).setMinValue(1))
    .addStringOption((option) => option.setName('coupon').setDescription('Optional discount code')));
