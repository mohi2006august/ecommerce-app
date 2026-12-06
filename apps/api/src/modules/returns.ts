// Returns (credit notes) and exchanges. Bills are never edited: a return reverses part of one.
// Posting: docs/ACCOUNTING.md §3.2. Flow: docs/POS.md §10.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.ts';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, idempotent, notFound, S } from '../core/http.ts';
import { checkLimit, staff, type Staff } from '../core/auth.ts';
import { qtyMilli } from '../core/gst.ts';
import { ACC, mainLocation, moveStock, postJournal } from '../core/posting.ts';
import { docNumber, postInvoice } from '../core/sales.ts';
import { refundPayment } from './payments.ts';
import { openShift, saleLines, tenders, toLines, toTenders } from './pos.ts';

const qty = S.str(1, 16, '^\\d{1,11}(\\.\\d{1,3})?$');
const returnLines = {
  type: 'array', minItems: 1, maxItems: 200,
  items: S.obj({ invoice_line_id: S.uuid, qty, restock: { type: 'boolean' } }, ['invoice_line_id', 'qty', 'restock']),
};
// Where the refund comes from. "original" = back to the Razorpay / UPI QR payment, via store credit.
const REFUND_ACCOUNT: Record<string, string> = {
  cash: ACC.cash, card: ACC.cardClearing, upi: ACC.bank, store_credit: ACC.customerAdvances, account: ACC.receivable,
  original: ACC.customerAdvances, exchange: ACC.customerAdvances,
};
type ReturnLine = { invoice_line_id: string; qty: string; restock: boolean };
const AMOUNTS = ['taxable_paise', 'cgst_paise', 'sgst_paise', 'igst_paise', 'total_paise'] as const;

