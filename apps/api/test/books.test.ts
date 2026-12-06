// Purchases, supplier payments, expenses, journals, period lock, settlements, reports, catalog import.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { pool } from '../src/core/db.ts';
import { as, balanced, hire, ledger, setup, signupOwner, yesterdayIST } from './helpers.ts';

const { app, razorpay } = await setup();
after(async () => { await app.close(); await pool.end(); });

let owner: Awaited<ReturnType<typeof signupOwner>>, api: ReturnType<typeof as>;
let item: string, supplier: string, firstBill: string;

before(async () => {
  owner = await signupOwner(app);
  api = as(app, owner.cookie);
  await api.patch('/api/v1/business', { state_code: '27', gstin: '27AAAAA0000A1Z5' });
  item = (await api.post('/api/v1/products', { name: 'Steel bottle', tax_rate_bps: 1800, variants: [{ sku: 'BTL-1', price_paise: 11800 }] })).json().variants[0].id;
  supplier = (await api.post('/api/v1/parties', { type: 'supplier', name: 'Acme Traders', state_code: '27' })).json().id;
});

const stock = async () => (await api.get('/api/v1/products')).json().products.find((p: { name: string }) => p.name === 'Steel bottle').variants[0];
const bill = (no: string, qty: string, cost: number) =>
  api.post('/api/v1/purchase-bills', { party_id: supplier, supplier_invoice_no: no, bill_date: yesterdayIST(), lines: [{ variant_id: item, qty, unit_cost_paise: cost }] });

test('a purchase bill brings stock in at cost and books GST input against the supplier', async () => {
  const draft = (await bill('INV-1', '10', 5000)).json();
  assert.deepEqual([draft.taxable_paise, draft.cgst_paise, draft.sgst_paise, draft.total_paise, draft.status], [50000, 4500, 4500, 59000, 'draft']);
  firstBill = draft.id;
  assert.equal((await stock()).on_hand, '0.000', 'drafts don’t move stock');
  const posted = await api.post(`/api/v1/purchase-bills/${draft.id}/post`);
  assert.equal(posted.statusCode, 200);
  assert.deepEqual(posted.json().labels, [{ variant_id: item, qty: '10.000' }]);
  assert.equal((await stock()).avg_cost_paise, '5000.0000');
  const books = await ledger(owner.businessId);
  assert.deepEqual([books['1400'], books['1500'], books['1501'], books['2100']], [50000, 4500, 4500, -59000]);
  assert.equal((await api.post(`/api/v1/purchase-bills/${draft.id}/post`)).json().code, 'NOT_DRAFT');
  assert.equal((await bill('INV-1', '1', 100)).statusCode, 409, 'same supplier bill number twice');
});

test('a second purchase at a new cost moves the weighted average', async () => {
  const b = (await bill('INV-2', '10', 7000)).json();
  await api.post(`/api/v1/purchase-bills/${b.id}/post`);
  assert.equal((await stock()).avg_cost_paise, '6000.0000');
});

test('paying the supplier settles the oldest bill first; returns cut what we owe', async () => {
  const pay = await api.once(`/api/v1/parties/${supplier}/payments`, { direction: 'out', amount_paise: 59000, method: 'bank' });
  assert.equal(pay.json().payable_paise, 82600); // the second bill: 10 × ₹70 + 18 % GST
  assert.equal((await api.get(`/api/v1/purchase-bills/${firstBill}`)).json().balance_paise, 0);
  assert.equal((await api.post(`/api/v1/purchase-bills/${firstBill}/cancel`)).json().code, 'BILL_PAID');

  const second = (await api.get('/api/v1/purchase-bills?status=posted')).json().bills.find((x: { supplier_invoice_no: string }) => x.supplier_invoice_no === 'INV-2');
  const lineId = (await api.get(`/api/v1/purchase-bills/${second.id}`)).json().lines[0].id;
  const ret = await api.post(`/api/v1/purchase-bills/${second.id}/returns`, { reason: 'damaged', lines: [{ line_id: lineId, qty: '2' }] });
  assert.equal(ret.statusCode, 201, ret.body);
  assert.equal(ret.json().total_paise, 16520);
  assert.equal((await stock()).on_hand, '18.000');
  assert.equal((await api.get(`/api/v1/parties/${supplier}`)).json().payable_paise, 82600 - 16520);
  const tooMany = await api.post(`/api/v1/purchase-bills/${second.id}/returns`, { reason: 'x', lines: [{ line_id: lineId, qty: '9' }] });
  assert.equal(tooMany.json().code, 'RETURN_TOO_LARGE');
  assert.ok(await balanced(owner.businessId));
});

