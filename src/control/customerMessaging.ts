/**
 * WHAT MAY BE SAID TO A CUSTOMER, AND NOTHING ELSE.
 *
 * `CUSTOMER_MESSAGING_ENABLED` stays `false`: the guarded transport (`control/guardedTransport.ts`)
 * refuses every send and forward to a chat that is not one of the team's — unless the send carries
 * one of the kinds listed below. Every workflow that messages customers must stamp its kind and be
 * listed here deliberately, so nothing added later can message a customer by accident.
 *
 * Enabled today (`workflows/`):
 *  - `evidence_request`: the ONE request per deposit/withdrawal case (then silence in that case); a deposit request
 *    carries, in the same message, the text link to the official instant-support bot;
 *  - `payment_confirmed`: the one solved note after the export bot's "✅ PAYMENT CONFIRMED … User ID";
 *  - `withdrawal_pending`: the 12–24 hours note when a withdrawal's ID / screenshot shows it as pending;
 *  - `statement_request`: the bank-statement request when a withdrawal shows as successful;
 *  - `withdrawal_reversed`: the one solved note after the export bot's "🔄 WITHDRAWAL REVERSED … User ID" (refunded to the wallet);
 *  - `case_forwarded`: the one "your issue is with the team, please wait" note after the export bot's case-progress message ("🔎 SEARCHING …", "📤 SENT TO … Waiting for … to confirm") with a User ID, once per case window;
 *  - `greeting`: the one answer to a bare "Hi"/"Hello" that opens a fresh conversation with no case in it — ONE message:
 *    the greeting and, inside it, the text link to the official instant-support bot (config/instantSupport.ts).
 */
export const CUSTOMER_MESSAGING_ENABLED = false;

/** Message kinds allowed through while the switch above is `false`. */
export const ENABLED_CUSTOMER_MESSAGES: ReadonlySet<string> = new Set<string>(['evidence_request', 'withdrawal_pending', 'statement_request', 'payment_confirmed', 'withdrawal_reversed', 'case_forwarded', 'greeting']);
