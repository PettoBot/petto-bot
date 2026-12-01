import { serverEconomyCommand } from '../../utils/serverEconomySlash';

module.exports = serverEconomyCommand('deposit', 'deposit', 'Move wallet currency into your server bank',
  (builder) => builder.addIntegerOption((option) => option.setName('amount').setDescription('Amount to deposit').setRequired(true).setMinValue(1)));
