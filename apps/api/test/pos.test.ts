import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { pool, tx } from '../src/core/db.ts';
import { integrityChecks } from '../src/modules/admin.ts';
import { sweepCounterQrs } from '../src/modules/payments.ts';
import { as, balanced, cookieOf, hire, ledger, setup, signupOwner, webhook } from './helpers.ts';

const { app, razorpay, ctx } = await setup();
after(async () => { await app.close(); await pool.end(); });

let owner: Awaited<ReturnType<typeof signupOwner>>, api: ReturnType<typeof as>;
let shirt: string, bag: string, counter: string, device: string;

before(async () => {
  owner = await signupOwner(app);
  api = as(app, owner.cookie);
  const mk = async (name: string, sku: string, price: number, rate: number) => (await api.post('/api/v1/products', {
    name, tax_rate_bps: rate, variants: [{ sku, price_paise: price, reorder_level: '3' }],
  })).json().variants[0].id;
  shirt = await mk('T-shirt', 'TS-1', 59000, 500);
  bag = await mk('Bag', 'BAG-1', 99900, 1800);
  for (const v of [shirt, bag]) await api.once('/api/v1/stock/adjustments', { variant_id: v, qty: '20', reason: 'opening_stock', unit_cost_paise: 30000 });
  counter = (await api.post('/api/v1/counters', { name: 'Counter 1', code: 'C1' })).json().id;
  device = cookieOf(await api.post(`/api/v1/counters/${counter}/register-device`));
  assert.equal((await api.post('/api/v1/cash-sessions', { counter_id: counter, opening_float_paise: 100000 })).statusCode, 201);
});

const sale = (lines: object[], tenders: object[], extra: object = {}) => ({ counter_id: counter, lines, tenders, ...extra });
const onHand = async (v: string) => (await api.get('/api/v1/products')).json().products.flatMap((p: { variants: object[] }) => p.variants)
  .find((x: { id: string }) => x.id === v).on_hand;

test('a counter bill calculates GST, gets a gap-free number, moves stock and balances the books', async () => {
  const res = await api.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '2' }, { variant_id: bag, qty: '1' }], [{ method: 'cash', amount_paise: 217900 }]));
  assert.equal(res.statusCode, 201, res.body);
  const inv = res.json();
  assert.match(inv.number, /^C1\/\d{4}\/000001$/);
  assert.deepEqual([inv.taxable_paise, inv.cgst_paise, inv.sgst_paise, inv.total_paise, inv.round_off_paise], [197042, 10430, 10428, 217900, 0]);
  assert.equal(await onHand(shirt), '18.000');
  const second = (await api.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '1' }], [{ method: 'cash', amount_paise: 59000 }]))).json();
  assert.match(second.number, /\/000002$/);
  const books = await ledger(owner.businessId);
  assert.equal(books['5100'], 3 * 30000 + 30000); // cost of goods sold at average cost
  assert.ok(await balanced(owner.businessId));
});

test('payments must add up to the bill; split payments work', async () => {
  const lines = [{ variant_id: shirt, qty: '2' }];
  const bad = await api.once('/api/v1/pos/invoices', sale(lines, [{ method: 'cash', amount_paise: 100000 }]));
  assert.equal(bad.json().code, 'TENDER_MISMATCH');
  const ok = await api.once('/api/v1/pos/invoices', sale(lines, [{ method: 'cash', amount_paise: 100000 }, { method: 'card', amount_paise: 18000, reference: 'APPR123' }]));
  assert.equal(ok.statusCode, 201);
  assert.deepEqual(ok.json().payments.map((p: { method: string }) => p.method).sort(), ['card', 'cash']);
});

