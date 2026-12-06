// Posting a sale: GST, gap-free number, stock out at average cost, tenders and one journal entry.
// Shared by the counter (POS) and online orders (posted when the order is packed).
// Posting rules: docs/ACCOUNTING.md §3.1. GST: docs/GST.md.
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { audit, type Db } from './db.ts';
import { AppError, notFound } from './http.ts';
import { checkLimit, type Staff } from './auth.ts';
import { computeGst, fyOf } from './gst.ts';
import { ACC, mainLocation, moveStock, nextNumber, postJournal, releaseOrder, reverseJournal } from './posting.ts';

export const TENDERS = ['cash', 'upi', 'card', 'upi_qr', 'credit', 'store_credit', 'advance', 'exchange'];
const TENDER_ACCOUNT: Record<string, string> = {
  cash: ACC.cash, upi: ACC.bank, card: ACC.cardClearing,
  upi_qr: ACC.customerAdvances, // already booked to Razorpay clearing / advances when the QR was paid
  credit: ACC.receivable, store_credit: ACC.customerAdvances, advance: ACC.customerAdvances, exchange: ACC.customerAdvances,
};
const PARTY_TENDERS = new Set(['credit', 'store_credit', 'advance']);
const MONEY_TENDERS = new Set(['cash', 'upi', 'card']); // recorded as payment rows

export type Tender = { method: string; amountPaise: number; reference?: string; qrRequestId?: string };
export type SaleLine = { variantId: string; qty: string; unitPricePaise?: number; discountPaise?: number };

export const docNumber = async (c: Db, businessId: string, prefix: string) => {
  const fy = fyOf();
  return `${prefix}/${fy}/${String(await nextNumber(c, businessId, `${prefix}:${fy}`)).padStart(6, '0')}`;
};

/** What a party owes us (receivable), what we owe them (payable) and their store credit (advance). */
export async function partyBalances(c: Db, partyId: string) {
  const { rows: [b] } = await c.query(
    `SELECT coalesce(sum(l.debit_paise - l.credit_paise) FILTER (WHERE a.code = '1300'), 0)::bigint AS receivable,
            coalesce(sum(l.credit_paise - l.debit_paise) FILTER (WHERE a.code = '2100'), 0)::bigint AS payable,
            coalesce(sum(l.credit_paise - l.debit_paise) FILTER (WHERE a.code = '2300'), 0)::bigint AS advance
     FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.party_id = $1`, [partyId]);
  return b as { receivable: number; payable: number; advance: number };
}

