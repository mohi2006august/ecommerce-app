// Chart of accounts, opening balances, expenses, transfers, manual journals, period lock, settlements.
// docs/ACCOUNTING.md
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { audit, todayIST, tx, type Db } from '../core/db.ts';
import { AppError, idempotent, notFound, S } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { ACC, CONTROL_ACCOUNTS, postJournal } from '../core/posting.ts';

const amount = S.int(1, 1_000_000_000_00);
const code = S.str(4, 4, '^\\d{4}$');
const date = { type: 'string', format: 'date' };

/** Accounts a person may post to by hand: known, and not a sub-ledger or tax account. */
async function manualAccounts(c: Db, codes: string[], types?: string[]) {
  const { rows } = await c.query('SELECT code, type FROM accounts WHERE code = ANY($1)', [codes]);
  const found = new Map(rows.map(r => [r.code as string, r.type as string]));
  for (const k of codes) {
    if (!found.has(k)) throw new AppError(400, 'UNKNOWN_ACCOUNT', `There is no account ${k}`);
    if (CONTROL_ACCOUNTS.has(k)) throw new AppError(400, 'CONTROL_ACCOUNT', `Account ${k} is kept by the system; use the matching document instead`);
    if (types && !types.includes(found.get(k)!)) throw new AppError(400, 'WRONG_ACCOUNT_TYPE', `Account ${k} must be: ${types.join(' or ')}`);
  }
}