test('cashiers can’t change prices; a big discount needs a manager’s PIN on this counter', async () => {
  const cashier = as(app, (await hire(app, owner.cookie, 'Cashier')).cookie);
  const managerJoin = await hire(app, owner.cookie, 'Manager');
  const manager = as(app, managerJoin.cookie), managerId = managerJoin.res.json().user.id;
  await manager.post('/api/v1/me/pin', { pin: '4321' });

  const price = await cashier.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '1', unit_price_paise: 40000 }], [{ method: 'cash', amount_paise: 40000 }]));
  assert.equal(price.json().code, 'PERMISSION_DENIED');
  const discounted = sale([{ variant_id: shirt, qty: '1' }], [{ method: 'cash', amount_paise: 53100 }], { bill_discount_paise: 5900 }); // 10 %
  assert.equal((await cashier.once('/api/v1/pos/invoices', discounted)).json().code, 'OVERRIDE_REQUIRED');

  const kiosk = as(app, device); // the counter's device cookie
  assert.equal((await kiosk.post('/api/v1/auth/override', { user_id: managerId, pin: '0000', permission: 'sales.discount', max_value: 10 })).statusCode, 401);
  const grant = await kiosk.post('/api/v1/auth/override', { user_id: managerId, pin: '4321', permission: 'sales.discount', max_value: 10 });
  assert.equal(grant.statusCode, 201);
  const token = grant.json().override_token;
  assert.equal((await cashier.once('/api/v1/pos/invoices', discounted, { 'x-override-token': token })).statusCode, 201);
  assert.equal((await cashier.once('/api/v1/pos/invoices', discounted, { 'x-override-token': token })).json().code, 'OVERRIDE_REQUIRED', 'one use only');
  const used = (await api.get('/api/v1/audit-logs?action=override.used')).json().logs;
  assert.equal(used.length, 1);
});

test('PIN quick switch works only on a registered counter, and locks after 5 wrong tries', async () => {
  const join = await hire(app, owner.cookie, 'Cashier');
  const userId = join.res.json().user.id;
  await as(app, join.cookie).post('/api/v1/me/pin', { pin: '1234' });
  assert.equal((await as(app, '').post('/api/v1/auth/pin', { user_id: userId, pin: '1234' })).json().code, 'DEVICE_NOT_REGISTERED');
  const kiosk = as(app, device);
  assert.ok((await kiosk.get('/api/v1/device')).json().staff.some((s: { user_id: string }) => s.user_id === userId));
  const ok = await kiosk.post('/api/v1/auth/pin', { user_id: userId, pin: '1234' });
  assert.equal(ok.statusCode, 200);
  assert.equal((await as(app, cookieOf(ok)).get('/api/v1/me')).json().role, 'Cashier');
  for (let i = 0; i < 5; i++) await kiosk.post('/api/v1/auth/pin', { user_id: userId, pin: '9999' });
  assert.equal((await kiosk.post('/api/v1/auth/pin', { user_id: userId, pin: '1234' })).json().code, 'PIN_LOCKED');
});

test('credit sales go on the customer’s ledger within their limit; paying dues clears the bill', async () => {
  const party = (await api.post('/api/v1/parties', { type: 'customer', name: 'Ravi', phone: '9876543210', credit_limit_paise: 100000 })).json();
  const credit = (await api.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '1' }], [{ method: 'credit', amount_paise: 59000 }], { party_id: party.id }))).json();
  assert.equal(credit.balance_paise, 59000);
  const over = await api.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '1' }], [{ method: 'credit', amount_paise: 59000 }], { party_id: party.id }));
  assert.equal(over.json().code, 'CREDIT_LIMIT_EXCEEDED');
  const noCustomer = await api.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '1' }], [{ method: 'credit', amount_paise: 59000 }]));
  assert.equal(noCustomer.json().code, 'CUSTOMER_REQUIRED');

  const paid = await api.once(`/api/v1/parties/${party.id}/payments`, { direction: 'in', amount_paise: 59000, method: 'upi' });
  assert.equal(paid.json().receivable_paise, 0);
  assert.equal((await api.get(`/api/v1/invoices/${credit.id}`)).json().balance_paise, 0);
  const statement = (await api.get(`/api/v1/parties/${party.id}/ledger`)).json().lines;
  assert.equal(statement.at(-1).balance_paise, 0);
});

test('a void during the shift restores stock and reverses the journal', async () => {
  const before = await onHand(bag);
  const inv = (await api.once('/api/v1/pos/invoices', sale([{ variant_id: bag, qty: '1' }], [{ method: 'cash', amount_paise: 99900 }]))).json();
  const v = await api.post(`/api/v1/invoices/${inv.id}/void`, { reason: 'wrong item' });
  assert.equal(v.json().status, 'void');
  assert.equal(await onHand(bag), before);
  assert.equal((await api.post(`/api/v1/invoices/${inv.id}/void`, { reason: 'again' })).json().code, 'ALREADY_VOID');
  assert.ok(await balanced(owner.businessId));
});

