import { describe, expect, it, vi } from 'vitest';
import { KNOWN_EXPORT_BOTS } from '../../src/config/env.js';
import { silentLogger } from '../../src/observability/logger.js';
import { MemorySessionStore } from '../../src/telegram/user/sessionStore.js';
import { parseExportBots, UserTransport } from '../../src/telegram/user/userTransport.js';

/**
 * Saved Messages (the account's chat with itself) is the owner's admin console. Telegram delivers
 * those messages without the `out` flag, so they must be recognised by the chat id, not the flag.
 */
function transport() {
  const t = new UserTransport({ apiId: 1, apiHash: 'x', sessions: new MemorySessionStore(), log: silentLogger, ownSendGraceMs: 1 });
  (t as unknown as { selfId: string }).selfId = '8412466614';
  return t as unknown as { onEvent(ev: unknown, handlers: unknown): Promise<void>; sentByUs: Map<string, Set<number>> };
}
const event = (chatId: string, id: number, message: string, out: boolean) => ({ isPrivate: true, message: { chatId: { toString: () => chatId }, id, message, out, senderId: { toString: () => chatId }, getSender: async () => undefined } });

describe('Saved Messages routing', () => {
  it('a message in the chat with ourselves goes to onAdminCommand, out flag or not', async () => {
    const t = transport();
    const onAdminCommand = vi.fn(async () => undefined);
    const onOwnOutgoing = vi.fn(async () => undefined);
    const onMessage = vi.fn(async () => undefined);
    await t.onEvent(event('8412466614', 1, '/botoff', false), { onAdminCommand, onOwnOutgoing, onMessage });
    await t.onEvent(event('8412466614', 2, '/boton', true), { onAdminCommand, onOwnOutgoing, onMessage });
    expect(onAdminCommand.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { chatId: '8412466614', messageId: 1, fromUserId: '8412466614', text: '/botoff' },
      { chatId: '8412466614', messageId: 2, fromUserId: '8412466614', text: '/boton' },
    ]);
    expect(onOwnOutgoing).not.toHaveBeenCalled(); // never a "human took over" for our own console
    expect(onMessage).not.toHaveBeenCalled(); // never a customer turn
  });

  it('our own reply in Saved Messages is not fed back as a command', async () => {
    const t = transport();
    t.sentByUs.set('8412466614', new Set([7]));
    const onAdminCommand = vi.fn(async () => undefined);
    await t.onEvent(event('8412466614', 7, '✅ Bot is ON', true), { onAdminCommand, onMessage: async () => undefined });
    expect(onAdminCommand).not.toHaveBeenCalled();
  });

  it("a human typing in a customer's chat is still a takeover, not a command", async () => {
    const t = transport();
    const onAdminCommand = vi.fn(async () => undefined);
    const onOwnOutgoing = vi.fn(async () => undefined);
    await t.onEvent(event('5595717485', 3, '/botoff', true), { onAdminCommand, onOwnOutgoing, onMessage: async () => undefined });
    expect(onAdminCommand).not.toHaveBeenCalled();
    expect(onOwnOutgoing).toHaveBeenCalledWith({ chatId: '5595717485', messageId: 3, text: '/botoff' });
  });
});

