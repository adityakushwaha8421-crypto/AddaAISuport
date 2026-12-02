import { Api } from 'telegram';
import { HTMLParser } from 'telegram/extensions/html.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { assemble, type App } from '../../src/app.js';
import { instantSupportUrl } from '../../src/config/instantSupport.js';
import { silentLogger } from '../../src/observability/logger.js';
import { requestMessage, requestText, type Language } from '../../src/response/requests.js';
import { MemoryStore } from '../../src/storage/memory.js';
import { ADMIN, EXPORT_BOT, FakeTransport, NOW, SUPPORT } from '../helpers/fakeTransport.js';

/**
 * A DEPOSIT issue gets its one evidence request as before and, in the same message under the
 * details asked for, the text link to the official instant-support bot. Withdrawals are untouched.
 */
const URL = 'https://t.me/FantasyAddainstant_Bot?start=instant_support';
const A = (label: string) => `🤖 <a href="${URL}">${label}</a>`;

/** The section added under the deposit request, per language: its intro line and the link's label. */
const ADDED: Record<Language, { intro: string; label: string }> = {
  hinglish: { intro: 'Instant solution ke liye hamara official support bot bhi use kar sakte hain:', label: 'Instant Support Bot Open Karein' },
  english: { intro: 'For an instant solution you can also use our official support bot:', label: 'Open Instant Support Bot' },
  hindi: { intro: 'तुरंत समाधान के लिए आप हमारे official support bot का भी उपयोग कर सकते हैं:', label: 'इंस्टेंट सपोर्ट बॉट खोलें' },
};
const LANGUAGES = Object.keys(ADDED) as Language[];

/** The Hinglish message in full, exactly as the customer reads it. */
const HINGLISH_TEXT = [
  'Sir, deposit check karne ke liye please ye details bhej dijiye 🙏',
  '',
  '📱 Registered Number',
  'Apna 10-digit registered number bhej dijiye.',
  '',
  '🖼️ Payment Screenshot',
  'Payment ka clear screenshot bhej dijiye.',
  '',
  '📄 Bank Statement',
  'Jis bank account se payment kiya hai, uska Bank Statement PDF bhej dijiye.',
  '',
  '🎥 Payment Screen Recording',
  'Payment karte waqt ki screen recording/video bhej dijiye.',
  '',
  'Instant solution ke liye hamara official support bot bhi use kar sakte hain:',
  '',
  '🤖 Instant Support Bot Open Karein',
].join('\n');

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

beforeEach(() => build());

describe('the deposit request with the instant-support link', () => {
  it('Hinglish, in full', () => {
    const message = requestMessage('deposit', 'hinglish', instantSupportUrl());
    expect(message.text).toBe(HINGLISH_TEXT);
    expect(message.html).toBe(HINGLISH_TEXT.replace('🤖 Instant Support Bot Open Karein', A('Instant Support Bot Open Karein')));
  });

  it.each(LANGUAGES)('%s: the details request unchanged, then the intro line and the link — one message', (lang) => {
    const { text, html } = requestMessage('deposit', lang, instantSupportUrl());
    const base = requestText('deposit', lang);
    expect(text).toBe(`${base}\n\n${ADDED[lang].intro}\n\n🤖 ${ADDED[lang].label}`);
    expect(html).toBe(`${base}\n\n${ADDED[lang].intro}\n\n${A(ADDED[lang].label)}`);
  });

  it.each(LANGUAGES)('%s: as Telegram reads it — the label is the one link, the address is hidden, the username is not shown', (lang) => {
    const message = requestMessage('deposit', lang, instantSupportUrl());
    const [visible, entities] = HTMLParser.parse(message.html);
    expect(visible).toBe(message.text);
    expect(entities).toHaveLength(1);
    const entity = entities[0] as Api.MessageEntityTextUrl;
    expect(entity).toBeInstanceOf(Api.MessageEntityTextUrl);
    expect(entity.url).toBe(URL);
    expect(visible.slice(entity.offset, entity.offset + entity.length)).toBe(ADDED[lang].label);
    for (const hidden of ['http', 't.me', 'FantasyAddainstant_Bot', '@', 'instant_support', '<', '>']) expect(visible, hidden).not.toContain(hidden);
    expect(message.html.match(/<[^>]+>/g)).toEqual([`<a href="${URL}">`, '</a>']); // the link is the only markup
  });

  it('a withdrawal request carries no link: it is the plain request, as before', () => {
    for (const lang of LANGUAGES) {
      const message = requestMessage('withdrawal', lang, instantSupportUrl());
      expect(message.text).toBe(requestText('withdrawal', lang));
      expect(message.html).toBe(requestText('withdrawal', lang));
      expect(message.html).not.toContain('<a');
    }
  });
});

describe('sent to the customer', () => {
  it('a deposit issue: ONE message — the details request and the link — then silence in that case', async () => {
    expect(await say('d1', 'deposit nahi hua 500 ka')).toBe('requested');
    expect(sentTo('d1')).toEqual([{ chatId: 'd1', text: requestMessage('deposit', 'hinglish', URL).html, kind: 'evidence_request', replyTo: 1 }]);
    for (const more of ['hello?', 'sir jaldi karo', 'deposit abhi tak nahi hua']) expect(await say('d1', more), more).toBe('already_requested');
    expect(t.sent).toHaveLength(1); // never a second message for the link
    // the transcript keeps what the customer read
    const out = (await store.messages.recent('d1', 10)).filter((m) => m.direction === 'out');
    expect(out.map((m) => [m.text, m.meta.kind])).toEqual([[HINGLISH_TEXT, 'evidence_request']]);
  });

  it('in the customer\'s language', async () => {
    expect(await say('d2', 'My deposit is not reflecting in the wallet')).toBe('requested');
    expect(sentTo('d2')[0]!.text).toBe(requestMessage('deposit', 'english', URL).html);
    expect(await say('d3', 'जमा किया पैसा नहीं आया')).toBe('requested');
    expect(sentTo('d3')[0]!.text).toBe(requestMessage('deposit', 'hindi', URL).html);
  });

  it('a withdrawal issue gets its request without the link', async () => {
    expect(await say('w1', 'withdrawal ka paisa nahi aaya')).toBe('requested');
    expect(sentTo('w1').map((s) => s.text)).toEqual([requestText('withdrawal', 'hinglish')]);
    expect(sentTo('w1')[0]!.text).not.toContain('<a');
  });

  it('anything that is not a deposit case gets no link: a match issue, a question, thanks', async () => {
    for (const [user, text] of [['m1', 'match cancel ho gaya points nahi mile'], ['m2', 'otp nahi aaya'], ['m3', 'thanks']] as const) await say(user, text);
    expect(t.sent).toHaveLength(0);
  });

  it('the bot in the configuration decides the link', async () => {
    build({ instantSupportUrl: instantSupportUrl({ username: 'New_Support_Bot', start: 'vip' }) });
    expect(await say('d4', 'deposit nahi hua')).toBe('requested');
    expect(sentTo('d4')[0]!.text).toBe(requestMessage('deposit', 'hinglish', 'https://t.me/New_Support_Bot?start=vip').html);
    expect(sentTo('d4')[0]!.text).toContain('<a href="https://t.me/New_Support_Bot?start=vip">Instant Support Bot Open Karein</a>');
  });
});
