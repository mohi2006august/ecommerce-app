// Razorpay: API client, verified webhooks, refunds and the missed-webhook safety net.
// See docs/PAYMENTS.md. An order becomes paid only after Razorpay's API confirms a captured payment.
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { config } from '../config.ts';
import { audit, pool, SYSTEM, tx, type Db } from '../core/db.ts';
import { AppError, hmac, notFound, S, safeEqual, sha256 } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { ACC, postJournal, releaseOrder, reverseJournal } from '../core/posting.ts';

export type RzpPayment = { id: string; order_id?: string; amount: number; currency: string; status: string };
export type RzpSettlement = { id: string; amount: number; fees: number; tax: number; utr?: string; created_at: number };
export type Razorpay = {
  createOrder(o: { amount: number; currency: 'INR'; receipt: string; notes: Record<string, string> }): Promise<{ id: string }>;
  fetchPayment(id: string): Promise<RzpPayment>;
  fetchOrderPayments(orderId: string): Promise<RzpPayment[]>;
  refund(paymentId: string, o: { amount: number; notes: Record<string, string> }): Promise<{ id: string; status: string }>;
  createQr(o: { amount: number; notes: Record<string, string>; closeBy: number }): Promise<{ id: string; image_url: string }>;
  closeQr(qrId: string): Promise<unknown>;
  fetchQrPayments(qrId: string): Promise<RzpPayment[]>;
  fetchSettlements(): Promise<RzpSettlement[]>;
};

