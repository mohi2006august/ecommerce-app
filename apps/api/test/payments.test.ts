import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { config } from '../src/config.ts';
import { pool, tx } from '../src/core/db.ts';
import { hmac } from '../src/core/http.ts';
import { sweepPendingOrders } from '../src/modules/payments.ts';
import { customerLogin, hire, setup, signupOwner, uid, webhook } from './helpers.ts';

const { app, razorpay, otps, ctx } = await setup();
let owner: Awaited<ReturnType<typeof signupOwner>>;
let variantId: string;
after(async () => { await app.close(); await pool.end(); });

const stockOf = async () => (await app.inject({ url: '/api/v1/products', headers: { cookie: owner.cookie } })).json().products[0].variants[0];
const ledger = (businessId: string) => tx(businessId, async c => (await c.query(
  `SELECT a.code, sum(l.debit_paise)::int AS debit, sum(l.credit_paise)::int AS credit
   FROM journal_lines l JOIN accounts a ON a.id = l.account_id GROUP BY a.code`)).rows
  .reduce((m, r) => ({ ...m, [r.code]: r.debit - r.credit }), {} as Record<string, number>));
const balanced = async (businessId: string) => (Object.values(await ledger(businessId)) as number[]).reduce((s, v) => s + v, 0) === 0;

async function checkout(cookie: string, qty: number, key = uid()) {
  return app.inject({
    method: 'POST', url: `/store/v1/${owner.slug}/checkout`, headers: { cookie, 'idempotency-key': `checkout-${key}` },
    payload: { lines: [{ variant_id: variantId, qty }] },
  });
}
const captured = (p: object) => ({ event: 'payment.captured', payload: { payment: { entity: p } } });
const orderStatus = async (orderId: string) =>
  (await tx(owner.businessId, c => c.query('SELECT status FROM orders WHERE id = $1', [orderId]))).rows[0].status;

before(async () => {
  owner = await signupOwner(app);
  const product = await app.inject({
    method: 'POST', url: '/api/v1/products', headers: { cookie: owner.cookie },
    payload: { name: 'Cotton T-shirt', tax_rate_bps: 500, is_online: true, variants: [{ sku: 'TS-M', price_paise: 50000, mrp_paise: 59900, option_values: { size: 'M' } }] },
  });
  variantId = product.json().variants[0].id;
});

test('opening stock moves stock, sets average cost, posts a balanced journal, and is idempotent', async () => {
  const send = () => app.inject({
    method: 'POST', url: '/api/v1/stock/adjustments', headers: { cookie: owner.cookie, 'idempotency-key': 'opening-stock-1' },
    payload: { variant_id: variantId, qty: '10', reason: 'opening_stock', unit_cost_paise: 30000 },
  });
  const first = await send();
  assert.equal(first.statusCode, 201);
  assert.equal(first.json().on_hand, '10.000');
  assert.equal(first.json().avg_cost_paise, '30000.0000');
  assert.deepEqual((await send()).json(), first.json(), 'a retry replays the first response');
  assert.equal((await stockOf()).on_hand, '10.000', 'and does not add stock twice');

  const books = await ledger(owner.businessId);
  assert.equal(books['1400'], 300000); // inventory ₹3,000
  assert.equal(books['3300'], -300000); // opening balance equity
  assert.ok(await balanced(owner.businessId));

  const otherBody = await app.inject({
    method: 'POST', url: '/api/v1/stock/adjustments', headers: { cookie: owner.cookie, 'idempotency-key': 'opening-stock-1' },
    payload: { variant_id: variantId, qty: '1', reason: 'opening_stock', unit_cost_paise: 30000 },
  });
  assert.equal(otherBody.statusCode, 422, 'same key, different request');
});

