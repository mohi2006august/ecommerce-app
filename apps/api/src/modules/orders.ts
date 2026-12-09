// Online checkout and cancellation. Payment state comes only from Razorpay (see payments.ts).
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { config } from '../config.ts';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, idempotent, notFound, S } from '../core/http.ts';
import { customer, staff, type Staff } from '../core/auth.ts';
import { mainLocation, nextNumber, releaseOrder, reserve } from '../core/posting.ts';
import { postInvoice } from '../core/sales.ts';
import { checkoutSignatureValid, processCapturedPayment, refundPayment } from './payments.ts';
import type { MockRazorpay } from '../dev/mock-razorpay.ts';

async function orderDetail(c: Db, id: string, partyId?: string) {
  const { rows: [o] } = await c.query(
    `SELECT o.id, o.number, o.status, o.fulfilment_type, o.total_paise, o.party_id, p.name AS customer_name, p.phone AS customer_phone,
       o.invoice_id, i.number AS invoice_number, o.placed_at, o.cancelled_at, o.cancel_reason, o.created_at
     FROM orders o JOIN parties p ON p.id = o.party_id LEFT JOIN sales_invoices i ON i.id = o.invoice_id
     WHERE o.id = $1 AND ($2::uuid IS NULL OR o.party_id = $2)`, [id, partyId ?? null]);
  if (!o) throw notFound('Order');
  const lines = (await c.query(
    `SELECT l.variant_id, pr.name, v.sku, v.option_values, l.qty::text, l.unit_price_paise, l.total_paise
     FROM order_lines l JOIN product_variants v ON v.id = l.variant_id JOIN products pr ON pr.id = v.product_id WHERE l.order_id = $1`, [id])).rows;
  // What the customer paid for it, and any money on its way back: shown on their order page.
  const payments = (await c.query(
    `SELECT p.id, p.method, p.amount_paise, p.received_at, p.provider_ref AS reference,
       coalesce((SELECT json_agg(json_build_object('amount_paise', r.amount_paise, 'status', r.status,
         'requested_at', r.created_at, 'updated_at', r.updated_at) ORDER BY r.created_at)
         FROM refunds r WHERE r.payment_id = p.id), '[]') AS refunds
     FROM payments p WHERE p.order_id = $1 AND p.direction = 'in' ORDER BY p.received_at`, [id])).rows;
  return { ...o, lines, payments };
}

