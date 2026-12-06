// Supplier bills: draft → post (stock in at cost, weighted average updated, journal) → cancel or return.
// Posting rules: docs/ACCOUNTING.md §3.3. Supplier bills are priced excluding GST.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, notFound, S } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { computeGst, qtyMilli } from '../core/gst.ts';
import { ACC, mainLocation, moveStock, postJournal, reverseJournal } from '../core/posting.ts';

const paise = S.int(0, 1_000_000_000_00);
const qty = S.str(1, 16, '^\\d{1,11}(\\.\\d{1,3})?$');

function canSee(req: FastifyRequest) {
  const a = staff(req);
  if (!a.permissions.has('purchases.create') && !a.permissions.has('purchases.post')) {
    throw new AppError(403, 'PERMISSION_DENIED', 'You need a purchases permission', { permission: 'purchases.create' });
  }
  return a;
}

/** Stock cost per unit: taxable value, or the full amount when GST can't be claimed back (composition). */
const unitCost = (l: { taxable_paise: number; total_paise: number; qty: string }, composition: boolean) =>
  (((composition ? l.total_paise : l.taxable_paise) * 1000) / qtyMilli(l.qty)).toFixed(4);

async function loadBill(c: Db, id: string) {
  const { rows: [bill] } = await c.query(
    `SELECT b.id, b.party_id, p.name AS supplier, b.supplier_invoice_no, b.bill_date, b.inter_state, b.taxable_paise, b.cgst_paise,
       b.sgst_paise, b.igst_paise, b.total_paise, b.balance_paise, b.status, b.posted_at, b.created_at
     FROM purchase_bills b JOIN parties p ON p.id = b.party_id WHERE b.id = $1`, [id]);
  if (!bill) throw notFound('Purchase bill');
  const { rows: lines } = await c.query(
    `SELECT id, variant_id, qty::text, returned_qty::text, unit_cost_paise, discount_paise, taxable_paise, tax_rate_bps,
       cgst_paise, sgst_paise, igst_paise, total_paise FROM purchase_bill_lines WHERE bill_id = $1 ORDER BY id`, [id]);
  return { ...bill, lines };
}