test('stock staff above their adjustment limit need a manager', async () => {
  const stock = await hire(app, owner.cookie, 'Stock');
  const res = await app.inject({
    method: 'POST', url: '/api/v1/stock/adjustments', headers: { cookie: stock.cookie, 'idempotency-key': `dmg-${uid()}` },
    payload: { variant_id: variantId, qty: '-4', reason: 'damaged' }, // 4 × ₹300 = ₹1,200 > ₹1,000 limit
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().code, 'OVERRIDE_REQUIRED');
  assert.equal((await stockOf()).on_hand, '10.000', 'rolled back');
});

test('the database refuses an unbalanced journal entry', async () => {
  await assert.rejects(tx(owner.businessId, async c => {
    const { rows: [e] } = await c.query(`INSERT INTO journal_entries (business_id, source_type, narration) VALUES ($1, 'test', 'bad') RETURNING id`, [owner.businessId]);
    await c.query(`INSERT INTO journal_lines (entry_id, business_id, account_id, debit_paise) SELECT $1, $2, id, 100 FROM accounts WHERE code = '1400'`, [e.id, owner.businessId]);
  }), /unbalanced/);
});

test('checkout reserves stock; a verified webhook places the order once and books the advance', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const res = await checkout(cust.cookie, 2);
  assert.equal(res.statusCode, 201);
  const order = res.json();
  assert.equal(order.amount_paise, 100000);
  assert.equal(razorpay.orders.get(order.razorpay_order_id)!.amount, 100000, 'Razorpay amount comes from the server');
  assert.equal((await stockOf()).reserved, '2.000');

  const tooMany = await checkout(cust.cookie, 9);
  assert.equal(tooMany.statusCode, 409);
  assert.equal(tooMany.json().code, 'STOCK_INSUFFICIENT');

  const p = razorpay.pay(order.razorpay_order_id);
  const forged = await webhook(app, captured(p), uid(), 'not-the-secret');
  assert.equal(forged.statusCode, 400);
  assert.equal(await orderStatus(order.order_id), 'pending_payment');

  const eventId = uid();
  assert.equal((await webhook(app, captured(p), eventId)).statusCode, 200);
  assert.equal(await orderStatus(order.order_id), 'placed');
  assert.equal((await webhook(app, captured(p), eventId)).statusCode, 200, 'duplicate delivery');
  assert.equal((await webhook(app, { event: 'order.paid', payload: { payment: { entity: p } } })).statusCode, 200, 'second event, same payment');

  const { rows } = await tx(owner.businessId, c => c.query('SELECT amount_paise FROM payments WHERE order_id = $1', [order.order_id]));
  assert.equal(rows.length, 1, 'recorded exactly once');
  const books = await ledger(owner.businessId);
  assert.equal(books['1250'], 100000); // Razorpay clearing
  assert.equal(books['2300'], -100000); // customer advance (invoice comes at packing)
  assert.ok(await balanced(owner.businessId));
});

test('a ₹0 bag is refused with a clear reason, before any stock is held', async () => {
  const free = await app.inject({
    method: 'POST', url: '/api/v1/products', headers: { cookie: owner.cookie },
    payload: { name: 'Free sample', tax_rate_bps: 0, is_online: true, variants: [{ sku: 'FREE-1', price_paise: 0, option_values: {} }] },
  });
  assert.equal(free.statusCode, 201);
  const cust = await customerLogin(app, otps, owner.slug);
  const before = razorpay.orders.size;
  const res = await app.inject({
    method: 'POST', url: `/store/v1/${owner.slug}/checkout`, headers: { cookie: cust.cookie, 'idempotency-key': `free-${uid()}` },
    payload: { lines: [{ variant_id: free.json().variants[0].id, qty: 1 }] },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().code, 'ORDER_TOO_SMALL');
  assert.equal(res.json().title, 'Online orders must be at least ₹1');
  assert.equal(razorpay.orders.size, before, 'Razorpay was never asked');
  const { rows } = await tx(owner.businessId, c => c.query('SELECT 1 FROM order_lines WHERE variant_id = $1', [free.json().variants[0].id]));
  assert.equal(rows.length, 0, 'no order was saved');
});

test('the browser callback checks the signature and confirms with Razorpay', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 1)).json();
  const p = razorpay.pay(order.razorpay_order_id);
  const confirm = (signature: string) => app.inject({
    method: 'POST', url: `/store/v1/${owner.slug}/checkout/confirm`, headers: { cookie: cust.cookie },
    payload: { razorpay_order_id: order.razorpay_order_id, razorpay_payment_id: p.id, razorpay_signature: signature },
  });
  assert.equal((await confirm('bad-signature')).statusCode, 400);
  const ok = await confirm(hmac(config.razorpay.keySecret, `${order.razorpay_order_id}|${p.id}`));
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().status, 'placed');
});

