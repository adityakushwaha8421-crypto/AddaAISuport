import type { Logger } from 'pino';
import { AdminCommands, REPLIES, type AdminCommandEvent } from './control/adminCommands.js';
import { BotSwitch } from './control/botSwitch.js';
import { CUSTOMER_MESSAGING_ENABLED, ENABLED_CUSTOMER_MESSAGES } from './control/customerMessaging.js';
import { guardTransport } from './control/guardedTransport.js';
import { OtherCopyDetector } from './control/otherCopy.js';
import { messageBody, type InboundMessage } from './domain/messages.js';
import type { WithdrawalLookup } from './evidence/withdrawalScreenshot.js';
import { extractMobileNumbers } from './nlu/mobile.js';
import type { LlmClient } from './llm/client.js';
import type { Metrics } from './observability/metrics.js';
import { scrubber } from './security/scrubber.js';
import type { Store } from './storage/types.js';
import type { ReadStateApi, SupportGroupMessage, Transport } from './telegram/transport.js';
import { EvidenceRequestWorkflow, type RequestOutcome } from './workflows/evidenceRequest.js';
import { ChatFiling, type FolderTitles } from './workflows/chatFiling.js';
import { FolderEdits } from './workflows/folderEdits.js';
import { HumanReplyFolders } from './workflows/humanReplyFolders.js';
import { PaymentConfirmedWorkflow } from './workflows/paymentConfirmed.js';

export interface AppConfig {
  /** Telegram user ids allowed to run /boton, /botoff, /restart by messaging the account. */
  adminIds?: string[];
  /** Given by the supervisor: perform a safe restart and confirm to that chat afterwards. */
  onRestart?: (reply: { chatId: string }) => void;
  /** Mirror of the ON/OFF switch on disk, so OFF survives a full restart with the in-memory store. */
  botStateFile?: string;
  /** Team chats the transport tells apart from customer chats. */
  supportChatId?: string;
  /** The export bots' chat ids (internal chats for the send guard). */
  exportChatId?: string;
  exportChatIds?: string[];
  /** See the matching env settings. */
  staleSeconds?: number;
  reopenHours?: number;
  takeoverHours?: number;
  /** Chat folders a customer chat leaves once a human has replied in it (HUMAN_REPLY_FOLDERS). */
  humanReplyFolders?: string[];
  /** Folders a customer chat is filed into by what it is about (SUPPORT_FOLDER, MATCH_ISSUES_FOLDER, DEPOSIT_FOLDER, WITHDRAWAL_FOLDER); unset = no filing. */
  chatFolders?: FolderTitles;
  /** Deep link of the official instant-support bot offered with a deposit request (INSTANT_SUPPORT_BOT / INSTANT_SUPPORT_START). Unset: the built-in default. */
  instantSupportUrl?: string;
  /** Shown by /status. */
  version?: string;
  /** Where this process runs (machine name, addresses, user, folder), shown by /status so the owner can find the host. */
  hostInfo?: string;
  transportStats?: () => { reconnects: number; lastUpdateAt: Date; exportBots?: string[] };
}

export interface AppComponents {
  store: Store;
  transport: Transport;
  log: Logger;
  metrics?: Metrics;
  clock?: () => Date;
  /** Used only to tell deposit from withdrawal when the lexical scorer cannot. */
  llm?: LlmClient;
  /** The team's panel for a withdrawal id sent without a screenshot. Unset today: such an id is left to the team. */
  withdrawalLookup?: WithdrawalLookup;
  /** Telegram read state; when set, a message a human already read gets no request. */
  readState?: ReadStateApi;
  /** The ON/OFF switch (defaults to one over the store's settings). */
  botSwitch?: BotSwitch;
}