async function postCreditNote(c: Db, req: FastifyRequest, a: Staff, r: {
  invoiceId: string; lines: ReturnLine[]; refundMethod: string; reason: string; cashSessionId?: string;
}) {
  const { rows: [inv] } = await c.query(
    `SELECT id, number, status, party_id, order_id FROM sales_invoices WHERE id = $1 FOR UPDATE`, [r.invoiceId]);
  if (!inv) throw notFound('Invoice');
  if (inv.status !== 'posted') throw new AppError(409, 'INVOICE_VOID', 'This bill was voided');
  const partyTender = ['store_credit', 'account'].includes(r.refundMethod);
  if (partyTender && !inv.party_id) throw new AppError(400, 'CUSTOMER_REQUIRED', 'This bill has no customer, so it can’t go to store credit or their account');

  // Each line: what's left to return; the last return of a line takes the exact remainder (no rounding drift).
  const { rows: sold } = await c.query(
    `SELECT l.id, l.variant_id, l.qty::text, l.unit_cost_paise, l.taxable_paise, l.cgst_paise, l.sgst_paise, l.igst_paise, l.total_paise,
       coalesce(sum(n.qty), 0)::text AS returned_qty,
       coalesce(sum(n.taxable_paise), 0)::bigint AS r_taxable_paise, coalesce(sum(n.cgst_paise), 0)::bigint AS r_cgst_paise,
       coalesce(sum(n.sgst_paise), 0)::bigint AS r_sgst_paise, coalesce(sum(n.igst_paise), 0)::bigint AS r_igst_paise,
       coalesce(sum(n.total_paise), 0)::bigint AS r_total_paise
     FROM sales_invoice_lines l LEFT JOIN credit_note_lines n ON n.invoice_line_id = l.id
     WHERE l.invoice_id = $1 GROUP BY l.id`, [r.invoiceId]);
  const byId = new Map(sold.map(l => [l.id as string, l]));
  const out = r.lines.map(x => {
    const l = byId.get(x.invoice_line_id);
    if (!l) throw notFound('Bill line');
    const left = qtyMilli(l.qty) - qtyMilli(l.returned_qty), want = qtyMilli(x.qty);
    if (want <= 0 || want > left) throw new AppError(409, 'RETURN_TOO_LARGE', 'You can’t return more than was sold on this bill');
    const share = (k: string) => (want === left ? l[k] - l[`r_${k}`] : Math.round(l[k] * want / qtyMilli(l.qty)));
    // The refund is exactly the price paid for these units; taxable value is what's left after the GST.
    const total = share('total_paise'), cgst = share('cgst_paise'), sgst = share('sgst_paise'), igst = share('igst_paise');
    const amt = { total_paise: total, cgst_paise: cgst, sgst_paise: sgst, igst_paise: igst, taxable_paise: total - cgst - sgst - igst };
    return { ...x, line: l, amt };
  });
  const sum = (k: (typeof AMOUNTS)[number]) => out.reduce((s, x) => s + x.amt[k], 0);
  const total = sum('total_paise');

  if (r.refundMethod === 'cash') await checkLimit(c, req, a, 'returns.refund_cash', total);
  let originalPaymentId: string | null = null;
  if (r.refundMethod === 'original') {
    const { rows: [p] } = await c.query(
      `SELECT p.id FROM payments p WHERE p.status = 'succeeded' AND p.direction = 'in' AND p.method IN ('razorpay', 'upi_qr')
         AND (p.invoice_id = $1 OR p.id = (SELECT payment_id FROM orders WHERE id = $2)) LIMIT 1`, [r.invoiceId, inv.order_id]);
    if (!p) throw new AppError(409, 'NO_ONLINE_PAYMENT', 'This bill wasn’t paid online. Refund it another way.');
    originalPaymentId = p.id;
  }

  const id = randomUUID();
  const number = await docNumber(c, a.businessId, 'CN');
  await c.query(
    `INSERT INTO credit_notes (id, business_id, invoice_id, number, party_id, reason, refund_method, taxable_paise, cgst_paise, sgst_paise,
       igst_paise, total_paise, cash_session_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [id, a.businessId, r.invoiceId, number, inv.party_id, r.reason, r.refundMethod, sum('taxable_paise'), sum('cgst_paise'), sum('sgst_paise'),
      sum('igst_paise'), total, r.refundMethod === 'cash' ? r.cashSessionId ?? null : null, a.userId]);
  const locationId = await mainLocation(c);
  let restocked = 0;
  for (const x of out) {
    await c.query(
      `INSERT INTO credit_note_lines (business_id, credit_note_id, invoice_line_id, qty, restock, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [a.businessId, id, x.invoice_line_id, x.qty, x.restock, x.amt.taxable_paise, x.amt.cgst_paise, x.amt.sgst_paise, x.amt.igst_paise, x.amt.total_paise]);
    if (x.restock) {
      const m = await moveStock(c, {
        businessId: a.businessId, variantId: x.line.variant_id, locationId, qty: x.qty, type: 'SALE_RETURN_IN',
        unitCostPaise: x.line.unit_cost_paise, refType: 'credit_note', refId: id, reason: r.reason, userId: a.userId, allowNegative: true,
      });
      restocked += m.valuePaise;
    }
  }
  const refundParty = ['store_credit', 'account', 'original'].includes(r.refundMethod) ? inv.party_id : null;
  const entryId = await postJournal(c, {
    businessId: a.businessId, sourceType: 'credit_note', sourceId: id, narration: `Return ${number} on ${inv.number}: ${r.reason}`, userId: a.userId,
    lines: [
      { account: ACC.salesReturns, debit: sum('taxable_paise') },
      { account: ACC.gstOutCgst, debit: sum('cgst_paise') }, { account: ACC.gstOutSgst, debit: sum('sgst_paise') }, { account: ACC.gstOutIgst, debit: sum('igst_paise') },
      { account: REFUND_ACCOUNT[r.refundMethod], credit: total, partyId: refundParty },
      { account: ACC.inventory, debit: restocked }, { account: ACC.cogs, credit: restocked },
    ],
  });
  await c.query('UPDATE credit_notes SET journal_entry_id = $2 WHERE id = $1', [id, entryId]);
  if (r.refundMethod === 'account') await c.query('UPDATE sales_invoices SET balance_paise = greatest(balance_paise - $2, 0) WHERE id = $1', [r.invoiceId, total]);
  if (['cash', 'card', 'upi'].includes(r.refundMethod)) {
    await c.query(
      `INSERT INTO payments (business_id, direction, method, amount_paise, party_id, invoice_id, cash_session_id, note, journal_entry_id, created_by)
       VALUES ($1, 'out', $2, $3, $4, $5, $6, $7, $8, $9)`,
      [a.businessId, r.refundMethod, total, inv.party_id, r.invoiceId, r.refundMethod === 'cash' ? r.cashSessionId ?? null : null, `Return ${number}`, entryId, a.userId]);
  }
  if (inv.order_id && sold.every(l => qtyMilli(l.qty) === qtyMilli(l.returned_qty) + out.filter(x => x.invoice_line_id === l.id).reduce((s, x) => s + qtyMilli(x.qty), 0))) {
    await c.query(`UPDATE orders SET status = 'returned' WHERE id = $1`, [inv.order_id]);
  }
  await audit(c, { businessId: a.businessId, userId: a.userId, action: 'sales.returned', entityType: 'credit_note', entityId: id, data: { invoice: inv.number, total_paise: total, refund_method: r.refundMethod } });
  return { id, number, total_paise: total, refund_method: r.refundMethod, originalPaymentId };
}

