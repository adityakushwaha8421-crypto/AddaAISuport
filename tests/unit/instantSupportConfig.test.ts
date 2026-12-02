import { describe, expect, it } from 'vitest';
import { ConfigError, loadEnv } from '../../src/config/env.js';
import { INSTANT_SUPPORT, instantSupportUrl } from '../../src/config/instantSupport.js';
import { escapeAttr, link } from '../../src/response/html.js';

/**
 * The official instant-support bot and its deep link are defined in one place
 * (config/instantSupport.ts). `.env` may override both, and both are validated, so the link the
 * agent sends can only ever be a plain t.me address.
 */
describe('the instant-support bot lives in the central configuration', () => {
  it('username, start parameter and deep link', () => {
    expect(INSTANT_SUPPORT).toEqual({ username: 'FantasyAddainstant_Bot', start: 'instant_support' });
    expect(instantSupportUrl()).toBe('https://t.me/FantasyAddainstant_Bot?start=instant_support');
    expect(instantSupportUrl({ username: '@Other_Support_Bot', start: 'help-1' })).toBe('https://t.me/Other_Support_Bot?start=help-1');
    expect(instantSupportUrl({ username: 'Other_Support_Bot' })).toBe('https://t.me/Other_Support_Bot');
  });

  it('.env may override both; an empty line means the default; anything that is not a username or a start parameter is refused', () => {
    const env = (extra: Record<string, string>) => loadEnv({ NODE_ENV: 'test', ...extra });
    expect(env({})).toMatchObject({ INSTANT_SUPPORT_BOT: 'FantasyAddainstant_Bot', INSTANT_SUPPORT_START: 'instant_support' });
    expect(env({ INSTANT_SUPPORT_BOT: '', INSTANT_SUPPORT_START: '  ' })).toMatchObject({ INSTANT_SUPPORT_BOT: 'FantasyAddainstant_Bot', INSTANT_SUPPORT_START: 'instant_support' });
    expect(env({ INSTANT_SUPPORT_BOT: '@New_Support_Bot', INSTANT_SUPPORT_START: 'vip' })).toMatchObject({ INSTANT_SUPPORT_BOT: '@New_Support_Bot', INSTANT_SUPPORT_START: 'vip' });
    const refused: Array<Record<string, string>> = [{ INSTANT_SUPPORT_BOT: 'evil.example/x' }, { INSTANT_SUPPORT_BOT: 'a"><b>' }, { INSTANT_SUPPORT_START: 'a&b=c' }, { INSTANT_SUPPORT_START: 'x"y' }];
    for (const bad of refused) expect(() => env(bad), JSON.stringify(bad)).toThrow(ConfigError);
    expect(() => instantSupportUrl({ username: 'bad name' })).toThrow();
    expect(() => instantSupportUrl({ username: 'Good_Bot', start: 'a b' })).toThrow();
  });
});

describe('the text link is the only markup the agent writes', () => {
  it('both of its parts are escaped', () => {
    expect(link('https://t.me/X_bot?start=a&b="c"', 'Tom & <Jerry>')).toBe('<a href="https://t.me/X_bot?start=a&amp;b=&quot;c&quot;">Tom &amp; &lt;Jerry&gt;</a>');
    expect(escapeAttr('"><script>')).toBe('&quot;&gt;&lt;script&gt;');
  });
});