export async function postInvoice(c: Db, s: {
  businessId: string; userId: string; channel: 'pos' | 'online'; counter?: { id: string; code: string };
  cashSessionId?: string; partyId?: string | null; orderId?: string; billDiscountPaise?: number;
  lines: SaleLine[]; tenders: Tender[];
  exchangeCreditPaise?: number; // value of goods returned in the same exchange, used first
  staff?: { req: FastifyRequest; actor: Staff }; // counter sales: price, discount and credit rules apply
}) {
  const { rows: [biz] } = await c.query('SELECT gst_scheme, settings FROM businesses WHERE id = $1', [s.businessId]);
  const ids = [...new Set(s.lines.map(l => l.variantId))];
  const { rows } = await c.query(
    `SELECT v.id, v.price_paise, v.option_values, p.name, p.hsn_code, p.tax_rate_bps
     FROM product_variants v JOIN products p ON p.id = v.product_id
     WHERE v.id = ANY($1::uuid[]) AND v.archived_at IS NULL AND p.archived_at IS NULL`, [ids]);
  const variants = new Map(rows.map(v => [v.id as string, v]));
  if (variants.size !== ids.length) throw new AppError(409, 'ITEM_UNAVAILABLE', 'Some items are not available');
  const v = (id: string) => variants.get(id)!;

  const gst = computeGst(s.lines.map(l => ({
    unitPricePaise: l.unitPricePaise ?? v(l.variantId).price_paise, qty: l.qty, discountPaise: l.discountPaise, rateBps: v(l.variantId).tax_rate_bps,
  })), { billDiscountPaise: s.billDiscountPaise, noTax: biz.gst_scheme === 'composition', roundToRupee: s.channel === 'pos' });

  const tenders = s.exchangeCreditPaise
    ? [{ method: 'exchange', amountPaise: Math.min(s.exchangeCreditPaise, gst.totalPaise) }, ...s.tenders]
    : s.tenders;

  if (s.staff) {
    const { req, actor } = s.staff;
    if (s.lines.some(l => l.unitPricePaise !== undefined && l.unitPricePaise !== v(l.variantId).price_paise) && !actor.permissions.has('sales.price_override')) {
      throw new AppError(403, 'PERMISSION_DENIED', 'You need the "sales.price_override" permission to change prices', { permission: 'sales.price_override' });
    }
    if (gst.discountPaise > 0) await checkLimit(c, req, actor, 'sales.discount', Math.round(gst.discountPaise * 10000 / gst.subtotalPaise) / 100);
    if (tenders.some(t => t.method === 'credit') && !actor.permissions.has('sales.credit')) {
      throw new AppError(403, 'PERMISSION_DENIED', 'You need the "sales.credit" permission to sell on credit', { permission: 'sales.credit' });
    }
  }

  const paid = tenders.reduce((x, t) => x + t.amountPaise, 0);
  if (paid !== gst.totalPaise) {
    throw new AppError(400, 'TENDER_MISMATCH', `Payments add up to ₹${paid / 100} but the bill is ₹${gst.totalPaise / 100}`, { total_paise: gst.totalPaise });
  }
  const tenderSum = (m: string) => tenders.filter(t => t.method === m).reduce((x, t) => x + t.amountPaise, 0);
  if (tenders.some(t => PARTY_TENDERS.has(t.method)) && !s.partyId) throw new AppError(400, 'CUSTOMER_REQUIRED', 'Pick a customer for credit or store-credit payments');
  let party = null;
  if (s.partyId) {
    ({ rows: [party] } = await c.query('SELECT id, name, phone, gstin, state_code, credit_limit_paise FROM parties WHERE id = $1 FOR UPDATE', [s.partyId]));
    if (!party) throw notFound('Customer');
    const credit = tenderSum('credit'), storeCredit = tenderSum('store_credit');
    if (credit || storeCredit) {
      const bal = await partyBalances(c, s.partyId);
      if (credit && party.credit_limit_paise !== null && bal.receivable + credit > party.credit_limit_paise) {
        throw new AppError(409, 'CREDIT_LIMIT_EXCEEDED', `This would take the customer over their ₹${party.credit_limit_paise / 100} credit limit`, { receivable_paise: bal.receivable });
      }
      if (storeCredit > bal.advance) throw new AppError(409, 'STORE_CREDIT_INSUFFICIENT', `The customer has ₹${bal.advance / 100} store credit`);
    }
  }

  const invoiceId = randomUUID();
  const number = await docNumber(c, s.businessId, s.channel === 'pos' ? s.counter!.code : 'WEB');
  const locationId = await mainLocation(c);
  await c.query(
    `INSERT INTO sales_invoices (id, business_id, location_id, counter_id, cash_session_id, number, channel, doc_type, party_id,
       customer_snapshot, subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
       total_paise, credit_paise, balance_paise, order_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $19, $20, $21)`,
    [invoiceId, s.businessId, locationId, s.counter?.id ?? null, s.cashSessionId ?? null, number, s.channel,
      biz.gst_scheme === 'composition' ? 'bill_of_supply' : 'tax_invoice', s.partyId ?? null,
      party && { name: party.name, phone: party.phone, gstin: party.gstin, state_code: party.state_code },
      gst.subtotalPaise, gst.discountPaise, gst.taxablePaise, gst.cgstPaise, gst.sgstPaise, gst.igstPaise, gst.roundOffPaise,
      gst.totalPaise, tenderSum('credit'), s.orderId ?? null, s.userId]);

  if (s.orderId) await releaseOrder(c, s.orderId); // the reserved units now leave as a sale
  const allowNegative = s.channel === 'pos' && biz.settings?.pos_allow_negative_stock !== false;
  let cogs = 0;
  const lineRows = [];
  for (const [i, l] of s.lines.entries()) {
    const variant = v(l.variantId), g = gst.lines[i];
    const m = await moveStock(c, {
      businessId: s.businessId, variantId: l.variantId, locationId, qty: `-${l.qty}`, type: 'SALE_OUT',
      refType: 'sales_invoice', refId: invoiceId, userId: s.userId, allowNegative,
    });
    cogs += m.valuePaise;
    const options = Object.values(variant.option_values as Record<string, string>);
    lineRows.push({
      variant_id: l.variantId, description: [variant.name, ...options].join(' / '), hsn: variant.hsn_code, qty: l.qty,
      price: l.unitPricePaise ?? variant.price_paise, discount: g.discountPaise, taxable: g.taxablePaise, rate: g.rateBps,
      cgst: g.cgstPaise, sgst: g.sgstPaise, igst: g.igstPaise, total: g.totalPaise, cost: m.unitCostPaise,
    });
  }
  await c.query(
    `INSERT INTO sales_invoice_lines (business_id, invoice_id, variant_id, description, hsn_code, qty, unit_price_paise, discount_paise,
       taxable_paise, tax_rate_bps, cgst_paise, sgst_paise, igst_paise, total_paise, unit_cost_paise)
     SELECT $1, $2, l.variant_id, l.description, l.hsn, l.qty, l.price, l.discount, l.taxable, l.rate, l.cgst, l.sgst, l.igst, l.total, l.cost
     FROM jsonb_to_recordset($3::jsonb) AS l(variant_id uuid, description text, hsn text, qty numeric, price bigint, discount bigint,
       taxable bigint, rate int, cgst bigint, sgst bigint, igst bigint, total bigint, cost numeric)`,
    [s.businessId, invoiceId, JSON.stringify(lineRows)]);

  const entryId = await postJournal(c, {
    businessId: s.businessId, sourceType: 'sales_invoice', sourceId: invoiceId, narration: `Sale ${number}`, userId: s.userId,
    lines: [
      ...tenders.map(t => ({ account: TENDER_ACCOUNT[t.method], debit: t.amountPaise, partyId: PARTY_TENDERS.has(t.method) ? s.partyId : null })),
      { account: ACC.sales, credit: gst.taxablePaise },
      { account: ACC.gstOutCgst, credit: gst.cgstPaise }, { account: ACC.gstOutSgst, credit: gst.sgstPaise }, { account: ACC.gstOutIgst, credit: gst.igstPaise },
      gst.roundOffPaise > 0 ? { account: ACC.rounding, credit: gst.roundOffPaise } : { account: ACC.rounding, debit: -gst.roundOffPaise },
      { account: ACC.cogs, debit: cogs }, { account: ACC.inventory, credit: cogs },
    ],
  });
  await c.query('UPDATE sales_invoices SET journal_entry_id = $2 WHERE id = $1', [invoiceId, entryId]);

  for (const t of tenders as Tender[]) {
    if (MONEY_TENDERS.has(t.method)) {
      await c.query(
        `INSERT INTO payments (business_id, direction, method, amount_paise, party_id, invoice_id, cash_session_id, note, journal_entry_id, created_by)
         VALUES ($1, 'in', $2, $3, $4, $5, $6, $7, $8, $9)`,
        [s.businessId, t.method, t.amountPaise, s.partyId ?? null, invoiceId, s.cashSessionId ?? null, t.reference ?? null, entryId, s.userId]);
    } else if (t.method === 'upi_qr') {
      const r = await c.query(
        `UPDATE payments p SET invoice_id = $1, cash_session_id = $2 FROM upi_qr_requests q
         WHERE q.id = $3 AND q.payment_id = p.id AND p.invoice_id IS NULL AND p.status = 'succeeded' AND p.amount_paise = $4 RETURNING p.id`,
        [invoiceId, s.cashSessionId ?? null, t.qrRequestId ?? null, t.amountPaise]);
      if (!r.rowCount) throw new AppError(409, 'UPI_NOT_RECEIVED', 'That UPI payment has not arrived yet, or was already used');
    }
  }

  if (s.channel === 'pos') {
    // One alert when an item drops to or below its reorder level (not on every later sale).
    const sold = Object.entries(s.lines.reduce((m, l) => ({ ...m, [l.variantId]: (m[l.variantId] ?? 0) + Number(l.qty) }), {} as Record<string, number>))
      .map(([variant_id, qty]) => ({ variant_id, qty }));
    await c.query(
      `INSERT INTO notifications (business_id, type, title, data)
       SELECT $1, 'low_stock', p.name || ' is running low', jsonb_build_object('variant_id', v.id, 'available', (s.on_hand - s.reserved)::text)
       FROM jsonb_to_recordset($2::jsonb) AS x(variant_id uuid, qty numeric)
       JOIN product_variants v ON v.id = x.variant_id JOIN products p ON p.id = v.product_id
       JOIN stock_levels s ON s.variant_id = v.id AND s.location_id = $3
       WHERE v.reorder_level > 0 AND s.on_hand - s.reserved <= v.reorder_level AND s.on_hand - s.reserved + x.qty > v.reorder_level`,
      [s.businessId, JSON.stringify(sold), locationId]);
  }
  return loadInvoice(c, invoiceId);
}

