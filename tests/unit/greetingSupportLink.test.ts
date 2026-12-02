import { Api } from 'telegram';
import { HTMLParser } from 'telegram/extensions/html.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assemble, type App } from '../../src/app.js';
import { ConfigError, loadEnv } from '../../src/config/env.js';
import { INSTANT_SUPPORT, instantSupportUrl } from '../../src/config/instantSupport.js';
import { isGreeting } from '../../src/nlu/greeting.js';
import { silentLogger } from '../../src/observability/logger.js';
import { escapeAttr, link } from '../../src/response/html.js';
import { greetingMessage, greetingText, type Language } from '../../src/response/requests.js';
import { MemoryStore } from '../../src/storage/memory.js';
import { MemorySessionStore } from '../../src/telegram/user/sessionStore.js';
import { screenSender, UserTransport } from '../../src/telegram/user/userTransport.js';
import { ADMIN, EXPORT_BOT, FakeTransport, NOW, SUPPORT, customerSends } from '../helpers/fakeTransport.js';

/**
 * The greeting is ONE message: the greeting itself and, inside it, a text link to the official
 * instant-support bot — the label is tappable, the address hidden, the bot's username not shown.
 * Everything about when a greeting is sent (trigger, language, cooldown, who is answered) is as before.
 */
const URL = 'https://t.me/FantasyAddainstant_Bot?start=instant_support';

/** The three variants, exactly as approved: what the customer reads, and the HTML that is sent. */
const APPROVED: Record<Language, { text: string; html: string; label: string }> = {
  hinglish: {
    label: 'Instant Support Bot Open Karein',
    text: [
      'Namaste sir 🙏 Fantasy Adda support me aapka swagat hai. Apni problem detail me bataiye, hum check karte hain.',
      '',
      'Deposit ya withdrawal issue ko instantly solve karne ke liye hamara official support bot use karein:',
      '',
      '🤖 Instant Support Bot Open Karein',
      '',
      'Agar aap bot ko pehli baar open kar rahe hain, to “Start” dabakar Deposit Issue ya Withdrawal Issue select karein.',
    ].join('\n'),
    html: [
      'Namaste sir 🙏 Fantasy Adda support me aapka swagat hai. Apni problem detail me bataiye, hum check karte hain.',
      '',
      'Deposit ya withdrawal issue ko instantly solve karne ke liye hamara official support bot use karein:',
      '',
      '🤖 <a href="https://t.me/FantasyAddainstant_Bot?start=instant_support">Instant Support Bot Open Karein</a>',
      '',
      'Agar aap bot ko pehli baar open kar rahe hain, to “Start” dabakar Deposit Issue ya Withdrawal Issue select karein.',
    ].join('\n'),
  },
  english: {
    label: 'Open Instant Support Bot',
    text: [
      'Hello sir 🙏 Welcome to Fantasy Adda support. Please describe your problem in detail and we will check it.',
      '',
      'For instant assistance with a deposit or withdrawal issue, please use our official support bot:',
      '',
      '🤖 Open Instant Support Bot',
      '',
      'If you are opening the bot for the first time, tap “Start” and select Deposit Issue or Withdrawal Issue.',
    ].join('\n'),
    html: [
      'Hello sir 🙏 Welcome to Fantasy Adda support. Please describe your problem in detail and we will check it.',
      '',
      'For instant assistance with a deposit or withdrawal issue, please use our official support bot:',
      '',
      '🤖 <a href="https://t.me/FantasyAddainstant_Bot?start=instant_support">Open Instant Support Bot</a>',
      '',
      'If you are opening the bot for the first time, tap “Start” and select Deposit Issue or Withdrawal Issue.',
    ].join('\n'),
  },
  hindi: {
    label: 'इंस्टेंट सपोर्ट बॉट खोलें',
    text: [
      'नमस्ते सर 🙏 फैंटेसी अड्डा सपोर्ट में आपका स्वागत है। अपनी समस्या विस्तार से बताइए, हम चेक करते हैं।',
      '',
      'Deposit या Withdrawal से जुड़ी समस्या के तुरंत समाधान के लिए हमारे official support bot का उपयोग करें:',
      '',
      '🤖 इंस्टेंट सपोर्ट बॉट खोलें',
      '',
      'अगर आप bot को पहली बार खोल रहे हैं, तो “Start” दबाकर Deposit Issue या Withdrawal Issue चुनें।',
    ].join('\n'),
    html: [
      'नमस्ते सर 🙏 फैंटेसी अड्डा सपोर्ट में आपका स्वागत है। अपनी समस्या विस्तार से बताइए, हम चेक करते हैं।',
      '',
      'Deposit या Withdrawal से जुड़ी समस्या के तुरंत समाधान के लिए हमारे official support bot का उपयोग करें:',
      '',
      '🤖 <a href="https://t.me/FantasyAddainstant_Bot?start=instant_support">इंस्टेंट सपोर्ट बॉट खोलें</a>',
      '',
      'अगर आप bot को पहली बार खोल रहे हैं, तो “Start” दबाकर Deposit Issue या Withdrawal Issue चुनें।',
    ].join('\n'),
  },
};
const LANGUAGES = Object.keys(APPROVED) as Language[];

