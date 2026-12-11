// Sending bills: on WhatsApp or by email as a message with the bill's PDF (never a link to the app), and the
// customer's bill link for "Copy bill link".
import { api } from '../lib/api.js';
import { html, isPhone } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { copyText, toast } from '../lib/ui.js';
import { whatsappNumber } from '/shared/format.js';
import { billMessage, billSubject, fitItems } from '/shared/messages.js';

export { billMessage, billMessageHtml, statusMessage, payableBalance } from '/shared/messages.js';

/**
 * Chrome and Edge on Windows have refused, without a word, to open an app link (whatsapp://, mailto:) longer than
 * 2,048 characters, so a message that goes in one lists only as many of the bill's items as keep it shorter.
 */
const MAX_APP_LINK = 2046;
const fitsLink = (link) => (text) => link(text).length <= MAX_APP_LINK;

export async function ensureShareUrl(bill) {
  if (bill.share_url) return bill.share_url;
  const res = await api(`/bills/${bill.id}/share`, { method: 'POST', body: {} });
  bill.share_url = res.share_url;
  return res.share_url;
}

/** The bill's PDF as a file, to send. */
export async function billPdf(bill) {
  let res;
  try {
    res = await fetch(`/api/bills/${bill.id}/pdf`, { credentials: 'same-origin' });
  } catch {
    throw new Error('Network error — check your connection and try again.');
  }
  if (!res.ok) throw new Error('The bill’s PDF couldn’t be made. Please try again.');
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `${bill.invoice_no || 'bill'}.pdf`;
  return new File([await res.blob()], name, { type: 'application/pdf' });
}

/**
 * Whether this browser can hand files to another app (WhatsApp, Gmail…) through the device's share sheet. Chrome and
 * Edge can, on phones and on Windows; the Claude app's browser pane can't.
 */
function canShareFiles(files) {
  try {
    return !!navigator.canShare?.({ files });
  } catch {
    return false;
  }
}

/**
 * The device's share sheet with the file and the message, if any. 'shared', 'cancelled' (closed without choosing),
 * or null when the browser can't share files (or refused), so the caller falls back.
 */
async function shareFile(file, text, title) {
  if (!canShareFiles([file])) return null;
  try {
    await navigator.share({ files: [file], ...(text ? { text } : {}), ...(title ? { title } : {}) });
    return 'shared';
  } catch (err) {
    return err?.name === 'AbortError' ? 'cancelled' : null;
  }
}

/** Save the file to the device's downloads. */
function saveFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** "?phone=…&text=…" with whichever is given (%20 for spaces: the WhatsApp app doesn't read + as a space). */
const sendQuery = (phone, text) => {
  const q = [phone && `phone=${encodeURIComponent(phone)}`, text && `text=${encodeURIComponent(text)}`].filter(Boolean).join('&');
  return q ? `?${q}` : '';
};

/** A WhatsApp Web link to the number (or, without one, to choose the chat), with the message filled in. */
const webLink = (phone, text) => `https://web.whatsapp.com/send${sendQuery(phone, text)}`;

/**
 * A link that opens WhatsApp. On a phone, wa.me opens the WhatsApp app. On a computer wa.me only opens a page in
 * the browser, so it's the whatsapp:// link the WhatsApp desktop app (Windows or Mac) answers to.
 */
export function whatsappLink(phone, text = '') {
  if (isPhone()) return `https://wa.me/${phone}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
  return `whatsapp://send${sendQuery(phone, text)}`;
}

/**
 * Open the WhatsApp desktop app. If this page still has the focus a moment later, the app didn't open (it isn't
 * installed, or the browser asked first), so offer WhatsApp Web instead.
 */
export function openWhatsAppApp(phone, text = '') {
  let left = false;
  const onBlur = () => { left = true; };
  window.addEventListener('blur', onBlur, { once: true });
  const a = document.createElement('a');
  a.href = whatsappLink(phone, text);
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    window.removeEventListener('blur', onBlur);
    if (left || document.hidden) return;
    toast(html`WhatsApp app didn’t open? Install WhatsApp for your computer, or
      <a href="${webLink(phone, text)}" target="_blank" rel="noopener noreferrer">open WhatsApp Web</a>.`, 'info', { timeout: 10000 });
  }, 2500);
}

/**
 * A WhatsApp chat with this number (international digits, see whatsappNumber; '' to choose the chat), with the text
 * typed in, if any: the app on a phone, the desktop app on a computer (or WhatsApp Web if that doesn't open).
 */
export function openWhatsAppChat(phone, text = '') {
  if (!isPhone()) {
    openWhatsAppApp(phone, text);
    return;
  }
  const win = window.open('', '_blank');
  if (win) {
    win.opener = null;
    win.location.href = whatsappLink(phone, text);
  } else {
    window.location.href = whatsappLink(phone, text);
  }
}

