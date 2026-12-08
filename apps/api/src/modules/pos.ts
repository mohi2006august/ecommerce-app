// The billing counter: bills, voids, held bills, shifts (cash sessions) and dynamic UPI QR. docs/POS.md
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, idempotent, notFound, S } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { ACC, postJournal } from '../core/posting.ts';
import { loadInvoice, postInvoice, voidInvoice } from '../core/sales.ts';
import { confirmQr } from './payments.ts';

const paise = S.int(0, 1_000_000_000_00);
const qty = S.str(1, 16, '^\\d{1,11}(\\.\\d{1,3})?$');
export const saleLines = {
  type: 'array', minItems: 1, maxItems: 200,
  items: S.obj({ variant_id: S.uuid, qty, unit_price_paise: paise, discount_paise: paise }, ['variant_id', 'qty']),
};
export const tenders = (minItems: number) => ({
  type: 'array', minItems, maxItems: 10,
  items: S.obj({
    method: { enum: ['cash', 'upi', 'card', 'upi_qr', 'credit', 'store_credit'] }, amount_paise: S.int(1, 1_000_000_000_00),
    reference: S.str(1, 100), qr_request_id: S.uuid,
  }, ['method', 'amount_paise']),
});
type LineIn = { variant_id: string; qty: string; unit_price_paise?: number; discount_paise?: number };
type TenderIn = { method: string; amount_paise: number; reference?: string; qr_request_id?: string };
export const toLines = (l: LineIn[]) => l.map(x => ({ variantId: x.variant_id, qty: x.qty, unitPricePaise: x.unit_price_paise, discountPaise: x.discount_paise }));
export const toTenders = (t: TenderIn[]) => t.map(x => ({ method: x.method, amountPaise: x.amount_paise, reference: x.reference, qrRequestId: x.qr_request_id }));

/** The counter and its open shift; counter sales and cash refunds need one. */
export async function openShift(c: Db, counterId: string) {
  const { rows: [r] } = await c.query(
    `SELECT c.id, c.code, s.id AS session_id FROM counters c
     LEFT JOIN cash_sessions s ON s.counter_id = c.id AND s.status = 'open' WHERE c.id = $1 AND c.is_active`, [counterId]);
  if (!r) throw notFound('Counter');
  if (!r.session_id) throw new AppError(409, 'NO_OPEN_SHIFT', 'Open a shift on this counter first');
  return r as { id: string; code: string; session_id: string };
}

// Cash in/out during a shift: kind → direction and the other account.
const MOVEMENTS: Record<string, ['in' | 'out', string]> = {
  petty_expense: ['out', ACC.misc], owner_withdrawal: ['out', ACC.drawings], bank_deposit: ['out', ACC.bank],
  owner_deposit: ['in', ACC.capital], change_from_bank: ['in', ACC.bank],
};

async function shiftReport(c: Db, id: string, showExpected: boolean) {
  const { rows: [s] } = await c.query(
    `SELECT s.id, s.status, s.counter_id, k.code AS counter_code, s.opened_by, s.opened_at, s.opening_float_paise, s.closed_by, s.closed_at,
       s.counted_paise, s.variance_paise,
       (s.opening_float_paise
         + (SELECT coalesce(sum(CASE WHEN direction = 'in' THEN amount_paise ELSE -amount_paise END), 0) FROM payments
            WHERE cash_session_id = s.id AND method = 'cash' AND status = 'succeeded')
         + (SELECT coalesce(sum(CASE WHEN direction = 'in' THEN amount_paise ELSE -amount_paise END), 0) FROM cash_movements WHERE session_id = s.id)
       )::bigint AS expected_paise
     FROM cash_sessions s JOIN counters k ON k.id = s.counter_id WHERE s.id = $1`, [id]);
  if (!s) throw notFound('Shift');
  const tenders = (await c.query(
    `SELECT method, direction, count(*)::int AS count, sum(amount_paise)::bigint AS amount_paise FROM payments
     WHERE cash_session_id = $1 AND status = 'succeeded' GROUP BY 1, 2 ORDER BY 1, 2`, [id])).rows;
  const { rows: [bills] } = await c.query(
    `SELECT count(*) FILTER (WHERE status = 'posted')::int AS bills, count(*) FILTER (WHERE status = 'void')::int AS voids,
       coalesce(sum(total_paise) FILTER (WHERE status = 'posted'), 0)::bigint AS sales_paise,
       coalesce(sum(discount_paise) FILTER (WHERE status = 'posted'), 0)::bigint AS discount_paise,
       coalesce(sum(credit_paise) FILTER (WHERE status = 'posted'), 0)::bigint AS credit_sales_paise
     FROM sales_invoices WHERE cash_session_id = $1`, [id]);
  const { rows: [returns] } = await c.query(
    `SELECT count(*)::int AS returns, coalesce(sum(total_paise), 0)::bigint AS returns_paise FROM credit_notes WHERE cash_session_id = $1`, [id]);
  const movements = (await c.query('SELECT kind, direction, amount_paise, note, created_at FROM cash_movements WHERE session_id = $1 ORDER BY created_at', [id])).rows;
  // Blind count: cashiers without shift.view_variance don't see the expected cash until the shift is closed.
  return { ...s, expected_paise: showExpected || s.status === 'closed' ? s.expected_paise : undefined, ...bills, ...returns, tenders, movements };
}

