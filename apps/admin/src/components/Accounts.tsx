// The books, in plain words: cash & bank, expenses, profit & loss, balance sheet, GST, sales, dues.
// Everything comes from the same double-entry journal the counter and online store post to.
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { api, can, newKey, qs, rupees, type Me } from '../lib/api';
import { Card, dateText, Drawer, Field, Money, MoneyInput, monthStart, Page, Stat, Table, Tabs, todayIST, useLoad, useSaving } from '../ui';

type Tab = 'money' | 'expenses' | 'pnl' | 'balance' | 'gst' | 'sales' | 'dues';
type Account = { id: string; code: string; name: string; type: string; is_system: boolean; balance_paise: number };
const MONEY = ['1100', '1110', '1200', '1250', '1260']; // cash, petty cash, bank, Razorpay and card money on its way to the bank
const MOVABLE = ['1100', '1110', '1200'];

export function Accounts({ me }: { me: Me }) {
  const tabs = ([
    ['money', 'Cash & bank', can(me, 'accounting.view')], ['expenses', 'Expenses', can(me, 'expenses.create')],
    ['pnl', 'Profit & loss', can(me, 'reports.profit')], ['balance', 'Balance sheet', can(me, 'reports.profit')],
    ['gst', 'GST', can(me, 'reports.gst')], ['sales', 'Sales', can(me, 'reports.sales')], ['dues', 'Dues', can(me, 'accounting.view')],
  ] as [Tab, string, boolean][]).filter(t => t[2]).map(([k, l]) => [k, l] as [Tab, string]);
  const [tab, setTab] = useState<Tab>(tabs[0]?.[0] ?? 'expenses');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIST());
  const range = (
    <div className="range">
      <input className="input" type="date" value={from} onChange={e => setFrom(e.target.value)} aria-label="From" />
      <span>to</span>
      <input className="input" type="date" value={to} onChange={e => setTo(e.target.value)} aria-label="To" />
    </div>
  );
  return (
    <Page title="Accounts" actions={<Tabs tabs={tabs} value={tab} onChange={setTab} />}>
      {tab === 'money' && <MoneyTab me={me} />}
      {tab === 'expenses' && <Expenses range={range} from={from} to={to} />}
      {tab === 'pnl' && <Pnl range={range} from={from} to={to} />}
      {tab === 'balance' && <BalanceSheet />}
      {tab === 'gst' && <Gst range={range} from={from} to={to} />}
      {tab === 'sales' && <Sales range={range} from={from} to={to} />}
      {tab === 'dues' && <Dues />}
    </Page>
  );
}

function MoneyTab({ me }: { me: Me }) {
  const accounts = useLoad<{ accounts: Account[] }>('/accounts');
  const [book, setBook] = useState<Account | null>(null);
  const [moving, setMoving] = useState(false);
  const s = useSaving();
  const money = (accounts.data?.accounts ?? []).filter(a => MONEY.includes(a.code));
  const sync = () => s.run(async () => { const r = await api<{ added: number }>('/settlements/sync', { method: 'POST' }); await accounts.reload(); return r; }, 'Razorpay settlements synced');
  return (
    <>
      <div className="stats">
        {money.map(a => <button key={a.code} className="stat-btn" onClick={() => setBook(a)}><Stat label={a.name} value={rupees(a.balance_paise)} hint="Tap for the book" /></button>)}
      </div>
      <div className="toolbar">
        {can(me, 'accounting.manage') && <button className="btn" onClick={() => setMoving(true)}>Move money</button>}
        {can(me, 'accounting.manage') && <button className="btn" disabled={s.busy} onClick={sync}>Sync Razorpay settlements</button>}
        <span className="muted small">Counter cash comes in through sales and shift closes; online payments arrive in Razorpay first, then the bank.</span>
      </div>
      {s.error && <p className="error">{s.error}</p>}
      <AnimatePresence>
        {book && <Book account={book} onClose={() => setBook(null)} />}
        {moving && <Transfer accounts={money.filter(a => MOVABLE.includes(a.code))} onClose={() => setMoving(false)} onDone={() => { setMoving(false); accounts.reload(); }} />}
      </AnimatePresence>
    </>
  );
}