test('returns restock and refund within the cashier’s limit; exchanges settle only the difference', async () => {
  const inv = (await api.once('/api/v1/pos/invoices', sale([{ variant_id: shirt, qty: '2' }], [{ method: 'cash', amount_paise: 118000 }]))).json();
  const lineId = inv.lines[0].id, stock = Number(await onHand(shirt));
  const cashier = as(app, (await hire(app, owner.cookie, 'Cashier')).cookie);
  const tooBig = await cashier.once('/api/v1/credit-notes', { invoice_id: inv.id, lines: [{ invoice_line_id: lineId, qty: '1', restock: true }], reason: 'size', refund_method: 'cash', counter_id: counter });
  assert.equal(tooBig.json().code, 'OVERRIDE_REQUIRED'); // ₹590 > cashier's ₹500 cash-refund limit

  const cn = await api.once('/api/v1/credit-notes', { invoice_id: inv.id, lines: [{ invoice_line_id: lineId, qty: '1', restock: true }], reason: 'size', refund_method: 'cash', counter_id: counter });
  assert.equal(cn.statusCode, 201, cn.body);
  assert.match(cn.json().number, /^CN\/\d{4}\/\d{6}$/);
  assert.equal(cn.json().total_paise, 59000);
  assert.equal(Number(await onHand(shirt)), stock + 1);
  const more = await api.once('/api/v1/credit-notes', { invoice_id: inv.id, lines: [{ invoice_line_id: lineId, qty: '2', restock: true }], reason: 'x', refund_method: 'cash', counter_id: counter });
  assert.equal(more.json().code, 'RETURN_TOO_LARGE');

  // Swap the remaining T-shirt (₹590) for a bag (₹999): customer pays ₹409.
  const ex = await api.once('/api/v1/exchanges', {
    invoice_id: inv.id, counter_id: counter, return_lines: [{ invoice_line_id: lineId, qty: '1', restock: true }],
    new_lines: [{ variant_id: bag, qty: '1' }], tenders: [{ method: 'cash', amount_paise: 40900 }], reason: 'prefers the bag',
  });
  assert.equal(ex.statusCode, 201, ex.body);
  assert.equal(ex.json().cash_back_paise, 0);
  // And back again: the bag (₹999) for a T-shirt (₹590): customer gets ₹409 back.
  const back = await api.once('/api/v1/exchanges', {
    invoice_id: ex.json().invoice.id, counter_id: counter, return_lines: [{ invoice_line_id: ex.json().invoice.lines[0].id, qty: '1', restock: true }],
    new_lines: [{ variant_id: shirt, qty: '1' }], reason: 'changed mind',
  });
  assert.equal(back.json().cash_back_paise, 40900);
  assert.equal((await ledger(owner.businessId))['2300'] ?? 0, 0, 'exchange credit nets to zero');
  assert.ok(await balanced(owner.businessId));
});

test('closing a shift counts the drawer, books the difference, and blocks further sales', async () => {
  const c2 = (await api.post('/api/v1/counters', { name: 'Counter 2', code: 'C2' })).json().id;
  const shift = (await api.post('/api/v1/cash-sessions', { counter_id: c2, opening_float_paise: 50000 })).json().id;
  assert.equal((await api.post('/api/v1/cash-sessions', { counter_id: c2, opening_float_paise: 0 })).statusCode, 409, 'one open shift per counter');
  await api.once('/api/v1/pos/invoices', { counter_id: c2, lines: [{ variant_id: shirt, qty: '1' }], tenders: [{ method: 'cash', amount_paise: 59000 }] });
  await api.post(`/api/v1/cash-sessions/${shift}/movements`, { kind: 'petty_expense', amount_paise: 1000, note: 'tea' });
  assert.equal((await api.get(`/api/v1/cash-sessions/${shift}`)).json().expected_paise, 108000);
  const cashier = as(app, (await hire(app, owner.cookie, 'Cashier')).cookie);
  assert.equal((await cashier.get(`/api/v1/cash-sessions/${shift}`)).json().expected_paise, undefined, 'blind count');

  const z = (await api.post(`/api/v1/cash-sessions/${shift}/close`, { counted_paise: 107500 })).json();
  assert.equal(z.variance_paise, -500);
  assert.equal(z.bills, 1);
  const after = await api.once('/api/v1/pos/invoices', { counter_id: c2, lines: [{ variant_id: shirt, qty: '1' }], tenders: [{ method: 'cash', amount_paise: 59000 }] });
  assert.equal(after.json().code, 'NO_OPEN_SHIFT');
  assert.ok((await ledger(owner.businessId))['5950'] >= 500);
});