export function posRoutes(app: FastifyInstance, ctx: Ctx) {
  app.post('/api/v1/pos/invoices', {
    config: { auth: 'sales.create' },
    schema: {
      body: S.obj({ counter_id: S.uuid, party_id: S.uuid, lines: saleLines, bill_discount_paise: paise, tenders: tenders(1) },
        ['counter_id', 'lines', 'tenders']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { counter_id: string; party_id?: string; lines: LineIn[]; bill_discount_paise?: number; tenders: TenderIn[] };
    const invoice = await idempotent(req, a.businessId, a.userId, () => tx(a.businessId, async c => {
      const counter = await openShift(c, b.counter_id);
      return postInvoice(c, {
        businessId: a.businessId, userId: a.userId, channel: 'pos', counter, cashSessionId: counter.session_id, partyId: b.party_id,
        lines: toLines(b.lines), billDiscountPaise: b.bill_discount_paise, tenders: toTenders(b.tenders), staff: { req, actor: a },
      });
    }));
    return reply.code(201).send(invoice);
  });

  app.get('/api/v1/invoices', {
    config: { auth: 'sales.view' },
    schema: { querystring: S.obj({ from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' }, party_id: S.uuid, q: S.str(1, 30) }) },
  }, async req => {
    const a = staff(req);
    const q = req.query as { from?: string; to?: string; party_id?: string; q?: string };
    return { invoices: (await tx(a.businessId, c => c.query(
      `SELECT id, number, invoice_date, channel, status, party_id, customer_snapshot->>'name' AS customer, total_paise, balance_paise, created_at
       FROM sales_invoices
       WHERE ($1::date IS NULL OR invoice_date >= $1) AND ($2::date IS NULL OR invoice_date <= $2)
         AND ($3::uuid IS NULL OR party_id = $3) AND ($4::text IS NULL OR number ILIKE '%' || $4 || '%')
       ORDER BY created_at DESC LIMIT 200`, [q.from ?? null, q.to ?? null, q.party_id ?? null, q.q ?? null]))).rows };
  });

  // Everything a receipt needs: shop details, lines, tax split, payments, returns.
  app.get('/api/v1/invoices/:id', { config: { auth: 'sales.view' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    return tx(a.businessId, async c => {
      const inv = await loadInvoice(c, (req.params as { id: string }).id);
      const { rows: [shop] } = await c.query('SELECT name, gstin, state_code, address FROM businesses WHERE id = $1', [a.businessId]);
      const returns = (await c.query('SELECT id, number, note_date, total_paise, refund_method FROM credit_notes WHERE invoice_id = $1', [inv.id])).rows;
      return { ...inv, shop, returns };
    });
  });

  app.post('/api/v1/invoices/:id/void', {
    config: { auth: 'sales.void' },
    schema: { params: S.idParam, body: S.obj({ reason: S.str(1, 300) }, ['reason']) },
  }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      await voidInvoice(c, id, a, (req.body as { reason: string }).reason);
      return loadInvoice(c, id);
    });
  });

  app.post('/api/v1/held-bills', {
    config: { auth: 'sales.create' },
    schema: { body: S.obj({ counter_id: S.uuid, label: S.str(0, 50), cart: { type: 'object', maxProperties: 20 } }, ['cart']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { counter_id?: string; label?: string; cart: object };
    const { rows: [h] } = await tx(a.businessId, c => c.query(
      'INSERT INTO held_bills (business_id, counter_id, user_id, label, cart) VALUES ($1, $2, $3, $4, $5) RETURNING id, label, created_at',
      [a.businessId, b.counter_id ?? null, a.userId, b.label ?? null, b.cart]));
    return reply.code(201).send(h);
  });

  app.get('/api/v1/held-bills', { config: { auth: 'sales.create' } }, async req => {
    const a = staff(req);
    return { held_bills: (await tx(a.businessId, c => c.query(
      'SELECT id, counter_id, user_id, label, cart, created_at FROM held_bills ORDER BY created_at DESC LIMIT 50'))).rows };
  });

  app.delete('/api/v1/held-bills/:id', { config: { auth: 'sales.create' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    await tx(a.businessId, c => c.query('DELETE FROM held_bills WHERE id = $1', [(req.params as { id: string }).id]));
    return reply.code(204).send();
  });

  // ── Shifts ──
  app.post('/api/v1/cash-sessions', {
    config: { auth: 'shift.open_close' },
    schema: { body: S.obj({ counter_id: S.uuid, opening_float_paise: paise }, ['counter_id', 'opening_float_paise']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { counter_id: string; opening_float_paise: number };
    const session = await tx(a.businessId, async c => {
      if (!(await c.query('SELECT 1 FROM counters WHERE id = $1 AND is_active', [b.counter_id])).rowCount) throw notFound('Counter');
      const { rows: [s] } = await c.query(
        'INSERT INTO cash_sessions (business_id, counter_id, opened_by, opening_float_paise) VALUES ($1, $2, $3, $4) RETURNING id, opened_at',
        [a.businessId, b.counter_id, a.userId, b.opening_float_paise]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'shift.opened', entityType: 'cash_session', entityId: s.id, data: b });
      return s;
    });
    return reply.code(201).send(session);
  });

  app.get('/api/v1/cash-sessions/:id', { config: { auth: 'shift.open_close' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    return tx(a.businessId, c => shiftReport(c, (req.params as { id: string }).id, a.permissions.has('shift.view_variance')));
  });

  app.post('/api/v1/cash-sessions/:id/movements', {
    config: { auth: 'cash.in_out' },
    schema: { params: S.idParam, body: S.obj({ kind: { enum: Object.keys(MOVEMENTS) }, amount_paise: S.int(1, 1_000_000_000_00), note: S.str(1, 300) }, ['kind', 'amount_paise', 'note']) },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const b = req.body as { kind: string; amount_paise: number; note: string };
    const [direction, other] = MOVEMENTS[b.kind];
    const m = await tx(a.businessId, async c => {
      if (!(await c.query(`SELECT 1 FROM cash_sessions WHERE id = $1 AND status = 'open' FOR UPDATE`, [id])).rowCount) throw new AppError(409, 'NO_OPEN_SHIFT', 'This shift is not open');
      const { rows: [row] } = await c.query(
        `INSERT INTO cash_movements (business_id, session_id, kind, direction, amount_paise, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [a.businessId, id, b.kind, direction, b.amount_paise, b.note, a.userId]);
      const entryId = await postJournal(c, {
        businessId: a.businessId, sourceType: 'cash_movement', sourceId: row.id, narration: `Cash ${direction}: ${b.kind} – ${b.note}`, userId: a.userId,
        lines: direction === 'out'
          ? [{ account: other, debit: b.amount_paise }, { account: ACC.cash, credit: b.amount_paise }]
          : [{ account: ACC.cash, debit: b.amount_paise }, { account: other, credit: b.amount_paise }],
      });
      await c.query('UPDATE cash_movements SET journal_entry_id = $2 WHERE id = $1', [row.id, entryId]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'cash.moved', entityType: 'cash_movement', entityId: row.id, data: b });
      return row;
    });
    return reply.code(201).send(m);
  });

  // Closing counts the drawer; any difference goes to "cash short / over" (docs/POS.md §12).
  app.post('/api/v1/cash-sessions/:id/close', {
    config: { auth: 'shift.open_close' },
    schema: { params: S.idParam, body: S.obj({ counted_paise: paise }, ['counted_paise']) },
  }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const counted = (req.body as { counted_paise: number }).counted_paise;
    return tx(a.businessId, async c => {
      if (!(await c.query(`SELECT 1 FROM cash_sessions WHERE id = $1 AND status = 'open' FOR UPDATE`, [id])).rowCount) throw new AppError(409, 'NO_OPEN_SHIFT', 'This shift is not open');
      const { expected_paise: expected } = await shiftReport(c, id, true);
      const variance = counted - expected;
      if (variance !== 0) {
        await postJournal(c, {
          businessId: a.businessId, sourceType: 'cash_session', sourceId: id, narration: `Shift close: cash ${variance < 0 ? 'short' : 'over'}`, userId: a.userId,
          lines: variance < 0
            ? [{ account: ACC.cashShortOver, debit: -variance }, { account: ACC.cash, credit: -variance }]
            : [{ account: ACC.cash, debit: variance }, { account: ACC.cashShortOver, credit: variance }],
        });
      }
      await c.query(
        `UPDATE cash_sessions SET status = 'closed', closed_by = $2, closed_at = now(), expected_paise = $3, counted_paise = $4, variance_paise = $5 WHERE id = $1`,
        [id, a.userId, expected, counted, variance]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'shift.closed', entityType: 'cash_session', entityId: id, data: { expected, counted, variance } });
      return shiftReport(c, id, true); // the Z report
    });
  });

  // ── Dynamic UPI QR for one bill (docs/PAYMENTS.md §8) ──
  app.post('/api/v1/pos/upi-qr', {
    config: { auth: 'sales.create' },
    schema: { body: S.obj({ counter_id: S.uuid, amount_paise: S.int(100, 1_000_000_00) }, ['counter_id', 'amount_paise']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { counter_id: string; amount_paise: number };
    const { rows: [q] } = await tx(a.businessId, c => c.query(
      'INSERT INTO upi_qr_requests (business_id, counter_id, amount_paise, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [a.businessId, b.counter_id, b.amount_paise, a.userId]));
    let qr: { id: string; image_url: string };
    try {
      qr = await ctx.razorpay.createQr({ amount: b.amount_paise, notes: { qr_request_id: q.id, business_id: a.businessId }, closeBy: Math.floor(Date.now() / 1000) + 900 });
    } catch (e) {
      await tx(a.businessId, c => c.query(`UPDATE upi_qr_requests SET status = 'closed' WHERE id = $1`, [q.id]));
      throw e;
    }
    await tx(a.businessId, c => c.query('UPDATE upi_qr_requests SET provider_qr_id = $2 WHERE id = $1', [q.id, qr.id]));
    return reply.code(201).send({ qr_request_id: q.id, image_url: qr.image_url, amount_paise: b.amount_paise });
  });

  // The counter asks every few seconds while the customer pays. An open QR is also checked with
  // Razorpay (at most every 3 s), so it turns paid without waiting for a webhook.
  const lastAsked = new Map<string, number>();
  app.get('/api/v1/pos/upi-qr/:id', { config: { auth: 'sales.create' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const read = async () => (await tx(a.businessId, c => c.query(
      'SELECT id, amount_paise, status, payment_id, provider_qr_id FROM upi_qr_requests WHERE id = $1', [id]))).rows[0];
    let q = await read();
    if (!q) throw notFound('UPI QR');
    if (q.status === 'open' && q.provider_qr_id && Date.now() - (lastAsked.get(id) ?? 0) >= 3000) {
      lastAsked.set(id, Date.now());
      if (lastAsked.size > 1000) lastAsked.delete(lastAsked.keys().next().value!);
      try {
        await confirmQr(ctx, q.provider_qr_id);
        q = await read();
      } catch (err) {
        req.log.warn({ err, qrRequestId: id }, 'could not check the QR with Razorpay; the webhook or the sweep will catch it');
      }
    }
    const { provider_qr_id: _, ...out } = q;
    return out;
  });

  app.post('/api/v1/pos/upi-qr/:id/close', { config: { auth: 'sales.create' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const { rows: [q] } = await tx(a.businessId, c => c.query(
      `UPDATE upi_qr_requests SET status = 'closed' WHERE id = $1 AND status = 'open' RETURNING provider_qr_id`, [id]));
    if (!q) throw new AppError(409, 'QR_NOT_OPEN', 'This QR is already paid or closed. A paid QR can be used on a bill or refunded.');
    if (q.provider_qr_id) await ctx.razorpay.closeQr(q.provider_qr_id);
    return reply.code(204).send();
  });
}