function Book({ account, onClose }: { account: Account; onClose: () => void }) {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIST());
  const book = useLoad<{ opening_balance_paise: number; rows: { entry_date: string; narration: string; debit_paise: number; credit_paise: number; balance_paise: number }[] }>(`/reports/ledger${qs({ account: account.code, from, to })}`);
  return (
    <Drawer title={account.name} onClose={onClose} wide footer={<><span className="spacer" /><a className="btn" href={`/api/v1/reports/ledger${qs({ account: account.code, from, to, format: 'csv' })}`}>Download CSV</a></>}>
      <div className="range"><input className="input" type="date" value={from} onChange={e => setFrom(e.target.value)} /><span>to</span><input className="input" type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
      {book.data && <p className="muted">Opening balance: <Money p={book.data.opening_balance_paise} sign /></p>}
      <Table rows={book.data?.rows ?? []} rowKey={r => `${r.entry_date}${r.narration}${r.balance_paise}`} empty="No entries in these dates." cols={[
        { key: 'd', label: 'Date', render: r => dateText(r.entry_date) },
        { key: 'n', label: 'Entry', render: r => r.narration },
        { key: 'in', label: 'In', align: 'right', render: r => (r.debit_paise ? <Money p={r.debit_paise} /> : '') },
        { key: 'out', label: 'Out', align: 'right', render: r => (r.credit_paise ? <Money p={r.credit_paise} /> : '') },
        { key: 'bal', label: 'Balance', align: 'right', render: r => <Money p={r.balance_paise} sign /> },
      ]} />
    </Drawer>
  );
}

function Transfer({ accounts, onClose, onDone }: { accounts: Account[]; onClose: () => void; onDone: () => void }) {
  const [from, setFrom] = useState(accounts[0]?.code ?? '1100');
  const [to, setTo] = useState(accounts.find(a => a.code === '1200')?.code ?? '');
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const s = useSaving();
  const save = async () => { if (await s.run(() => api('/transfers', { body: { from_code: from, to_code: to, amount_paise: amount, ...(note ? { note } : {}) } }), 'Money moved')) onDone(); };
  return (
    <Drawer title="Move money" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy || !amount || from === to} onClick={save}>Move</button></>}>
      <p className="muted">For example, depositing the day’s cash in the bank, or topping up petty cash.</p>
      <Field label="From"><select className="input" value={from} onChange={e => setFrom(e.target.value)}>{accounts.map(a => <option key={a.code} value={a.code}>{a.name} ({rupees(a.balance_paise)})</option>)}</select></Field>
      <Field label="To"><select className="input" value={to} onChange={e => setTo(e.target.value)}>{accounts.map(a => <option key={a.code} value={a.code}>{a.name}</option>)}</select></Field>
      <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
      <Field label="Note (optional)"><input className="input" value={note} onChange={e => setNote(e.target.value)} /></Field>
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}