test('cancelling an unpaid bill takes its stock back out and reverses the journal', async () => {
  const b = (await bill('INV-3', '5', 6000)).json();
  await api.post(`/api/v1/purchase-bills/${b.id}/post`);
  const before = await ledger(owner.businessId);
  const c = await api.post(`/api/v1/purchase-bills/${b.id}/cancel`);
  assert.equal(c.json().status, 'cancelled');
  assert.equal((await stock()).on_hand, '18.000');
  assert.equal((await ledger(owner.businessId))['2100'], before['2100'] + 35400);
});

test('expenses, transfers, opening balances and manual journals; system accounts are off limits', async () => {
  assert.equal((await api.post('/api/v1/accounting/opening-balances', { lines: [{ account_code: '1200', amount_paise: 1_000_000 }] })).statusCode, 201);
  const rent = await api.once('/api/v1/expenses', { account_code: '5200', amount_paise: 2_000_000, paid_from: 'bank', note: 'December rent' });
  assert.equal(rent.statusCode, 201);
  assert.equal((await api.once('/api/v1/expenses', { account_code: '1200', amount_paise: 100, paid_from: 'bank' })).json().code, 'WRONG_ACCOUNT_TYPE');
  assert.equal((await api.post('/api/v1/transfers', { from_code: '1200', to_code: '1110', amount_paise: 50000 })).statusCode, 201);
  const control = await api.post('/api/v1/journal-entries', { narration: 'fiddle', lines: [{ account_code: '1300', debit_paise: 100 }, { account_code: '4900', credit_paise: 100 }] });
  assert.equal(control.json().code, 'CONTROL_ACCOUNT');
  const ok = await api.post('/api/v1/journal-entries', { narration: 'Interest received', lines: [{ account_code: '1200', debit_paise: 1500 }, { account_code: '4900', credit_paise: 1500 }] });
  assert.equal(ok.statusCode, 201);
  const unbalanced = await api.post('/api/v1/journal-entries', { narration: 'bad', lines: [{ account_code: '1200', debit_paise: 1 }, { account_code: '4900', credit_paise: 2 }] });
  assert.equal(unbalanced.json().code, 'UNBALANCED');
  assert.equal((await api.get('/api/v1/expenses')).json().expenses.length, 1);
});

test('reports: trial balance and balance sheet balance; P&L, GST, ageing, CSV export', async () => {
  // A counter sale so the reports have income and output GST. The supplier return at ₹70 moved the average below ₹60.
  const avg = Number((await stock()).avg_cost_paise);
  const counter = (await api.post('/api/v1/counters', { name: 'Main', code: 'M1' })).json().id;
  await api.post('/api/v1/cash-sessions', { counter_id: counter, opening_float_paise: 0 });
  await api.once('/api/v1/pos/invoices', { counter_id: counter, lines: [{ variant_id: item, qty: '3' }], tenders: [{ method: 'cash', amount_paise: 35400 }] });

  const tb = (await api.get('/api/v1/reports/trial-balance')).json();
  assert.equal(tb.total_debit_paise, tb.total_credit_paise);
  const bs = (await api.get('/api/v1/reports/balance-sheet')).json();
  assert.equal(bs.total_assets_paise, bs.total_liabilities_and_equity_paise);
  const pnl = (await api.get('/api/v1/reports/pnl')).json();
  assert.equal(pnl.net_sales_paise, 30000);
  assert.equal(pnl.gross_profit_paise, 30000 - Math.round(3 * avg));
  assert.equal(pnl.net_profit_paise, pnl.gross_profit_paise + 1500 - 2_000_000 - (pnl.expenses.find((e: { code: string }) => e.code === '4950')?.amount_paise ?? 0));

  const gst = (await api.get('/api/v1/reports/gst')).json();
  assert.equal(gst.outward[0].kind, 'B2C');
  assert.equal(gst.outward[0].cgst_paise, 2700);
  assert.ok(gst.input_tax_credit.cgst_paise > 0);
  assert.equal(gst.hsn_summary.length, 1);

  const ageing = (await api.get('/api/v1/reports/ageing?type=payable')).json();
  assert.equal(ageing.rows.length, 1);
  const csv = await api.get('/api/v1/reports/trial-balance?format=csv');
  assert.match(String(csv.headers['content-type']), /text\/csv/);
  assert.match(csv.body.split('\n')[0], /^code,name,type,debit_paise,credit_paise$/);
  assert.equal((await api.get('/api/v1/reports/ledger?account=1200')).json().rows.at(-1).balance_paise, (await ledger(owner.businessId))['1200']);
  assert.equal((await api.get('/api/v1/reports/stock-valuation')).json().total_value_paise, Math.round(15 * avg));
  assert.ok((await api.get('/api/v1/reports/sales?group=item')).json().rows.length === 1);
});

