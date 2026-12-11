// Emailing a bill to the customer from the server's mailbox (services/mail.js): the same message as on WhatsApp (as
// HTML, with plain text for mail apps that don't show it), the bill's PDF attached, replies going to the business's email. A business can send EMAILS_PER_HOUR
// of them an hour, so an account can't be used to send mail in bulk.
import { loadInvoice, getLogo } from './billing.js';
import { invoicePdfBuffer, pdfFilename } from './pdf.js';
import { sendMail, mailReady, mailNotSetUp, mailError, mailFrom } from './mail.js';
import { HttpError, badRequest } from '../util.js';
import { billMessage, billMessageHtml, billSubject } from '../../shared/messages.js';

export const EMAILS_PER_HOUR = 30;
const HOUR = 60 * 60 * 1000;
const sentAt = new Map(); // business id → when its emails of the last hour went

/** From: the business's name, on the server mailbox's address. */
function fromFor(business) {
  const from = mailFrom();
  return { name: business.name, address: /<([^>]+)>/.exec(from)?.[1] || from };
}

/** Email a created (finalized or cancelled) bill to `to`, a checked address. */
export async function emailBill(billRow, to) {
  if (billRow.status === 'draft') throw badRequest('Create the bill first: a draft has no number yet.');
  if (!mailReady()) throw mailNotSetUp();
  const now = Date.now();
  const recent = (sentAt.get(billRow.business_id) || []).filter((t) => now - t < HOUR);
  if (recent.length >= EMAILS_PER_HOUR) {
    throw new HttpError(429, `Up to ${EMAILS_PER_HOUR} bills can be emailed an hour. Please try again a little later.`, { code: 'TOO_MANY_EMAILS' });
  }
  recent.push(now);
  sentAt.set(billRow.business_id, recent);

  const data = loadInvoice(billRow);
  const pdf = await invoicePdfBuffer(data, getLogo(billRow.business_id));
  try {
    await sendMail({
      from: fromFor(data.business),
      to,
      replyTo: data.business.email || undefined,
      subject: billSubject(data.business, data.bill),
      text: billMessage(data.business, data.bill, data.items, { format: 'text' }),
      html: billMessageHtml(data.business, data.bill, data.items),
      attachments: [{ filename: pdfFilename(billRow), content: pdf, contentType: 'application/pdf' }],
    });
  } catch (err) {
    throw new HttpError(502, mailError(err), { code: 'MAIL_FAILED' });
  }
  return { sent_to: to };
}
