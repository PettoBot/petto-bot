import { serverEconomyCommand } from '../../utils/serverEconomySlash';

module.exports = serverEconomyCommand('pay', 'pay', 'Send server currency to another member',
  (builder) => builder.addUserOption((option) => option.setName('member').setDescription('Recipient').setRequired(true))
    .addIntegerOption((option) => option.setName('amount').setDescription('Amount to send').setRequired(true).setMinValue(1)));
