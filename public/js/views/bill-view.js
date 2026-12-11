// Bill page: the bill itself, its work (the customer's photos and the stage), Total / Advance / Balance, and a few actions.
import { api } from '../lib/api.js';
import { html, setHtml, raw, on, isPhone } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { toast, toastError, confirmDialog, openModal, busy, statusBadge, demoBadge, showFormError } from '../lib/ui.js';
import { navigate } from '../lib/router.js';
import { openPaymentForm } from '../components/payment-form.js';
import {
  shareOnWhatsApp, shareByEmail, billPdf, copyShareLink, isLocalUrl, billMessageHtml, statusMessage, payableBalance,
  sharePdfOnWhatsApp,
} from '../components/share.js';
import { stageLabel, STAGE_KEYS, PHOTO_SOURCES } from '/shared/tracking.js';
import { stageButtons } from '../components/stages.js';
import { photoStrip, openPhotos } from '../components/job-photos.js';
import { renderInvoiceHtml } from '/shared/invoice-html.js';
import { formatDate, formatDateTime, formatMoney, isoDate, PAYMENT_METHODS } from '/shared/format.js';

export default async function billView(el, { app, params }) {
  let data = await api(`/bills/${params.id}`);
  let warnedLocal = false;
  let toldUpi = false;
  let pdf = { key: '', file: null };

  /**
   * The bill's PDF to send, fetched as soon as the bill shows (and again when it changes), so a tap on WhatsApp or
   * Email can open the share sheet at once: browsers only allow that straight after the tap.
   */
  function pdfFile() {
    const key = JSON.stringify(data.bill);
    if (pdf.key !== key || !pdf.file) {
      const file = billPdf(data.bill);
      pdf = { key, file };
      file.catch(() => {
        if (pdf.file === file) pdf.file = null;
      });
    }
    return pdf.file;
  }

  /** A balance is due but there's no UPI ID yet, so neither the message nor the PDF says how to pay it — say so once. */
  function noteNoUpi() {
    const bill = data.bill;
    if (toldUpi || app.business.upi_id || bill.status !== 'finalized' || bill.balance <= 0) return;
    toldUpi = true;
    toast('Add your UPI ID in Settings → Bills & payments, and the message and PDF will show how to pay the balance by UPI.', 'info', { timeout: 9000 });
  }

  /** What to do next, after a bill was sent with the share sheet, or the chat opened and its PDF saved to attach. */
  function noteSent(result, file, where, { pdfOnly = false } = {}) {
    if (result === 'shared' && where === 'WhatsApp' && !pdfOnly) {
      toast('The message was copied too: paste it if WhatsApp shows only the PDF.', 'info');
    } else if (result === 'saved') {
      const attach = where !== 'WhatsApp' ? 'attach it to the email'
        : isPhone() ? 'in the chat, tap 📎 → Document to add it' : 'drag it into the WhatsApp chat to add it';
      toast(`${file.name} is saved in your downloads: ${attach}.`, 'info', { timeout: 12000 });
      if (where === 'WhatsApp' && data.customer_is_demo) toast('Demo customer numbers are samples, so choose who to send it to in WhatsApp.', 'info');
    }
    if (result !== 'cancelled') noteNoUpi();
  }

  /**
   * On the computer eBilling runs on (clipboard_ready): the bill's PDF put on the clipboard, as File Explorer's Copy
   * does, then the customer's chat opened with the message, where Ctrl+V attaches it: a link to a WhatsApp chat can't
   * carry a file. If copying fails, the PDF is saved instead, to attach from the downloads.
   */
  async function whatsappWithCopiedPdf() {
    const bill = data.bill;
    const copying = api(`/bills/${bill.id}/copy-pdf`, { method: 'POST', body: {} });
    let copied;
    try {
      // Browsers let a page open another app only soon after the tap, so a slow copy doesn't hold up the chat.
      copied = await Promise.race([copying, new Promise((resolve) => setTimeout(resolve, 2500, null))]);
    } catch (err) {
      toastError(err);
      const file = await pdfFile();
      noteSent(await shareOnWhatsApp(app.business, bill, { items: data.items, customerIsDemo: data.customer_is_demo, file, chat: true }), file, 'WhatsApp');
      return;
    }
    const say = ({ file }) => toast(`${file} is copied: in the WhatsApp chat, press Ctrl+V to attach it.`, 'info', { timeout: 15000 });
    if (copied) say(copied);
    else copying.then(say, toastError);
    await shareOnWhatsApp(app.business, bill, { items: data.items, customerIsDemo: data.customer_is_demo });
    if (data.customer_is_demo) toast('Demo customer numbers are samples, so choose who to send it to in WhatsApp.', 'info');
    noteNoUpi();
  }

  /** Customers can't open links to this computer — say so once. */
  function noteIfLocal(url) {
    if (!warnedLocal && url && isLocalUrl(url)) {
      warnedLocal = true;
      toast('Note: this link points to this computer, so customers can only open it once the app is online.', 'info');
    }
  }

  function render() {
    const { bill, payments } = data;
    const money = (v) => formatMoney(v, bill.currency);
    const title = bill.invoice_no || `Draft #${bill.id}`;
    const isDraft = bill.status === 'draft';
    const isFinal = bill.status === 'finalized';
    const isCancelled = bill.status === 'cancelled';
    app.setTitle(title);

    const pdfHref = `/api/bills/${bill.id}/pdf`;
    const actions = isDraft
      ? html`
        <a class="btn btn-primary" href="/bills/${bill.id}/edit">${icon('edit')}Continue bill</a>
        <button type="button" class="btn btn-danger" data-action="delete">${icon('trash')}Delete draft</button>`
      : html`
        <button type="button" class="btn btn-whatsapp" data-action="whatsapp">${icon('message')}WhatsApp</button>
        ${data.clipboard_ready
          ? html`<button type="button" class="btn btn-whatsapp-soft" data-action="copy-pdf" title="Copy the bill’s PDF, to paste in a WhatsApp chat with Ctrl+V">${icon('copy')}Copy PDF</button>`
          : html`<button type="button" class="btn btn-whatsapp-soft" data-action="wa-pdf" title="Send only the bill’s PDF on WhatsApp">${icon('file')}WhatsApp PDF</button>`}
        <button type="button" class="btn" data-action="email">${icon('mail')}Email</button>
        <a class="btn" href="${pdfHref}" download>${icon('download')}PDF</a>
        <button type="button" class="btn" data-action="print">${icon('printer')}Print</button>
        <details class="menu">
          <summary class="btn btn-icon" aria-label="More actions">${icon('more')}</summary>
          <div class="menu-items">
            ${bill.customer_phone && !data.customer_is_demo && !data.clipboard_ready ? html`
              <button type="button" data-action="wa-share">${icon('share')}Share PDF + message</button>` : ''}
            <button type="button" data-action="copy">${icon('link')}Copy bill link</button>
            ${isFinal && bill.balance > 0 ? html`<button type="button" data-action="copy-pay">${icon('wallet')}Copy payment link</button>` : ''}
            ${data.share_url ? html`
              <button type="button" data-action="regenerate">${icon('refresh')}Make a new link</button>
              <button type="button" data-action="revoke">${icon('ban')}Turn off the link</button>` : ''}
            <button type="button" data-action="duplicate">${icon('copy')}Duplicate as new bill</button>
            <hr>
            ${isFinal ? html`<button type="button" class="danger" data-action="cancel">${icon('x')}Cancel bill</button>` : ''}
            <button type="button" class="danger" data-action="delete">${icon('trash')}Delete bill</button>
          </div>
        </details>`;

    const workCard = isCancelled || isDraft ? '' : html`
      <section class="card"><div class="card-body track-card">
        <div class="label" style="margin-bottom:8px">Work</div>
        <div class="tc-photo"><label for="photo_source">${icon('camera', 'sm')}Photo received</label>
          <select class="input input-sm" id="photo_source" data-photo-source>
            <option value="">Not set</option>${Object.entries(PHOTO_SOURCES).map(([key, label]) => html`
            <option value="${key}" ${bill.photo_source === key ? 'selected' : ''}>${label}</option>`)}</select></div>
        <div class="tc-pics"><div class="tc-pics-head">${icon('image', 'sm')}Customer’s photo${data.photos.length > 1 ? 's' : ''}
          ${data.photos.length ? '' : html`<span class="muted small">· add it so you remember which one it was</span>`}</div>
          ${photoStrip(data.photos)}</div>
        ${bill.work_stage ? html`
          ${stageButtons(bill.work_stage)}
          <div class="tc-actions">
            ${bill.work_stage === 'final' ? html`<span class="tr-done">${icon('check', 'sm')}Done</span>` : ''}
            <button type="button" class="btn btn-sm tr-wa" data-action="track-wa">${icon('share', 'sm')}Send status</button>
          </div>
          ${data.stage_history.length ? html`<details><summary>History</summary>
            <ul class="history">${data.stage_history.slice().reverse().map((h) => html`
              <li><span class="h-dot"></span><span><strong>${stageLabel(h.stage)}</strong>
                <span class="muted"> · ${formatDateTime(h.created_at)}</span>${h.note ? html`<div class="small">${h.note}</div>` : ''}</span></li>`)}</ul>
            <button type="button" class="inline-link small" style="margin-top:10px" data-action="track-stop">Stop tracking</button>
          </details>` : ''}`
        : html`<button type="button" class="btn btn-sm" data-action="track-start">${icon('kanban', 'sm')}Track this job</button>`}
      </div></section>`;

    const moneyCard = isDraft ? '' : html`
      <section class="card">
        <div class="card-body">
          <dl class="kv">
            <dt>Total</dt><dd>${money(bill.total)}</dd>
            <dt>Advance</dt><dd class="text-good">${money(bill.amount_paid)}</dd>
            <dt class="strong">Balance</dt><dd class="total ${bill.balance > 0 ? 'text-bad' : ''}">${money(bill.balance)}</dd>
          </dl>
          ${bill.settle_discount > 0 ? html`<p class="muted small" style="margin:8px 0 0">${money(bill.settle_discount)} was let go as a discount at payment.</p>` : ''}
          ${payments.length ? html`<hr class="divider">${payments.map((p) => html`
            <div class="payment-row">
              <div><div class="strong">${money(p.amount)} · ${PAYMENT_METHODS[p.method] || p.method}</div>
                <div class="muted small">${formatDate(p.paid_on)}${p.reference ? ` · ${p.reference}` : ''}</div></div>
              <button type="button" class="btn btn-ghost btn-icon btn-sm btn-danger" data-delete-payment="${p.id}" aria-label="Delete payment">${icon('trash')}</button>
            </div>`)}` : ''}
          ${isFinal && bill.balance > 0 ? html`<button type="button" class="btn btn-primary btn-block" style="margin-top:14px" data-action="pay">${icon('wallet')}Receive balance</button>` : ''}
        </div>
      </section>`;

    setHtml(el, html`
      <a class="back-link" href="/bills">${icon('arrowLeft', 'sm')}Bills</a>
      <div class="page-header">
        <div>
          <div class="row" style="gap:10px"><h1>${title}</h1>${statusBadge(bill)}${demoBadge(bill.is_demo)}</div>
          <div class="subtitle">${bill.customer_name || 'Walk-in customer'}${bill.customer_phone ? ` · ${bill.customer_phone}` : ''} · ${formatDate(bill.bill_date)}</div>
        </div>
        <div class="page-actions bill-actions">${actions}</div>
      </div>
      ${isDraft ? html`<div class="alert alert-info" style="margin-bottom:16px">${icon('info')}<div class="alert-body">
        This is a <strong>draft</strong> — it has no number yet and hasn't changed stock.</div></div>` : ''}
      ${isCancelled ? html`<div class="alert alert-danger" style="margin-bottom:16px">${icon('ban')}<div class="alert-body">
        Cancelled${bill.cancelled_at ? ` on ${formatDateTime(bill.cancelled_at)}` : ''}; its stock went back to inventory.
        ${bill.amount_paid > 0 ? html`<strong>${money(bill.amount_paid)}</strong> was received — settle any refund with the customer.` : ''}</div></div>` : ''}
      <div class="split">
        <div class="view-invoice print-area">${raw(renderInvoiceHtml({ ...data, logoUrl: data.business.logo_url }))}</div>
        <div class="stack">${workCard}${moneyCard}</div>
      </div>`);
    if (!isDraft) pdfFile();
  }

  async function setStage(stage) {
    try {
      const shareUrl = data.share_url;
      data = await api(`/bills/${data.bill.id}/stage`, { method: 'PUT', body: { stage } });
      data.share_url = data.share_url || shareUrl;
      render();
      toast(stage ? `${data.bill.invoice_no} → ${stageLabel(stage)}` : 'Tracking stopped.');
    } catch (err) {
      toastError(err);
      render();
    }
  }

  on(el, 'click', '[data-photos], [data-photo-at]', (e, b) => {
    openPhotos({
      bill: data.bill,
      photos: data.photos,
      start: Number(b.dataset.photoAt || 0),
      onChange: (photos) => {
        data.photos = photos;
        render();
      },
    });
  });

  on(el, 'click', '[data-action]', async (e, b) => {
    const action = b.dataset.action;
    const bill = data.bill;
    b.closest('details.menu')?.removeAttribute('open');
    switch (action) {
      case 'print':
        window.print();
        break;
      case 'pay': {
        const res = await openPaymentForm(bill);
        if (res) {
          data = res;
          render();
        }
        break;
      }
      case 'copy':
        await busy(b, async () => {
          try {
            data.share_url = await copyShareLink({ ...bill, share_url: data.share_url });
            render();
            noteIfLocal(data.share_url);
          } catch (err) {
            toastError(err);
          }
        });
        break;
      case 'copy-pay':
        if (!payableBalance(app.business, bill)) {
          toastError(new Error('Add your UPI ID in Settings → Bills & payments first, so customers can pay by UPI.'));
          break;
        }
        try {
          data.share_url = await copyShareLink({ ...bill, share_url: data.share_url }, { pay: true });
          render();
          noteIfLocal(data.share_url);
        } catch (err) {
          toastError(err);
        }
        break;
      case 'whatsapp':
      case 'wa-share':
        await busy(b, async () => {
          try {
            if (data.clipboard_ready && action === 'whatsapp') {
              await whatsappWithCopiedPdf();
              return;
            }
            const file = await pdfFile();
            // WhatsApp goes straight to the bill's number with the message, and saves the PDF to attach there: the
            // share sheet lists only saved contacts and chats, and most customers are new numbers. Without the
            // bill's number, it's the share sheet. ⋯ → Share PDF + message sends both through the share sheet.
            const chat = action === 'whatsapp';
            noteSent(await shareOnWhatsApp(app.business, bill, { items: data.items, customerIsDemo: data.customer_is_demo, file, chat }), file, 'WhatsApp');
          } catch (err) {
            toastError(err);
          }
        });
        break;
      case 'copy-pdf':
        // On the computer eBilling runs on: the PDF on the clipboard as a file, for Ctrl+V in a WhatsApp chat.
        await busy(b, async () => {
          try {
            const { file } = await api(`/bills/${bill.id}/copy-pdf`, { method: 'POST', body: {} });
            toast(`${file} is copied: in the WhatsApp chat, press Ctrl+V to add it.`, 'success', { timeout: 12000 });
            noteNoUpi();
          } catch (err) {
            toastError(err.code === 'COPY_FAILED' ? new Error(`${err.message} Download it with the PDF button instead.`) : err);
          }
        });
        break;
      case 'wa-pdf':
        // Only the PDF: the share sheet hands WhatsApp the file itself; without one, it's saved and the chat opened.
        await busy(b, async () => {
          try {
            const file = await pdfFile();
            noteSent(await sharePdfOnWhatsApp(bill, { file, customerIsDemo: data.customer_is_demo }), file, 'WhatsApp', { pdfOnly: true });
          } catch (err) {
            toastError(err);
          }
        });
        break;
      case 'email':
        if (data.mail_ready) {
          openEmailDialog();
          break;
        }
        await busy(b, async () => {
          try {
            const file = await pdfFile();
            noteSent(await shareByEmail(app.business, bill, { to: data.customer_is_demo ? '' : bill.customer_email, items: data.items, file }), file, 'email');
          } catch (err) {
            toastError(err);
          }
        });
        break;
      case 'track-wa':
        try {
          await shareOnWhatsApp(app.business, bill, { customerIsDemo: data.customer_is_demo, message: statusMessage });
          if (data.customer_is_demo) toast('Demo customer numbers are samples, so choose who to send it to in WhatsApp.', 'info');
        } catch (err) {
          toastError(err);
        }
        break;
      case 'regenerate': {
        const ok = await confirmDialog({
          title: 'Make a new link?', message: 'The old link stops working straight away. Anyone you sent it to will need the new one.', confirmText: 'Make new link',
        });
        if (!ok) return;
        try {
          const res = await api(`/bills/${bill.id}/share`, { method: 'POST', body: { regenerate: true } });
          data.share_url = res.share_url;
          render();
          await copyShareLink({ ...bill, share_url: res.share_url });
        } catch (err) {
          toastError(err);
        }
        break;
      }
      case 'revoke': {
        const ok = await confirmDialog({
          title: 'Turn off the bill link?', message: 'Anyone with the link will no longer be able to open this bill.', confirmText: 'Turn off link', danger: true,
        });
        if (!ok) return;
        try {
          await api(`/bills/${bill.id}/share`, { method: 'DELETE' });
          data.share_url = null;
          render();
          toast('Link turned off.');
        } catch (err) {
          toastError(err);
        }
        break;
      }
      case 'duplicate':
        try {
          const res = await api(`/bills/${bill.id}/duplicate`, { method: 'POST', body: { bill_date: isoDate() } });
          toast('Copied into a new bill. Check it and create it when ready.');
          navigate(`/bills/${res.bill.id}/edit`);
        } catch (err) {
          toastError(err);
        }
        break;
      case 'delete': {
        const isDraft = bill.status === 'draft';
        const ok = await confirmDialog(isDraft
          ? { title: 'Delete this draft?', message: 'This removes the draft. Stock is not affected.', confirmText: 'Delete draft', danger: true }
          : deleteQuestion(bill));
        if (!ok) return;
        try {
          const res = await api(`/bills/${bill.id}`, { method: 'DELETE' });
          const n = res.restored_products;
          toast(isDraft ? 'Draft deleted.' : `${bill.invoice_no} deleted.${n ? ` Stock put back for ${n} item${n === 1 ? '' : 's'}.` : ''}`);
          navigate('/bills');
        } catch (err) {
          toastError(err);
        }
        break;
      }
      case 'cancel':
        openCancelDialog();
        break;
      case 'track-start':
        await setStage(STAGE_KEYS[0]);
        break;
      case 'track-stop': {
        const ok = await confirmDialog({
          title: 'Stop tracking this bill?', message: 'It leaves the Tracking page. Its history is kept.', confirmText: 'Stop tracking',
        });
        if (ok) await setStage(null);
        break;
      }
      default:
    }
  });

  /** What deleting a created (finalized or cancelled) bill does, asked before it happens. */
  function deleteQuestion(bill) {
    const money = (v) => formatMoney(v, bill.currency);
    const isFinal = bill.status === 'finalized';
    return {
      title: `Delete ${bill.invoice_no}?`,
      message: 'The bill is removed for good. This can’t be undone.',
      body: html`<ul class="small" style="margin:0;padding-left:18px">
        ${isFinal ? html`<li>Everything on it goes back into stock.</li>` : ''}
        ${bill.amount_paid > 0 ? html`<li><strong>${money(bill.amount_paid)}</strong> received on it comes off the day book and reports.</li>` : ''}
        <li>Its photos and work history are deleted, and the customer’s link stops working.</li>
        <li>The number ${bill.invoice_no} won’t be used again.${isFinal ? ' To keep a record of the bill, cancel it instead.' : ''}</li></ul>`,
      confirmText: 'Delete bill',
      danger: true,
    };
  }

  /** Email the bill from the server's mailbox: the customer's address, the message and the PDF it attaches. */
  function openEmailDialog() {
    const bill = data.bill;
    const replyTo = app.business.email;
    openModal({
      title: `Email ${bill.invoice_no}`,
      form: true,
      body: html`
        <div class="field"><label for="email_to">To</label>
          <input class="input" id="email_to" type="email" name="to" value="${data.customer_is_demo ? '' : bill.customer_email}"
            maxlength="254" required autocomplete="off" spellcheck="false" placeholder="customer@example.com"></div>
        <div class="field"><label>Message</label>
          <div class="email-preview">${raw(billMessageHtml(app.business, bill, data.items))}</div>
          <span class="field-hint">${icon('file', 'sm')} The bill’s PDF is attached.${replyTo ? ` Replies go to ${replyTo}.` : ''}</span></div>`,
      footer: html`<button type="button" class="btn" data-close>Cancel</button>
        <button type="submit" class="btn btn-primary">${icon('mail')}Send email</button>`,
      onSubmit: async (form, m, submitter) => {
        await busy(submitter, async () => {
          try {
            const res = await api(`/bills/${bill.id}/email`, { method: 'POST', body: { to: form.elements.namedItem('to').value } });
            m.close();
            toast(`${bill.invoice_no} emailed to ${res.sent_to}.`);
            noteNoUpi();
          } catch (err) {
            showFormError(form, err);
          }
        });
      },
    });
  }

  function openCancelDialog() {
    const bill = data.bill;
    const money = (v) => formatMoney(v, bill.currency);
    openModal({
      title: `Cancel ${bill.invoice_no}?`,
      form: true,
      body: html`
        <p>The bill is marked <strong>Cancelled</strong> and everything on it goes back into stock. To bill again, duplicate it.</p>
        ${bill.amount_paid > 0 ? html`<div class="alert alert-warn" style="margin-bottom:12px">${icon('alert')}<div>${money(bill.amount_paid)} has been received on this bill. Cancelling doesn't refund it — settle that with the customer.</div></div>` : ''}
        <div class="field"><label>Reason <span class="muted">(shown on the bill)</span></label>
          <textarea class="input" name="reason" rows="2" maxlength="300" placeholder="e.g. Customer changed the order"></textarea></div>`,
      footer: html`<button type="button" class="btn" data-close>Keep bill</button>
        <button type="submit" class="btn btn-danger-solid">Cancel bill</button>`,
      onSubmit: async (form, m, submitter) => {
        await busy(submitter, async () => {
          try {
            const res = await api(`/bills/${bill.id}/cancel`, { method: 'POST', body: { reason: form.elements.namedItem('reason').value } });
            data = res;
            m.close();
            render();
            toast(`${bill.invoice_no} cancelled. Stock restored for ${res.restored_products} item${res.restored_products === 1 ? '' : 's'}.`);
          } catch (err) {
            toastError(err);
          }
        });
      },
    });
  }

  on(el, 'change', '[data-photo-source]', async (e, select) => {
    try {
      const shareUrl = data.share_url;
      data = await api(`/bills/${data.bill.id}/photo-source`, { method: 'PUT', body: { photo_source: select.value } });
      data.share_url = data.share_url || shareUrl;
      render();
      toast(select.value ? `Photo received: ${PHOTO_SOURCES[select.value]}` : 'Photo received cleared.');
    } catch (err) {
      toastError(err);
      render();
    }
  });

  on(el, 'click', '[data-set-stage]', (e, b) => {
    if (b.dataset.setStage === data.bill.work_stage) return;
    b.closest('.stages').classList.add('is-busy');
    setStage(b.dataset.setStage);
  });

  on(el, 'click', '[data-delete-payment]', async (e, b) => {
    const ok = await confirmDialog({
      title: 'Delete this payment?', message: 'Use this to fix a payment entered by mistake. The balance will update.', confirmText: 'Delete payment', danger: true,
    });
    if (!ok) return;
    try {
      data = await api(`/bills/${data.bill.id}/payments/${b.dataset.deletePayment}`, { method: 'DELETE' });
      render();
      toast('Payment deleted.');
    } catch (err) {
      toastError(err);
    }
  });

  const closeMenus = (e) => {
    el.querySelectorAll('details.menu[open]').forEach((d) => {
      if (!d.contains(e.target)) d.removeAttribute('open');
    });
  };
  document.addEventListener('click', closeMenus);

  render();
  return () => document.removeEventListener('click', closeMenus);
}