test('locking the books blocks back-dated postings', async () => {
  const y = yesterdayIST();
  assert.equal((await api.post('/api/v1/period-lock', { locked_until: y })).statusCode, 204);
  const late = await api.once('/api/v1/expenses', { expense_date: y, account_code: '5220', amount_paise: 1000, paid_from: 'bank' });
  assert.equal(late.json().code, 'PERIOD_LOCKED');
  assert.equal((await api.once('/api/v1/expenses', { account_code: '5220', amount_paise: 1000, paid_from: 'bank' })).statusCode, 201);
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  assert.equal((await api.post('/api/v1/period-lock', { locked_until: today })).statusCode, 400);
});

test('a Razorpay settlement moves money to the bank and books the fees, once', async () => {
  razorpay.settlements.push({ id: 'setl_1', amount: 97640, fees: 2360, tax: 360, utr: 'UTR123', created_at: Math.floor(Date.now() / 1000) });
  const before = await ledger(owner.businessId);
  assert.equal((await api.post('/api/v1/settlements/sync')).json().added, 1);
  assert.equal((await api.post('/api/v1/settlements/sync')).json().added, 0);
  const now = await ledger(owner.businessId);
  assert.equal(now['1200'] - before['1200'], 97640);
  assert.equal(now['5300'], 2000);
  assert.equal(now['1250'], -100000);
  assert.ok(await balanced(owner.businessId));
});

test('catalog: bulk import with opening stock, internal barcodes, scan lookup, price changes', async () => {
  const imp = await api.post('/api/v1/products/bulk', { rows: [
    { name: 'Kurta', sku: 'KUR-S', price_paise: 79900, tax_rate_bps: 500, category: 'Clothing', option_values: { size: 'S' }, opening_qty: '4', unit_cost_paise: 40000 },
    { name: 'Kurta', sku: 'KUR-M', price_paise: 79900, tax_rate_bps: 500, category: 'Clothing', option_values: { size: 'M' }, opening_qty: '6', unit_cost_paise: 40000, barcode: '8901234567890' },
    { name: 'Dupatta', sku: 'DUP-1', price_paise: 29900, tax_rate_bps: 500 },
  ] });
  assert.equal(imp.statusCode, 201, imp.body);
  assert.deepEqual(imp.json(), { products: 2, variants: 3, opening_stock_value_paise: 400000 });
  assert.equal((await api.get('/api/v1/variants/lookup?code=8901234567890')).json().sku, 'KUR-M');

  const dupatta = (await api.get('/api/v1/variants/lookup?code=DUP-1')).json().id;
  const code = (await api.post(`/api/v1/variants/${dupatta}/barcodes`)).json().code;
  assert.match(code, /^20\d{11}$/);
  const digits = [...code].map(Number);
  assert.equal((10 - (digits.slice(0, 12).reduce((s, d, i) => s + d * (i % 2 ? 3 : 1), 0) % 10)) % 10, digits[12], 'valid EAN-13 check digit');
  assert.equal((await api.get(`/api/v1/variants/lookup?code=${code}`)).json().id, dupatta);
  assert.equal((await api.post(`/api/v1/variants/${dupatta}/barcodes`, { code: '8901234567890' })).statusCode, 409, 'barcodes are unique');

  const stockStaff = as(app, (await hire(app, owner.cookie, 'Stock')).cookie);
  assert.equal((await stockStaff.patch(`/api/v1/variants/${dupatta}`, { price_paise: 24900 })).json().code, 'PERMISSION_DENIED');
  assert.equal((await api.patch(`/api/v1/variants/${dupatta}`, { price_paise: 24900 })).json().price_paise, 24900);
  const history = (await api.get(`/api/v1/variants/${dupatta}/price-history`)).json().history;
  assert.deepEqual([history[0].old_paise, history[0].new_paise], [29900, 24900]);
});

test('stock count: differences are posted as corrections at average cost', async () => {
  const avg = Math.round(Number((await stock()).avg_cost_paise));
  const count = (await api.post('/api/v1/stock-counts', { note: 'monthly' })).json().id;
  await api.put(`/api/v1/stock-counts/${count}/lines`, { lines: [{ variant_id: item, counted_qty: '14' }] }); // system has 15
  const review = (await api.get(`/api/v1/stock-counts/${count}`)).json();
  assert.deepEqual([review.lines[0].system_qty, review.lines[0].difference, review.lines[0].difference_value_paise], ['15.000', '-1.000', -avg]);
  const posted = (await api.post(`/api/v1/stock-counts/${count}/post`)).json();
  assert.equal(posted.net_value_paise, -avg);
  assert.equal((await stock()).on_hand, '14.000');
  assert.equal((await api.post(`/api/v1/stock-counts/${count}/post`)).json().code, 'COUNT_CLOSED');
  assert.ok(await balanced(owner.businessId));
});