/** A green WhatsApp button for a customer's number; data-wa holds the number, data-wa-demo marks a sample customer. */
export function whatsappButton(phone, { name = '', demo = false } = {}) {
  if (!phone) return '';
  return html`<button type="button" class="btn btn-whatsapp btn-icon btn-sm wa-chat" data-wa="${phone}" ${demo ? 'data-wa-demo' : ''}
    title="Message on WhatsApp" aria-label="Message ${name || phone} on WhatsApp">${icon('message', 'sm')}</button>`;
}

/** What a click on a whatsappButton does. */
export function onWhatsAppButton(button) {
  if (button.hasAttribute('data-wa-demo')) {
    toast('This is a sample (demo) customer, so the number isn’t real. Real customers open in WhatsApp.', 'info');
    return;
  }
  openWhatsAppChat(button.dataset.wa);
}

/**
 * Sends on WhatsApp, with no link to the app in the message. WhatsApp takes either a number or a file from a web
 * page, never both, so:
 * - With a file (the bill's PDF): the device's share sheet, where you choose WhatsApp and the chat, and the PDF goes
 *   with the message. The message is copied too, in case the app leaves it out. Where the browser can't share
 *   files, the PDF is saved and the customer's chat opens with the message, to attach it there.
 * - With a file and chat (and the bill's number): that customer's chat opens with the message typed, and the PDF is
 *   saved to the device, to attach in the chat.
 * - Without a file (a status update): the customer's chat opens with the message typed.
 * Demo customers are never auto-targeted — their numbers are samples. `items` are the bill's lines, for the message.
 * Returns 'shared' or 'cancelled' (the share sheet), 'saved' (the PDF saved, the chat opened) or 'opened' (no file).
 */
export async function shareOnWhatsApp(business, bill, { items = [], customerIsDemo = false, message = billMessage, file = null, chat = false } = {}) {
  const make = (itemsShown) => message(business, bill, items, { itemsShown });
  const text = make();
  const phone = customerIsDemo ? '' : whatsappNumber(bill.customer_phone, bill.currency);
  if (file && !(chat && phone)) {
    navigator.clipboard?.writeText(text).catch(() => {});
    const shared = await shareFile(file, text);
    if (shared) return shared;
  }
  if (file) saveFile(file);
  // On a computer the chat opens through the WhatsApp app's link, which can't be too long.
  openWhatsAppChat(phone, isPhone() ? text : fitItems(make, items.length, fitsLink((t) => whatsappLink(phone, t))));
  return file ? 'saved' : 'opened';
}

/**
 * Only the bill's PDF on WhatsApp ("WhatsApp PDF"): the share sheet with the file, where you choose WhatsApp and the
 * chat (WhatsApp takes any file from it, on phones and on Windows). Where the browser can't share files, the PDF is
 * saved and the customer's chat opened, to attach it there. Returns 'shared', 'cancelled' or 'saved'.
 */
export async function sharePdfOnWhatsApp(bill, { file, customerIsDemo = false }) {
  const shared = await shareFile(file);
  if (shared) return shared;
  saveFile(file);
  openWhatsAppChat(customerIsDemo ? '' : whatsappNumber(bill.customer_phone, bill.currency));
  return 'saved';
}

/**
 * Email the bill from this device, when the server can't send it: the share sheet (Gmail, Outlook, Mail…) with the
 * PDF and the message, or, where the browser can't share files, the PDF downloaded and a new email opened with the
 * message, to attach the PDF to. Returns 'shared', 'cancelled' or 'saved'.
 */
export async function shareByEmail(business, bill, { to = '', items = [], file }) {
  const make = (itemsShown) => billMessage(business, bill, items, { format: 'text', itemsShown });
  const text = make();
  const subject = billSubject(business, bill);
  const shared = await shareFile(file, text, subject);
  if (shared) return shared;
  saveFile(file);
  const mailto = (body) => `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const a = document.createElement('a');
  a.href = mailto(fitItems(make, items.length, fitsLink(mailto)));
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  return 'saved';
}

export async function copyShareLink(bill, { pay = false } = {}) {
  const url = await ensureShareUrl(bill);
  const link = pay ? `${url}/pay` : url;
  const ok = await copyText(link);
  if (ok) toast(pay ? 'Payment link copied to clipboard.' : 'Invoice link copied to clipboard.');
  else toast(`Copy this link: ${link}`, 'info', { timeout: 12000 });
  return url;
}

export function isLocalUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local') || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host);
  } catch {
    return false;
  }
}