export function razorpayClient(keyId: string, keySecret: string): Razorpay {
  const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  async function call(method: string, path: string, body?: object) {
    let res: Response;
    try {
      res = await fetch(`https://api.razorpay.com/v1${path}`, {
        method, headers: { authorization: auth, 'content-type': 'application/json' },
        body: body && JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Payment gateway unreachable. Please try again.', undefined, e);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Payment gateway error. Please try again.', undefined, json);
      // Razorpay's own reason, for the server log (the browser only ever gets the message above).
      Object.assign(err, { gateway: { status: res.status, call: `${method} ${path.split('?')[0]}`, error: json?.error } });
      throw err;
    }
    return json;
  }
  const id = encodeURIComponent;
  return {
    createOrder: o => call('POST', '/orders', o),
    fetchPayment: p => call('GET', `/payments/${id(p)}`),
    fetchOrderPayments: async o => (await call('GET', `/orders/${id(o)}/payments`)).items ?? [],
    refund: (p, o) => call('POST', `/payments/${id(p)}/refund`, o),
    createQr: o => call('POST', '/payments/qr_codes', {
      type: 'upi_qr', usage: 'single_use', fixed_amount: true, payment_amount: o.amount, description: 'Counter bill', close_by: o.closeBy, notes: o.notes,
    }),
    closeQr: q => call('POST', `/payments/qr_codes/${id(q)}/close`),
    fetchQrPayments: async q => (await call('GET', `/payments/qr_codes/${id(q)}/payments`)).items ?? [],
    fetchSettlements: async () => (await call('GET', '/settlements?count=100')).items ?? [],
  };
}

export const checkoutSignatureValid = (orderId: string, paymentId: string, signature: string) =>
  safeEqual(hmac(config.razorpay.keySecret, `${orderId}|${paymentId}`), signature);
const webhookSignatureValid = (rawBody: string, signature: string) =>
  safeEqual(hmac(config.razorpay.webhookSecret, rawBody), signature);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Records a captured payment (as a customer advance; the invoice comes at packing) and places the
 * order. Safe to call any number of times for the same payment. Money for an order that is no
 * longer open is refunded automatically.
 */
export async function processCapturedPayment(ctx: Ctx, p: RzpPayment) {
  if (p.status !== 'captured') return;
  const { rows: [found] } = await tx(SYSTEM, c => c.query('SELECT id, business_id FROM orders WHERE razorpay_order_id = $1', [p.order_id]));
  if (!found) {
    ctx.log.warn({ paymentId: p.id, orderId: p.order_id }, 'captured Razorpay payment matches no order');
    return;
  }
  const businessId = found.business_id as string;
  const refundThis = await tx(businessId, async c => {
    const { rows: [order] } = await c.query('SELECT id, number, status, total_paise, party_id FROM orders WHERE id = $1 FOR UPDATE', [found.id]);
    const { rows: [pay] } = await c.query(
      `INSERT INTO payments (business_id, direction, method, amount_paise, party_id, order_id, provider_ref)
       VALUES ($1, 'in', 'razorpay', $2, $3, $4, $5) ON CONFLICT (method, provider_ref) DO NOTHING RETURNING id`,
      [businessId, p.amount, order.party_id, order.id, p.id]);
    if (!pay) return null; // already recorded
    const entryId = await postJournal(c, {
      businessId, sourceType: 'payment', sourceId: pay.id, narration: `Razorpay payment ${p.id} for order ${order.number}`,
      lines: [{ account: ACC.razorpayClearing, debit: p.amount }, { account: ACC.customerAdvances, credit: p.amount, partyId: order.party_id }],
    });
    await c.query('UPDATE payments SET journal_entry_id = $2 WHERE id = $1', [pay.id, entryId]);
    if (order.status !== 'pending_payment') return pay.id as string; // expired, cancelled or already paid

    const exact = p.currency === 'INR' && p.amount === order.total_paise;
    await c.query(
      `UPDATE orders SET status = $2, payment_id = $3, expires_at = NULL, placed_at = CASE WHEN $2 = 'placed' THEN now() END WHERE id = $1`,
      [order.id, exact ? 'placed' : 'payment_review', pay.id]);
    if (!exact) {
      await audit(c, { businessId, action: 'order.payment_mismatch', entityType: 'order', entityId: order.id, data: { paid: p.amount, currency: p.currency, expected: order.total_paise } });
      ctx.log.error({ orderId: order.id, paid: p.amount, expected: order.total_paise }, 'payment amount mismatch; order held for review');
    }
    return null;
  });
  if (refundThis) await refundPayment(ctx, businessId, refundThis, 'Payment received for an order that is no longer open');
}

/**
 * Refunds a Razorpay or counter-UPI-QR payment (all of what's left, or `amount`). The customer's
 * advance is debited only once Razorpay accepts; if the refund fails, the money stays as store credit.
 * Money for an active order or a bill must go through cancellation or a return (creditNoteId).
 */
export async function refundPayment(ctx: Ctx, businessId: string, paymentId: string, reason: string, userId?: string,
  o: { amount?: number; creditNoteId?: string } = {}) {
  const r = await tx(businessId, async c => {
    const { rows: [p] } = await c.query(
      `SELECT p.amount_paise, p.provider_ref, p.invoice_id, o.status AS order_status, o.payment_id = p.id AS is_order_payment
       FROM payments p LEFT JOIN orders o ON o.id = p.order_id
       WHERE p.id = $1 AND p.method IN ('razorpay', 'upi_qr') AND p.direction = 'in' FOR UPDATE OF p`, [paymentId]);
    if (!p) throw notFound('Online payment');
    if (!o.creditNoteId) {
      if (p.is_order_payment && ['placed', 'packed', 'ready_for_pickup', 'collected'].includes(p.order_status)) {
        throw new AppError(409, 'ORDER_ACTIVE', 'Cancel or return the order to refund its payment');
      }
      if (p.invoice_id) throw new AppError(409, 'PAYMENT_ON_BILL', 'This payment is part of a bill. Make a return instead.');
    }
    const { rows: [{ refunded }] } = await c.query(
      `SELECT coalesce(sum(amount_paise), 0)::bigint AS refunded FROM refunds WHERE payment_id = $1 AND status <> 'failed'`, [paymentId]);
    const amount = o.amount ?? p.amount_paise - refunded;
    if (amount <= 0 || refunded + amount > p.amount_paise) {
      throw new AppError(409, 'ALREADY_REFUNDED', `Only ₹${(p.amount_paise - refunded) / 100} of this payment can still be refunded`);
    }
    const { rows: [refund] } = await c.query(
      `INSERT INTO refunds (business_id, payment_id, amount_paise, status, reason, credit_note_id, created_by)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6) RETURNING id`,
      [businessId, paymentId, amount, reason, o.creditNoteId ?? null, userId ?? null]);
    await audit(c, { businessId, userId, action: 'payment.refund_requested', entityType: 'refund', entityId: refund.id, data: { payment_id: paymentId, amount_paise: amount, reason } });
    return { amount: amount as number, providerRef: p.provider_ref as string, refundId: refund.id as string };
  });
  let rz: { id: string; status: string };
  try {
    rz = await ctx.razorpay.refund(r.providerRef, { amount: r.amount, notes: { refund_id: r.refundId } });
  } catch (e) {
    await tx(businessId, c => c.query(`UPDATE refunds SET status = 'failed', updated_at = now() WHERE id = $1`, [r.refundId]));
    ctx.log.error({ err: e, refundId: r.refundId }, 'Razorpay refund request failed');
    throw e;
  }
  await tx(businessId, async c => {
    await c.query('UPDATE refunds SET provider_ref = $2 WHERE id = $1', [r.refundId, rz.id]);
    await updateRefund(c, businessId, r.refundId, rz.status === 'processed' ? 'processed' : 'pending');
  });
  return r.refundId;
}

/** Moves a refund forward (pending → processed / failed) and keeps its journal entry in step. */
async function updateRefund(c: Db, businessId: string, refundId: string, status: 'pending' | 'processed' | 'failed') {
  const { rows: [r] } = await c.query(
    `SELECT r.amount_paise, r.status, r.journal_entry_id, p.party_id FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE r.id = $1 FOR UPDATE OF r`, [refundId]);
  if (!r || r.status !== 'pending') return; // processed and failed are final
  let entryId: string | null = r.journal_entry_id;
  if (status !== 'failed' && !entryId) {
    entryId = await postJournal(c, {
      businessId, sourceType: 'refund', sourceId: refundId, narration: 'Razorpay refund',
      lines: [{ account: ACC.customerAdvances, debit: r.amount_paise, partyId: r.party_id }, { account: ACC.razorpayClearing, credit: r.amount_paise }],
    });
  }
  if (status === 'failed' && entryId) await reverseJournal(c, entryId, 'Razorpay refund failed');
  await c.query('UPDATE refunds SET status = $2, journal_entry_id = $3, updated_at = now() WHERE id = $1', [refundId, status, entryId]);
}

async function settleRefund(entity: { id: string; notes?: { refund_id?: string } }, status: 'processed' | 'failed') {
  const ourId = entity.notes?.refund_id;
  const { rows: [r] } = await tx(SYSTEM, c => c.query(
    'SELECT id, business_id FROM refunds WHERE provider_ref = $1 OR id = $2', [entity.id, ourId && UUID.test(ourId) ? ourId : null]));
  if (!r) return; // made outside this system (e.g. on the Razorpay dashboard)
  await tx(r.business_id, async c => {
    await c.query('UPDATE refunds SET provider_ref = coalesce(provider_ref, $2) WHERE id = $1', [r.id, entity.id]);
    await updateRefund(c, r.business_id, r.id, status);
  });
}

/**
 * A customer paid a counter QR: record the money as an unapplied advance. The cashier then uses it as
 * the bill's `upi_qr` tender; if the bill never happens it can be refunded.
 */
async function processQrPayment(ctx: Ctx, qrId: string, p: RzpPayment) {
  if (p.status !== 'captured') return;
  const { rows: [q] } = await tx(SYSTEM, c => c.query('SELECT id, business_id FROM upi_qr_requests WHERE provider_qr_id = $1', [qrId]));
  if (!q) {
    ctx.log.warn({ qrId, paymentId: p.id }, 'UPI QR payment for an unknown QR');
    return;
  }
  await tx(q.business_id, async c => {
    const { rows: [req] } = await c.query('SELECT status FROM upi_qr_requests WHERE id = $1 FOR UPDATE', [q.id]);
    const { rows: [pay] } = await c.query(
      `INSERT INTO payments (business_id, direction, method, amount_paise, provider_ref) VALUES ($1, 'in', 'upi_qr', $2, $3)
       ON CONFLICT (method, provider_ref) DO NOTHING RETURNING id`, [q.business_id, p.amount, p.id]);
    if (!pay) return; // already recorded
    const entryId = await postJournal(c, {
      businessId: q.business_id, sourceType: 'payment', sourceId: pay.id, narration: `Counter UPI ${p.id}`,
      lines: [{ account: ACC.razorpayClearing, debit: p.amount }, { account: ACC.customerAdvances, credit: p.amount }],
    });
    await c.query('UPDATE payments SET journal_entry_id = $2 WHERE id = $1', [pay.id, entryId]);
    await c.query(`UPDATE upi_qr_requests SET status = 'paid', payment_id = $2 WHERE id = $1`, [q.id, pay.id]);
    if (req.status === 'closed') ctx.log.warn({ qrRequestId: q.id }, 'UPI QR paid after it was closed; use it on a bill or refund it');
  });
}

/** Asks Razorpay whether a counter QR has been paid, and records it if so. Safe to repeat. */
export async function confirmQr(ctx: Ctx, providerQrId: string) {
  for (const p of await ctx.razorpay.fetchQrPayments(providerQrId)) await processQrPayment(ctx, providerQrId, p);
}

/**
 * Every minute: open counter QRs from the last half hour are checked with Razorpay, so a payment is
 * recorded even when its webhook never comes (or the account can't send qr_code.credited at all).
 */
export async function sweepCounterQrs(ctx: Ctx) {
  const { rows } = await tx(SYSTEM, c => c.query(
    `SELECT provider_qr_id FROM upi_qr_requests
     WHERE status = 'open' AND provider_qr_id IS NOT NULL AND created_at > now() - interval '30 minutes' ORDER BY created_at LIMIT 100`));
  for (const q of rows) {
    try {
      await confirmQr(ctx, q.provider_qr_id);
    } catch (err) {
      ctx.log.error({ err, qrId: q.provider_qr_id }, 'counter QR check failed; will retry');
    }
  }
}

async function handleEvent(ctx: Ctx, event: { event: string; payload?: Record<string, { entity: any }> }) {
  switch (event.event) {
    case 'payment.captured':
    case 'order.paid': {
      const id = event.payload?.payment?.entity?.id;
      // Re-fetch instead of trusting the webhook body for amount and status.
      if (typeof id === 'string') await processCapturedPayment(ctx, await ctx.razorpay.fetchPayment(id));
      return;
    }
    case 'qr_code.credited': {
      const qrId = event.payload?.qr_code?.entity?.id, paymentId = event.payload?.payment?.entity?.id;
      if (typeof qrId === 'string' && typeof paymentId === 'string') await processQrPayment(ctx, qrId, await ctx.razorpay.fetchPayment(paymentId));
      return;
    }
    case 'refund.processed':
    case 'refund.failed': {
      const entity = event.payload?.refund?.entity;
      if (entity?.id) await settleRefund(entity, event.event === 'refund.processed' ? 'processed' : 'failed');
      return;
    }
    default: // stored for reference only (payment.failed etc.)
  }
}

/**
 * Every minute: confirm pending orders against Razorpay (catches missed webhooks), then expire
 * unpaid ones and release their stock. Never expires an order without checking for a payment first.
 */
export async function sweepPendingOrders(ctx: Ctx) {
  const { rows } = await tx(SYSTEM, c => c.query(
    `SELECT id, business_id, razorpay_order_id, expires_at <= now() AS expired FROM orders
     WHERE status = 'pending_payment' AND created_at < now() - interval '2 minutes' ORDER BY created_at LIMIT 100`));
  for (const o of rows) {
    try {
      if (o.razorpay_order_id) for (const p of await ctx.razorpay.fetchOrderPayments(o.razorpay_order_id)) await processCapturedPayment(ctx, p);
      if (o.expired) {
        await tx(o.business_id, async c => {
          const r = await c.query(`UPDATE orders SET status = 'expired', expires_at = NULL WHERE id = $1 AND status = 'pending_payment'`, [o.id]);
          if (r.rowCount) await releaseOrder(c, o.id);
        });
      }
    } catch (err) {
      ctx.log.error({ err, orderId: o.id }, 'pending order sweep failed; will retry');
    }
  }
}

export async function cleanupExpired() {
  await tx(SYSTEM, async c => {
    await c.query(`DELETE FROM idempotency_keys WHERE created_at < now() - interval '7 days'`);
    await c.query(`DELETE FROM otp_codes WHERE created_at < now() - interval '30 days'`);
    await c.query(`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 day'`);
  });
  await pool.query(`DELETE FROM sessions WHERE expires_at < now() - interval '30 days'`);
}

export function paymentRoutes(app: FastifyInstance, ctx: Ctx) {
  // Hosts without a long-running server (Vercel) can't run the every-minute jobs themselves: a timer
  // service calls this with "Authorization: Bearer <CRON_SECRET>" (Vercel's own cron sends that too).
  app.route({
    method: ['GET', 'POST'], url: '/api/v1/internal/run-jobs', config: { auth: 'public' },
    handler: async req => {
      if (!config.cronSecret || !safeEqual(String(req.headers.authorization ?? ''), `Bearer ${config.cronSecret}`)) {
        throw new AppError(401, 'UNAUTHORIZED', 'Not allowed');
      }
      await sweepPendingOrders(ctx);
      await sweepCounterQrs(ctx);
      await cleanupExpired();
      return { ok: true };
    },
  });
  app.register(async scope => {
    // The signature covers the exact bytes Razorpay sent, so keep the raw body.
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    scope.post('/webhooks/razorpay', { config: { auth: 'public' } }, async req => {
      const raw = req.body as string;
      const signature = req.headers['x-razorpay-signature'];
      if (typeof signature !== 'string' || !webhookSignatureValid(raw, signature)) {
        req.log.warn('Razorpay webhook with an invalid signature');
        throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid signature');
      }
      const event = JSON.parse(raw);
      const eventId = String(req.headers['x-razorpay-event-id'] ?? sha256(raw));
      const { rows: [row] } = await pool.query(
        `INSERT INTO gateway_events (provider, event_id, event_type, payload) VALUES ('razorpay', $1, $2, $3)
         ON CONFLICT (provider, event_id) DO UPDATE SET event_type = EXCLUDED.event_type RETURNING id, processed_at`,
        [eventId, String(event.event), raw]);
      if (row.processed_at) return { ok: true }; // duplicate delivery
      try {
        await handleEvent(ctx, event);
        await pool.query('UPDATE gateway_events SET processed_at = now(), error = NULL WHERE id = $1', [row.id]);
      } catch (e) {
        await pool.query('UPDATE gateway_events SET error = $2 WHERE id = $1', [row.id, String(e)]);
        throw e; // non-2xx → Razorpay retries
      }
      return { ok: true };
    });
  });

  // Retry a refund that failed, or refund money that arrived for a closed order.
  app.post('/api/v1/payments/:id/refund', { config: { auth: 'orders.refund' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    const refundId = await refundPayment(ctx, a.businessId, (req.params as { id: string }).id, 'Refund requested by staff', a.userId);
    return reply.code(201).send({ refund_id: refundId });
  });
}