export function returnRoutes(app: FastifyInstance, ctx: Ctx) {
  app.post('/api/v1/credit-notes', {
    config: { auth: 'returns.create' },
    schema: {
      body: S.obj({
        invoice_id: S.uuid, lines: returnLines, reason: S.str(1, 300), counter_id: S.uuid,
        refund_method: { enum: ['cash', 'card', 'upi', 'store_credit', 'account', 'original'] },
      }, ['invoice_id', 'lines', 'reason', 'refund_method']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { invoice_id: string; lines: ReturnLine[]; reason: string; refund_method: string; counter_id?: string };
    const result = await idempotent(req, a.businessId, a.userId, async () => {
      const cn = await tx(a.businessId, async c => {
        let cashSessionId: string | undefined;
        if (b.refund_method === 'cash') {
          if (!b.counter_id) throw new AppError(400, 'VALIDATION_FAILED', 'Cash refunds need counter_id');
          cashSessionId = (await openShift(c, b.counter_id)).session_id;
        }
        return postCreditNote(c, req, a, { invoiceId: b.invoice_id, lines: b.lines, refundMethod: b.refund_method, reason: b.reason, cashSessionId });
      });
      let refund: { refund_id?: string; error?: string } | null = null;
      if (cn.originalPaymentId) {
        // If Razorpay refuses, the amount stays with the customer as store credit and can be retried.
        refund = await refundPayment(ctx, a.businessId, cn.originalPaymentId, `Return ${cn.number}`, a.userId, { amount: cn.total_paise, creditNoteId: cn.id })
          .then(id => ({ refund_id: id }), (e: Error) => ({ error: e.message }));
      }
      return { id: cn.id, number: cn.number, total_paise: cn.total_paise, refund_method: cn.refund_method, refund };
    });
    return reply.code(201).send(result);
  });

  app.get('/api/v1/credit-notes/:id', { config: { auth: 'sales.view' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    return tx(a.businessId, async c => {
      const { rows: [cn] } = await c.query(
        `SELECT n.id, n.number, n.note_date, n.invoice_id, i.number AS invoice_number, n.party_id, n.reason, n.refund_method,
           n.taxable_paise, n.cgst_paise, n.sgst_paise, n.igst_paise, n.total_paise, n.created_at
         FROM credit_notes n JOIN sales_invoices i ON i.id = n.invoice_id WHERE n.id = $1`, [(req.params as { id: string }).id]);
      if (!cn) throw notFound('Credit note');
      const lines = (await c.query(
        `SELECT n.qty::text, n.restock, l.description, l.hsn_code, n.taxable_paise, n.cgst_paise, n.sgst_paise, n.igst_paise, n.total_paise
         FROM credit_note_lines n JOIN sales_invoice_lines l ON l.id = n.invoice_line_id WHERE n.credit_note_id = $1`, [cn.id])).rows;
      return { ...cn, lines };
    });
  });

  // Return some items and take others in one go; the customer pays or gets back only the difference.
  app.post('/api/v1/exchanges', {
    config: { auth: 'returns.create' },
    schema: {
      body: S.obj({
        invoice_id: S.uuid, counter_id: S.uuid, return_lines: returnLines, new_lines: saleLines, reason: S.str(1, 300),
        party_id: S.uuid, tenders: tenders(0),
      }, ['invoice_id', 'counter_id', 'return_lines', 'new_lines', 'reason']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as {
      invoice_id: string; counter_id: string; return_lines: ReturnLine[]; new_lines: never[]; reason: string; party_id?: string;
      tenders?: { method: string; amount_paise: number }[];
    };
    const result = await idempotent(req, a.businessId, a.userId, () => tx(a.businessId, async c => {
      const counter = await openShift(c, b.counter_id);
      const cn = await postCreditNote(c, req, a, { invoiceId: b.invoice_id, lines: b.return_lines, refundMethod: 'exchange', reason: b.reason });
      const invoice = await postInvoice(c, {
        businessId: a.businessId, userId: a.userId, channel: 'pos', counter, cashSessionId: counter.session_id, partyId: b.party_id,
        lines: toLines(b.new_lines), tenders: toTenders(b.tenders ?? []), exchangeCreditPaise: cn.total_paise, staff: { req, actor: a },
      });
      const change = cn.total_paise - Math.min(cn.total_paise, invoice.total_paise);
      if (change > 0) {
        // Returned goods were worth more than the new ones: give the rest back in cash.
        await checkLimit(c, req, a, 'returns.refund_cash', change);
        const entryId = await postJournal(c, {
          businessId: a.businessId, sourceType: 'credit_note', sourceId: cn.id, narration: `Exchange change ${cn.number}`, userId: a.userId,
          lines: [{ account: ACC.customerAdvances, debit: change }, { account: ACC.cash, credit: change }],
        });
        await c.query(
          `INSERT INTO payments (business_id, direction, method, amount_paise, invoice_id, cash_session_id, note, journal_entry_id, created_by)
           VALUES ($1, 'out', 'cash', $2, $3, $4, $5, $6, $7)`,
          [a.businessId, change, b.invoice_id, counter.session_id, `Exchange ${cn.number}`, entryId, a.userId]);
      }
      return { credit_note: { id: cn.id, number: cn.number, total_paise: cn.total_paise }, invoice, cash_back_paise: change };
    }));
    return reply.code(201).send(result);
  });
}
