/**
 * The official instant-support bot customers are pointed to with a deposit request. This is the one place
 * its username and deep link are defined; `.env` may override both (INSTANT_SUPPORT_BOT,
 * INSTANT_SUPPORT_START — see config/env.ts). Nothing else in the code spells them out.
 */
export const INSTANT_SUPPORT = { username: 'FantasyAddainstant_Bot', start: 'instant_support' } as const;

/** A Telegram username: 5–32 characters, letters, digits and underscores, starting with a letter. A leading @ is tolerated. */
export const BOT_USERNAME = /^@?[A-Za-z][A-Za-z0-9_]{4,31}$/;
/** Telegram's own rule for a bot's start parameter. */
export const START_PARAMETER = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The deep link that opens the bot with its start parameter. Both parts are checked, so the link
 * can never carry anything but a plain t.me address — whatever the configuration says.
 */
export function instantSupportUrl(bot: { username: string; start?: string } = INSTANT_SUPPORT): string {
  if (!BOT_USERNAME.test(bot.username)) throw new Error('instant-support bot username is not a valid Telegram username');
  if (bot.start && !START_PARAMETER.test(bot.start)) throw new Error('instant-support start parameter may only hold letters, digits, _ and -');
  return `https://t.me/${bot.username.replace(/^@/, '')}${bot.start ? `?start=${bot.start}` : ''}`;
}