test('a short payment is held for review instead of placing the order', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 1)).json();
  await webhook(app, captured(razorpay.pay(order.razorpay_order_id, 100)));
  assert.equal(await orderStatus(order.order_id), 'payment_review');
});

test('an unpaid checkout expires and frees its stock; a late payment is refunded automatically', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 1)).json();
  const reservedBefore = Number((await stockOf()).reserved);
  await tx(owner.businessId, c => c.query(
    `UPDATE orders SET created_at = now() - interval '20 minutes', expires_at = now() - interval '5 minutes' WHERE id = $1`, [order.order_id]));
  await sweepPendingOrders(ctx);
  assert.equal(await orderStatus(order.order_id), 'expired');
  assert.equal(Number((await stockOf()).reserved), reservedBefore - 1);

  const refundsBefore = razorpay.refunds.length;
  await webhook(app, captured(razorpay.pay(order.razorpay_order_id)));
  assert.equal(razorpay.refunds.length, refundsBefore + 1);
  assert.equal(razorpay.refunds.at(-1)!.amount, 50000);
  assert.ok(await balanced(owner.businessId));
});

test('the sweep finds a payment whose webhook never arrived', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 1)).json();
  razorpay.pay(order.razorpay_order_id); // no webhook
  await tx(owner.businessId, c => c.query(`UPDATE orders SET created_at = now() - interval '3 minutes' WHERE id = $1`, [order.order_id]));
  await sweepPendingOrders(ctx);
  assert.equal(await orderStatus(order.order_id), 'placed');
});

test('cancelling a paid order refunds it once; a manager without refund rights cannot', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 1)).json();
  await webhook(app, captured(razorpay.pay(order.razorpay_order_id)));
  assert.equal(await orderStatus(order.order_id), 'placed');

  const manager = await hire(app, owner.cookie, 'Manager');
  const cancel = (cookie: string) => app.inject({ method: 'POST', url: `/api/v1/orders/${order.order_id}/cancel`, headers: { cookie }, payload: { reason: 'out of stock' } });
  assert.equal((await cancel(manager.cookie)).statusCode, 403);

  const reservedBefore = Number((await stockOf()).reserved);
  assert.equal((await cancel(owner.cookie)).statusCode, 204);
  assert.equal(await orderStatus(order.order_id), 'cancelled');
  assert.equal(Number((await stockOf()).reserved), reservedBefore - 1);
  assert.equal((await cancel(owner.cookie)).statusCode, 409, 'already cancelled');

  const refund = razorpay.refunds.at(-1)!;
  assert.equal(refund.amount, 50000);
  const done = await webhook(app, { event: 'refund.processed', payload: { refund: { entity: { id: refund.id, notes: refund.notes } } } });
  assert.equal(done.statusCode, 200);
  const { rows: [r] } = await tx(owner.businessId, c => c.query('SELECT status FROM refunds WHERE provider_ref = $1', [refund.id]));
  assert.equal(r.status, 'processed');
  assert.ok(await balanced(owner.businessId));
});

test('a refund Razorpay rejects is recorded as failed and can be retried', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 1)).json();
  await webhook(app, captured(razorpay.pay(order.razorpay_order_id)));
  razorpay.failRefunds = true;
  const res = await app.inject({ method: 'POST', url: `/store/v1/${owner.slug}/orders/${order.order_id}/cancel`, headers: { cookie: cust.cookie } });
  razorpay.failRefunds = false;
  assert.equal(res.statusCode, 502);
  assert.equal(await orderStatus(order.order_id), 'cancelled', 'the cancellation itself stands');

  const { rows: [pay] } = await tx(owner.businessId, c => c.query('SELECT id FROM payments WHERE order_id = $1', [order.order_id]));
  const retry = await app.inject({ method: 'POST', url: `/api/v1/payments/${pay.id}/refund`, headers: { cookie: owner.cookie } });
  assert.equal(retry.statusCode, 201);
  const again = await app.inject({ method: 'POST', url: `/api/v1/payments/${pay.id}/refund`, headers: { cookie: owner.cookie } });
  assert.equal(again.statusCode, 409, 'never refunded twice');
  assert.ok(await balanced(owner.businessId));
});

