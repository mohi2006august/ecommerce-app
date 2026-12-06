// The posting core: every stock change and every rupee goes through here, inside the caller's
// transaction. See docs/ACCOUNTING.md and docs/INVENTORY.md.
import { todayIST, type Db } from './db.ts';
import { AppError, notFound } from './http.ts';

// Default chart of accounts (docs/ACCOUNTING.md §2): [code, name, type, system]
const DEFAULT_ACCOUNTS: [string, string, string, boolean][] = [
  ['1100', 'Cash – Counter 1', 'asset', true], ['1110', 'Petty cash', 'asset', false], ['1200', 'Bank', 'asset', false],
  ['1250', 'Razorpay clearing', 'asset', true], ['1260', 'Card terminal clearing', 'asset', true],
  ['1300', 'Accounts receivable', 'asset', true], ['1400', 'Inventory', 'asset', true],
  ['1500', 'GST input – CGST', 'asset', true], ['1501', 'GST input – SGST', 'asset', true], ['1502', 'GST input – IGST', 'asset', true],
  ['1700', 'Fixed assets', 'asset', false],
  ['2100', 'Accounts payable', 'liability', true], ['2200', 'GST output – CGST', 'liability', true],
  ['2201', 'GST output – SGST', 'liability', true], ['2202', 'GST output – IGST', 'liability', true],
  ['2210', 'Cess payable', 'liability', true], ['2300', 'Customer advances & store credit', 'liability', true],
  ['2400', 'Loans', 'liability', false],
  ['3100', 'Owner’s capital', 'equity', false], ['3200', 'Owner’s drawings', 'equity', false],
  ['3300', 'Opening balance equity', 'equity', true], ['3900', 'Retained earnings', 'equity', true],
  ['4100', 'Sales', 'income', true], ['4110', 'Sales returns', 'income', true], ['4200', 'Delivery charges collected', 'income', false],
  ['4900', 'Other income', 'income', false], ['4950', 'Rounding differences', 'income', true],
  ['5100', 'Cost of goods sold', 'expense', true], ['5150', 'Stock shrinkage & write-offs', 'expense', true],
  ['5200', 'Rent', 'expense', false], ['5210', 'Salaries & wages', 'expense', false], ['5220', 'Electricity', 'expense', false],
  ['5230', 'Internet & phone', 'expense', false], ['5300', 'Payment gateway fees', 'expense', true],
  ['5400', 'Delivery & courier', 'expense', false], ['5500', 'Repairs & maintenance', 'expense', false],
  ['5600', 'Marketing', 'expense', false], ['5900', 'Miscellaneous', 'expense', false], ['5950', 'Cash short / over', 'expense', true],
];

export const ACC = {
  cash: '1100', pettyCash: '1110', bank: '1200', razorpayClearing: '1250', cardClearing: '1260', receivable: '1300',
  inventory: '1400', gstInCgst: '1500', gstInSgst: '1501', gstInIgst: '1502', payable: '2100',
  gstOutCgst: '2200', gstOutSgst: '2201', gstOutIgst: '2202', customerAdvances: '2300',
  capital: '3100', drawings: '3200', openingEquity: '3300', sales: '4100', salesReturns: '4110', rounding: '4950',
  cogs: '5100', shrinkage: '5150', gatewayFees: '5300', misc: '5900', cashShortOver: '5950',
};

/** Sub-ledger and tax accounts: only system documents may post to them, never manual journals. */
export const CONTROL_ACCOUNTS = new Set(['1250', '1260', '1300', '1400', '1500', '1501', '1502', '2100', '2200', '2201', '2202', '2210', '2300', '3900']);

export async function seedAccounts(c: Db, businessId: string) {
  await c.query(
    `INSERT INTO accounts (business_id, code, name, type, is_system)
     SELECT $1, a->>0, a->>1, a->>2, (a->>3)::boolean FROM jsonb_array_elements($2::jsonb) a`,
    [businessId, JSON.stringify(DEFAULT_ACCOUNTS)]);
}

export type Line = { account: string; debit?: number; credit?: number; partyId?: string | null };

/** Posts one balanced journal entry. The database also refuses unbalanced entries at commit. */
export async function postJournal(c: Db, e: {
  businessId: string; sourceType: string; sourceId: string; narration: string; userId?: string | null; lines: Line[]; date?: string;
}) {
  // Zero lines are dropped; a debit and credit on the same account are netted by the reports anyway.
  const lines = e.lines.map(l => ({ code: l.account, party_id: l.partyId ?? null, debit: l.debit ?? 0, credit: l.credit ?? 0 }))
    .filter(l => l.debit !== 0 || l.credit !== 0);
  const sum = (k: 'debit' | 'credit') => lines.reduce((s, l) => s + l[k], 0);
  const badLine = lines.some(l => !Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit)
    || l.debit < 0 || l.credit < 0 || (l.debit > 0) === (l.credit > 0));
  if (lines.length < 2 || badLine || sum('debit') !== sum('credit')) {
    throw new Error(`Invalid journal for ${e.sourceType} ${e.sourceId}: ${JSON.stringify(lines)}`);
  }

  const date = e.date ?? todayIST();
  const { rows: [b] } = await c.query('SELECT locked_until FROM businesses WHERE id = $1', [e.businessId]);
  if (b?.locked_until && date <= b.locked_until) {
    throw new AppError(409, 'PERIOD_LOCKED', `The books are locked up to ${b.locked_until}`);
  }
  const { rows: [entry] } = await c.query(
    'INSERT INTO journal_entries (business_id, entry_date, source_type, source_id, narration, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [e.businessId, date, e.sourceType, e.sourceId, e.narration, e.userId ?? null]);
  const r = await c.query(
    `INSERT INTO journal_lines (entry_id, business_id, account_id, party_id, debit_paise, credit_paise)
     SELECT $1, $2, a.id, l.party_id, l.debit, l.credit
     FROM jsonb_to_recordset($3::jsonb) AS l(code text, party_id uuid, debit bigint, credit bigint)
     JOIN accounts a ON a.business_id = $2 AND a.code = l.code`,
    [entry.id, e.businessId, JSON.stringify(lines)]);
  if (r.rowCount !== lines.length) throw new Error(`Unknown account code in journal for ${e.sourceType}`);
  return entry.id as string;
}

