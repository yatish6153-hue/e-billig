import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBill, computeLine, priceForTotal, splitTax, paymentStatus } from '../shared/calc.js';
import { formatMoney, toMinor, invoiceNumber } from '../shared/format.js';
import { renderInvoiceHtml, invoiceTotals, billContacts, reviewLink, onAccent } from '../shared/invoice-html.js';
import {
  dayWindow, windowsOverlap, clashDay, scheduleOf, servicesOf, bookingTotals, weekStart, daysBetween, shootState, deliveryState,
  progressSteps, matchesQuick, sectionsFor, deliverablesFor, formatTime, bookingReminders,
} from '../shared/bookings.js';
import { layoutSpans, widthLabel } from '../shared/dashboard.js';
import { billMessage, billMessageHtml, statusMessage, payableBalance, billSubject, greetingName, fitItems } from '../shared/messages.js';

test('the message sent with a bill: thanks by name, the bill’s items and totals, the review link, Instagram and website', () => {
  const business = {
    name: 'Devesh Digital Studio', upi_id: 'studio@okaxis', review_url: 'https://g.page/r/CdtoJ_IWkk5IEBM/review',
    instagram: 'deveshstudio.in', website: 'www.deveshstudio.com',
  };
  const bill = {
    invoice_no: 'INV-0007', customer_name: 'diwakar', bill_date: '2026-12-11', status: 'finalized', currency: 'INR', work_stage: 'final',
    subtotal: 85000, discount_pct: 0, discount_total: 22500, round_off: 0, total: 62500, amount_paid: 20000,
  };
  const items = [
    { name: '10 X 15 Photo Frame', unit: 'pcs', quantity: 1, unit_price: 75000, discount_pct: 30, taxable: 52500, total: 52500 },
    { name: 'Passport photos', unit: '', quantity: 8, unit_price: 1250, discount_pct: 0, taxable: 10000, total: 10000 },
  ];
  const lines = (bold) => [
    `🙏 ${bold('Thank you for choosing Devesh Digital Studio!')} ❤️`, '',
    'Dear Diwakar,', '',
    '📄 Your invoice is attached.', '',
    `🧾 ${bold('INV-0007')} · 11 Dec 2026`,
    '01. 10 X 15 Photo Frame', '1 pcs × ₹750.00 · 30% off = ₹525.00',
    '02. Passport photos', '8 × ₹12.50 = ₹100.00', '',
    'Subtotal: ₹850.00', 'Discount: -₹225.00', bold('Total: ₹625.00'), 'Advance: ₹200.00', bold('Balance: ₹425.00'), '',
    `💳 ${bold('Pay ₹425.00 by UPI')}`, 'UPI ID: studio@okaxis', 'Or tap the QR code in the PDF.', '',
    '⭐ Google Review:', 'https://g.page/r/CdtoJ_IWkk5IEBM/review', '',
    '📸 Instagram:', 'https://instagram.com/deveshstudio.in', '',
    '🌐 www.deveshstudio.com', '',
    bold('– Team Devesh Digital Studio'),
  ].join('\n');
  assert.equal(billMessage(business, bill, items), lines((s) => `*${s}*`), 'WhatsApp shows *…* in bold');
  assert.equal(billMessage(business, bill, items, { format: 'text' }), lines((s) => s));
  assert.equal(billSubject(business, bill), 'Your invoice from Devesh Digital Studio (INV-0007)');

  const page = billMessageHtml({ ...business, name: 'A <b>&</b> Studio' }, { ...bill, customer_name: 'Asha <i>' }, [{ ...items[1], name: 'Prints <script>' }]);
  assert.match(page, /<strong>Thank you for choosing A &lt;b&gt;&amp;&lt;\/b&gt; Studio!<\/strong>/);
  assert.match(page, /Dear Asha &lt;i&gt;,/);
  assert.match(page, /🧾 <strong>INV-0007<\/strong> · 11 Dec 2026<br>01\. Prints &lt;script&gt;<br>8 × ₹12\.50 = ₹100\.00<\/p>/);
  assert.match(page, /<strong>Total: ₹625\.00<\/strong><br>Advance: ₹200\.00<br><strong>Balance: ₹425\.00<\/strong>/);
  assert.match(page, /<p[^>]*>💳 <strong>Pay ₹425\.00 by UPI<\/strong><br>UPI ID: studio@okaxis<br>Or tap the QR code in the PDF\.<\/p>/);
  assert.match(page, /⭐ Google Review:<br><a href="https:\/\/g\.page\/r\/CdtoJ_IWkk5IEBM\/review"[^>]*>https:\/\/g\.page/);
  assert.match(page, /🌐 <a href="https:\/\/www\.deveshstudio\.com"[^>]*>www\.deveshstudio\.com<\/a>/);

  // The name as a greeting; without one, "Customer". Lines for links the business hasn't given are left out.
  assert.deepEqual(['shree Ganesh ji', 'Vikas Thalod', '  ', 'McDonald'].map(greetingName), ['Shree Ganesh Ji', 'Vikas Thalod', 'Customer', 'McDonald']);
  const paid = { invoice_no: 'INV-0008', bill_date: '2026-12-11', status: 'finalized', currency: 'INR', subtotal: 10000, discount_total: 0, total: 10000, amount_paid: 10000 };
  assert.equal(billMessage({ name: 'Studio' }, paid, [items[1]], { format: 'text' }), [
    '🙏 Thank you for choosing Studio! ❤️', '', 'Dear Customer,', '', '📄 Your invoice is attached.', '',
    '🧾 INV-0008 · 11 Dec 2026', '01. Passport photos', '8 × ₹12.50 = ₹100.00', '',
    'Total: ₹100.00', 'Advance: ₹100.00', 'Balance: ₹0.00', '', '– Team Studio',
  ].join('\n'));
  assert.match(billMessage({ ...business, review_url: 'https://www.yelp.com/biz/x' }, bill, items), /⭐ Review us:\nhttps:\/\/www\.yelp\.com\/biz\/x/);
  const cancelled = billMessage(business, { ...bill, status: 'cancelled' }, items);
  assert.doesNotMatch(cancelled, /Review/, 'no review asked on a cancelled bill');
  assert.match(cancelled, /\n🧾 \*INV-0007\* · 11 Dec 2026 · Cancelled\n/);
  assert.doesNotMatch(cancelled, /Advance|Balance|UPI/, 'nothing is due on a cancelled bill');
  // UPI only for a balance in rupees, to the business's UPI ID.
  for (const [b, i] of [[{ ...business }, paid], [{ ...business, upi_id: '' }, bill], [business, { ...bill, currency: 'USD' }]]) {
    assert.doesNotMatch(billMessage(b, i, items), /UPI/);
  }
  for (const t of [billMessage(business, bill, items), statusMessage(business, bill)]) assert.doesNotMatch(t, /\/i\//, 'no link to the app');

  // The totals are the bill's own rows: a discount on the whole bill, what was let go at payment, rounding.
  const settled = { ...bill, discount_pct: 10, discount_total: 31000, settle_discount: 2500, round_off: -50, total: 53950, amount_paid: 53950 };
  assert.match(billMessage(business, settled, items, { format: 'text' }), new RegExp([
    'Subtotal: ₹850\\.00', 'Discount \\(10%\\): -₹285\\.00', 'Discount at payment: -₹25\\.00', 'Round off: -₹0\\.50',
    'Total: ₹539\\.50', 'Advance: ₹539\\.50', 'Balance: ₹0\\.00\n'].join('\n'), 'u'));

  // A message for a link that can't be long lists fewer items and counts the rest; the totals stay.
  const make = (itemsShown) => billMessage(business, bill, items, { itemsShown });
  assert.equal(fitItems(make, items.length, () => true), lines((s) => `*${s}*`));
  const short = fitItems(make, items.length, (t) => t.length <= make(1).length);
  assert.equal(short, make(1));
  assert.match(short, /\n01\. 10 X 15 Photo Frame\n1 pcs × ₹750\.00 · 30% off = ₹525\.00\n\+ 1 more item in the PDF\n\nSubtotal: ₹850\.00\n/);
  assert.match(fitItems(make, items.length, () => false), /\* · 11 Dec 2026\n\+ 2 more items in the PDF\n\nSubtotal/, 'with no item listed, it’s used as it is');
});

test('a job update: the stage, and the balance with the UPI ID once the job is final', () => {
  const business = { name: 'Devesh Studio', upi_id: 'studio@okaxis' };
  const bill = { invoice_no: 'INV-0007', customer_name: 'Asha', status: 'finalized', total: 840000, amount_paid: 420000, currency: 'INR', work_stage: 'final' };
  assert.match(statusMessage(business, bill), /^Hello Asha,\n\nUpdate on your order INV-0007 from Devesh Studio:\nStatus: .+\nBalance to pay: ₹4,200\.00\nPay by UPI to studio@okaxis\.$/);
  assert.doesNotMatch(statusMessage(business, { ...bill, work_stage: 'print' }), /Balance|UPI/, 'the balance only once the job is final');

  // Nothing to pay by UPI: paid in full, no UPI ID, or not in rupees.
  assert.equal(payableBalance(business, bill), 420000);
  assert.equal(payableBalance(business, { ...bill, amount_paid: 840000 }), 0);
  assert.equal(payableBalance({ ...business, upi_id: '' }, bill), 0);
  assert.equal(payableBalance(business, { ...bill, currency: 'USD' }), 0);
});

test('dashboard layout: set widths, rows filled by boxes without one, tablets and phones', () => {
  const box = (key, w = null) => ({ key, w });
  // At first: wide boxes take the row, the others go two to a row.
  assert.deepEqual(layoutSpans([box('actions'), box('calendar'), box('shoots'), box('summary'), box('bills'), box('stock')]),
    [12, 6, 6, 12, 6, 6]);
  // A half-width box left alone in its row fills it.
  assert.deepEqual(layoutSpans([box('calendar'), box('summary')]), [12, 12]);
  // A box with a set width keeps it; one without grows into the space left.
  assert.deepEqual(layoutSpans([box('calendar', 4), box('shoots'), box('summary')]), [4, 8, 12]);
  assert.deepEqual(layoutSpans([box('calendar', 4), box('shoots', 4), box('bills', 4), box('stock', 3)]), [4, 4, 4, 3], 'set widths leave a gap if they must');
  assert.deepEqual(layoutSpans([box('calendar', 8), box('shoots')]), [8, 12], 'a box that doesn’t fit starts a new row');
  // Tablet: half or full, and the last box of a row fills it. Phone: one per row.
  assert.deepEqual(layoutSpans([box('calendar', 4), box('shoots', 4), box('bills', 4)], 'medium'), [6, 6, 12]);
  assert.deepEqual(layoutSpans([box('calendar', 9), box('shoots', 3)], 'medium'), [12, 12]);
  assert.deepEqual(layoutSpans([box('calendar', 3), box('shoots')], 'narrow'), [12, 12]);
  assert.equal(widthLabel(4), '⅓');
  assert.equal(widthLabel(12), 'Full');
  assert.equal(widthLabel(5), '5/12');
});

test('bookings: dates, shoot times, clashes, states and reminders', () => {
  const on = (...days) => ({ schedule: days.map(([date, start = '', end = '', venue = '']) => ({ date, start, end, venue })) });
  assert.deepEqual(dayWindow({ date: '2026-11-12', start: '10:00', end: '14:00' }), { start: '2026-11-12T10:00', end: '2026-11-12T14:00' });
  assert.equal(dayWindow({ date: '2026-11-12', start: '20:00', end: '02:00' }).end, '2026-11-13T02:00', 'ends after midnight');
  assert.deepEqual(dayWindow({ date: '2026-11-12' }), { start: '2026-11-12T00:00', end: '2026-11-12T23:59' }, 'no times: the whole day');
  assert.equal(windowsOverlap(on(['2026-11-12', '10:00', '14:00']), on(['2026-11-12', '14:00', '18:00'])), false, 'back to back');
  assert.equal(windowsOverlap(on(['2026-11-12', '10:00', '14:00']), on(['2026-11-12', '13:59', '18:00'])), true);
  // Dates apart: only the dates themselves hold the team, each with its own times.
  const wedding = on(['2026-11-10', '10:00', '13:00', 'Home'], ['2026-11-12', '16:00', '23:00', 'Hotel']);
  assert.equal(windowsOverlap(wedding, on(['2026-11-11', '10:00', '20:00'])), false);
  assert.equal(windowsOverlap(wedding, on(['2026-11-12', '09:00', '12:00'])), false);
  assert.deepEqual(clashDay(on(['2026-11-12', '22:00', '23:30']), wedding), { date: '2026-11-12', start: '16:00', end: '23:00', venue: 'Hotel' });
  // Bookings saved before dates could differ: one date, a number of days, one time and venue.
  assert.deepEqual(scheduleOf({ event_date: '2026-11-04', days: 2, start_time: '23:03', end_time: '', venue: 'Garden' }).map((d) => [d.date, d.start, d.venue]),
    [['2026-11-04', '23:03', 'Garden'], ['2026-11-05', '23:03', 'Garden']]);
  assert.equal(weekStart('2026-11-08'), '2026-11-02', 'weeks start on Monday');
  assert.equal(daysBetween('2026-11-04', '2026-11-01'), -3);
  assert.equal(formatTime('17:30'), '5:30 pm');

  // Services are bill lines. Older bookings (services without prices, one package amount) keep their total.
  const lines = [{ name: 'Candid photography', qty: 2, rate: 1500000, amount: 3000000 }, { name: 'Album', qty: 1, rate: 1000000, amount: 1000000 }];
  assert.deepEqual(bookingTotals(lines, 500000), { subtotal: 4000000, discount: 500000, total: 3500000 });
  assert.deepEqual(servicesOf({ services: lines, total: 3500000, discount: 500000 }), lines, 'lines that add up stay as they are');
  assert.deepEqual(servicesOf({ services: [{ key: 'drone', qty: 1 }, { key: 'other', qty: 2, name: 'LED wall' }], total: 10000000, package_name: '' }), [
    { name: 'Drone', qty: 1, rate: 0, amount: 0 }, { name: 'LED wall', qty: 2, rate: 0, amount: 0 }, { name: 'Package', qty: 1, rate: 10000000, amount: 10000000 },
  ]);

  const today = '2026-11-04';
  const b = { status: 'confirmed', event_date: '2026-11-03', days: 1, total: 100, amount_paid: 40, services: [], checklist: {}, tasks: {}, delivery: {} };
  assert.equal(shootState(b, today), 'past');
  assert.equal(shootState({ ...b, event_date: today }, today), 'today');
  assert.equal(shootState({ ...b, ...on(['2026-11-01'], ['2026-11-08']) }, today), 'upcoming', 'between two dates there is more to come');
  assert.equal(matchesQuick({ ...b, ...on(['2026-11-01'], ['2026-11-04']) }, 'today', today), true);
  assert.equal(shootState({ ...b, status: 'editing' }, today), 'done');
  assert.equal(deliveryState({ ...b, status: 'editing' }), 'in_progress');
  assert.equal(deliveryState({ ...b, status: 'editing', delivery: { photos: true } }), 'partial');
  assert.deepEqual(progressSteps({ ...b, status: 'editing', checklist: { backup: '2026-11-04' } }).map((s) => s.done), [true, true, true, false, false, false]);
  assert.equal(progressSteps({ ...b, status: 'on_hold', prev_status: 'shot' })[2].current, true, 'on hold keeps its step');
  assert.equal(matchesQuick({ ...b, status: 'on_hold' }, 'upcoming', today), false);
  assert.equal(matchesQuick({ ...b, status: 'on_hold' }, 'payment', today), true, 'money due still shows');
  assert.equal(matchesQuick({ ...b, status: 'new', amount_paid: 0 }, 'payment', today), false);
  // Post-production and deliverables follow the services' names.
  assert.deepEqual(sectionsFor([{ name: 'Candid Photography (Full Day)' }, { name: 'Drone' }]), ['photo', 'video']);
  assert.deepEqual(sectionsFor([{ name: 'Gold package' }]), ['photo', 'video', 'album'], 'nothing to go on: all of them');
  assert.deepEqual(deliverablesFor([{ name: 'Album (40 pages)' }, { name: 'Reels / short videos' }]).map((d) => d.key), ['video', 'album', 'reels']);
  const reminders = bookingReminders([
    { ...b, id: 1, event_date: '2026-11-05' },
    { ...b, id: 2, status: 'editing', deadlines: { video_cut: '2026-11-01' } },
  ], today).map((r) => r.type);
  assert.deepEqual(reminders, ['overdue', 'tomorrow', 'payment']);
});

test('line maths in minor units', () => {
  assert.deepEqual(computeLine({ quantity: 3, unit_price: 3333, discount_pct: 0, tax_rate: 5 }), {
    gross: 9999, discount: 0, taxable: 9999, tax: 500, total: 10499,
  });
  // Inclusive: the line total always equals qty x price less discount.
  const incl = computeLine({ quantity: 3, unit_price: 9900, discount_pct: 10, tax_rate: 18 }, true);
  assert.equal(incl.total, 26730);
  assert.equal(incl.taxable + incl.tax, incl.total);
  assert.equal(incl.gross - incl.discount, incl.taxable);
  // Fractional quantities (kg).
  assert.equal(computeLine({ quantity: 2.5, unit_price: 4600, tax_rate: 0 }).total, 11500);
});

test('typing a line total works the price out backwards', () => {
  const totalOf = (price, qty, pct) => computeLine({ quantity: qty, unit_price: price, discount_pct: pct }).total;
  // ₹2,100 after 30% off is a ₹3,000 price.
  assert.equal(priceForTotal(210000, 1, 30), 300000);
  assert.equal(priceForTotal(420000, 2, 30), 300000);
  // ₹1,000 after 30% off: ₹1,428.57, and the line comes back to exactly ₹1,000.
  assert.equal(priceForTotal(100000, 1, 30), 142857);
  assert.equal(totalOf(142857, 1, 30), 100000);
  // Exact totals wherever a price can give them.
  for (const [total, qty, pct] of [[12345, 1, 30], [5000, 1.5, 12.5], [77, 7, 0], [0, 1, 30]]) {
    assert.equal(totalOf(priceForTotal(total, qty, pct), qty, pct), total, `${total} for ${qty} at ${pct}%`);
  }
  // With 3 of an item a paisa of price moves the total by 2–3 paise, so the nearest has to do.
  assert.ok(Math.abs(totalOf(priceForTotal(99999, 3, 30), 3, 30) - 99999) <= 1);
  // No price can: no quantity, all of it off, or not an amount.
  assert.equal(priceForTotal(1000, 0, 30), null);
  assert.equal(priceForTotal(1000, 1, 100), null);
  assert.equal(priceForTotal(Number.NaN, 1, 30), null);
  assert.equal(priceForTotal(-100, 1, 30), null);
});

test('bill totals with round-off', () => {
  const r = computeBill([{ quantity: 1, unit_price: 10050, tax_rate: 0 }], { roundOff: true });
  assert.equal(r.total, 10100);
  assert.equal(r.round_off, 50);
  const n = computeBill([{ quantity: 1, unit_price: 10049, tax_rate: 0 }], { roundOff: true });
  assert.equal(n.total, 10000);
  assert.equal(n.round_off, -49);
});

test('bill discount: a percentage off the whole bill, shown with its rate', () => {
  const lines = [{ quantity: 1, unit_price: 30000 }, { quantity: 2, unit_price: 12550 }];
  const r = computeBill(lines, { discountPct: 10, roundOff: true });
  assert.equal(r.subtotal, 55100);
  assert.equal(r.bill_discount, 5510);
  assert.equal(r.discount_total, 5510);
  assert.equal(r.total, 49600, '₹495.90 rounds to ₹496');
  assert.equal(r.round_off, 10);
  assert.equal(computeBill(lines, { discountPct: 0 }).total, 55100);
  const { rows } = invoiceTotals({ with_gst: false, discount_pct: 10, ...r }, lines);
  assert.deepEqual(rows.map(([label]) => label), ['Subtotal', 'Discount (10%)', 'Round off', 'Total']);

  // ₹11 let go when the customer paid: its own line, apart from the bill's discount.
  const settled = invoiceTotals({ with_gst: false, discount_pct: 10, ...r, settle_discount: 1100, discount_total: r.discount_total + 1100, total: r.total - 1100 }, lines);
  assert.deepEqual(settled.rows.map(([label, amount]) => [label, amount]), [
    ['Subtotal', 55100], ['Discount (10%)', -5510], ['Discount at payment', -1100], ['Round off', 10], ['Total', 48500],
  ]);
});

test('helpers', () => {
  assert.deepEqual(splitTax(2593), [1296, 1297]);
  assert.equal(paymentStatus(100, 0), 'unpaid');
  assert.equal(paymentStatus(100, 40), 'partial');
  assert.equal(paymentStatus(100, 100), 'paid');
  assert.equal(formatMoney(12345678, 'INR'), '₹1,23,456.78');
  assert.equal(formatMoney(-500, 'USD'), '-$5.00');
  assert.equal(toMinor('1,234.5'), 123450);
  assert.ok(Number.isNaN(toMinor('12.345')));
  assert.equal(invoiceNumber('INV-', 7), 'INV-0007');
});

test('the bill asks for a review: a button to the link, Google wording, numbered items; never on a cancelled bill', () => {
  const business = { name: 'Studio', review_url: 'https://share.google/8Y1GCmLvCGRivKVRY' };
  const items = [{ name: 'Frame', quantity: 1, unit: '', unit_price: 100000, discount_pct: 30, tax_rate: 0,
    gross: 100000, discount: 30000, taxable: 70000, tax: 0, total: 70000 }];
  const bill = {
    id: 2, invoice_no: 'INV-0002', status: 'finalized', payment_status: 'paid', bill_date: '2026-11-23', currency: 'INR',
    with_gst: false, customer_name: 'Kavita', subtotal: 100000, discount_total: 30000, taxable_total: 70000, tax_total: 0,
    round_off: 0, total: 70000, amount_paid: 70000,
  };
  assert.deepEqual(reviewLink(business), { url: 'https://share.google/8Y1GCmLvCGRivKVRY', google: true });
  assert.equal(reviewLink({ review_url: 'https://g.page/r/abc/review' }).google, true);
  assert.equal(reviewLink({ review_url: 'https://search.google.com/local/writereview?placeid=X' }).google, true);
  assert.equal(reviewLink({ review_url: 'https://www.justdial.com/x' }).google, false);
  assert.equal(reviewLink({ review_url: 'javascript:alert(1)' }), null);
  assert.equal(reviewLink({ review_url: '' }), null);

  const html = renderInvoiceHtml({ business, bill, items });
  assert.match(html, /Review us on Google<span class="inv-dot">\.<\/span>/);
  assert.match(html, /<a class="inv-review-btn" href="https:\/\/share\.google\/8Y1GCmLvCGRivKVRY" target="_blank" rel="noopener">Write a review/);
  assert.doesNotMatch(html, /<img[^>]*QR/i, 'no QR code: the bill goes out on WhatsApp');
  assert.match(html, /<td class="inv-no">01<\/td>/, 'items are numbered like frames on a contact sheet');
  // The button's words: near-black on the studio orange (as on the website), white on a dark colour.
  assert.match(html, /--on-accent:#1a0900/);
  assert.equal(onAccent('#f26b1d'), '#1a0900');
  assert.equal(onAccent('#2563eb'), '#ffffff');
  assert.equal(onAccent('#141414'), '#ffffff');
  // Another site gets plain wording; a cancelled bill doesn't ask.
  assert.match(renderInvoiceHtml({ business: { ...business, review_url: 'https://www.justdial.com/x' }, bill, items }), /Leave us a review/);
  assert.doesNotMatch(renderInvoiceHtml({ business, bill: { ...bill, status: 'cancelled' }, items }), /inv-review/);
  assert.doesNotMatch(renderInvoiceHtml({ business: { name: 'Studio' }, bill, items }), /inv-review/);
});

test('simple invoice: total, advance and balance; GST only when chosen', () => {
  const business = { name: 'Studio', gstin: '08ABCDE1234F1Z5', address: '', phone: '', email: '' };
  const items = [{ name: 'Pre-Wedding Shoot', quantity: 1, unit: 'shoot', unit_price: 3000000, discount_pct: 0, tax_rate: 0,
    gross: 3000000, discount: 0, taxable: 3000000, tax: 0, total: 3000000, hsn: '998383' }];
  const bill = {
    id: 1, invoice_no: 'INV-0001', status: 'finalized', payment_status: 'partial', bill_date: '2026-11-03', currency: 'INR',
    with_gst: false, customer_name: 'Ananya', customer_phone: '+91 90000 00001', subtotal: 3000000, discount_total: 0,
    taxable_total: 3000000, tax_total: 0, round_off: 0, total: 3000000, amount_paid: 1000000,
  };
  const html = renderInvoiceHtml({ business, bill, items });
  assert.match(html, /<span>Total|Total<\/td><td class="r">₹30,000\.00/);
  assert.match(html, /Advance<\/span><span>₹10,000\.00/);
  assert.match(html, /inv-pay-balance"><span>Balance<\/span><span>₹20,000\.00/);
  assert.match(html, /<span>\+91 90000 00001<\/span>/);
  assert.match(html, /inv-stamp-due">Balance due/);
  assert.match(html, /class="inv-title">Bill</);
  assert.doesNotMatch(html, /GSTIN|CGST|HSN|Due date|Tax Invoice/);

  const paidHtml = renderInvoiceHtml({ business, bill: { ...bill, payment_status: 'paid', amount_paid: 3000000 }, items });
  assert.match(paidHtml, /inv-stamp-paid">Paid/);

  const gstItems = [{ ...items[0], tax_rate: 18, tax: 540000, total: 3540000 }];
  const gstBill = { ...bill, with_gst: true, split_tax: true, tax_label: 'GST', tax_total: 540000, total: 3540000 };
  const gstHtml = renderInvoiceHtml({ business: { ...business, bill_color: '#7c3aed', bill_header: 'light' }, bill: gstBill, items: gstItems });
  assert.match(gstHtml, /Tax Invoice/);
  assert.match(gstHtml, /CGST @ 9%/);
  assert.match(gstHtml, /GSTIN 08ABCDE1234F1Z5/);
  assert.match(gstHtml, /inv-light/);
  assert.match(gstHtml, /--accent:#7c3aed/);

  // A colour that isn't a plain hex value never reaches the page.
  const unsafe = renderInvoiceHtml({ business: { ...business, bill_color: 'red;background:url(x)' }, bill, items });
  assert.match(unsafe, /--accent:#f26b1d/);

  // The footer's film strip carries the business's phone, email, website and address (on one line), as links.
  const contact = { ...business, phone: '+91 97990 16153', email: 'devesh.paota@gmail.com', website: 'www.deveshstudio.com',
    address: 'Devesh Studio, B L Jangid Market\nPaota, Jaipur, Rajasthan 303106' };
  assert.deepEqual(billContacts(contact).map((c) => [c.key, c.href]), [
    ['phone', 'tel:+919799016153'], ['mail', 'mailto:devesh.paota@gmail.com'], ['globe', 'https://www.deveshstudio.com'], ['pin', null]]);
  const footer = renderInvoiceHtml({ business: contact, bill, items }).split('<footer')[1];
  assert.match(footer, /href="tel:\+919799016153"/);
  assert.match(footer, /href="https:\/\/www\.deveshstudio\.com"/);
  assert.match(footer, /Devesh Studio, B L Jangid Market, Paota, Jaipur, Rajasthan 303106/);
  assert.match(html, /inv-reel inv-reel-empty/, 'no contact details: a plain film strip');
  assert.match(renderInvoiceHtml({ business: { ...contact, address: '<script>x</script>' }, bill, items }), /&lt;script&gt;x/);
});