let store: MemoryStore;
let t: FakeTransport;
let app: App;
let now: Date;
const build = (cfg: { instantSupportUrl?: string } = {}) => {
  store = new MemoryStore();
  t = new FakeTransport();
  now = NOW;
  app = assemble({ store, transport: t, log: silentLogger, clock: () => now, readState: t }, { adminIds: [ADMIN], supportChatId: SUPPORT, exportChatId: EXPORT_BOT, staleSeconds: 0, reopenHours: 48, ...cfg });
};
const say = (userId: string, text: string) => app.onMessage(t.inbound(userId, text, [], now));
const sentTo = (userId: string) => t.sent.filter((s) => s.chatId === userId);
const advance = (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000));

beforeEach(() => build());

describe('the bot and its link live in the central configuration', () => {
  it('username, start parameter and deep link', () => {
    expect(INSTANT_SUPPORT).toEqual({ username: 'FantasyAddainstant_Bot', start: 'instant_support' });
    expect(instantSupportUrl()).toBe(URL);
    expect(instantSupportUrl({ username: '@Other_Support_Bot', start: 'help-1' })).toBe('https://t.me/Other_Support_Bot?start=help-1');
    expect(instantSupportUrl({ username: 'Other_Support_Bot' })).toBe('https://t.me/Other_Support_Bot');
  });

  it('.env may override both; an empty line means the default; anything that is not a username or a start parameter is refused', () => {
    const env = (extra: Record<string, string>) => loadEnv({ NODE_ENV: 'test', ...extra });
    expect(env({})).toMatchObject({ INSTANT_SUPPORT_BOT: 'FantasyAddainstant_Bot', INSTANT_SUPPORT_START: 'instant_support' });
    expect(env({ INSTANT_SUPPORT_BOT: '', INSTANT_SUPPORT_START: '  ' })).toMatchObject({ INSTANT_SUPPORT_BOT: 'FantasyAddainstant_Bot', INSTANT_SUPPORT_START: 'instant_support' });
    expect(env({ INSTANT_SUPPORT_BOT: '@New_Support_Bot', INSTANT_SUPPORT_START: 'vip' })).toMatchObject({ INSTANT_SUPPORT_BOT: '@New_Support_Bot', INSTANT_SUPPORT_START: 'vip' });
    const refused: Array<Record<string, string>> = [{ INSTANT_SUPPORT_BOT: 'evil.example/x' }, { INSTANT_SUPPORT_BOT: 'a"><b>' }, { INSTANT_SUPPORT_START: 'a&b=c' }, { INSTANT_SUPPORT_START: 'x"y' }];
    for (const bad of refused) {
      expect(() => env(bad), JSON.stringify(bad)).toThrow(ConfigError);
    }
    expect(() => instantSupportUrl({ username: 'bad name' })).toThrow();
    expect(() => instantSupportUrl({ username: 'Good_Bot', start: 'a b' })).toThrow();
  });

  it('a different bot in the configuration changes the link and nothing else', async () => {
    build({ instantSupportUrl: instantSupportUrl({ username: 'New_Support_Bot', start: 'vip' }) });
    expect(await say('k1', 'Hi')).toBe('greeted');
    expect(sentTo('k1')[0]!.text).toBe(APPROVED.hinglish.html.replace(URL, 'https://t.me/New_Support_Bot?start=vip'));
  });
});