type Expense = { id: string; expense_date: string; account: string; amount_paise: number; gst_paise: number; paid_from: string; note: string | null };
function Expenses({ range, from, to }: { range: React.ReactNode; from: string; to: string }) {
  const list = useLoad<{ expenses: Expense[] }>(`/expenses${qs({ from, to })}`);
  const [adding, setAdding] = useState(false);
  const total = list.data?.expenses.reduce((s, e) => s + e.amount_paise + e.gst_paise, 0) ?? 0;
  return (
    <>
      <div className="toolbar">{range}<span className="muted">Total: <strong className="num">{rupees(total)}</strong></span><span className="spacer" /><button className="btn primary" onClick={() => setAdding(true)}>Add expense</button></div>
      <Card pad={false}>
        <Table rows={list.data?.expenses ?? []} rowKey={e => e.id} empty={list.data ? 'No expenses in these dates.' : 'Loading…'} cols={[
          { key: 'd', label: 'Date', render: e => dateText(e.expense_date) },
          { key: 'a', label: 'For', render: e => <div>{e.account}{e.note && <div className="muted small">{e.note}</div>}</div> },
          { key: 'p', label: 'Paid from', hideSm: true, render: e => ({ petty_cash: 'Petty cash', bank: 'Bank', payable: 'Not paid yet' }[e.paid_from] ?? e.paid_from) },
          { key: 'g', label: 'GST', align: 'right', hideSm: true, render: e => (e.gst_paise ? <Money p={e.gst_paise} /> : '—') },
          { key: 't', label: 'Amount', align: 'right', render: e => <Money p={e.amount_paise + e.gst_paise} /> },
        ]} />
      </Card>
      <AnimatePresence>{adding && <AddExpense onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} />}</AnimatePresence>
    </>
  );
}

