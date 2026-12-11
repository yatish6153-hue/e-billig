// What a bill or a job update says when it's sent on WhatsApp or by email. No link to the app: the bill itself goes
// along as its PDF, and the message says what's on it: the items, the totals, the advance and the balance, and how to
// pay that by UPI. Used by the browser (share.js, the bill page) and the server (services/bill-email.js).
import { formatMoney, formatQty, formatDate, formatPercent, escapeHtml } from './format.js';
import { stageInfo } from './tracking.js';
import { reviewLink, invoiceTotals, paymentRows, frameNo } from './invoice-html.js';

const balanceOf = (bill) => (bill.status === 'finalized' ? bill.total - bill.amount_paid : 0);
const hello = (bill) => `Hello${bill.customer_name ? ` ${bill.customer_name}` : ''},`;

/** The balance customers can pay by UPI: 0 when nothing is due, the currency isn't INR or there's no UPI ID. */
export function payableBalance(business, bill) {
  const balance = balanceOf(bill);
  return business.upi_id && bill.currency === 'INR' && balance > 0 ? balance : 0;
}

/** The customer's name to greet, each word starting with a capital ("diwakar" → "Diwakar"); "Customer" without one. */
export function greetingName(name) {
  return String(name || '').trim().replace(/(^|\s)(\p{Ll})/gu, (m, space, letter) => space + letter.toUpperCase()) || 'Customer';
}

/** The email's subject. */
export const billSubject = (business, bill) => `Your invoice from ${business.name} (${bill.invoice_no})`;

/**
 * What the bill says, as two paragraphs: its number and date, then each item (quantity × price, its discount and
 * amount, as in the bill's columns), and the totals rows, Advance and Balance from the same functions as the bill and
 * its PDF. The first `shown` items are listed and the rest counted ("+ 2 more items in the PDF").
 */
function billDetails(bill, items, shown) {
  const money = (v) => formatMoney(v, bill.currency);
  const incl = !!bill.with_gst && !!bill.prices_include_tax;
  const showTax = !!bill.with_gst && items.some((i) => Number(i.tax_rate) > 0);
  const head = ['🧾 ', { bold: bill.invoice_no || 'Draft' }, ` · ${formatDate(bill.bill_date)}${bill.status === 'cancelled' ? ' · Cancelled' : ''}`];
  const lines = items.slice(0, shown).flatMap((item, i) => {
    const sum = [`${`${formatQty(item.quantity)} ${item.unit || ''}`.trim()} × ${money(item.unit_price)}`,
      Number(item.discount_pct) > 0 && `${formatPercent(item.discount_pct)} off`,
      showTax && `${bill.tax_label || 'GST'} ${formatPercent(item.tax_rate)}`].filter(Boolean).join(' · ');
    return [[`${frameNo(i)}. ${item.name}`], [`${sum} = ${money(incl ? item.total : item.taxable)}`]];
  });
  const more = items.length - shown;
  if (more > 0) lines.push([`+ ${more} more item${more === 1 ? '' : 's'} in the PDF`]);
  const totals = [...invoiceTotals(bill, items).rows, ...paymentRows(bill)].map(([label, value, opt = {}]) => {
    const text = `${label}: ${money(value)}`;
    return [opt.strong ? { bold: text } : text];
  });
  return [[head, ...lines], totals];
}

/**
 * The message sent with a bill's PDF, as paragraphs of lines. A line is a list of parts: text, { bold } or
 * { link, label }. The review link, Instagram and website lines are there when the business has them in Settings.
 */
function billParagraphs(business, bill, items = [], itemsShown = items.length) {
  const paragraphs = [
    [['🙏 ', { bold: `Thank you for choosing ${business.name}!` }, ' ❤️']],
    [[`Dear ${greetingName(bill.customer_name)},`]],
    [['📄 Your invoice is attached.']],
    ...billDetails(bill, items, Math.max(0, Math.min(itemsShown, items.length))),
  ];
  // The balance by UPI. WhatsApp doesn't let a upi:// link be tapped in a message, so it's the UPI ID here, and the
  // link is the PDF's QR code (services/pdf.js).
  const upi = payableBalance(business, bill);
  if (upi) {
    paragraphs.push([['💳 ', { bold: `Pay ${formatMoney(upi, bill.currency)} by UPI` }], [`UPI ID: ${business.upi_id}`],
      ['Or tap the QR code in the PDF.']]);
  }
  const review = bill.status === 'cancelled' ? null : reviewLink(business);
  if (review) paragraphs.push([[review.google ? '⭐ Google Review:' : '⭐ Review us:'], [{ link: review.url }]]);
  const insta = String(business.instagram || '').trim();
  if (insta) paragraphs.push([['📸 Instagram:'], [{ link: `https://instagram.com/${insta}` }]]);
  const site = String(business.website || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (site) paragraphs.push([['🌐 ', { link: `https://${site}`, label: site }]]);
  paragraphs.push([[{ bold: `– Team ${business.name}` }]]);
  return paragraphs;
}

/** How each kind of part is written: WhatsApp's *bold*, plain text, or HTML. */
const PART = {
  whatsapp: (p) => (typeof p === 'string' ? p : p.bold ? `*${p.bold}*` : p.label || p.link),
  text: (p) => (typeof p === 'string' ? p : p.bold || p.label || p.link),
  html: (p) => (typeof p === 'string' ? escapeHtml(p)
    : p.bold ? `<strong>${escapeHtml(p.bold)}</strong>`
      : `<a href="${escapeHtml(p.link)}" style="color:#1a56db">${escapeHtml(p.label || p.link)}</a>`),
};

/**
 * The message sent with the bill's PDF, as text: format 'whatsapp' (bold in *stars*, as WhatsApp shows it) or 'text'
 * (plain, for email). `items` are the bill's lines; with itemsShown, only that many are listed (see fitItems).
 */
export function billMessage(business, bill, items = [], { format = 'whatsapp', itemsShown } = {}) {
  return billParagraphs(business, bill, items, itemsShown)
    .map((lines) => lines.map((line) => line.map(PART[format]).join('')).join('\n'))
    .join('\n\n');
}

/** The same message as HTML, for the email and its preview in the app. */
export function billMessageHtml(business, bill, items = []) {
  const paragraphs = billParagraphs(business, bill, items)
    .map((lines) => `<p style="margin:0 0 14px">${lines.map((line) => line.map(PART.html).join('')).join('<br>')}</p>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2328">${paragraphs.join('')}</div>`;
}

/**
 * The message with as many of the bill's `count` items listed as `fits` allows: make(itemsShown) builds it, and
 * fewer items are tried until it fits. With none listed it's used as it is. For links that can't be long (share.js).
 */
export function fitItems(make, count, fits) {
  let text = make(count);
  for (let shown = count - 1; shown >= 0 && !fits(text); shown -= 1) text = make(shown);
  return text;
}

/** A work-status update for a tracked job. */
export function statusMessage(business, bill) {
  const stage = stageInfo(bill.work_stage);
  const balance = balanceOf(bill);
  const lines = [
    hello(bill),
    '',
    `Update on your order ${bill.invoice_no} from ${business.name}:`,
    `Status: ${stage ? stage.label : 'In progress'} — ${stage ? stage.customer : ''}`.trim(),
  ];
  if (bill.work_stage === 'final' && balance > 0) {
    lines.push(`Balance to pay: ${formatMoney(balance, bill.currency)}`);
    if (payableBalance(business, bill)) lines.push(`Pay by UPI to ${business.upi_id}.`);
  }
  return lines.join('\n');
}
