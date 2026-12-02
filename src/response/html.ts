/** Telegram HTML: everything we send is escaped, so no text can smuggle markup in. */
export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A value inside a double-quoted attribute: escaped like text, plus the quote itself. */
export const escapeAttr = (s: string) => escapeHtml(s).replace(/"/g, '&quot;');

/**
 * The ONE piece of markup the agent writes: a text link. The label is shown (blue, tappable), the
 * address is hidden. Both parts are escaped here, so a caller cannot produce any other tag.
 */
export const link = (url: string, label: string) => `<a href="${escapeAttr(url)}">${escapeHtml(label)}</a>`;
