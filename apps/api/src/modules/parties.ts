// Customers and suppliers: balances, ledger statements, money received and paid. docs/ACCOUNTING.md §3
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, idempotent, notFound, S } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { ACC, postJournal } from '../core/posting.ts';
import { partyBalances } from '../core/sales.ts';

const paise = S.int(0, 1_000_000_000_00);
const fields = {
  type: { enum: ['customer', 'supplier', 'both'] }, name: S.str(1, 200), phone: S.str(10, 13, '^(\\+91)?[6-9]\\d{9}$'),
  email: S.email, gstin: S.str(15, 15, '^[0-9A-Z]{15}$'), state_code: S.str(2, 2, '^\\d{2}$'), address: S.str(0, 500), credit_limit_paise: paise,
};
export const METHOD_ACCOUNT: Record<string, string> = { cash: ACC.cash, upi: ACC.bank, bank: ACC.bank, card: ACC.cardClearing };
const normalisePhone = (p?: string) => (p ? `+91${p.slice(-10)}` : p);

const BALANCES = `
  coalesce(sum(l.debit_paise - l.credit_paise) FILTER (WHERE a.code = '1300'), 0)::bigint AS receivable_paise,
  coalesce(sum(l.credit_paise - l.debit_paise) FILTER (WHERE a.code = '2100'), 0)::bigint AS payable_paise,
  coalesce(sum(l.credit_paise - l.debit_paise) FILTER (WHERE a.code = '2300'), 0)::bigint AS store_credit_paise`;

/** Applies money to the oldest unpaid bills first, so ageing reports stay right. */
async function allocate(c: Db, table: 'sales_invoices' | 'purchase_bills', partyId: string, amount: number) {
  const { rows } = await c.query(
    `SELECT id, balance_paise FROM ${table} WHERE party_id = $1 AND balance_paise > 0 AND status = 'posted' ORDER BY created_at FOR UPDATE`, [partyId]);
  for (const r of rows) {
    if (amount <= 0) break;
    const take = Math.min(amount, r.balance_paise);
    await c.query(`UPDATE ${table} SET balance_paise = balance_paise - $2 WHERE id = $1`, [r.id, take]);
    amount -= take;
  }
}