test('dynamic UPI QR: confirmed by webhook, used once as the bill payment, refundable if unused', async () => {
  const qr = (await api.post('/api/v1/pos/upi-qr', { counter_id: counter, amount_paise: 59000 })).json();
  const providerId = [...razorpay.qrs.keys()].at(-1)!;
  const p = razorpay.payQr(providerId);
  const credited = { event: 'qr_code.credited', payload: { qr_code: { entity: { id: providerId } }, payment: { entity: { id: p.id } } } };
  assert.equal((await webhook(app, credited)).statusCode, 200);
  assert.equal((await api.get(`/api/v1/pos/upi-qr/${qr.qr_request_id}`)).json().status, 'paid');

  const lines = [{ variant_id: shirt, qty: '1' }], tender = [{ method: 'upi_qr', amount_paise: 59000, qr_request_id: qr.qr_request_id }];
  assert.equal((await api.once('/api/v1/pos/invoices', sale(lines, tender))).statusCode, 201);
  assert.equal((await api.once('/api/v1/pos/invoices', sale(lines, tender))).json().code, 'UPI_NOT_RECEIVED', 'a QR payment pays one bill');

  const unused = (await api.post('/api/v1/pos/upi-qr', { counter_id: counter, amount_paise: 20000 })).json();
  const pid = [...razorpay.qrs.keys()].at(-1)!;
  await webhook(app, { event: 'qr_code.credited', payload: { qr_code: { entity: { id: pid } }, payment: { entity: { id: razorpay.payQr(pid).id } } } });
  const paymentId = (await api.get(`/api/v1/pos/upi-qr/${unused.qr_request_id}`)).json().payment_id;
  assert.equal((await api.post(`/api/v1/payments/${paymentId}/refund`)).statusCode, 201);
  assert.equal(razorpay.refunds.at(-1)!.amount, 20000);
  assert.ok(await balanced(owner.businessId));
});

test('a counter QR turns paid without any webhook: when the counter asks, and in the minute sweep', async () => {
  const status = async (id: string) => (await api.get(`/api/v1/pos/upi-qr/${id}`)).json();
  // The counter is waiting: asking for the status checks with Razorpay.
  const a = (await api.post('/api/v1/pos/upi-qr', { counter_id: counter, amount_paise: 30000 })).json();
  razorpay.payQr([...razorpay.qrs.keys()].at(-1)!); // paid, but no webhook arrives
  const seen = await status(a.qr_request_id);
  assert.equal(seen.status, 'paid');
  assert.equal(seen.provider_qr_id, undefined, 'Razorpay ids stay internal');

  // Nobody is watching the counter: the sweep records it, once, however often it runs.
  const b = (await api.post('/api/v1/pos/upi-qr', { counter_id: counter, amount_paise: 40000 })).json();
  const paid = razorpay.payQr([...razorpay.qrs.keys()].at(-1)!);
  await sweepCounterQrs(ctx);
  await sweepCounterQrs(ctx);
  const { rows: [q] } = await tx(owner.businessId, c => c.query('SELECT status FROM upi_qr_requests WHERE id = $1', [b.qr_request_id]));
  const { rows: [n] } = await tx(owner.businessId, c => c.query(`SELECT count(*)::int AS n FROM payments WHERE method = 'upi_qr' AND provider_ref = $1`, [paid.id]));
  assert.equal(q.status, 'paid');
  assert.equal(n.n, 1);
  assert.ok(await balanced(owner.businessId));
});

test('held bills, low-stock alerts, today’s dashboard and integrity checks', async () => {
  const held = await api.post('/api/v1/held-bills', { counter_id: counter, label: 'Mrs Rao', cart: { lines: [{ variant_id: shirt, qty: '1' }] } });
  assert.equal(held.statusCode, 201);
  assert.equal((await api.get('/api/v1/held-bills')).json().held_bills.length, 1);
  assert.equal((await api.del(`/api/v1/held-bills/${held.json().id}`)).statusCode, 204);

  const left = Number(await onHand(bag));
  await api.once('/api/v1/pos/invoices', sale([{ variant_id: bag, qty: String(left - 2) }], [{ method: 'cash', amount_paise: (left - 2) * 99900 }]));
  const alerts = (await api.get('/api/v1/notifications')).json().notifications.filter((n: { type: string }) => n.type === 'low_stock');
  assert.equal(alerts.length, 1);
  assert.equal((await api.get('/api/v1/stock/low')).json().items[0].variant_id, bag);

  const dash = (await api.get('/api/v1/dashboard/today')).json();
  assert.ok(dash.bills > 0 && dash.sales_paise > 0 && dash.low_stock_items === 1);
  assert.deepEqual(Object.values(await tx(owner.businessId, integrityChecks)).flat(), []);
});