export function purchaseRoutes(app: FastifyInstance) {
  app.post('/api/v1/purchase-bills', {
    config: { auth: 'purchases.create' },
    schema: {
      body: S.obj({
        party_id: S.uuid, supplier_invoice_no: S.str(1, 50), bill_date: { type: 'string', format: 'date' },
        lines: {
          type: 'array', minItems: 1, maxItems: 500,
          items: S.obj({ variant_id: S.uuid, qty, unit_cost_paise: paise, discount_paise: paise, tax_rate_bps: S.int(0, 10000) }, ['variant_id', 'qty', 'unit_cost_paise']),
        },
      }, ['party_id', 'supplier_invoice_no', 'bill_date', 'lines']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as {
      party_id: string; supplier_invoice_no: string; bill_date: string;
      lines: { variant_id: string; qty: string; unit_cost_paise: number; discount_paise?: number; tax_rate_bps?: number }[];
    };
    const bill = await tx(a.businessId, async c => {
      const { rows: [party] } = await c.query(`SELECT state_code FROM parties WHERE id = $1 AND type IN ('supplier', 'both')`, [b.party_id]);
      if (!party) throw notFound('Supplier');
      const { rows: [biz] } = await c.query('SELECT state_code FROM businesses WHERE id = $1', [a.businessId]);
      const { rows: vs } = await c.query(
        `SELECT v.id, p.tax_rate_bps FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1::uuid[])`,
        [b.lines.map(l => l.variant_id)]);
      const rate = new Map(vs.map(v => [v.id as string, v.tax_rate_bps as number]));
      if (b.lines.some(l => !rate.has(l.variant_id))) throw notFound('Product variant');
      const interState = !!(party.state_code && biz.state_code && party.state_code !== biz.state_code);
      const gst = computeGst(b.lines.map(l => ({
        unitPricePaise: l.unit_cost_paise, qty: l.qty, discountPaise: l.discount_paise, rateBps: l.tax_rate_bps ?? rate.get(l.variant_id)!,
      })), { inclusive: false, interState });

      const id = randomUUID();
      await c.query(
        `INSERT INTO purchase_bills (id, business_id, location_id, party_id, supplier_invoice_no, bill_date, inter_state, taxable_paise,
           cgst_paise, sgst_paise, igst_paise, total_paise, balance_paise, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13)`,
        [id, a.businessId, await mainLocation(c), b.party_id, b.supplier_invoice_no, b.bill_date, interState, gst.taxablePaise,
          gst.cgstPaise, gst.sgstPaise, gst.igstPaise, gst.totalPaise, a.userId]);
      await c.query(
        `INSERT INTO purchase_bill_lines (business_id, bill_id, variant_id, qty, unit_cost_paise, discount_paise, taxable_paise, tax_rate_bps,
           cgst_paise, sgst_paise, igst_paise, total_paise)
         SELECT $1, $2, l.variant_id, l.qty, l.cost, l.discount, l.taxable, l.rate, l.cgst, l.sgst, l.igst, l.total
         FROM jsonb_to_recordset($3::jsonb) AS l(variant_id uuid, qty numeric, cost bigint, discount bigint, taxable bigint, rate int,
           cgst bigint, sgst bigint, igst bigint, total bigint)`,
        [a.businessId, id, JSON.stringify(b.lines.map((l, i) => {
          const g = gst.lines[i];
          return { variant_id: l.variant_id, qty: l.qty, cost: l.unit_cost_paise, discount: g.discountPaise, taxable: g.taxablePaise, rate: g.rateBps,
            cgst: g.cgstPaise, sgst: g.sgstPaise, igst: g.igstPaise, total: g.totalPaise };
        }))]);
      return loadBill(c, id);
    });
    return reply.code(201).send(bill);
  });

  app.get('/api/v1/purchase-bills', {
    config: { auth: 'staff' },
    schema: { querystring: S.obj({ status: { enum: ['draft', 'posted', 'cancelled'] }, party_id: S.uuid }) },
  }, async req => {
    const a = canSee(req);
    const q = req.query as { status?: string; party_id?: string };
    return { bills: (await tx(a.businessId, c => c.query(
      `SELECT b.id, p.name AS supplier, b.supplier_invoice_no, b.bill_date, b.total_paise, b.balance_paise, b.status
       FROM purchase_bills b JOIN parties p ON p.id = b.party_id
       WHERE ($1::text IS NULL OR b.status = $1) AND ($2::uuid IS NULL OR b.party_id = $2)
       ORDER BY b.created_at DESC LIMIT 200`, [q.status ?? null, q.party_id ?? null]))).rows };
  });

  app.get('/api/v1/purchase-bills/:id', { config: { auth: 'staff' }, schema: { params: S.idParam } }, async req => {
    const a = canSee(req);
    return tx(a.businessId, c => loadBill(c, (req.params as { id: string }).id));
  });

  // Posting brings the stock in. The response lists quantities for printing labels.
  app.post('/api/v1/purchase-bills/:id/post', { config: { auth: 'purchases.post' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      const { rows: [bill] } = await c.query(
        `SELECT b.status, b.party_id, b.taxable_paise, b.cgst_paise, b.sgst_paise, b.igst_paise, b.total_paise, b.supplier_invoice_no, b.location_id,
           (SELECT gst_scheme FROM businesses WHERE id = b.business_id) = 'composition' AS composition
         FROM purchase_bills b WHERE b.id = $1 FOR UPDATE`, [id]);
      if (!bill) throw notFound('Purchase bill');
      if (bill.status !== 'draft') throw new AppError(409, 'NOT_DRAFT', `This bill is already ${bill.status}`);
      const { rows: lines } = await c.query('SELECT variant_id, qty::text, taxable_paise, total_paise FROM purchase_bill_lines WHERE bill_id = $1', [id]);
      let value = 0;
      for (const l of lines) {
        const m = await moveStock(c, {
          businessId: a.businessId, variantId: l.variant_id, locationId: bill.location_id, qty: l.qty, type: 'PURCHASE_IN',
          unitCostPaise: unitCost(l, bill.composition), refType: 'purchase_bill', refId: id, userId: a.userId,
        });
        value += m.valuePaise;
      }
      const tax = bill.composition ? 0 : bill.cgst_paise + bill.sgst_paise + bill.igst_paise;
      const diff = bill.total_paise - tax - value; // paise lost to per-unit cost rounding
      const entryId = await postJournal(c, {
        businessId: a.businessId, sourceType: 'purchase_bill', sourceId: id, narration: `Purchase ${bill.supplier_invoice_no}`, userId: a.userId,
        lines: [
          { account: ACC.inventory, debit: value },
          ...(bill.composition ? [] : [
            { account: ACC.gstInCgst, debit: bill.cgst_paise }, { account: ACC.gstInSgst, debit: bill.sgst_paise }, { account: ACC.gstInIgst, debit: bill.igst_paise },
          ]),
          diff > 0 ? { account: ACC.rounding, debit: diff } : { account: ACC.rounding, credit: -diff },
          { account: ACC.payable, credit: bill.total_paise, partyId: bill.party_id },
        ],
      });
      await c.query(`UPDATE purchase_bills SET status = 'posted', posted_by = $2, posted_at = now(), journal_entry_id = $3 WHERE id = $1`, [id, a.userId, entryId]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'purchase.posted', entityType: 'purchase_bill', entityId: id, data: { total_paise: bill.total_paise } });
      return { ...(await loadBill(c, id)), labels: lines.map(l => ({ variant_id: l.variant_id, qty: l.qty })) };
    });
  });

  // Cancel = undo a mistaken bill. Only while unpaid and before any of its stock has been sold.
  app.post('/api/v1/purchase-bills/:id/cancel', { config: { auth: 'purchases.post' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      const { rows: [bill] } = await c.query(
        `SELECT b.status, b.balance_paise, b.total_paise, b.journal_entry_id, b.location_id,
           (SELECT gst_scheme FROM businesses WHERE id = b.business_id) = 'composition' AS composition
         FROM purchase_bills b WHERE b.id = $1 FOR UPDATE`, [id]);
      if (!bill) throw notFound('Purchase bill');
      if (bill.status === 'cancelled') throw new AppError(409, 'ALREADY_CANCELLED', 'This bill is already cancelled');
      if (bill.status === 'posted') {
        if (bill.balance_paise !== bill.total_paise) throw new AppError(409, 'BILL_PAID', 'This bill has payments. Make a purchase return instead.');
        const { rows: lines } = await c.query('SELECT variant_id, qty::text, returned_qty, taxable_paise, total_paise FROM purchase_bill_lines WHERE bill_id = $1', [id]);
        if (lines.some(l => Number(l.returned_qty) > 0)) throw new AppError(409, 'BILL_RETURNED', 'This bill has returns. Make another return instead.');
        for (const l of lines) {
          await moveStock(c, {
            businessId: a.businessId, variantId: l.variant_id, locationId: bill.location_id, qty: `-${l.qty}`, type: 'VOID_REVERSAL',
            unitCostPaise: unitCost(l, bill.composition), refType: 'purchase_bill', refId: id, userId: a.userId,
          });
        }
        await reverseJournal(c, bill.journal_entry_id, 'Purchase bill cancelled', a.userId);
      }
      await c.query(`UPDATE purchase_bills SET status = 'cancelled', balance_paise = 0 WHERE id = $1`, [id]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'purchase.cancelled', entityType: 'purchase_bill', entityId: id });
      return loadBill(c, id);
    });
  });

  // Return goods to the supplier: stock out at the bill's cost, payable and GST input reduced.
  app.post('/api/v1/purchase-bills/:id/returns', {
    config: { auth: 'purchases.post' },
    schema: {
      params: S.idParam,
      body: S.obj({ reason: S.str(1, 300), lines: { type: 'array', minItems: 1, items: S.obj({ line_id: S.uuid, qty }, ['line_id', 'qty']) } }, ['reason', 'lines']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const b = req.body as { reason: string; lines: { line_id: string; qty: string }[] };
    const result = await tx(a.businessId, async c => {
      const { rows: [bill] } = await c.query(
        `SELECT b.status, b.party_id, b.location_id, b.supplier_invoice_no,
           (SELECT gst_scheme FROM businesses WHERE id = b.business_id) = 'composition' AS composition
         FROM purchase_bills b WHERE b.id = $1 FOR UPDATE`, [id]);
      if (!bill) throw notFound('Purchase bill');
      if (bill.status !== 'posted') throw new AppError(409, 'NOT_POSTED', 'Only posted bills can have returns');
      const returnId = randomUUID();
      let value = 0, cgst = 0, sgst = 0, igst = 0;
      for (const r of b.lines) {
        const { rows: [l] } = await c.query(
          `UPDATE purchase_bill_lines SET returned_qty = returned_qty + $3::numeric WHERE id = $1 AND bill_id = $2 AND returned_qty + $3::numeric <= qty
           RETURNING variant_id, qty::text, taxable_paise, total_paise, cgst_paise, sgst_paise, igst_paise`, [r.line_id, id, r.qty]);
        if (!l) throw new AppError(409, 'RETURN_TOO_LARGE', 'You can’t return more than was bought on this bill');
        const m = await moveStock(c, {
          businessId: a.businessId, variantId: l.variant_id, locationId: bill.location_id, qty: `-${r.qty}`, type: 'PURCHASE_RETURN_OUT',
          unitCostPaise: unitCost(l, bill.composition), refType: 'purchase_return', refId: returnId, reason: b.reason, userId: a.userId,
        });
        value += m.valuePaise;
        if (!bill.composition) {
          const share = (n: number) => Math.round(n * qtyMilli(r.qty) / qtyMilli(l.qty));
          cgst += share(l.cgst_paise); sgst += share(l.sgst_paise); igst += share(l.igst_paise);
        }
      }
      const total = value + cgst + sgst + igst;
      await postJournal(c, {
        businessId: a.businessId, sourceType: 'purchase_return', sourceId: returnId, narration: `Return to supplier (${bill.supplier_invoice_no}): ${b.reason}`, userId: a.userId,
        lines: [
          { account: ACC.payable, debit: total, partyId: bill.party_id }, { account: ACC.inventory, credit: value },
          { account: ACC.gstInCgst, credit: cgst }, { account: ACC.gstInSgst, credit: sgst }, { account: ACC.gstInIgst, credit: igst },
        ],
      });
      await c.query('UPDATE purchase_bills SET balance_paise = greatest(balance_paise - $2, 0) WHERE id = $1', [id, total]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'purchase.returned', entityType: 'purchase_bill', entityId: id, data: { total_paise: total, reason: b.reason } });
      return { return_id: returnId, total_paise: total, bill: await loadBill(c, id) };
    });
    return reply.code(201).send(result);
  });
}