describe('export bot chat routing', () => {
  const t2 = () => {
    const t = new UserTransport({ apiId: 1, apiHash: 'x', sessions: new MemorySessionStore(), log: silentLogger, ownSendGraceMs: 1, exportBots: ['8869616760', '@Addanative_bot'] });
    (t as unknown as { selfId: string }).selfId = '8412466614';
    return t as unknown as { onEvent(ev: unknown, handlers: unknown): Promise<void>; resolveExportBot(client: unknown): Promise<void> };
  };
  it("the bot's message goes to onExportMessage; the account's own message there is nothing (not a customer, not a takeover)", async () => {
    const t = t2();
    const onExportMessage = vi.fn(async () => undefined);
    const onOwnOutgoing = vi.fn(async () => undefined);
    const onMessage = vi.fn(async () => undefined);
    await t.onEvent(event('8869616760', 5, '✅ PAYMENT CONFIRMED\nUser ID: 6135570708', false), { onExportMessage, onOwnOutgoing, onMessage });
    await t.onEvent(event('8869616760', 6, 'forwarded evidence', true), { onExportMessage, onOwnOutgoing, onMessage });
    expect(onExportMessage).toHaveBeenCalledTimes(1);
    expect(onExportMessage).toHaveBeenCalledWith({ chatId: '8869616760', messageId: 5, text: '✅ PAYMENT CONFIRMED\nUser ID: 6135570708', replyToMessageId: undefined });
    expect(onOwnOutgoing).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('a second export bot given by @username counts once resolved at start; before that, and for any other bot, nothing is an export message', async () => {
    const t = t2();
    const onExportMessage = vi.fn(async () => undefined);
    const onMessage = vi.fn(async () => undefined);
    const confirmation = '✅ PAYMENT CONFIRMED\nUser ID: 6135570708';
    // not resolved yet: the username's chat id is unknown, so its message would be screened like any sender's
    await t.onEvent(event('7000000001', 1, confirmation, false), { onExportMessage, onMessage });
    expect(onExportMessage).not.toHaveBeenCalled();
    const client = {
      getEntity: vi.fn(async (ref: unknown) => (ref === '@Addanative_bot' ? { id: { toString: () => '7000000001' }, username: 'Addanative_bot', bot: true } : { id: { toString: () => String(ref) }, username: 'Chatexportfa_bot', bot: true })),
      getInputEntity: vi.fn(async (e: unknown) => e),
      // the old bot has history with the account; the new one has no chat yet
      getMessages: vi.fn(async (peer: { username: string }) => (peer.username === 'Addanative_bot' ? [] : [{ id: 1 }])),
      sendMessage: vi.fn(async () => undefined),
    };
    await t.resolveExportBot(client);
    expect(client.getEntity).toHaveBeenCalledWith('@Addanative_bot');
    // the new bot's chat is started by the agent itself, so it can write to the account; the old one is left alone
    expect(client.sendMessage.mock.calls).toEqual([[expect.objectContaining({ username: 'Addanative_bot' }), { message: '/start' }]]);
    expect((t as unknown as { resolvedExportBots: string[] }).resolvedExportBots).toEqual(['8869616760', '@Addanative_bot']); // plain objects here, so the name falls back to the configured reference
    await t.onEvent(event('7000000001', 2, confirmation, false), { onExportMessage, onMessage });
    await t.onEvent(event('8869616760', 3, confirmation, false), { onExportMessage, onMessage });
    await t.onEvent(event('7000000002', 4, confirmation, false), { onExportMessage, onMessage }); // some other bot: not whitelisted
    expect(onExportMessage.mock.calls.map((c) => (c as unknown as [{ chatId: string }])[0].chatId)).toEqual(['7000000001', '8869616760']);
  });

  it("an export bot's EDIT of its status message counts like a new message; edits in any other chat, and our own, are not acted on", async () => {
    const t = t2() as unknown as { onEdited(ev: unknown, handlers: unknown): Promise<void> };
    const onExportMessage = vi.fn(async () => undefined);
    const onMessage = vi.fn(async () => undefined);
    const onOwnOutgoing = vi.fn(async () => undefined);
    await t.onEdited(event('8869616760', 5, '📤 SENT TO BETIX\nUser ID: 6245942019', false), { onExportMessage, onMessage, onOwnOutgoing });
    await t.onEdited(event('5595717485', 9, 'customer fixed a typo', false), { onExportMessage, onMessage, onOwnOutgoing });
    await t.onEdited(event('8869616760', 6, 'the account edited its own message', true), { onExportMessage, onMessage, onOwnOutgoing });
    expect(onExportMessage.mock.calls).toEqual([[{ chatId: '8869616760', messageId: 5, text: '📤 SENT TO BETIX\nUser ID: 6245942019', replyToMessageId: undefined, edited: true }]]);
    expect(onMessage).not.toHaveBeenCalled();
    expect(onOwnOutgoing).not.toHaveBeenCalled();
  });

  it('the built-in list holds the team\'s bots, among them bot id 9203270644: its messages are export messages with no .env entry', async () => {
    expect(KNOWN_EXPORT_BOTS).toContain('9203270644');
    const t = new UserTransport({ apiId: 1, apiHash: 'x', sessions: new MemorySessionStore(), log: silentLogger, ownSendGraceMs: 1, exportBots: parseExportBots(undefined, KNOWN_EXPORT_BOTS) });
    (t as unknown as { selfId: string }).selfId = '8412466614';
    const onExportMessage = vi.fn(async () => undefined);
    const onMessage = vi.fn(async () => undefined);
    await (t as unknown as { onEvent(ev: unknown, handlers: unknown): Promise<void> }).onEvent(event('9203270644', 1, '✅ PAYMENT CONFIRMED\nUser ID: 6135570708', false), { onExportMessage, onMessage });
    expect(onExportMessage).toHaveBeenCalledWith({ chatId: '9203270644', messageId: 1, text: '✅ PAYMENT CONFIRMED\nUser ID: 6135570708', replyToMessageId: undefined });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('EXPORT_BOT_ID takes ids and @usernames, comma-separated, with or without the @', () => {
    expect(parseExportBots('8869616760, @Addanative_bot,Chatexportfa_bot, 8869616760')).toEqual(['8869616760', '@Addanative_bot', '@Chatexportfa_bot']);
    expect(parseExportBots(undefined)).toEqual([]);
    // the team's own bots come built in; .env adds, never has to repeat them
    expect(parseExportBots('8869616760', ['@Chatexportfa_bot', '@Addanative_bot'])).toEqual(['@Chatexportfa_bot', '@Addanative_bot', '8869616760']);
  });
});

describe('update-stream watchdog', () => {
  const withClient = (pts: number[]) => {
    const t = new UserTransport({ apiId: 1, apiHash: 'x', sessions: new MemorySessionStore(), log: silentLogger, updateWatchIntervalMs: 2000, ownSendGraceMs: 1 });
    const calls: string[] = [];
    let i = 0;
    const client = {
      invoke: async () => ({ pts: pts[Math.min(i++, pts.length - 1)] }),
      disconnect: async () => void calls.push('disconnect'),
      connect: async () => void calls.push('connect'),
    };
    Object.assign(t as unknown as Record<string, unknown>, { client, running: true });
    return { t: t as unknown as { checkUpdateStream(): Promise<string>; onEvent(ev: unknown, h: unknown): Promise<void> }, calls };
  };

  it('reconnects when Telegram\'s state advanced but no update arrived', async () => {
    const { t, calls } = withClient([100, 100, 105]);
    (t as unknown as { lastEventAt: number }).lastEventAt = Date.now() - 5000; // nothing received for two intervals
    expect(await t.checkUpdateStream()).toBe('ok'); // first look: nothing to compare with
    expect(await t.checkUpdateStream()).toBe('ok'); // pts unchanged: quiet account, stream fine
    expect(await t.checkUpdateStream()).toBe('reconnected'); // pts moved, we saw nothing
    expect(calls).toEqual(['disconnect', 'connect']);
  });

  it('does not reconnect while updates keep arriving', async () => {
    const { t, calls } = withClient([100, 105, 110]);
    await t.checkUpdateStream();
    // An update of any kind arrived (a human's own message: no sender lookup needed).
    await t.onEvent(event('5595717485', 1, 'checking', true), { onMessage: async () => undefined, onOwnOutgoing: async () => undefined });
    expect(await t.checkUpdateStream()).toBe('ok'); // pts moved AND we received: healthy
    expect(calls).toEqual([]);
  });
});