export interface App {
  /** ON/OFF, persisted; OFF = nothing automatic at all. */
  botSwitch: BotSwitch;
  adminCommands: AdminCommands;
  /** The guarded transport: refuses any customer send that is not an enabled kind, or while OFF. */
  transport: Transport;
  requests: EvidenceRequestWorkflow;
  confirmations: PaymentConfirmedWorkflow;
  /** Takes a chat out of the team's folders once a human has replied in it. */
  folders: HumanReplyFolders;
  /** Files a chat into the team's folders by what the customer's message is about. */
  filing: ChatFiling;
  /** Replies from another (old) copy of the bot seen in customer chats. */
  otherCopy: OtherCopyDetector;
  status(): Promise<string>;
  /** A customer wrote to the account: stored; a deposit/withdrawal issue gets its one request; a bare greeting opening a fresh chat gets one greeting. */
  onMessage(msg: InboundMessage): Promise<RequestOutcome | 'admin' | 'duplicate'>;
  /** The account owner typed in Saved Messages (admin console). */
  onAdminCommand(ev: AdminCommandEvent): Promise<void>;
  onSupportMessage(msg: SupportGroupMessage): Promise<void>;
  /** A human wrote from the account in a customer chat: the chat is theirs for HUMAN_TAKEOVER_HOURS, and it leaves the team's folders. */
  onOwnOutgoing(ev: { chatId: string; messageId: number; text?: string }): Promise<void>;
  /** The export bot wrote: a valid PAYMENT CONFIRMED with a User ID tells that customer once. */
  onExportMessage(msg: { chatId?: string; messageId: number; text?: string; replyToMessageId?: number; edited?: boolean }): Promise<void>;
}

/**
 * The agent: it holds the Telegram session, stores what customers send, and runs exactly two
 * customer-facing workflows — the one evidence request per deposit/withdrawal case (plus one
 * greeting back to a bare "Hi" that opens a fresh chat), and the one solved note after the export
 * bot's payment confirmation. Both send through the guarded transport, which refuses everything
 * else and everything while OFF.
 */