export async function loadInvoice(c: Db, id: string) {
  const { rows: [inv] } = await c.query(
    `SELECT id, number, invoice_date, channel, doc_type, status, party_id, customer_snapshot, counter_id, cash_session_id, order_id,
       subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise,
       credit_paise, balance_paise, void_reason, created_by, created_at
     FROM sales_invoices WHERE id = $1`, [id]);
  if (!inv) throw notFound('Invoice');
  const lines = (await c.query(
    `SELECT id, variant_id, description, hsn_code, qty::text, unit_price_paise, discount_paise, taxable_paise, tax_rate_bps,
       cgst_paise, sgst_paise, igst_paise, total_paise FROM sales_invoice_lines WHERE invoice_id = $1 ORDER BY id`, [id])).rows;
  const payments = (await c.query(
    `SELECT id, method, amount_paise, status, note FROM payments WHERE invoice_id = $1 AND direction = 'in' ORDER BY received_at`, [id])).rows;
  return { ...inv, lines, payments };
}

/** Undo a counter bill during the same shift: mirror journal, stock back, payments voided. */
export async function voidInvoice(c: Db, invoiceId: string, actor: Staff, reason: string) {
  const { rows: [inv] } = await c.query(
    `SELECT i.id, i.number, i.status, i.channel, i.journal_entry_id, i.credit_paise, i.balance_paise, s.status AS session_status
     FROM sales_invoices i LEFT JOIN cash_sessions s ON s.id = i.cash_session_id WHERE i.id = $1 FOR UPDATE OF i`, [invoiceId]);
  if (!inv) throw notFound('Invoice');
  if (inv.status !== 'posted') throw new AppError(409, 'ALREADY_VOID', 'This bill is already void');
  if (inv.channel !== 'pos' || inv.session_status !== 'open') {
    throw new AppError(409, 'VOID_NOT_ALLOWED', 'A bill can only be voided during the shift it was made in. Make a return instead.');
  }
  const { rowCount: returned } = await c.query('SELECT 1 FROM credit_notes WHERE invoice_id = $1', [invoiceId]);
  if (returned || inv.balance_paise !== inv.credit_paise) {
    throw new AppError(409, 'VOID_NOT_ALLOWED', 'This bill already has returns or payments against it. Make a return instead.');
  }
  await reverseJournal(c, inv.journal_entry_id, `Void ${inv.number}: ${reason}`, actor.userId);
  const { rows: lines } = await c.query('SELECT variant_id, qty::text, unit_cost_paise FROM sales_invoice_lines WHERE invoice_id = $1', [invoiceId]);
  const locationId = await mainLocation(c);
  for (const l of lines) {
    await moveStock(c, {
      businessId: actor.businessId, variantId: l.variant_id, locationId, qty: l.qty, type: 'VOID_REVERSAL',
      unitCostPaise: l.unit_cost_paise, refType: 'sales_invoice', refId: invoiceId, userId: actor.userId, allowNegative: true,
    });
  }
  await c.query(`UPDATE payments SET status = 'void' WHERE invoice_id = $1 AND method <> 'upi_qr'`, [invoiceId]);
  // A UPI QR payment is real money: it goes back to being unapplied, so it can be used or refunded.
  await c.query(`UPDATE payments SET invoice_id = NULL, cash_session_id = NULL WHERE invoice_id = $1 AND method = 'upi_qr'`, [invoiceId]);
  await c.query(
    `UPDATE sales_invoices SET status = 'void', void_reason = $2, voided_by = $3, voided_at = now(), balance_paise = 0 WHERE id = $1`,
    [invoiceId, reason, actor.userId]);
  await audit(c, { businessId: actor.businessId, userId: actor.userId, action: 'sales.voided', entityType: 'sales_invoice', entityId: invoiceId, data: { reason } });
}
