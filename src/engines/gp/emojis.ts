// i18n-ignore-file: emoji registry for Geometry Petto (GP1) with real Petto Discord Application Emoji IDs.
// Written in TypeScript: `npm run build:ts` compiles it over src/engines/gp/emojis.js.

export interface GdEmojiEntry {
  name: string;
  id: string;
  fallback: string;
}

export const GD_EMOJIS: Record<string, GdEmojiEntry> = {
  star:       { name: 'STAR',          id: '1577556851086589983', fallback: '⭐' },
  moon:       { name: 'MOON',          id: '1577556852957253632', fallback: '🌙' },
  coin:       { name: 'secretcoins',   id: '1577556858191872080', fallback: '🪙' },
  usercoin:   { name: 'UserCoin',      id: '1577556856371683328', fallback: '⚪' },
  diamond:    { name: 'diamonds',      id: '1577556859722797126', fallback: '💎' },
  cp:         { name: 'CreatorPoints', id: '1577556854643621960', fallback: '🛠️' },
  demon:      { name: 'ExtremeDemon',  id: '1577556861593325599', fallback: '👿' },
  youtube:    { name: 'youtube',       id: '1577561443606208602', fallback: '▶️' },
  twitter:    { name: 'twitter',       id: '1577561441664241695', fallback: '🐦' },
  twitch:     { name: 'twitch',        id: '1577561439433003048', fallback: '🟣' },
  instagram:  { name: 'instagran',     id: '1577561434517282958', fallback: '📷' },
  tiktok:     { name: 'tiktok',        id: '1577561431686258718', fallback: '🎵' },
  discord:    { name: 'discord',       id: '1577561437067550832', fallback: '💬' },
  info:       { name: 'Info',          id: '1577556864042803230', fallback: 'ℹ️' },
  player:     { name: 'Profile',       id: '1577556866005991535', fallback: '👤' },
  gdprofile:  { name: 'Profile',       id: '1577556866005991535', fallback: '🎮' },
  comments:   { name: 'comments',      id: '1577561463931805726', fallback: '💬' },
  friends:    { name: 'friends',       id: '1577561461956550717', fallback: '👥' },
  message:    { name: 'message',       id: '1577561446462652546', fallback: '✉️' },
  daily:      { name: 'crowndaily',    id: '1577561470990815334', fallback: '👑' },
  weekly:     { name: 'crownweekly',   id: '1577561468436750346', fallback: '👑' },
  event:      { name: 'crownevent',    id: '1577561466020692008', fallback: '🎉' },
  magic:      { name: 'STAR',          id: '1577556851086589983', fallback: '✨' },
  download:   { name: 'download',      id: '1577561429559611392', fallback: '📥' },
  like:       { name: 'like',          id: '1577561427491819561', fallback: '👍' },
  dislike:    { name: 'dislike',       id: '1577561473436225606', fallback: '👎' },
  clock:      { name: 'time',          id: '1577561425386405918', fallback: '⏱️' },
  music:      { name: 'music',         id: '1577561476174970980', fallback: '🎵' },
  top1:       { name: 'top1',          id: '1577556840382726184', fallback: '🥇' },
  top2:       { name: 'top2_10',       id: '1577556843939627099', fallback: '🥈' },
  top3:       { name: 'top11_50',      id: '1577556833139429397', fallback: '🥉' },
};

export const GD_RANK_TIERS: readonly GdEmojiEntry[] = [
  { name: 'top1',              id: '1577556840382726184', fallback: '🏆' },
  { name: 'top2_10',           id: '1577556843939627099', fallback: '🥇' },
  { name: 'top11_50',          id: '1577556833139429397', fallback: '🥈' },
  { name: 'top51_100',         id: '',                    fallback: '🥉' },
  { name: 'top101_200',        id: '1577556842123501650', fallback: '🏅' },
  { name: 'top201_500',        id: '1577556849518051451', fallback: '🏅' },
  { name: 'top501_1000',       id: '1577556838516391977', fallback: '🏅' },
  { name: 'top1001_5000',      id: '1577556835026599947', fallback: '🎖️' },
  { name: 'top5001_10000',     id: '1577556831960703007', fallback: '🎖️' },
  { name: 'top10001_50000',    id: '1577556836897394832', fallback: '🎖️' },
  { name: 'top50001_infinito', id: '1577556845743181846', fallback: '🎗️' },
];

export function gdEmoji(key: string): string {
  const entry = GD_EMOJIS[key];
  if (!entry) return '';
  return entry.id ? `<:${entry.name}:${entry.id}>` : entry.fallback;
}

export function gdRankEmoji(tierIndex: number): string {
  const tier = GD_RANK_TIERS[tierIndex];
  if (!tier) return '🏅';
  return tier.id ? `<:${tier.name}:${tier.id}>` : tier.fallback;
}
