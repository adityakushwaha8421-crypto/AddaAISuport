import { Api } from 'telegram';
import { HTMLParser } from 'telegram/extensions/html.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assemble, type App } from '../../src/app.js';
import { isGreeting } from '../../src/nlu/greeting.js';
import { silentLogger } from '../../src/observability/logger.js';
import { greetingText, requestMessage, type Language } from '../../src/response/requests.js';
import { MemoryStore } from '../../src/storage/memory.js';
import { MemorySessionStore } from '../../src/telegram/user/sessionStore.js';
import { screenSender, UserTransport } from '../../src/telegram/user/userTransport.js';
import { ADMIN, EXPORT_BOT, FakeTransport, NOW, SUPPORT, customerSends } from '../helpers/fakeTransport.js';

/**
 * A bare "Hi" / "Hello" gets the greeting and nothing else: no bot link, no bot username, no
 * markup. The instant-support bot is offered only with a deposit request
 * (depositRequestSupportLink.test.ts). When a greeting is sent — trigger, language, cooldown, who
 * is answered — is as it always was.
 */
const GREETING: Record<Language, string> = {
  hinglish: 'Namaste sir 🙏 Fantasy Adda support me aapka swagat hai. Apni problem detail me bataiye, hum check karte hain.',
  english: 'Hello sir 🙏 Welcome to Fantasy Adda support. Please describe your problem in detail and we will check it.',
  hindi: 'नमस्ते सर 🙏 फैंटेसी अड्डा सपोर्ट में आपका स्वागत है। अपनी समस्या विस्तार से बताइए, हम चेक करते हैं।',
};
const LANGUAGES = Object.keys(GREETING) as Language[];
/** Anything that would mean the bot is being offered. */
const BOT_TRACES = ['http', 't.me', 'FantasyAddainstant', '@', 'instant_support', 'Instant Support', 'इंस्टेंट', 'support bot', '🤖', '<a', '</a>'];

let store: MemoryStore;
let t: FakeTransport;
let app: App;
let now: Date;
const build = () => {
  store = new MemoryStore();
  t = new FakeTransport();
  now = NOW;
  app = assemble({ store, transport: t, log: silentLogger, clock: () => now, readState: t }, { adminIds: [ADMIN], supportChatId: SUPPORT, exportChatId: EXPORT_BOT, staleSeconds: 0, reopenHours: 48 });
};
const say = (userId: string, text: string) => app.onMessage(t.inbound(userId, text, [], now));
const sentTo = (userId: string) => t.sent.filter((s) => s.chatId === userId);
const advance = (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000));

beforeEach(() => build());

describe('the greeting is the greeting only', () => {
  it.each(LANGUAGES)('%s: the exact text, one line, with no bot link, username or markup', (lang) => {
    const text = greetingText(lang);
    expect(text).toBe(GREETING[lang]);
    expect(text).not.toContain('\n');
    for (const trace of BOT_TRACES) expect(text, trace).not.toContain(trace);
    // as Telegram reads it: plain text, nothing clickable
    const [visible, entities] = HTMLParser.parse(text);
    expect(visible).toBe(GREETING[lang]);
    expect(entities).toHaveLength(0);
  });

  it('"Hi" from a new customer: ONE message, the plain greeting, as a reply to theirs', async () => {
    expect(await say('s1', 'Hi')).toBe('greeted');
    expect(sentTo('s1')).toEqual([{ chatId: 's1', text: GREETING.hinglish, kind: 'greeting', replyTo: 1 }]);
    expect(t.sent).toHaveLength(1);
    for (const trace of BOT_TRACES) expect(t.sent[0]!.text, trace).not.toContain(trace);
    const out = (await store.messages.recent('s1', 10)).filter((m) => m.direction === 'out');
    expect(out.map((m) => [m.text, m.meta.kind])).toEqual([[GREETING.hinglish, 'greeting']]);
  });

  it('language: Hinglish by default; Hindi for a Devanagari greeting; English for a customer known to write English', async () => {
    expect(await say('l1', 'Hello')).toBe('greeted'); // no language signal: the default
    expect(sentTo('l1')[0]!.text).toBe(GREETING.hinglish);
    expect(await say('l2', 'नमस्ते')).toBe('greeted');
    expect(sentTo('l2')[0]!.text).toBe(GREETING.hindi);
    expect(await say('l3', 'namaste ji')).toBe('greeted');
    expect(sentTo('l3')[0]!.text).toBe(GREETING.hinglish);
    // an English-writing customer, greeting again once their old case has aged out
    expect(await say('l4', 'My deposit is not reflecting in the wallet')).toBe('requested');
    advance(49 * 60);
    expect(await say('l4', 'Hello')).toBe('greeted');
    expect(sentTo('l4').at(-1)!.text).toBe(GREETING.english);
  });

  it('every supported greeting gets the same one plain greeting', async () => {
    const greetings = ['Hi', 'hii', 'Hlo', 'Hello sir', 'Hey', 'Namaste ji 🙏', 'Good morning', 'gm', 'Hi 👋', 'हेलो सर', 'Ram Ram', 'hello support'];
    for (const [i, g] of greetings.entries()) {
      expect(isGreeting(g), g).toBe(true);
      const user = `w${i}`;
      expect(await say(user, g), g).toBe('greeted');
      expect(sentTo(user), g).toHaveLength(1);
      expect([GREETING.hinglish, GREETING.hindi], g).toContain(sentTo(user)[0]!.text);
    }
    expect(t.sent).toHaveLength(greetings.length);
  });

  it('the bot link comes with the deposit request, not with the greeting before it', async () => {
    expect(await say('g1', 'Hi')).toBe('greeted');
    expect(await say('g1', 'deposit nahi hua 500 ka')).toBe('requested');
    const [greeting, request] = sentTo('g1');
    expect(greeting!.text).toBe(GREETING.hinglish);
    expect(greeting!.text).not.toContain('<a');
    expect(request!.text).toBe(requestMessage('deposit', 'hinglish', 'https://t.me/FantasyAddainstant_Bot?start=instant_support').html);
    expect(request!.text).toContain('<a href="https://t.me/FantasyAddainstant_Bot?start=instant_support">Instant Support Bot Open Karein</a>');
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
    expect(sentTo('c1').map((s) => s.text)).toEqual([GREETING.hinglish, GREETING.hinglish]);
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