/** Cancels an open order, releases its stock and refunds any captured payment. */
export async function cancelOrder(ctx: Ctx, businessId: string, orderId: string, o: { reason: string; partyId?: string; actor?: Staff }) {
  const toRefund = await tx(businessId, async c => {
    const { rows: [order] } = await c.query(
      'SELECT id, status FROM orders WHERE id = $1 AND ($2::uuid IS NULL OR party_id = $2) FOR UPDATE', [orderId, o.partyId ?? null]);
    if (!order) throw notFound('Order');
    if (!['pending_payment', 'placed', 'payment_review'].includes(order.status)) {
      throw new AppError(409, 'ORDER_NOT_CANCELLABLE', `This order is already ${order.status}`);
    }
    const { rows: paid } = await c.query(
      `SELECT p.id FROM payments p WHERE p.order_id = $1 AND p.direction = 'in'
         AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = p.id AND r.status <> 'failed')`, [orderId]);
    if (paid.length && o.actor && !o.actor.permissions.has('orders.refund')) {
      throw new AppError(403, 'PERMISSION_DENIED', 'Cancelling a paid order refunds it. You need the "orders.refund" permission.', { permission: 'orders.refund' });
    }
    await c.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, expires_at = NULL WHERE id = $1`, [orderId, o.reason]);
    await releaseOrder(c, orderId);
    await audit(c, {
      businessId, userId: o.actor?.userId, action: 'order.cancelled', entityType: 'order', entityId: orderId,
      data: { reason: o.reason, by: o.actor ? 'staff' : o.partyId ? 'customer' : 'system' },
    });
    return paid.map(p => p.id as string);
  });
  for (const id of toRefund) await refundPayment(ctx, businessId, id, `Order cancelled: ${o.reason}`, o.actor?.userId);
}

export function orderRoutes(app: FastifyInstance, ctx: Ctx) {
  app.post('/store/v1/:shop/checkout', {
    config: { auth: 'customer' },
    schema: {
      body: S.obj({
        lines: { type: 'array', minItems: 1, maxItems: 50, items: S.obj({ variant_id: S.uuid, qty: S.int(1, 100) }, ['variant_id', 'qty']) },
      }, ['lines']),
    },
  }, async (req, reply) => {
    const cust = customer(req);
    const qty = new Map<string, number>();
    for (const l of (req.body as { lines: { variant_id: string; qty: number }[] }).lines) qty.set(l.variant_id, (qty.get(l.variant_id) ?? 0) + l.qty);

    const result = await idempotent(req, cust.businessId, cust.partyId, async () => {
      const order = await tx(cust.businessId, async c => {
        const { rows: [{ open }] } = await c.query(
          `SELECT count(*)::int AS open FROM orders WHERE party_id = $1 AND status = 'pending_payment'`, [cust.partyId]);
        if (open >= 3) throw new AppError(409, 'TOO_MANY_OPEN_CHECKOUTS', 'Finish or cancel your other checkouts first');
        // Prices always come from the database. Sorted by id so concurrent checkouts lock rows in the same order.
        const { rows: variants } = await c.query(
          `SELECT v.id, v.price_paise FROM product_variants v JOIN products p ON p.id = v.product_id
           WHERE v.id = ANY($1::uuid[]) AND v.archived_at IS NULL AND p.archived_at IS NULL AND p.is_online ORDER BY v.id`,
          [[...qty.keys()]]);
        if (variants.length !== qty.size) throw new AppError(409, 'ITEM_UNAVAILABLE', 'Some items are no longer available');
        const total = variants.reduce((s, v) => s + v.price_paise * qty.get(v.id)!, 0);
        // Razorpay can't take a payment under ₹1, so say so before holding any stock.
        if (total < 100) throw new AppError(400, 'ORDER_TOO_SMALL', 'Online orders must be at least ₹1');
        const locationId = await mainLocation(c);
        for (const v of variants) await reserve(c, v.id, locationId, String(qty.get(v.id)));
        const number = `WEB-${await nextNumber(c, cust.businessId, 'web_order')}`;
        const { rows: [o] } = await c.query(
          `INSERT INTO orders (business_id, number, party_id, location_id, status, total_paise, expires_at)
           VALUES ($1, $2, $3, $4, 'pending_payment', $5, now() + interval '15 minutes') RETURNING id, number, total_paise, expires_at`,
          [cust.businessId, number, cust.partyId, locationId, total]);
        await c.query(
          `INSERT INTO order_lines (business_id, order_id, variant_id, qty, unit_price_paise, total_paise)
           SELECT $1, $2, l.id, l.qty, l.price, l.qty * l.price FROM jsonb_to_recordset($3::jsonb) AS l(id uuid, qty int, price bigint)`,
          [cust.businessId, o.id, JSON.stringify(variants.map(v => ({ id: v.id, qty: qty.get(v.id), price: v.price_paise })))]);
        return o;
      });

      let rzp: { id: string };
      try {
        rzp = await ctx.razorpay.createOrder({
          amount: order.total_paise, currency: 'INR', receipt: order.number, notes: { order_id: order.id, business_id: cust.businessId },
        });
      } catch (e) {
        await cancelOrder(ctx, cust.businessId, order.id, { reason: 'payment gateway unavailable' });
        throw e;
      }
      await tx(cust.businessId, c => c.query('UPDATE orders SET razorpay_order_id = $2 WHERE id = $1', [order.id, rzp.id]));
      return {
        order_id: order.id, number: order.number, amount_paise: order.total_paise, currency: 'INR',
        razorpay_order_id: rzp.id, razorpay_key_id: config.razorpay.keyId, expires_at: order.expires_at,
        payment_mode: 'mock' in ctx.razorpay ? 'mock' : 'razorpay',
      };
    });
    return reply.code(201).send(result);
  });

  // Called by the browser after Razorpay Checkout succeeds. It speeds up confirmation, but the
  // payment is still confirmed with Razorpay's API before the order changes.
  app.post('/store/v1/:shop/checkout/confirm', {
    config: { auth: 'customer' },
    schema: {
      body: S.obj({ razorpay_order_id: S.str(1, 64), razorpay_payment_id: S.str(1, 64), razorpay_signature: S.str(1, 128) },
        ['razorpay_order_id', 'razorpay_payment_id', 'razorpay_signature']),
    },
  }, async req => {
    const cust = customer(req);
    const b = req.body as { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
    if (!checkoutSignatureValid(b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature)) {
      throw new AppError(400, 'INVALID_SIGNATURE', 'Payment signature does not match');
    }
    const find = () => tx(cust.businessId, c => c.query(
      'SELECT id, number, status FROM orders WHERE razorpay_order_id = $1 AND party_id = $2', [b.razorpay_order_id, cust.partyId]));
    if (!(await find()).rowCount) throw notFound('Order');
    await processCapturedPayment(ctx, await ctx.razorpay.fetchPayment(b.razorpay_payment_id));
    return (await find()).rows[0];
  });

  // Local development without Razorpay keys: the storefront's test checkout pays through the mock.
  // Never registered in production (the mock is only created outside production).
  if ('mock' in ctx.razorpay) {
    const mock = ctx.razorpay as MockRazorpay;
    app.post('/store/v1/:shop/dev/pay', {
      config: { auth: 'customer' },
      schema: { body: S.obj({ order_id: S.uuid }, ['order_id']) },
    }, async req => {
      const cust = customer(req);
      const id = (req.body as { order_id: string }).order_id;
      const find = () => tx(cust.businessId, c => c.query(
        'SELECT id, number, status, razorpay_order_id FROM orders WHERE id = $1 AND party_id = $2', [id, cust.partyId]));
      const { rows: [o] } = await find();
      if (!o?.razorpay_order_id) throw notFound('Order');
      await processCapturedPayment(ctx, mock.pay(o.razorpay_order_id));
      const { rows: [after] } = await find();
      return { id: after.id, number: after.number, status: after.status };
    });
  }

  app.get('/store/v1/:shop/orders', { config: { auth: 'customer' } }, async req => {
    const cust = customer(req);
    const { rows } = await tx(cust.businessId, c => c.query(
      `SELECT id, number, status, total_paise, created_at, expires_at FROM orders WHERE party_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [cust.partyId]));
    return { orders: rows };
  });

  app.get('/store/v1/:shop/orders/:id', {
    config: { auth: 'customer' },
    schema: { params: { type: 'object', properties: { shop: { type: 'string' }, id: S.uuid }, required: ['shop', 'id'] } },
  }, async req => {
    const cust = customer(req);
    return tx(cust.businessId, c => orderDetail(c, (req.params as { id: string }).id, cust.partyId));
  });

  app.get('/api/v1/orders/:id', { config: { auth: 'orders.view' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    return tx(a.businessId, c => orderDetail(c, (req.params as { id: string }).id));
  });

  // Packing is when the goods are invoiced (docs/ACCOUNTING.md §3.1): the customer's advance pays the
  // invoice and the reserved units leave stock.
  app.post('/api/v1/orders/:id/pack', { config: { auth: 'orders.fulfil' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      const { rows: [o] } = await c.query('SELECT status, party_id, total_paise FROM orders WHERE id = $1 FOR UPDATE', [id]);
      if (!o) throw notFound('Order');
      if (o.status !== 'placed') throw new AppError(409, 'ORDER_NOT_PLACED', `Only paid orders can be packed (this one is ${o.status})`);
      const { rows: lines } = await c.query('SELECT variant_id, qty::text, unit_price_paise FROM order_lines WHERE order_id = $1', [id]);
      const invoice = await postInvoice(c, {
        businessId: a.businessId, userId: a.userId, channel: 'online', partyId: o.party_id, orderId: id,
        lines: lines.map(l => ({ variantId: l.variant_id, qty: l.qty, unitPricePaise: l.unit_price_paise })),
        tenders: [{ method: 'advance', amountPaise: o.total_paise }],
      });
      await c.query(`UPDATE orders SET status = 'packed', invoice_id = $2 WHERE id = $1`, [id, invoice.id]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'order.packed', entityType: 'order', entityId: id, data: { invoice: invoice.number } });
      return orderDetail(c, id);
    });
  });

  for (const [step, from, to] of [['ready', ['packed'], 'ready_for_pickup'], ['complete', ['packed', 'ready_for_pickup'], 'collected']] as const) {
    app.post(`/api/v1/orders/:id/${step}`, { config: { auth: 'orders.fulfil' }, schema: { params: S.idParam } }, async req => {
      const a = staff(req);
      const id = (req.params as { id: string }).id;
      return tx(a.businessId, async c => {
        const r = await c.query('UPDATE orders SET status = $2 WHERE id = $1 AND status = ANY($3) RETURNING id', [id, to, from]);
        if (!r.rowCount) throw new AppError(409, 'WRONG_ORDER_STATUS', `The order must be ${from.join(' or ')} first`);
        await audit(c, { businessId: a.businessId, userId: a.userId, action: `order.${to}`, entityType: 'order', entityId: id });
        return orderDetail(c, id);
      });
    });
  }

  app.post('/store/v1/:shop/orders/:id/cancel', {
    config: { auth: 'customer' },
    schema: { params: { type: 'object', properties: { shop: { type: 'string' }, id: S.uuid }, required: ['shop', 'id'] } },
  }, async (req, reply) => {
    const cust = customer(req);
    await cancelOrder(ctx, cust.businessId, (req.params as { id: string }).id, { reason: 'cancelled by customer', partyId: cust.partyId });
    return reply.code(204).send();
  });

  // shortcut: latest 200 orders; add filters and cursor pagination with the order queue screen
  app.get('/api/v1/orders', { config: { auth: 'orders.view' } }, async req => {
    const a = staff(req);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT o.id, o.number, o.status, o.total_paise, o.created_at, o.placed_at, p.name AS customer_name, p.phone AS customer_phone
       FROM orders o JOIN parties p ON p.id = o.party_id ORDER BY o.created_at DESC LIMIT 200`));
    return { orders: rows };
  });

  app.post('/api/v1/orders/:id/cancel', {
    config: { auth: 'orders.cancel' },
    schema: { params: S.idParam, body: S.obj({ reason: S.str(1, 300) }, ['reason']) },
  }, async (req, reply) => {
    const a = staff(req);
    await cancelOrder(ctx, a.businessId, (req.params as { id: string }).id, { reason: (req.body as { reason: string }).reason, actor: a });
    return reply.code(204).send();
  });
}