export function partyRoutes(app: FastifyInstance) {
  app.get('/api/v1/parties', {
    config: { auth: 'parties.view' },
    schema: { querystring: S.obj({ type: { enum: ['customer', 'supplier'] }, q: S.str(1, 100) }) },
  }, async req => {
    const a = staff(req);
    const q = req.query as { type?: string; q?: string };
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT p.id, p.type, p.name, p.phone, p.email, p.gstin, p.state_code, p.credit_limit_paise, b.*
       FROM parties p LEFT JOIN LATERAL (
         SELECT ${BALANCES} FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.party_id = p.id) b ON true
       WHERE ($1::text IS NULL OR p.type IN ($1, 'both'))
         AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%' OR p.phone LIKE '%' || $2 || '%')
       ORDER BY p.name LIMIT 200`, [q.type ?? null, q.q ?? null]));
    return { parties: rows };
  });

  app.post('/api/v1/parties', {
    config: { auth: 'parties.edit' },
    schema: { body: S.obj({ ...fields, opening_balance_paise: S.int(-1_000_000_000_00, 1_000_000_000_00) }, ['type', 'name']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as Record<string, any>;
    if (b.credit_limit_paise !== undefined && !a.permissions.has('parties.credit_limit')) {
      throw new AppError(403, 'PERMISSION_DENIED', 'You need the "parties.credit_limit" permission', { permission: 'parties.credit_limit' });
    }
    const party = await tx(a.businessId, async c => {
      const { rows: [p] } = await c.query(
        `INSERT INTO parties (business_id, type, name, phone, email, gstin, state_code, address, credit_limit_paise)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, type, name, phone, email, gstin, state_code, address, credit_limit_paise`,
        [a.businessId, b.type, b.name, normalisePhone(b.phone) ?? null, b.email ?? null, b.gstin ?? null, b.state_code ?? null,
          b.address ?? null, b.credit_limit_paise ?? null]);
      const ob = b.opening_balance_paise ?? 0; // positive: they owe us; negative: we owe them
      if (ob) {
        await postJournal(c, {
          businessId: a.businessId, sourceType: 'opening_balance', sourceId: p.id, narration: `Opening balance: ${p.name}`, userId: a.userId,
          lines: ob > 0
            ? [{ account: ACC.receivable, debit: ob, partyId: p.id }, { account: ACC.openingEquity, credit: ob }]
            : [{ account: ACC.openingEquity, debit: -ob }, { account: ACC.payable, credit: -ob, partyId: p.id }],
        });
      }
      return p;
    });
    return reply.code(201).send(party);
  });

  app.get('/api/v1/parties/:id', { config: { auth: 'parties.view' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      const { rows: [p] } = await c.query(
        'SELECT id, type, name, phone, email, gstin, state_code, address, credit_limit_paise, created_at FROM parties WHERE id = $1', [id]);
      if (!p) throw notFound('Party');
      const bal = await partyBalances(c, id);
      return { ...p, receivable_paise: bal.receivable, payable_paise: bal.payable, store_credit_paise: bal.advance };
    });
  });

  app.patch('/api/v1/parties/:id', {
    config: { auth: 'parties.edit' },
    schema: { params: S.idParam, body: { ...S.obj(fields), minProperties: 1 } },
  }, async req => {
    const a = staff(req);
    const b = req.body as Record<string, any>;
    if (b.credit_limit_paise !== undefined && !a.permissions.has('parties.credit_limit')) {
      throw new AppError(403, 'PERMISSION_DENIED', 'You need the "parties.credit_limit" permission', { permission: 'parties.credit_limit' });
    }
    if (b.phone) b.phone = normalisePhone(b.phone);
    const cols = Object.keys(b); // limited to `fields` by the schema
    const { rows: [p] } = await tx(a.businessId, c => c.query(
      `UPDATE parties SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1
       RETURNING id, type, name, phone, email, gstin, state_code, address, credit_limit_paise`,
      [(req.params as { id: string }).id, ...cols.map(k => b[k])]));
    if (!p) throw notFound('Party');
    return p;
  });

  // Statement: every journal line for the party; balance > 0 means they owe us.
  app.get('/api/v1/parties/:id/ledger', { config: { auth: 'parties.view' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT e.entry_date, e.source_type, e.source_id, e.narration, a.name AS account, l.debit_paise, l.credit_paise,
         sum(l.debit_paise - l.credit_paise) OVER (ORDER BY e.entry_date, e.created_at, l.id)::bigint AS balance_paise
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       WHERE l.party_id = $1 ORDER BY e.entry_date, e.created_at, l.id`, [(req.params as { id: string }).id]));
    return { lines: rows };
  });

  // Customer pays old dues (in) or we pay a supplier (out).
  app.post('/api/v1/parties/:id/payments', {
    config: { auth: 'staff' },
    schema: {
      params: S.idParam,
      body: S.obj({
        direction: { enum: ['in', 'out'] }, amount_paise: S.int(1, 1_000_000_000_00), method: { enum: ['cash', 'upi', 'bank', 'card'] },
        note: S.str(0, 300), cash_session_id: S.uuid,
      }, ['direction', 'amount_paise', 'method']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const b = req.body as { direction: 'in' | 'out'; amount_paise: number; method: string; note?: string; cash_session_id?: string };
    const perm = b.direction === 'in' ? 'payments.receive' : 'payments.make';
    if (!a.permissions.has(perm)) throw new AppError(403, 'PERMISSION_DENIED', `You need the "${perm}" permission`, { permission: perm });

    const result = await idempotent(req, a.businessId, a.userId, () => tx(a.businessId, async c => {
      const { rows: [p] } = await c.query('SELECT id, name FROM parties WHERE id = $1 FOR UPDATE', [id]);
      if (!p) throw notFound('Party');
      if (b.cash_session_id && !(await c.query(`SELECT 1 FROM cash_sessions WHERE id = $1 AND status = 'open'`, [b.cash_session_id])).rowCount) {
        throw new AppError(409, 'NO_OPEN_SHIFT', 'That shift is not open');
      }
      const paymentId = randomUUID(), money = METHOD_ACCOUNT[b.method];
      const entryId = await postJournal(c, {
        businessId: a.businessId, sourceType: 'payment', sourceId: paymentId, userId: a.userId,
        narration: `${b.direction === 'in' ? 'Received from' : 'Paid to'} ${p.name}`,
        lines: b.direction === 'in'
          ? [{ account: money, debit: b.amount_paise }, { account: ACC.receivable, credit: b.amount_paise, partyId: id }]
          : [{ account: ACC.payable, debit: b.amount_paise, partyId: id }, { account: money, credit: b.amount_paise }],
      });
      await c.query(
        `INSERT INTO payments (id, business_id, direction, method, amount_paise, party_id, cash_session_id, note, journal_entry_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [paymentId, a.businessId, b.direction, b.method, b.amount_paise, id, b.method === 'cash' ? b.cash_session_id ?? null : null,
          b.note ?? null, entryId, a.userId]);
      await allocate(c, b.direction === 'in' ? 'sales_invoices' : 'purchase_bills', id, b.amount_paise);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: `payment.${b.direction}`, entityType: 'payment', entityId: paymentId, data: { amount_paise: b.amount_paise, party_id: id } });
      const bal = await partyBalances(c, id);
      return { payment_id: paymentId, receivable_paise: bal.receivable, payable_paise: bal.payable };
    }));
    return reply.code(201).send(result);
  });
}