function AddExpense({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const accounts = useLoad<{ accounts: Account[] }>('/accounts');
  const suppliers = useLoad<{ parties: { id: string; name: string }[] }>('/parties?type=supplier');
  const heads = (accounts.data?.accounts ?? []).filter(a => a.type === 'expense' && !a.is_system);
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [gst, setGst] = useState<number | null>(null);
  const [paidFrom, setPaidFrom] = useState<'petty_cash' | 'bank' | 'payable'>('petty_cash');
  const [party, setParty] = useState('');
  const [date, setDate] = useState(todayIST());
  const [note, setNote] = useState('');
  const s = useSaving();
  async function save() {
    if (await s.run(() => {
      if (!code) throw new Error('Pick what it was for.');
      if (!amount) throw new Error('Enter the amount.');
      return api('/expenses', { idempotencyKey: newKey(), body: { account_code: code, amount_paise: amount, ...(gst ? { gst_paise: gst } : {}), paid_from: paidFrom, expense_date: date, ...(party ? { party_id: party } : {}), ...(note ? { note } : {}) } });
    }, 'Expense saved')) onDone();
  }
  return (
    <Drawer title="Add expense" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy} onClick={save}>Save</button></>}>
      <Field label="For"><select className="input" value={code} onChange={e => setCode(e.target.value)}><option value="">Pick…</option>{heads.map(a => <option key={a.code} value={a.code}>{a.name}</option>)}</select></Field>
      <Field label="Amount (before GST)"><MoneyInput value={amount} onChange={setAmount} /></Field>
      <Field label="GST on the bill (optional)" hint="Claimed back as input credit"><MoneyInput value={gst} onChange={setGst} /></Field>
      <Field label="Paid from">
        <select className="input" value={paidFrom} onChange={e => setPaidFrom(e.target.value as typeof paidFrom)}>
          <option value="petty_cash">Petty cash</option><option value="bank">Bank</option><option value="payable">Not paid yet (owe the supplier)</option>
        </select>
      </Field>
      {paidFrom === 'payable' && <Field label="Supplier"><select className="input" value={party} onChange={e => setParty(e.target.value)}><option value="">Pick…</option>{suppliers.data?.parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      <Field label="Date"><input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
      <Field label="Note"><input className="input" value={note} onChange={e => setNote(e.target.value)} placeholder="December rent, electricity bill…" /></Field>
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}

type PnlRow = { code: string; name: string; amount_paise: number };
function Pnl({ range, from, to }: { range: React.ReactNode; from: string; to: string }) {
  const r = useLoad<{ income: PnlRow[]; expenses: PnlRow[]; net_sales_paise: number; gross_profit_paise: number; net_profit_paise: number }>(`/reports/pnl${qs({ from, to })}`);
  const d = r.data;
  return (
    <>
      <div className="toolbar">{range}</div>
      {r.error && <p className="error">{r.error}</p>}
      {d && (
        <>
          <div className="stats">
            <Stat label="Net sales" value={rupees(d.net_sales_paise)} hint="After returns, before GST" />
            <Stat label="Gross profit" value={rupees(d.gross_profit_paise)} hint="Sales minus cost of goods" />
            <Stat label="Net profit" value={<Money p={d.net_profit_paise} sign />} tone={d.net_profit_paise >= 0 ? 'good' : 'bad'} hint="After all expenses" />
          </div>
          <div className="grid-2">
            <Card title="Income"><Statement rows={d.income} /></Card>
            <Card title="Expenses"><Statement rows={d.expenses} /></Card>
          </div>
        </>
      )}
    </>
  );
}
const Statement = ({ rows, total }: { rows: PnlRow[]; total?: string }) => (
  <div className="sum-lines">
    {rows.length ? rows.map(r => <div key={r.code}><span>{r.name}</span><Money p={r.amount_paise} sign /></div>) : <p className="empty">Nothing yet.</p>}
    {total && <div className="big"><span>{total}</span><Money p={rows.reduce((s, r) => s + r.amount_paise, 0)} sign /></div>}
  </div>
);

function BalanceSheet() {
  const [asOf, setAsOf] = useState(todayIST());
  const r = useLoad<{ assets: PnlRow[]; liabilities: PnlRow[]; equity: PnlRow[]; retained_earnings_paise: number; total_assets_paise: number; total_liabilities_and_equity_paise: number }>(`/reports/balance-sheet${qs({ as_of: asOf })}`);
  const d = r.data;
  return (
    <>
      <div className="toolbar"><span className="muted">As of</span><input className="input" type="date" value={asOf} onChange={e => setAsOf(e.target.value)} /></div>
      {d && (
        <div className="grid-2">
          <Card title="What the shop has"><Statement rows={d.assets} total="Total assets" /></Card>
          <Card title="What it owes, and the owner’s share">
            <Statement rows={[...d.liabilities, ...d.equity, { code: 'profit', name: 'Profit kept in the business', amount_paise: d.retained_earnings_paise }]} total="Total" />
            {d.total_assets_paise === d.total_liabilities_and_equity_paise && <p className="hint-left">✓ Both sides match.</p>}
          </Card>
        </div>
      )}
    </>
  );
}

type GstRow = { kind?: string; tax_rate_bps: number; taxable_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number };
function Gst({ range, from, to }: { range: React.ReactNode; from: string; to: string }) {
  const r = useLoad<{ outward: GstRow[]; credit_notes: GstRow[]; input_tax_credit: GstRow; net_payable: Record<string, number>; note: string }>(`/reports/gst${qs({ from, to })}`);
  const d = r.data;
  const cols = [
    { key: 'rate', label: 'Rate', render: (x: GstRow) => `${x.kind ? `${x.kind} · ` : ''}${x.tax_rate_bps / 100}%` },
    { key: 'tax', label: 'Taxable', align: 'right' as const, render: (x: GstRow) => <Money p={Number(x.taxable_paise)} /> },
    { key: 'c', label: 'CGST', align: 'right' as const, render: (x: GstRow) => <Money p={Number(x.cgst_paise)} /> },
    { key: 's', label: 'SGST', align: 'right' as const, render: (x: GstRow) => <Money p={Number(x.sgst_paise)} /> },
    { key: 'i', label: 'IGST', align: 'right' as const, render: (x: GstRow) => <Money p={Number(x.igst_paise)} /> },
  ];
  return (
    <>
      <div className="toolbar">{range}</div>
      {d && (
        <>
          <div className="stats">
            <Stat label="CGST to pay" value={<Money p={d.net_payable.cgst_paise} sign />} />
            <Stat label="SGST to pay" value={<Money p={d.net_payable.sgst_paise} sign />} />
            <Stat label="IGST to pay" value={<Money p={d.net_payable.igst_paise} sign />} />
          </div>
          <Card title="Sales (GSTR-1)" pad={false}><Table rows={d.outward} rowKey={x => `${x.kind}${x.tax_rate_bps}`} cols={cols} empty="No sales in these dates." /></Card>
          <Card title="Returns (credit notes)" pad={false}><Table rows={d.credit_notes} rowKey={x => String(x.tax_rate_bps)} cols={cols} empty="No returns." /></Card>
          <Card title="Input tax credit (purchases)">
            <div className="sum-lines">
              <div><span>CGST</span><Money p={Number(d.input_tax_credit.cgst_paise)} /></div>
              <div><span>SGST</span><Money p={Number(d.input_tax_credit.sgst_paise)} /></div>
              <div><span>IGST</span><Money p={Number(d.input_tax_credit.igst_paise)} /></div>
            </div>
          </Card>
          <p className="hint-left">{d.note}. Expense GST isn’t in this summary yet.</p>
        </>
      )}
    </>
  );
}

function Sales({ range, from, to }: { range: React.ReactNode; from: string; to: string }) {
  const [group, setGroup] = useState<'day' | 'item' | 'category' | 'staff'>('day');
  const r = useLoad<{ rows: { name: string; bills: number; qty: string; sales_paise: number; taxable_paise: number }[] }>(`/reports/sales${qs({ from, to, group })}`);
  const total = r.data?.rows.reduce((s, x) => s + x.sales_paise, 0) ?? 0;
  return (
    <>
      <div className="toolbar">
        {range}
        <Tabs tabs={[['day', 'By day'], ['item', 'By item'], ['category', 'By category'], ['staff', 'By staff']]} value={group} onChange={setGroup} />
        <a className="btn" href={`/api/v1/reports/sales${qs({ from, to, group, format: 'csv' })}`}>Download CSV</a>
      </div>
      <p className="muted">Total: <strong className="num">{rupees(total)}</strong></p>
      <Card pad={false}>
        <Table rows={r.data?.rows ?? []} rowKey={x => x.name} empty="No sales in these dates." cols={[
          { key: 'name', label: group === 'day' ? 'Day' : group === 'item' ? 'Item' : group === 'category' ? 'Category' : 'Staff', render: x => (group === 'day' ? dateText(x.name) : x.name) },
          { key: 'bills', label: 'Bills', align: 'right', hideSm: true, render: x => x.bills },
          { key: 'qty', label: 'Qty', align: 'right', render: x => Number(x.qty) },
          { key: 'sales', label: 'Sales', align: 'right', render: x => <Money p={x.sales_paise} /> },
        ]} />
      </Card>
    </>
  );
}

function Dues() {
  const [type, setType] = useState<'receivable' | 'payable'>('receivable');
  const r = useLoad<{ buckets: Record<string, number>; rows: { party: string; document: string; date: string; balance_paise: number; days: number }[] }>(`/reports/ageing${qs({ type })}`);
  return (
    <>
      <div className="toolbar"><Tabs tabs={[['receivable', 'Customers owe you'], ['payable', 'You owe suppliers']]} value={type} onChange={setType} /></div>
      {r.data && (
        <div className="stats">
          {Object.entries(r.data.buckets).map(([b, v]) => <Stat key={b} label={`${b} days`} value={rupees(v)} tone={b === '90+' && v > 0 ? 'bad' : b === '61-90' && v > 0 ? 'warn' : undefined} />)}
        </div>
      )}
      <Card pad={false}>
        <Table rows={r.data?.rows ?? []} rowKey={x => `${x.party}${x.document}`} empty="Nothing outstanding." cols={[
          { key: 'party', label: type === 'receivable' ? 'Customer' : 'Supplier' },
          { key: 'doc', label: 'Bill', hideSm: true, render: x => x.document },
          { key: 'date', label: 'Date', render: x => dateText(x.date) },
          { key: 'days', label: 'Days', align: 'right', render: x => x.days },
          { key: 'bal', label: 'Due', align: 'right', render: x => <Money p={x.balance_paise} /> },
        ]} />
      </Card>
    </>
  );
}