/** Posted entries are never edited; a mistake is undone with a mirror entry. */
export async function reverseJournal(c: Db, entryId: string, narration: string, userId?: string | null) {
  const { rows: [entry] } = await c.query(
    `INSERT INTO journal_entries (business_id, entry_date, source_type, source_id, narration, reversal_of, created_by)
     SELECT business_id, $4, source_type, source_id, $2, id, $3 FROM journal_entries WHERE id = $1 RETURNING id`,
    [entryId, narration, userId ?? null, todayIST()]);
  await c.query(
    `INSERT INTO journal_lines (entry_id, business_id, account_id, party_id, debit_paise, credit_paise)
     SELECT $1, business_id, account_id, party_id, credit_paise, debit_paise FROM journal_lines WHERE entry_id = $2`,
    [entry.id, entryId]);
  return entry.id as string;
}

/**
 * Records one stock movement and updates the cached level. A movement with a cost (receipts, and
 * reversals of receipts) recomputes the weighted average; others move at the current average.
 * Returns the movement's value in paise for the journal.
 */
export async function moveStock(c: Db, m: {
  businessId: string; variantId: string; locationId: string; qty: string; type: string;
  unitCostPaise?: number | string | null; refType: string; refId: string; reason?: string; userId?: string | null; allowNegative?: boolean;
}) {
  // Foreign keys skip row-level security, so confirm the variant belongs to this business.
  const { rowCount } = await c.query('SELECT 1 FROM product_variants WHERE id = $1', [m.variantId]);
  if (!rowCount) throw notFound('Product variant');
  await c.query('INSERT INTO stock_levels (business_id, variant_id, location_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [m.businessId, m.variantId, m.locationId]);
  const { rows: [lvl] } = await c.query(
    `UPDATE stock_levels SET
       on_hand = on_hand + $3::numeric,
       avg_cost_paise = CASE
         WHEN $4::numeric IS NULL THEN avg_cost_paise
         WHEN $3::numeric > 0 AND on_hand <= 0 THEN $4::numeric
         WHEN on_hand + $3::numeric <= 0 THEN avg_cost_paise
         ELSE round((on_hand * avg_cost_paise + $3::numeric * $4::numeric) / (on_hand + $3::numeric), 4) END
     WHERE variant_id = $1 AND location_id = $2
       AND ($5::boolean OR $3::numeric > 0 OR on_hand + $3::numeric >= reserved)
     RETURNING on_hand::text, avg_cost_paise::text, coalesce($4::numeric, avg_cost_paise) AS unit_cost,
       round(abs($3::numeric) * coalesce($4::numeric, avg_cost_paise))::bigint AS value_paise`,
    [m.variantId, m.locationId, m.qty, m.unitCostPaise ?? null, m.allowNegative ?? false]);
  if (!lvl) throw new AppError(409, 'STOCK_INSUFFICIENT', 'Not enough stock');
  await c.query(
    `INSERT INTO stock_movements (business_id, variant_id, location_id, qty, type, unit_cost_paise, ref_type, ref_id, reason, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [m.businessId, m.variantId, m.locationId, m.qty, m.type, lvl.unit_cost, m.refType, m.refId, m.reason ?? null, m.userId ?? null]);
  return {
    onHand: lvl.on_hand as string, avgCostPaise: lvl.avg_cost_paise as string,
    unitCostPaise: lvl.unit_cost as string, valuePaise: lvl.value_paise as number,
  };
}

/** Holds stock for an online order; fails rather than oversell. */
export async function reserve(c: Db, variantId: string, locationId: string, qty: string) {
  const r = await c.query(
    `UPDATE stock_levels SET reserved = reserved + $3::numeric
     WHERE variant_id = $1 AND location_id = $2 AND on_hand - reserved >= $3::numeric`, [variantId, locationId, qty]);
  if (!r.rowCount) throw new AppError(409, 'STOCK_INSUFFICIENT', 'Not enough stock', { variant_id: variantId });
}

export async function releaseOrder(c: Db, orderId: string) {
  await c.query(
    `UPDATE stock_levels s SET reserved = s.reserved - l.qty
     FROM (SELECT o.location_id, ol.variant_id, sum(ol.qty) AS qty
           FROM orders o JOIN order_lines ol ON ol.order_id = o.id WHERE o.id = $1 GROUP BY 1, 2) l
     WHERE s.variant_id = l.variant_id AND s.location_id = l.location_id`, [orderId]);
}

// shortcut: one location per business until multi-store (Phase 5)
export async function mainLocation(c: Db) {
  const { rows: [l] } = await c.query('SELECT id FROM locations ORDER BY created_at LIMIT 1');
  return l.id as string;
}

/** Gap-free document counter; the row lock is held until the caller's transaction ends. */
export async function nextNumber(c: Db, businessId: string, name: string) {
  const { rows: [r] } = await c.query(
    `INSERT INTO doc_counters (business_id, name) VALUES ($1, $2)
     ON CONFLICT (business_id, name) DO UPDATE SET next_value = doc_counters.next_value + 1
     RETURNING next_value`, [businessId, name]);
  return r.next_value as number;
}