export function assemble(c: AppComponents, cfg: AppConfig = {}): App {
  const now = () => c.clock?.() ?? new Date();
  const botSwitch = c.botSwitch ?? new BotSwitch({ settings: c.store.settings, log: c.log, clock: c.clock, stateFile: cfg.botStateFile });
  c.log.info({ customerMessaging: CUSTOMER_MESSAGING_ENABLED, allowed: [...ENABLED_CUSTOMER_MESSAGES] }, 'customer messages allowed: only these kinds');
  const transport = guardTransport(c.transport, botSwitch, c.log.child({ mod: 'send-guard' }), {
    customerMessaging: CUSTOMER_MESSAGING_ENABLED,
    internalChats: [cfg.supportChatId, cfg.exportChatId, ...(cfg.exportChatIds ?? [])],
  });
  // Folder housekeeping edits the account's own folders, never a chat: the raw transport.
  // One queue for filing and removal: a human's reply must always see the filing it follows.
  const folderEdits = new FolderEdits();
  const filing = new ChatFiling({ transport: c.transport, titles: cfg.chatFolders, edits: folderEdits, log: c.log.child({ mod: 'folders' }) });
  const requests = new EvidenceRequestWorkflow({
    store: c.store, transport, botSwitch, llm: c.llm, readState: c.readState, log: c.log.child({ mod: 'evidence-request' }), clock: c.clock,
    staleSeconds: cfg.staleSeconds, reopenHours: cfg.reopenHours, takeoverHours: cfg.takeoverHours,
    media: c.transport, lookup: c.withdrawalLookup, instantSupportUrl: cfg.instantSupportUrl,
    onClassified: async (ev) => void (await filing.file(ev.chatId, ev.category)),
  });
  const confirmations = new PaymentConfirmedWorkflow({ store: c.store, transport, directory: c.transport, botSwitch, log: c.log.child({ mod: 'payment-confirmed' }), clock: c.clock, reopenHours: cfg.reopenHours });
  // A human's reply takes the chat out of every folder in use (or the explicitly configured list).
  const removalTitles = cfg.humanReplyFolders?.length ? cfg.humanReplyFolders : filing.folders;
  const folders = new HumanReplyFolders({ transport: c.transport, titles: removalTitles, edits: folderEdits, log: c.log.child({ mod: 'folders' }) });
  // Admin replies ("✅ Bot is ON") go through the raw transport: they must work while OFF, and admins are not customers.
  const adminCommands = new AdminCommands({ admins: cfg.adminIds ?? [], botSwitch, transport: c.transport, log: c.log.child({ mod: 'admin-commands' }), onRestart: cfg.onRestart, status: () => status() });
  const otherCopy = new OtherCopyDetector();
  const startedAt = now();
  let requestsSent = 0;
  let notesSent = 0;
  let greetingsSent = 0;
  const status = async (): Promise<string> => {
    const on = await botSwitch.isOnNow();
    const up = Math.round((now().getTime() - startedAt.getTime()) / 60_000);
    const stats = cfg.transportStats?.();
    const seen = otherCopy.recent(now(), 24);
    const lines = [
      on ? REPLIES.on : REPLIES.off,
      `Code: ${cfg.version ?? 'unknown'} · up ${up >= 60 ? `${Math.floor(up / 60)}h ${up % 60}m` : `${up}m`}`,
      ...(cfg.hostInfo ? [`Host: ${cfg.hostInfo}`] : []),
      `Sent since start: ${requestsSent} evidence request${requestsSent === 1 ? '' : 's'}, ${notesSent} export-bot note${notesSent === 1 ? '' : 's'}, ${greetingsSent} greeting${greetingsSent === 1 ? '' : 's'}`,
    ];
    if (stats) lines.push(`Telegram: last update ${Math.round((now().getTime() - stats.lastUpdateAt.getTime()) / 1000)}s ago · stream taken over ${stats.reconnects}× since start${stats.reconnects >= 3 ? ' ⚠️ another connection is using this session' : ''}`);
    if (stats?.exportBots) lines.push(stats.exportBots.length ? `Export bots: ${stats.exportBots.join(', ')} (their PAYMENT CONFIRMED / WITHDRAWAL REVERSED are acted on)` : '⚠️ No export bot resolved: confirmations are not recognised');
    // Why a note did or did not go out: the last export-bot messages and what became of each.
    const ago = (d: Date) => { const m = Math.max(0, Math.round((now().getTime() - d.getTime()) / 60_000)); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m ago` : `${m}m ago`; };
    lines.push(confirmations.recent.length
      ? ['Export bot, last messages:', ...confirmations.recent.slice(-3).reverse().map((r) => ` • ${ago(r.at)} "${r.heading}"${r.edited ? ' (edited)' : ''} → ${r.outcome}${r.detail ? `: ${r.detail}` : ''}`)].join('\n')
      : 'Export bot: no message received since start');
    if (filing.enabled) lines.push(`Folders: ${filing.filed} chat${filing.filed === 1 ? '' : 's'} filed into ${filing.folders.join(' / ')} since start`);
    if (folders.enabled) lines.push(`Folders: ${folders.removed} chat${folders.removed === 1 ? '' : 's'} taken out of ${removalTitles.join(' / ')} after a human reply`);
    lines.push(seen.length
      ? `⚠️ OLD bot wording seen ${seen.length}× in the last 24h (last ${seen[seen.length - 1]!.at.toISOString().slice(11, 16)} UTC, chat ${seen[seen.length - 1]!.chatId}): another copy of the old bot is replying`
      : 'No old-bot replies seen in the last 24h');
    return lines.join('\n');
  };

  return {
    botSwitch,
    adminCommands,
    transport,
    requests,
    confirmations,
    folders,
    filing,
    otherCopy,
    status,
    async onMessage(msg) {
      // An authorised admin's /boton, /botoff or /restart is acted on at once.
      if (await adminCommands.handle({ chatId: msg.chatId, messageId: msg.messageId, fromUserId: msg.userId, text: messageBody(msg) })) return 'admin';
      // Every customer message is kept in the transcript first, whatever happens next.
      const body = messageBody(msg);
      const scrubbed = scrubber.scrub(body);
      await c.store.users.upsert({ id: msg.userId, chatId: msg.chatId, username: msg.sender.username, firstName: msg.sender.firstName, languageCode: msg.sender.languageCode });
      const { inserted } = await c.store.messages.insert({
        chatId: msg.chatId, userId: msg.userId, telegramMessageId: msg.messageId, direction: 'in',
        text: msg.text === undefined ? undefined : scrubbed, caption: msg.caption === undefined ? undefined : scrubber.scrub(msg.caption),
        media: msg.media, replyToMessageId: msg.replyTo?.messageId, createdAt: msg.date, meta: { scrubbed: scrubbed !== body },
      });
      if (!inserted) {
        c.metrics?.duplicateMessages.inc();
        return 'duplicate';
      }
      // A mobile number the customer typed is remembered: a payment confirmation without a User ID finds them by it.
      for (const number of extractMobileNumbers(body).slice(0, 5)) await c.store.users.addMobileNumber(msg.userId, number, msg.date);
      c.metrics?.inboundMessages.inc({ kind: msg.media.length ? 'media' : 'text' });
      // The one workflow. Its first line checks the switch; every other outcome is silence.
      const outcome = await requests.onMessage(msg);
      if (outcome === 'requested') requestsSent++;
      if (outcome === 'greeted') greetingsSent++;
      await c.store.messages.markProcessed(msg.chatId, [msg.messageId]);
      c.metrics?.outbound.inc({ kind: outcome.startsWith('greet') ? 'greeting' : 'evidence_request', outcome });
      c.log.info(
        { chat: msg.chatId, message: msg.messageId, media: msg.media.length, outcome, at: now().toISOString() },
        outcome === 'requested' ? 'customer message: evidence request sent'
          : outcome === 'greeted' ? 'customer message: greeting sent (fresh conversation)'
          : outcome === 'pending_told' ? 'customer message: withdrawal shows pending, 12–24 hours note sent'
          : outcome === 'statement_requested' ? 'customer message: withdrawal shows successful, bank statement requested'
          : 'customer message stored, no reply',
      );
      return outcome;
    },
    async onAdminCommand(ev) {
      await adminCommands.handle({ ...ev, owner: true });
    },
    async onSupportMessage(msg) {
      c.log.info({ chat: msg.chatId, message: msg.messageId }, 'support group message received (no handler)');
    },
    async onOwnOutgoing(ev) {
      if (otherCopy.note(ev.chatId, ev.text, now())) {
        c.log.warn({ chat: ev.chatId, message: ev.messageId, sightings24h: otherCopy.recent(now(), 24).length }, 'ANOTHER COPY OF THE OLD BOT replied in this chat (old wording, not sent by this process)');
      }
      // Three independent consequences; one failing must not stop the others (the folder must empty even if the store is down).
      filing.forget(ev.chatId);
      const removal = folders.onHumanReply(ev.chatId);
      try {
        await requests.onOwnOutgoing(ev);
      } catch (err) {
        c.log.error({ err, chat: ev.chatId }, 'a human replied, but the takeover could not be recorded');
      }
      await removal;
    },
    async onExportMessage(msg) {
      const outcome = await confirmations.onExportMessage(msg);
      if (outcome === 'solved' || outcome === 'forwarded') notesSent++;
      c.log.info({ exportBot: msg.chatId, message: msg.messageId, edited: msg.edited, outcome }, 'export bot message handled');
      c.metrics?.outbound.inc({ kind: 'payment_confirmed', outcome });
    },
  };
}
