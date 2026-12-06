// Reports are queries over the journal and documents (docs/ACCOUNTING.md §5, docs/GST.md §8).
// Tabular reports accept ?format=csv for spreadsheet export.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { todayIST, tx } from '../core/db.ts';
import { S } from '../core/http.ts';
import { staff } from '../core/auth.ts';

const date = { type: 'string', format: 'date' };
const range = S.obj({ from: date, to: date, format: { enum: ['json', 'csv'] } });
type Range = { from?: string; to?: string; format?: string };
const period = (q: Range) => ({ from: q.from ?? `${todayIST().slice(0, 8)}01`, to: q.to ?? todayIST() });

function csv(rows: Record<string, unknown>[]) {
  if (!rows.length) return '';
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const keys = Object.keys(rows[0]);
  return [keys.join(','), ...rows.map(r => keys.map(k => cell(r[k])).join(','))].join('\n');
}
function table(reply: FastifyReply, format: string | undefined, name: string, rows: Record<string, unknown>[], extra: object = {}) {
  if (format === 'csv') return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}.csv"`).send(csv(rows));
  return reply.send({ ...extra, rows });
}

export function reportRoutes(app: FastifyInstance) {
  app.get('/api/v1/reports/trial-balance', { config: { auth: 'accounting.view' }, schema: { querystring: S.obj({ as_of: date, format: { enum: ['json', 'csv'] } }) } }, async (req, reply) => {
    const a = staff(req);
    const q = req.query as { as_of?: string; format?: string };
    const asOf = q.as_of ?? todayIST();
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT a.code, a.name, a.type, coalesce(t.debit, 0)::bigint AS debit_paise, coalesce(t.credit, 0)::bigint AS credit_paise
       FROM accounts a LEFT JOIN (
         SELECT l.account_id, sum(l.debit_paise) AS debit, sum(l.credit_paise) AS credit
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.entry_date <= $1 GROUP BY 1) t ON t.account_id = a.id
       WHERE t.account_id IS NOT NULL ORDER BY a.code`, [asOf]));
    const sum = (k: string) => rows.reduce((s, r) => s + r[k], 0);
    return table(reply, q.format, 'trial-balance', rows, { as_of: asOf, total_debit_paise: sum('debit_paise'), total_credit_paise: sum('credit_paise') });
  });

  app.get('/api/v1/reports/pnl', { config: { auth: 'reports.profit' }, schema: { querystring: range } }, async req => {
    const a = staff(req);
    const { from, to } = period(req.query as Range);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT a.code, a.name, a.type,
         CASE WHEN a.type = 'income' THEN sum(l.credit_paise - l.debit_paise) ELSE sum(l.debit_paise - l.credit_paise) END::bigint AS amount_paise
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       WHERE a.type IN ('income', 'expense') AND e.entry_date BETWEEN $1 AND $2 GROUP BY a.id ORDER BY a.code`, [from, to]));
    const amt = (code: string) => rows.find(r => r.code === code)?.amount_paise ?? 0;
    const income = rows.filter(r => r.type === 'income'), expenses = rows.filter(r => r.type === 'expense');
    const total = (rs: { amount_paise: number }[]) => rs.reduce((s, r) => s + r.amount_paise, 0);
    return {
      from, to, income, expenses,
      net_sales_paise: amt('4100') + amt('4110'), // 4110 is a contra-income (negative)
      gross_profit_paise: amt('4100') + amt('4110') - amt('5100'),
      net_profit_paise: total(income) - total(expenses),
    };
  });

  app.get('/api/v1/reports/balance-sheet', { config: { auth: 'reports.profit' }, schema: { querystring: S.obj({ as_of: date }) } }, async req => {
    const a = staff(req);
    const asOf = (req.query as { as_of?: string }).as_of ?? todayIST();
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT a.code, a.name, a.type, sum(l.debit_paise - l.credit_paise)::bigint AS debit_balance
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       WHERE e.entry_date <= $1 GROUP BY a.id ORDER BY a.code`, [asOf]));
    const pick = (t: string, sign: number) => rows.filter(r => r.type === t && r.debit_balance !== 0).map(r => ({ code: r.code, name: r.name, amount_paise: sign * r.debit_balance }));
    const sum = (rs: { amount_paise: number }[]) => rs.reduce((s, r) => s + r.amount_paise, 0);
    const assets = pick('asset', 1), liabilities = pick('liability', -1), equity = pick('equity', -1);
    // Profit not yet moved anywhere: income minus expenses to date (retained earnings).
    const earnings = -rows.filter(r => r.type === 'income' || r.type === 'expense').reduce((s, r) => s + r.debit_balance, 0);
    return {
      as_of: asOf, assets, liabilities, equity, retained_earnings_paise: earnings,
      total_assets_paise: sum(assets), total_liabilities_and_equity_paise: sum(liabilities) + sum(equity) + earnings,
    };
  });

  // Any account's book with running balance: cash book (1100), bank book (1200), etc.
  app.get('/api/v1/reports/ledger', {
    config: { auth: 'accounting.view' },
    schema: { querystring: { ...range, properties: { ...range.properties, account: S.str(4, 4, '^\\d{4}$') }, required: ['account'] } },
  }, async (req, reply) => {
    const a = staff(req);
    const q = req.query as Range & { account: string };
    const { from, to } = period(q);
    const result = await tx(a.businessId, async c => {
      const { rows: [o] } = await c.query(
        `SELECT coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint AS opening FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE a.code = $1 AND e.entry_date < $2`, [q.account, from]);
      const { rows } = await c.query(
        `SELECT e.entry_date, e.source_type, e.narration, l.debit_paise, l.credit_paise,
           ($4 + sum(l.debit_paise - l.credit_paise) OVER (ORDER BY e.entry_date, e.created_at, l.id))::bigint AS balance_paise
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
         WHERE a.code = $1 AND e.entry_date BETWEEN $2 AND $3 ORDER BY e.entry_date, e.created_at, l.id`, [q.account, from, to, o.opening]);
      return { opening: o.opening as number, rows };
    });
    return table(reply, q.format, `ledger-${q.account}`, result.rows, { account: q.account, from, to, opening_balance_paise: result.opening });
  });

  app.get('/api/v1/reports/ageing', {
    config: { auth: 'accounting.view' },
    schema: { querystring: S.obj({ type: { enum: ['receivable', 'payable'] }, format: { enum: ['json', 'csv'] } }, ['type']) },
  }, async (req, reply) => {
    const a = staff(req);
    const q = req.query as { type: string; format?: string };
    const [tbl, num, dt] = q.type === 'receivable' ? ['sales_invoices', 'number', 'invoice_date'] : ['purchase_bills', 'supplier_invoice_no', 'bill_date'];
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT p.name AS party, d.${num} AS document, d.${dt} AS date, d.balance_paise, (current_date - d.${dt}) AS days,
         CASE WHEN current_date - d.${dt} <= 30 THEN '0-30' WHEN current_date - d.${dt} <= 60 THEN '31-60'
              WHEN current_date - d.${dt} <= 90 THEN '61-90' ELSE '90+' END AS bucket
       FROM ${tbl} d JOIN parties p ON p.id = d.party_id WHERE d.status = 'posted' AND d.balance_paise > 0 ORDER BY d.${dt}`));
    const buckets = Object.fromEntries(['0-30', '31-60', '61-90', '90+'].map(b => [b, rows.filter(r => r.bucket === b).reduce((s, r) => s + r.balance_paise, 0)]));
    return table(reply, q.format, `ageing-${q.type}`, rows, { type: q.type, buckets });
  });

  app.get('/api/v1/reports/sales', {
    config: { auth: 'reports.sales' },
    schema: { querystring: { ...range, properties: { ...range.properties, group: { enum: ['day', 'item', 'category', 'staff'] } } } },
  }, async (req, reply) => {
    const a = staff(req);
    const q = req.query as Range & { group?: string };
    const { from, to } = period(q);
    const key = {
      day: 'i.invoice_date::text', item: 'l.description', category: `coalesce(cat.name, 'Uncategorised')`, staff: `coalesce(u.name, 'Online')`,
    }[q.group ?? 'day'];
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT ${key} AS name, count(DISTINCT i.id)::int AS bills, sum(l.qty)::text AS qty, sum(l.total_paise)::bigint AS sales_paise,
         sum(l.taxable_paise)::bigint AS taxable_paise
       FROM sales_invoices i JOIN sales_invoice_lines l ON l.invoice_id = i.id
       JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
       LEFT JOIN categories cat ON cat.id = p.category_id LEFT JOIN users u ON u.id = i.created_by
       WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY ${q.group === 'day' || !q.group ? '1' : '4 DESC'}`, [from, to]));
    return table(reply, q.format, `sales-by-${q.group ?? 'day'}`, rows, { from, to });
  });

  app.get('/api/v1/reports/profit-by-item', { config: { auth: 'reports.profit' }, schema: { querystring: range } }, async (req, reply) => {
    const a = staff(req);
    const q = req.query as Range;
    const { from, to } = period(q);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT l.description AS item, sum(l.qty)::text AS qty, sum(l.taxable_paise)::bigint AS sales_ex_gst_paise,
         round(sum(l.qty * l.unit_cost_paise))::bigint AS cost_paise,
         (sum(l.taxable_paise) - round(sum(l.qty * l.unit_cost_paise)))::bigint AS profit_paise
       FROM sales_invoices i JOIN sales_invoice_lines l ON l.invoice_id = i.id
       WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 5 DESC`, [from, to]));
    return table(reply, q.format, 'profit-by-item', rows, { from, to, note: 'Before returns' });
  });

  app.get('/api/v1/reports/stock-valuation', { config: { auth: 'stock.view_cost' }, schema: { querystring: S.obj({ format: { enum: ['json', 'csv'] } }) } }, async (req, reply) => {
    const a = staff(req);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT p.name, v.sku, s.on_hand::text, s.avg_cost_paise::text, round(s.on_hand * s.avg_cost_paise)::bigint AS value_paise
       FROM stock_levels s JOIN product_variants v ON v.id = s.variant_id JOIN products p ON p.id = v.product_id
       WHERE s.on_hand <> 0 ORDER BY 5 DESC`));
    return table(reply, (req.query as Range).format, 'stock-valuation', rows, { total_value_paise: rows.reduce((s, r) => s + r.value_paise, 0) });
  });

  // GSTR-1 / GSTR-3B summaries. The CA files on the GST portal; this prepares the numbers.
  app.get('/api/v1/reports/gst', { config: { auth: 'reports.gst' }, schema: { querystring: range } }, async req => {
    const a = staff(req);
    const { from, to } = period(req.query as Range);
    return tx(a.businessId, async c => {
      const sums = `sum(x.taxable_paise)::bigint AS taxable_paise, sum(x.cgst_paise)::bigint AS cgst_paise,
        sum(x.sgst_paise)::bigint AS sgst_paise, sum(x.igst_paise)::bigint AS igst_paise`;
      const outward = (await c.query(
        `SELECT CASE WHEN i.customer_snapshot->>'gstin' IS NOT NULL THEN 'B2B' ELSE 'B2C' END AS kind, x.tax_rate_bps, ${sums}
         FROM sales_invoices i JOIN sales_invoice_lines x ON x.invoice_id = i.id
         WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY 1, 2`, [from, to])).rows;
      const creditNotes = (await c.query(
        `SELECT l.tax_rate_bps, ${sums} FROM credit_notes n JOIN credit_note_lines x ON x.credit_note_id = n.id
         JOIN sales_invoice_lines l ON l.id = x.invoice_line_id WHERE n.note_date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`, [from, to])).rows;
      const hsn = (await c.query(
        `SELECT coalesce(x.hsn_code, '') AS hsn_code, sum(x.qty)::text AS qty, ${sums}
         FROM sales_invoices i JOIN sales_invoice_lines x ON x.invoice_id = i.id
         WHERE i.status = 'posted' AND i.invoice_date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`, [from, to])).rows;
      const { rows: [itc] } = await c.query(
        `SELECT coalesce(sum(taxable_paise), 0)::bigint AS taxable_paise, coalesce(sum(cgst_paise), 0)::bigint AS cgst_paise,
           coalesce(sum(sgst_paise), 0)::bigint AS sgst_paise, coalesce(sum(igst_paise), 0)::bigint AS igst_paise
         FROM purchase_bills WHERE status = 'posted' AND bill_date BETWEEN $1 AND $2`, [from, to]);
      const head = (rs: Record<string, number>[], k: string) => rs.reduce((s, r) => s + Number(r[k]), 0);
      const net = Object.fromEntries(['cgst_paise', 'sgst_paise', 'igst_paise'].map(k => [k, head(outward, k) - head(creditNotes, k) - Number(itc[k])]));
      return { from, to, outward, credit_notes: creditNotes, hsn_summary: hsn, input_tax_credit: itc, net_payable: net, note: 'Confirm with your CA before filing' };
    });
  });

  // Per person: voids, big discounts, returns, overrides and cash differences (docs/STAFF_AND_PERMISSIONS.md §9).
  app.get('/api/v1/reports/exceptions', { config: { auth: 'audit.view' }, schema: { querystring: range } }, async (req, reply) => {
    const a = staff(req);
    const q = req.query as Range;
    const { from, to } = period(q);
    const { rows } = await tx(a.businessId, c => c.query(
      `WITH people AS (SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id)
       SELECT p.name,
         (SELECT count(*) FROM sales_invoices WHERE voided_by = p.id AND voided_at::date BETWEEN $1 AND $2)::int AS voids,
         (SELECT count(*) FROM sales_invoices WHERE created_by = p.id AND status = 'posted' AND invoice_date BETWEEN $1 AND $2
            AND subtotal_paise > 0 AND discount_paise * 100 > subtotal_paise * 5)::int AS discounts_over_5pct,
         (SELECT count(*) FROM credit_notes WHERE created_by = p.id AND note_date BETWEEN $1 AND $2)::int AS returns,
         (SELECT coalesce(sum(total_paise), 0) FROM credit_notes WHERE created_by = p.id AND note_date BETWEEN $1 AND $2)::bigint AS returns_paise,
         (SELECT count(*) FROM audit_logs WHERE user_id = p.id AND action = 'override.used' AND created_at::date BETWEEN $1 AND $2)::int AS overrides_used,
         (SELECT coalesce(sum(variance_paise), 0) FROM cash_sessions WHERE closed_by = p.id AND closed_at::date BETWEEN $1 AND $2)::bigint AS cash_variance_paise
       FROM people p ORDER BY p.name`, [from, to]));
    return table(reply, q.format, 'exceptions', rows, { from, to });
  });

  app.get('/api/v1/dashboard/today', { config: { auth: 'reports.sales' } }, async req => {
    const a = staff(req);
    return tx(a.businessId, async c => {
      const today = todayIST();
      const { rows: [s] } = await c.query(
        `SELECT count(*)::int AS bills, coalesce(sum(total_paise), 0)::bigint AS sales_paise
         FROM sales_invoices WHERE status = 'posted' AND invoice_date = $1`, [today]);
      const split = (await c.query(
        `SELECT method, sum(amount_paise)::bigint AS amount_paise FROM payments
         WHERE direction = 'in' AND status = 'succeeded' AND received_at >= $1::date AND received_at < $1::date + 1 GROUP BY 1`, [today])).rows;
      const top = (await c.query(
        `SELECT l.description, sum(l.qty)::text AS qty, sum(l.total_paise)::bigint AS sales_paise
         FROM sales_invoices i JOIN sales_invoice_lines l ON l.invoice_id = i.id
         WHERE i.status = 'posted' AND i.invoice_date = $1 GROUP BY 1 ORDER BY 3 DESC LIMIT 5`, [today])).rows;
      const { rows: [low] } = await c.query(
        `SELECT count(*)::int AS n FROM product_variants v JOIN stock_levels s ON s.variant_id = v.id
         WHERE v.archived_at IS NULL AND v.reorder_level > 0 AND s.on_hand - s.reserved <= v.reorder_level`);
      const { rows: [orders] } = await c.query(`SELECT count(*)::int AS n FROM orders WHERE status = 'placed'`);
      return {
        date: today, bills: s.bills, sales_paise: s.sales_paise, average_bill_paise: s.bills ? Math.round(s.sales_paise / s.bills) : 0,
        payment_split: split, top_items: top, low_stock_items: low.n, orders_to_pack: orders.n,
      };
    });
  });
}