test('packing invoices the order from the advance; a return refunds part of it through Razorpay', async () => {
  const cust = await customerLogin(app, otps, owner.slug);
  const order = (await checkout(cust.cookie, 2)).json();
  await webhook(app, captured(razorpay.pay(order.razorpay_order_id)));
  const before = await stockOf();
  const staffApi = (url: string, payload?: object) => app.inject({ method: 'POST', url, headers: { cookie: owner.cookie }, payload });

  const packed = await staffApi(`/api/v1/orders/${order.order_id}/pack`);
  assert.equal(packed.statusCode, 200, packed.body);
  assert.equal(packed.json().status, 'packed');
  assert.match(packed.json().invoice_number, /^WEB\/\d{4}\/\d{6}$/);
  const after = await stockOf();
  assert.equal(Number(after.on_hand), Number(before.on_hand) - 2);
  assert.equal(Number(after.reserved), Number(before.reserved) - 2);
  assert.equal((await staffApi(`/api/v1/orders/${order.order_id}/cancel`, { reason: 'too late' })).json().code, 'ORDER_NOT_CANCELLABLE');
  assert.equal((await staffApi(`/api/v1/orders/${order.order_id}/ready`)).json().status, 'ready_for_pickup');
  assert.equal((await staffApi(`/api/v1/orders/${order.order_id}/complete`)).json().status, 'collected');

  const invoice = (await app.inject({ url: `/api/v1/invoices/${packed.json().invoice_id}`, headers: { cookie: owner.cookie } })).json();
  assert.equal(invoice.total_paise, 100000);
  const refundsBefore = razorpay.refunds.length;
  const ret = await app.inject({
    method: 'POST', url: '/api/v1/credit-notes', headers: { cookie: owner.cookie, 'idempotency-key': `ret-${uid()}` },
    payload: { invoice_id: invoice.id, lines: [{ invoice_line_id: invoice.lines[0].id, qty: '1', restock: true }], reason: 'wrong size', refund_method: 'original' },
  });
  assert.equal(ret.statusCode, 201, ret.body);
  assert.ok(ret.json().refund.refund_id);
  assert.equal(razorpay.refunds.length, refundsBefore + 1);
  assert.equal(razorpay.refunds.at(-1)!.amount, 50000, 'partial refund for one of two');
  const mine = (await app.inject({ url: `/store/v1/${owner.slug}/orders/${order.order_id}`, headers: { cookie: cust.cookie } })).json();
  assert.equal(mine.status, 'collected', 'not fully returned yet');
  assert.ok(await balanced(owner.businessId));
});

test('the public catalog shows stock status but not costs', async () => {
  const res = await app.inject({ url: `/store/v1/${owner.slug}/products` });
  const v = res.json().products[0].variants[0];
  assert.equal(v.in_stock, true);
  assert.equal(v.avg_cost_paise, undefined);
  assert.equal(v.on_hand, undefined);
});

test('the jobs address runs the sweeps for a timer service, and only with the secret', async () => {
  const run = (auth?: string) => app.inject({ method: 'GET', url: '/api/v1/internal/run-jobs', headers: auth ? { authorization: auth } : {} });
  assert.equal((await run('Bearer anything')).statusCode, 401, 'no secret configured: closed');
  const was = config.cronSecret;
  try {
    Object.assign(config, { cronSecret: 'timer-secret' });
    assert.equal((await run()).statusCode, 401);
    assert.equal((await run('Bearer wrong')).statusCode, 401);
    const cust = await customerLogin(app, otps, owner.slug);
    const order = (await checkout(cust.cookie, 1)).json();
    razorpay.pay(order.razorpay_order_id); // paid, webhook lost
    await tx(owner.businessId, c => c.query(`UPDATE orders SET created_at = now() - interval '3 minutes' WHERE id = $1`, [order.order_id]));
    assert.equal((await run('Bearer timer-secret')).statusCode, 200);
    assert.equal(await orderStatus(order.order_id), 'placed');
  } finally {
    Object.assign(config, { cronSecret: was });
  }
});
