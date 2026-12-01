import { serverEconomyCommand } from '../../utils/serverEconomySlash';

module.exports = serverEconomyCommand('withdraw', 'withdraw', 'Move bank currency into your server wallet',
  (builder) => builder.addIntegerOption((option) => option.setName('amount').setDescription('Amount to withdraw').setRequired(true).setMinValue(1)));
