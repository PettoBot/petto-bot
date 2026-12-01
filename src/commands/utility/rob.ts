import { serverEconomyCommand } from '../../utils/serverEconomySlash';

module.exports = serverEconomyCommand('rob', 'rob', 'Try to rob another member',
  (builder) => builder.addUserOption((option) => option.setName('member').setDescription('Target member').setRequired(true)));
