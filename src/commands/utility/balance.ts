import { serverEconomyCommand } from '../../utils/serverEconomySlash';

module.exports = serverEconomyCommand('balance', 'balance', 'Check a member’s server wallet and bank balance',
  (builder) => builder.addUserOption((option) => option.setName('member').setDescription('Member to check')));