export function accountingRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/v1/accounts', { config: { auth: 'accounting.view' } }, async req => {
    const a = staff(req);
    return { accounts: (await tx(a.businessId, c => c.query(
      `SELECT a.id, a.code, a.name, a.type, a.is_system,
         coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint AS balance_paise
       FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id
       GROUP BY a.id ORDER BY a.code`))).rows };
  });

  app.post('/api/v1/accounts', {
    config: { auth: 'accounting.manage' },
    schema: { body: S.obj({ code, name: S.str(1, 100), type: { enum: ['asset', 'liability', 'equity', 'income', 'expense'] } }, ['code', 'name', 'type']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { code: string; name: string; type: string };
    const { rows: [acc] } = await tx(a.businessId, async c => {
      if ((await c.query('SELECT 1 FROM accounts WHERE code = $1', [b.code])).rowCount) throw new AppError(409, 'ALREADY_EXISTS', 'That account code is taken');
      return c.query('INSERT INTO accounts (business_id, code, name, type) VALUES ($1, $2, $3, $4) RETURNING id, code, name, type, is_system',
        [a.businessId, b.code, b.name, b.type]);
    });
    return reply.code(201).send(acc);
  });

  // Go-live balances for cash, bank, loans etc. Positive = debit balance (assets), negative = credit (liabilities).
  app.post('/api/v1/accounting/opening-balances', {
    config: { auth: 'accounting.manage' },
    schema: { body: S.obj({ lines: { type: 'array', minItems: 1, maxItems: 50, items: S.obj({ account_code: code, amount_paise: S.int(-1_000_000_000_00, 1_000_000_000_00) }, ['account_code', 'amount_paise']) } }, ['lines']) },
  }, async (req, reply) => {
    const a = staff(req);
    const lines = (req.body as { lines: { account_code: string; amount_paise: number }[] }).lines;
    const id = randomUUID();
    await tx(a.businessId, async c => {
      await manualAccounts(c, lines.map(l => l.account_code));
      const net = lines.reduce((s, l) => s + l.amount_paise, 0);
      await postJournal(c, {
        businessId: a.businessId, sourceType: 'opening_balance', sourceId: id, narration: 'Opening balances', userId: a.userId,
        lines: [
          ...lines.map(l => (l.amount_paise > 0 ? { account: l.account_code, debit: l.amount_paise } : { account: l.account_code, credit: -l.amount_paise })),
          net > 0 ? { account: ACC.openingEquity, credit: net } : { account: ACC.openingEquity, debit: -net },
        ],
      });
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'accounting.opening_balances', data: { lines } });
    });
    return reply.code(201).send({ id });
  });

  app.post('/api/v1/expenses', {
    config: { auth: 'expenses.create' },
    schema: {
      body: S.obj({
        expense_date: date, account_code: code, amount_paise: amount, gst_paise: S.int(0, 1_000_000_000_00), inter_state: { type: 'boolean' },
        paid_from: { enum: ['petty_cash', 'bank', 'payable'] }, party_id: S.uuid, note: S.str(0, 300),
      }, ['account_code', 'amount_paise', 'paid_from']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as {
      expense_date?: string; account_code: string; amount_paise: number; gst_paise?: number; inter_state?: boolean;
      paid_from: 'petty_cash' | 'bank' | 'payable'; party_id?: string; note?: string;
    };
    if (b.paid_from === 'payable' && !b.party_id) throw new AppError(400, 'VALIDATION_FAILED', 'An unpaid expense needs the supplier (party_id)');
    const result = await idempotent(req, a.businessId, a.userId, () => tx(a.businessId, async c => {
      await manualAccounts(c, [b.account_code], ['expense']);
      if (b.party_id && !(await c.query('SELECT 1 FROM parties WHERE id = $1', [b.party_id])).rowCount) throw notFound('Supplier');
      const id = randomUUID(), gst = b.gst_paise ?? 0, total = b.amount_paise + gst, half = Math.round(gst / 2);
      const from = { petty_cash: ACC.pettyCash, bank: ACC.bank, payable: ACC.payable }[b.paid_from];
      const entryId = await postJournal(c, {
        businessId: a.businessId, sourceType: 'expense', sourceId: id, narration: `Expense: ${b.note ?? b.account_code}`, userId: a.userId, date: b.expense_date,
        lines: [
          { account: b.account_code, debit: b.amount_paise },
          ...(b.inter_state ? [{ account: ACC.gstInIgst, debit: gst }] : [{ account: ACC.gstInCgst, debit: half }, { account: ACC.gstInSgst, debit: gst - half }]),
          { account: from, credit: total, partyId: b.paid_from === 'payable' ? b.party_id : null },
        ],
      });
      await c.query(
        `INSERT INTO expenses (id, business_id, expense_date, account_id, amount_paise, gst_paise, paid_from, party_id, note, journal_entry_id, created_by)
         SELECT $1, $2, $3, id, $4, $5, $6, $7, $8, $9, $10 FROM accounts WHERE code = $11`,
        [id, a.businessId, b.expense_date ?? todayIST(), b.amount_paise, gst, b.paid_from, b.party_id ?? null, b.note ?? null, entryId, a.userId, b.account_code]);
      return { id, total_paise: total };
    }));
    return reply.code(201).send(result);
  });

  app.get('/api/v1/expenses', {
    config: { auth: 'expenses.create' },
    schema: { querystring: S.obj({ from: date, to: date }) },
  }, async req => {
    const a = staff(req);
    const q = req.query as { from?: string; to?: string };
    return { expenses: (await tx(a.businessId, c => c.query(
      `SELECT e.id, e.expense_date, a.code AS account_code, a.name AS account, e.amount_paise, e.gst_paise, e.paid_from, e.note, e.created_at
       FROM expenses e JOIN accounts a ON a.id = e.account_id
       WHERE ($1::date IS NULL OR e.expense_date >= $1) AND ($2::date IS NULL OR e.expense_date <= $2)
       ORDER BY e.expense_date DESC, e.created_at DESC LIMIT 500`, [q.from ?? null, q.to ?? null]))).rows };
  });

  // Moving money between cash and bank accounts (e.g. depositing the takings).
  app.post('/api/v1/transfers', {
    config: { auth: 'accounting.manage' },
    schema: { body: S.obj({ from_code: code, to_code: code, amount_paise: amount, note: S.str(0, 300) }, ['from_code', 'to_code', 'amount_paise']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { from_code: string; to_code: string; amount_paise: number; note?: string };
    if (b.from_code === b.to_code) throw new AppError(400, 'VALIDATION_FAILED', 'Pick two different accounts');
    const id = randomUUID();
    await tx(a.businessId, async c => {
      await manualAccounts(c, [b.from_code, b.to_code], ['asset']);
      await postJournal(c, {
        businessId: a.businessId, sourceType: 'transfer', sourceId: id, narration: `Transfer ${b.from_code} → ${b.to_code}${b.note ? `: ${b.note}` : ''}`, userId: a.userId,
        lines: [{ account: b.to_code, debit: b.amount_paise }, { account: b.from_code, credit: b.amount_paise }],
      });
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'accounting.transfer', data: b });
    });
    return reply.code(201).send({ id });
  });

  app.post('/api/v1/journal-entries', {
    config: { auth: 'accounting.manual_journal' },
    schema: {
      body: S.obj({
        narration: S.str(1, 300), entry_date: date,
        lines: { type: 'array', minItems: 2, maxItems: 50, items: S.obj({ account_code: code, debit_paise: S.int(0, 1_000_000_000_00), credit_paise: S.int(0, 1_000_000_000_00) }, ['account_code']) },
      }, ['narration', 'lines']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { narration: string; entry_date?: string; lines: { account_code: string; debit_paise?: number; credit_paise?: number }[] };
    const id = randomUUID();
    const debit = b.lines.reduce((s, l) => s + (l.debit_paise ?? 0), 0), credit = b.lines.reduce((s, l) => s + (l.credit_paise ?? 0), 0);
    if (debit !== credit || debit === 0) throw new AppError(400, 'UNBALANCED', `Debits (₹${debit / 100}) must equal credits (₹${credit / 100})`);
    if (b.lines.some(l => !!l.debit_paise === !!l.credit_paise)) throw new AppError(400, 'VALIDATION_FAILED', 'Each line needs either a debit or a credit');
    const entryId = await tx(a.businessId, async c => {
      await manualAccounts(c, b.lines.map(l => l.account_code));
      const e = await postJournal(c, {
        businessId: a.businessId, sourceType: 'manual', sourceId: id, narration: b.narration, userId: a.userId, date: b.entry_date,
        lines: b.lines.map(l => ({ account: l.account_code, debit: l.debit_paise, credit: l.credit_paise })),
      });
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'accounting.manual_journal', entityType: 'journal_entry', entityId: e, data: b });
      return e;
    });
    return reply.code(201).send({ id: entryId });
  });

  // Day book: entries with their lines.
  app.get('/api/v1/journal-entries', {
    config: { auth: 'accounting.view' },
    schema: { querystring: S.obj({ from: date, to: date, source_type: S.str(1, 40) }) },
  }, async req => {
    const a = staff(req);
    const q = req.query as { from?: string; to?: string; source_type?: string };
    return { entries: (await tx(a.businessId, c => c.query(
      `SELECT e.id, e.entry_date, e.source_type, e.source_id, e.narration, e.reversal_of, e.created_at,
         json_agg(json_build_object('account', ac.code, 'name', ac.name, 'party_id', l.party_id, 'debit_paise', l.debit_paise, 'credit_paise', l.credit_paise) ORDER BY l.id) AS lines
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts ac ON ac.id = l.account_id
       WHERE ($1::date IS NULL OR e.entry_date >= $1) AND ($2::date IS NULL OR e.entry_date <= $2) AND ($3::text IS NULL OR e.source_type = $3)
       GROUP BY e.id ORDER BY e.entry_date DESC, e.created_at DESC LIMIT 200`, [q.from ?? null, q.to ?? null, q.source_type ?? null]))).rows };
  });

  // After filing a return, lock the period so nothing can be posted on or before that date.
  app.post('/api/v1/period-lock', {
    config: { auth: 'accounting.period_lock' },
    schema: { body: S.obj({ locked_until: date }, ['locked_until']) },
  }, async (req, reply) => {
    const a = staff(req);
    const until = (req.body as { locked_until: string }).locked_until;
    if (until >= todayIST()) throw new AppError(400, 'VALIDATION_FAILED', 'You can only lock dates before today');
    await tx(a.businessId, async c => {
      const { rows: [b] } = await c.query('SELECT locked_until FROM businesses WHERE id = $1 FOR UPDATE', [a.businessId]);
      if (b.locked_until && until < b.locked_until) throw new AppError(409, 'CANNOT_UNLOCK', `The books are already locked up to ${b.locked_until}`);
      await c.query('UPDATE businesses SET locked_until = $2 WHERE id = $1', [a.businessId, until]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'accounting.period_locked', data: { locked_until: until } });
    });
    return reply.code(204).send();
  });

  // Razorpay pays out in batches minus fees: bank gets the net, fees and GST on fees are booked,
  // and the clearing account goes down by the gross (docs/PAYMENTS.md §10).
  // shortcut: settlement-level only; item-level matching to each payment comes later.
  app.post('/api/v1/settlements/sync', { config: { auth: 'accounting.manage' } }, async req => {
    const a = staff(req);
    const settlements = await ctx.razorpay.fetchSettlements();
    let added = 0;
    for (const s of settlements) {
      await tx(a.businessId, async c => {
        const { rows: [row] } = await c.query(
          `INSERT INTO settlements (business_id, provider_ref, amount_paise, fees_paise, tax_paise, utr, settled_at)
           VALUES ($1, $2, $3, $4, $5, $6, to_timestamp($7)) ON CONFLICT (provider_ref) DO NOTHING RETURNING id`,
          [a.businessId, s.id, s.amount, s.fees, s.tax, s.utr ?? null, s.created_at]);
        if (!row) return;
        const entryId = await postJournal(c, {
          businessId: a.businessId, sourceType: 'settlement', sourceId: row.id, narration: `Razorpay settlement ${s.id}`, userId: a.userId,
          lines: [
            { account: ACC.bank, debit: s.amount }, { account: ACC.gatewayFees, debit: s.fees - s.tax }, { account: ACC.gstInIgst, debit: s.tax },
            { account: ACC.razorpayClearing, credit: s.amount + s.fees },
          ],
        });
        await c.query('UPDATE settlements SET journal_entry_id = $2 WHERE id = $1', [row.id, entryId]);
        added++;
      });
    }
    return { fetched: settlements.length, added };
  });

  app.get('/api/v1/settlements', { config: { auth: 'accounting.view' } }, async req => {
    const a = staff(req);
    return { settlements: (await tx(a.businessId, c => c.query(
      'SELECT id, provider_ref, amount_paise, fees_paise, tax_paise, utr, settled_at FROM settlements ORDER BY settled_at DESC LIMIT 200'))).rows };
  });
}