describe('the three approved variants, exactly', () => {
  it.each(LANGUAGES)('%s: the visible text and the HTML that is sent', (lang) => {
    const message = greetingMessage(lang, instantSupportUrl());
    expect(message.text).toBe(APPROVED[lang].text);
    expect(message.html).toBe(APPROVED[lang].html);
    expect(message.text.startsWith(greetingText(lang))).toBe(true); // the existing greeting comes first, unchanged
  });

  it.each(LANGUAGES)('%s: as Telegram reads it — the label is the one link, the address is hidden, the username is not shown', (lang) => {
    const [visible, entities] = HTMLParser.parse(greetingMessage(lang, instantSupportUrl()).html);
    expect(visible).toBe(APPROVED[lang].text); // what the customer sees is exactly the approved text
    expect(entities).toHaveLength(1);
    const entity = entities[0] as Api.MessageEntityTextUrl;
    expect(entity).toBeInstanceOf(Api.MessageEntityTextUrl);
    expect(entity.url).toBe(URL);
    // The link covers the label and only the label (Telegram counts in UTF-16 units, as JS strings do).
    expect(visible.slice(entity.offset, entity.offset + entity.length)).toBe(APPROVED[lang].label);
    for (const hidden of ['http', 't.me', 'FantasyAddainstant_Bot', '@', 'instant_support', '<', '>']) expect(visible, hidden).not.toContain(hidden);
  });

  it.each(LANGUAGES)('%s: says to tap “Start” on first use, and promises nothing about skipping it', (lang) => {
    const { text } = greetingMessage(lang, instantSupportUrl());
    expect(text).toContain('“Start”');
    expect(text).not.toMatch(/automatic|without (pressing|tapping)|no need|bina start|बिना/i);
  });

  it('the link is the only markup, and both of its parts are escaped', () => {
    expect(link('https://t.me/X_bot?start=a&b="c"', 'Tom & <Jerry>')).toBe('<a href="https://t.me/X_bot?start=a&amp;b=&quot;c&quot;">Tom &amp; &lt;Jerry&gt;</a>');
    expect(escapeAttr('"><script>')).toBe('&quot;&gt;&lt;script&gt;');
    for (const lang of LANGUAGES) {
      const { html } = greetingMessage(lang, instantSupportUrl());
      expect(html.match(/<[^>]+>/g)).toEqual([`<a href="${URL}">`, '</a>']);
    }
  });
});

describe('sent as one message, in the customer\'s language', () => {
  it('"Hi" from a new customer: ONE message — greeting and support link together — as a reply to their greeting', async () => {
    expect(await say('s1', 'Hi')).toBe('greeted');
    expect(sentTo('s1')).toEqual([{ chatId: 's1', text: APPROVED.hinglish.html, kind: 'greeting', replyTo: 1 }]);
    expect(t.sent).toHaveLength(1); // never a second message for the support section
    // the transcript keeps what the customer read
    const out = (await store.messages.recent('s1', 10)).filter((m) => m.direction === 'out');
    expect(out.map((m) => [m.text, m.meta.kind])).toEqual([[APPROVED.hinglish.text, 'greeting']]);
  });

  it('language: Hinglish by default; Hindi for a Devanagari greeting; English for a customer known to write English', async () => {
    expect(await say('l1', 'Hello')).toBe('greeted'); // no language signal: the default
    expect(sentTo('l1')[0]!.text).toBe(APPROVED.hinglish.html);
    expect(await say('l2', 'नमस्ते')).toBe('greeted');
    expect(sentTo('l2')[0]!.text).toBe(APPROVED.hindi.html);
    expect(await say('l3', 'namaste ji')).toBe('greeted'); // Hinglish marker
    expect(sentTo('l3')[0]!.text).toBe(APPROVED.hinglish.html);
    // an English-writing customer, greeting again once their old case has aged out
    expect(await say('l4', 'My deposit is not reflecting in the wallet')).toBe('requested');
    expect((await store.users.get('l4'))?.preferredLanguage).toBe('english');
    advance(49 * 60);
    expect(await say('l4', 'Hello')).toBe('greeted');
    expect(sentTo('l4').at(-1)!.text).toBe(APPROVED.english.html);
  });

  it('every supported greeting gets the same one combined message', async () => {
    const greetings = ['Hi', 'hii', 'Hlo', 'Hello sir', 'Hey', 'Namaste ji 🙏', 'Good morning', 'gm', 'Hi 👋', 'हेलो सर', 'Ram Ram', 'hello support'];
    for (const [i, g] of greetings.entries()) {
      expect(isGreeting(g), g).toBe(true);
      const user = `w${i}`;
      expect(await say(user, g), g).toBe('greeted');
      expect(sentTo(user), g).toHaveLength(1);
      expect([APPROVED.hinglish.html, APPROVED.hindi.html], g).toContain(sentTo(user)[0]!.text);
    }
    expect(t.sent).toHaveLength(greetings.length);
  });

  it('a message that is more than a greeting is not greeted (it is classified as before)', async () => {
    expect(await say('n1', 'hi deposit nahi hua')).toBe('requested');
    expect(sentTo('n1').map((s) => s.kind)).toEqual(['evidence_request']);
  });
});

describe('cooldown and duplicate prevention are unchanged', () => {
  it('one greeting per conversation window; again only after it has passed', async () => {
    expect(await say('c1', 'Hi')).toBe('greeted');
    for (const again of ['hello', 'hlo sir', 'Hi']) expect(await say('c1', again), again).toBe('greeting_skipped');
    advance(47 * 60);
    expect(await say('c1', 'Hi')).toBe('greeting_skipped');
    expect(sentTo('c1')).toHaveLength(1);
    advance(2 * 60);
    expect(await say('c1', 'Hi')).toBe('greeted');
    expect(sentTo('c1').map((s) => s.text)).toEqual([APPROVED.hinglish.html, APPROVED.hinglish.html]);
  });

  it('the same Telegram message delivered twice is answered once', async () => {
    const message = t.inbound('c2', 'Hi', [], now);
    expect(await app.onMessage(message)).toBe('greeted');
    expect(await app.onMessage(message)).toBe('duplicate');
    expect(sentTo('c2')).toHaveLength(1);
  });

  it('no greeting inside an open case, after a human wrote, when a human read it first, or while the bot is OFF', async () => {
    expect(await say('c3', 'paise add nahi hue')).toBe('requested');
    expect(await say('c3', 'Hi')).toBe('already_requested');
    await app.onOwnOutgoing({ chatId: 'c4', messageId: t.nextId('c4'), text: 'Sir, dekh raha hoon' });
    expect(await say('c4', 'Hi')).toBe('human');
    const read = t.inbound('c5', 'Hello', [], now);
    t.humanReads('c5');
    expect(await app.onMessage(read)).toBe('seen_by_human');
    await say(ADMIN, '/botoff');
    expect(await say('c6', 'Hi')).toBe('bot_off');
    expect(customerSends(t).map((s) => s.kind)).toEqual(['evidence_request']);
  });

  it('a failed send greets nobody twice: the next greeting is answered, once', async () => {
    t.failSends = 1;
    expect(await say('c7', 'Hi')).toBe('send_failed');
    expect(await say('c7', 'Hi')).toBe('greeted');
    expect(sentTo('c7')).toHaveLength(1);
  });
});

describe('who is never answered', () => {
  const transport = () => {
    // As in production: TELEGRAM_IGNORE_CONTACTS=true is the default (config/env.ts).
    const u = new UserTransport({ apiId: 1, apiHash: 'x', sessions: new MemorySessionStore(), log: silentLogger, ownSendGraceMs: 1, supportChatId: '-1001', exportBots: ['8869616760'], filter: { ignoreContacts: true } });
    (u as unknown as { selfId: string }).selfId = '8412466614';
    return u as unknown as { onEvent(ev: unknown, handlers: unknown): Promise<void> };
  };
  const event = (o: { chatId: string; out?: boolean; isPrivate?: boolean; sender?: Record<string, unknown> }) => ({
    isPrivate: o.isPrivate ?? true,
    message: { chatId: { toString: () => o.chatId }, id: 1, message: 'Hi', out: o.out ?? false, senderId: { toString: () => o.chatId }, getSender: async () => o.sender },
  });
  const handlers = () => ({ onMessage: vi.fn(async () => undefined), onOwnOutgoing: vi.fn(async () => undefined), onAdminCommand: vi.fn(async () => undefined), onSupportMessage: vi.fn(async () => undefined), onExportMessage: vi.fn(async () => undefined) });
  const user = (extra: Record<string, unknown>) => ({ id: { toString: () => '5550001' }, ...extra });

  it('a "Hi" in a group or channel, from a bot, from Telegram itself, from a saved contact, from the account itself, or sent by the account: never a customer message', async () => {
    const h = handlers();
    const u = transport();
    await u.onEvent(event({ chatId: '-1002223334445', isPrivate: false, sender: user({}) }), h); // an unsupported group / channel
    await u.onEvent(event({ chatId: '-1001', isPrivate: false, sender: user({}) }), h); // the team's own support group
    await u.onEvent(event({ chatId: '5550001', sender: user({ bot: true }) }), h); // a bot
    await u.onEvent(event({ chatId: '8869616760', sender: user({ bot: true }) }), h); // an export bot
    await u.onEvent(event({ chatId: '777000', sender: { id: { toString: () => '777000' } } }), h); // Telegram's service account
    await u.onEvent(event({ chatId: '5550001', sender: user({ support: true }) }), h);
    await u.onEvent(event({ chatId: '5550001', sender: user({ contact: true }) }), h); // a saved contact (friends, team)
    await u.onEvent(event({ chatId: '5550001', sender: undefined }), h); // sender unknown
    await u.onEvent(event({ chatId: '8412466614', sender: user({ self: true }) }), h); // Saved Messages: the owner's console
    await u.onEvent(event({ chatId: '5550001', out: true }), h); // the account's own outgoing message
    expect(h.onMessage).not.toHaveBeenCalled();
    expect(h.onOwnOutgoing).toHaveBeenCalledTimes(1); // a human's message: a takeover, not a greeting
    expect(h.onAdminCommand).toHaveBeenCalledTimes(1);
  });

  it('the screening rule itself', () => {
    const filter = { ignoreContacts: true };
    const as = (extra: Record<string, unknown>) => screenSender(user(extra) as unknown as Api.User, filter);
    expect(as({})).toEqual({ ok: true }); // a stranger writing in private: a customer
    expect(as({ bot: true })).toMatchObject({ ok: false, reason: 'bot' });
    expect(as({ self: true })).toMatchObject({ ok: false, reason: 'own account' });
    expect(as({ support: true })).toMatchObject({ ok: false });
    expect(as({ contact: true })).toMatchObject({ ok: false });
    expect(screenSender(undefined, filter)).toMatchObject({ ok: false });
  });

  it('the account\'s own message in a customer chat sends nothing; a bot or group can never reach the greeting through the app either', async () => {
    await app.onOwnOutgoing({ chatId: 'x1', messageId: t.nextId('x1'), text: 'Hi' });
    await app.onExportMessage({ chatId: EXPORT_BOT, messageId: 1, text: 'Hi' });
    await app.onSupportMessage({ chatId: SUPPORT, messageId: 2, fromUserId: 'x2', text: 'Hi' });
    expect(t.sent).toHaveLength(0);
  });
});
