// Stock: live levels (what's on hand, held for online orders, available), adjustments (damaged, found…),
// low-stock alerts, supplier purchase bills that bring stock in, and stock counts.
import { AnimatePresence } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { api, can, newKey, optionText, rupees, type Me, type StaffProduct } from '../lib/api';
import { Card, dateText, Drawer, Field, Money, MoneyInput, Page, Pill, Table, Tabs, todayIST, useLoad, useSaving } from '../ui';

type Tab = 'levels' | 'low' | 'purchases' | 'count';
type Row = { id: string; product: string; option: string; sku: string; onHand: number; reserved: number; reorder: number; cost: number | null };
const flat = (ps: StaffProduct[]): Row[] => ps.flatMap(p => p.variants.map(v => ({
  id: v.id, product: p.name, option: optionText(v.option_values), sku: v.sku, onHand: Number(v.on_hand), reserved: Number(v.reserved),
  reorder: Number(v.reorder_level), cost: v.avg_cost_paise === null ? null : Number(v.avg_cost_paise),
})));
const label = (r: Row) => `${r.product}${r.option ? ` · ${r.option}` : ''} (${r.sku})`;

export function Stock({ me }: { me: Me }) {
  const [tab, setTab] = useState<Tab>('levels');
  const products = useLoad<{ products: StaffProduct[] }>('/products');
  useEffect(() => { const t = setInterval(() => products.reload(), 30_000); return () => clearInterval(t); }, [products.reload]); // live enough for a shop
  const rows = useMemo(() => flat(products.data?.products ?? []), [products.data]);
  const tabs: [Tab, string][] = [['levels', 'Levels'], ['low', 'Low stock'], ...(can(me, 'purchases.create', 'purchases.post') ? [['purchases', 'Purchases'] as [Tab, string]] : []), ...(can(me, 'stock.count') ? [['count', 'Stock count'] as [Tab, string]] : [])];
  return (
    <Page title="Stock" sub="Updates by itself every 30 seconds" actions={<Tabs tabs={tabs} value={tab} onChange={setTab} />}>
      {products.error && <p className="error">{products.error}</p>}
      {tab === 'levels' && <Levels me={me} rows={rows} reload={products.reload} />}
      {tab === 'low' && <Low />}
      {tab === 'purchases' && <Purchases me={me} rows={rows} reload={products.reload} />}
      {tab === 'count' && <Count me={me} rows={rows} reload={products.reload} />}
    </Page>
  );
}

function Levels({ me, rows, reload }: { me: Me; rows: Row[]; reload: () => void }) {
  const [q, setQ] = useState('');
  const [adjusting, setAdjusting] = useState<Row | null>(null);
  const n = q.trim().toLowerCase();
  const shown = rows.filter(r => !n || label(r).toLowerCase().includes(n));
  const showCost = can(me, 'stock.view_cost');
  const value = rows.reduce((s, r) => s + (r.cost ?? 0) * r.onHand, 0);
  return (
    <>
      <div className="toolbar">
        <input className="input search-input" type="search" placeholder="Search products" value={q} onChange={e => setQ(e.target.value)} aria-label="Search stock" />
        {showCost && <span className="muted">Stock value at cost: <strong className="num">{rupees(Math.round(value))}</strong></span>}
      </div>
      <Card pad={false}>
        <Table rows={shown} rowKey={r => r.id} onRow={can(me, 'stock.adjust') ? setAdjusting : undefined} cols={[
          { key: 'p', label: 'Product', render: r => <div><strong>{r.product}</strong>{r.option && <span className="muted"> · {r.option}</span>}<div className="muted small">{r.sku}</div></div> },
          { key: 'on', label: 'On hand', align: 'right', render: r => <span className="num">{r.onHand}</span> },
          { key: 'res', label: 'Held online', align: 'right', hideSm: true, render: r => <span className="num muted">{r.reserved || '—'}</span> },
          { key: 'av', label: 'Available', align: 'right', render: r => {
            const av = r.onHand - r.reserved;
            return <Pill tone={av <= 0 ? 'bad' : r.reorder > 0 && av <= r.reorder ? 'warn' : 'good'}>{av}</Pill>;
          } },
          ...(showCost ? [{ key: 'val', label: 'Value', align: 'right' as const, hideSm: true, render: (r: Row) => (r.cost === null ? '—' : <Money p={Math.round(r.cost * r.onHand)} />) }] : []),
        ]} />
      </Card>
      {can(me, 'stock.adjust') && <p className="hint-left">Tap a product to adjust its stock (damaged, expired, found, opening stock…).</p>}
      <AnimatePresence>{adjusting && <Adjust row={adjusting} onClose={() => setAdjusting(null)} onDone={() => { setAdjusting(null); reload(); }} />}</AnimatePresence>
    </>
  );
}

const REASONS: [string, string, 1 | -1 | 0][] = [
  ['damaged', 'Damaged', -1], ['expired', 'Expired', -1], ['theft_or_loss', 'Lost or stolen', -1],
  ['found', 'Found extra', 1], ['opening_stock', 'Opening stock', 1], ['count_correction', 'Count correction', 0], ['other', 'Other', 0],
];

function Adjust({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('damaged');
  const [qty, setQty] = useState('');
  const [add, setAdd] = useState(true);
  const [cost, setCost] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const s = useSaving();
  const sign = REASONS.find(r => r[0] === reason)![2];
  const signed = sign === 0 ? (add ? 1 : -1) : sign;
  async function save() {
    if (await s.run(() => {
      if (!(Number(qty) > 0)) throw new Error('Enter how many.');
      return api('/stock/adjustments', {
        body: { variant_id: row.id, qty: `${signed < 0 ? '-' : ''}${qty}`, reason, ...(reason === 'opening_stock' ? { unit_cost_paise: cost } : {}), ...(note ? { note } : {}) },
        idempotencyKey: newKey(),
      });
    }, 'Stock updated')) onDone();
  }
  return (
    <Drawer title="Adjust stock" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy} onClick={save}>{s.busy ? 'Saving…' : 'Save'}</button></>}>
      <p><strong>{row.product}</strong>{row.option && ` · ${row.option}`} <span className="muted">({row.sku})</span></p>
      <p className="muted">On hand now: <strong className="num">{row.onHand}</strong></p>
      <Field label="Why">
        <select className="input" value={reason} onChange={e => setReason(e.target.value)}>{REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </Field>
      {sign === 0 && (
        <div className="seg small">
          <button className="seg-btn" aria-selected={add} onClick={() => setAdd(true)}>{add && <span className="seg-on" />}Add</button>
          <button className="seg-btn" aria-selected={!add} onClick={() => setAdd(false)}>{!add && <span className="seg-on" />}Remove</button>
        </div>
      )}
      <Field label={signed > 0 ? 'How many to add' : 'How many to remove'}><input className="input" inputMode="decimal" autoFocus value={qty} onChange={e => setQty(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
      {reason === 'opening_stock' && <Field label="Cost per piece" hint="What you paid, before GST"><MoneyInput value={cost} onChange={setCost} /></Field>}
      <Field label="Note (optional)"><input className="input" value={note} onChange={e => setNote(e.target.value)} /></Field>
      {qty && <p className="muted">After this: <strong className="num">{row.onHand + signed * Number(qty)}</strong> on hand.</p>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}

function Low() {
  const low = useLoad<{ items: { variant_id: string; name: string; sku: string; reorder_level: string; on_hand: string; available: string }[] }>('/stock/low');
  return (
    <Card pad={false}>
      <Table rows={low.data?.items ?? []} rowKey={r => r.variant_id} empty={low.data ? 'Nothing is below its reorder level.' : 'Loading…'} cols={[
        { key: 'name', label: 'Product' }, { key: 'sku', label: 'SKU' },
        { key: 'available', label: 'Available', align: 'right', render: r => <Pill tone={Number(r.available) <= 0 ? 'bad' : 'warn'}>{Number(r.available)}</Pill> },
        { key: 'reorder', label: 'Reorder at', align: 'right', render: r => Number(r.reorder_level) },
      ]} />
    </Card>
  );
}

// ── Purchases ──
type Bill = { id: string; supplier: string; supplier_invoice_no: string; bill_date: string; total_paise: number; balance_paise: number; status: string };
type Party = { id: string; name: string };

function Purchases({ me, rows, reload }: { me: Me; rows: Row[]; reload: () => void }) {
  const bills = useLoad<{ bills: Bill[] }>('/purchase-bills');
  const [making, setMaking] = useState(false);
  const [open, setOpen] = useState<Bill | null>(null);
  return (
    <>
      <div className="toolbar">
        <p className="muted">Enter the bill when goods arrive from a supplier. Posting it brings the stock in at cost and records what you owe.</p>
        {can(me, 'purchases.create') && <button className="btn primary" onClick={() => setMaking(true)}>New purchase bill</button>}
      </div>
      <Card pad={false}>
        <Table rows={bills.data?.bills ?? []} rowKey={b => b.id} onRow={setOpen} empty={bills.data ? 'No purchase bills yet.' : 'Loading…'} cols={[
          { key: 'date', label: 'Date', render: b => dateText(b.bill_date) },
          { key: 'supplier', label: 'Supplier' },
          { key: 'no', label: 'Bill no.', hideSm: true, render: b => b.supplier_invoice_no },
          { key: 'total', label: 'Total', align: 'right', render: b => <Money p={b.total_paise} /> },
          { key: 'due', label: 'Unpaid', align: 'right', hideSm: true, render: b => (b.status === 'posted' && b.balance_paise ? <Money p={b.balance_paise} /> : '—') },
          { key: 'status', label: 'Status', render: b => <Pill tone={b.status === 'posted' ? 'good' : b.status === 'cancelled' ? 'bad' : 'warn'}>{b.status === 'draft' ? 'Not posted' : b.status === 'posted' ? 'Posted' : 'Cancelled'}</Pill> },
        ]} />
      </Card>
      <AnimatePresence>
        {making && <NewBill rows={rows} onClose={() => setMaking(false)} onDone={() => { setMaking(false); bills.reload(); }} />}
        {open && <BillDetail me={me} bill={open} rows={rows} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); bills.reload(); reload(); }} />}
      </AnimatePresence>
    </>
  );
}

type Line = { variant: string; qty: string; cost: number | null };
function NewBill({ rows, onClose, onDone }: { rows: Row[]; onClose: () => void; onDone: () => void }) {
  const suppliers = useLoad<{ parties: Party[] }>('/parties?type=supplier');
  const [party, setParty] = useState('');
  const [newSupplier, setNewSupplier] = useState('');
  const [number, setNumber] = useState('');
  const [date, setDate] = useState(todayIST());
  const [lines, setLines] = useState<Line[]>([{ variant: '', qty: '', cost: null }]);
  const s = useSaving();
  const set = (i: number, p: Partial<Line>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const subtotal = lines.reduce((t, l) => t + (l.cost ?? 0) * Number(l.qty || 0), 0);
  async function save() {
    if (await s.run(async () => {
      const ready = lines.filter(l => l.variant && Number(l.qty) > 0 && l.cost !== null);
      if (!ready.length) throw new Error('Add at least one item with quantity and cost.');
      if (!number.trim()) throw new Error('Enter the supplier’s bill number.');
      let partyId = party;
      if (!partyId) {
        if (!newSupplier.trim()) throw new Error('Pick the supplier, or type a new one’s name.');
        partyId = (await api<Party>('/parties', { body: { type: 'supplier', name: newSupplier.trim() } })).id;
      }
      await api('/purchase-bills', { body: { party_id: partyId, supplier_invoice_no: number.trim(), bill_date: date, lines: ready.map(l => ({ variant_id: l.variant, qty: l.qty, unit_cost_paise: l.cost })) } });
    }, 'Purchase bill saved. Post it to bring the stock in.')) onDone();
  }
  return (
    <Drawer title="New purchase bill" onClose={onClose} wide footer={<><span className="muted">Before GST: <strong className="num">{rupees(Math.round(subtotal))}</strong></span><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy} onClick={save}>{s.busy ? 'Saving…' : 'Save bill'}</button></>}>
      <div className="form-grid">
        <Field label="Supplier">
          <select className="input" value={party} onChange={e => setParty(e.target.value)}>
            <option value="">Pick a supplier…</option>
            {suppliers.data?.parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        {!party && <Field label="…or a new supplier"><input className="input" value={newSupplier} onChange={e => setNewSupplier(e.target.value)} placeholder="Supplier name" /></Field>}
        <Field label="Their bill number"><input className="input" value={number} onChange={e => setNumber(e.target.value)} /></Field>
        <Field label="Bill date"><input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
      </div>
      <div className="sub-head"><h3>Items</h3><span className="muted small">Cost per piece before GST, as on the supplier’s bill. GST is added from each product’s rate.</span></div>
      <div className="variant-list">
        {lines.map((l, i) => (
          <div key={i} className="variant-row three">
            <Field label="Product">
              <select className="input" value={l.variant} onChange={e => set(i, { variant: e.target.value, cost: l.cost ?? rows.find(r => r.id === e.target.value)?.cost ?? null })}>
                <option value="">Pick…</option>
                {rows.map(r => <option key={r.id} value={r.id}>{label(r)}</option>)}
              </select>
            </Field>
            <Field label="Qty"><input className="input" inputMode="decimal" value={l.qty} onChange={e => set(i, { qty: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
            <Field label="Cost per piece"><MoneyInput value={l.cost} onChange={c => set(i, { cost: c })} /></Field>
            {lines.length > 1 && <button className="icon-btn" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} aria-label="Remove line">×</button>}
          </div>
        ))}
      </div>
      <button className="link" onClick={() => setLines(ls => [...ls, { variant: '', qty: '', cost: null }])}>+ Add an item</button>
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}

type BillFull = Bill & { taxable_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; lines: { id: string; variant_id: string; qty: string; unit_cost_paise: number; total_paise: number }[] };
function BillDetail({ me, bill, rows, onClose, onChanged }: { me: Me; bill: Bill; rows: Row[]; onClose: () => void; onChanged: () => void }) {
  const full = useLoad<BillFull>(`/purchase-bills/${bill.id}`);
  const s = useSaving();
  const b = full.data;
  const post = async () => { if (await s.run(() => api(`/purchase-bills/${bill.id}/post`, { method: 'POST' }), 'Posted: stock is in')) onChanged(); };
  const cancel = async () => { if (confirm('Cancel this bill? Its stock goes back out and the entry is reversed.') && await s.run(() => api(`/purchase-bills/${bill.id}/cancel`, { method: 'POST' }), 'Bill cancelled')) onChanged(); };
  return (
    <Drawer title={`${bill.supplier} · ${bill.supplier_invoice_no}`} onClose={onClose} footer={<>
      {b?.status === 'posted' && can(me, 'purchases.post') && <button className="btn danger-quiet" disabled={s.busy} onClick={cancel}>Cancel bill</button>}
      <span className="spacer" />
      {b?.status === 'draft' && can(me, 'purchases.post') && <button className="btn primary" disabled={s.busy} onClick={post}>{s.busy ? 'Posting…' : 'Post: bring stock in'}</button>}
    </>}>
      {!b ? <p className="empty">Loading…</p> : (
        <>
          <p className="muted">{dateText(b.bill_date)}</p>
          <Table rows={b.lines} rowKey={l => l.id} cols={[
            { key: 'item', label: 'Item', render: l => { const r = rows.find(x => x.id === l.variant_id); return r ? label(r) : l.variant_id.slice(0, 8); } },
            { key: 'qty', label: 'Qty', align: 'right', render: l => Number(l.qty) },
            { key: 'cost', label: 'Cost', align: 'right', render: l => <Money p={l.unit_cost_paise} /> },
            { key: 'total', label: 'Total', align: 'right', render: l => <Money p={l.total_paise} /> },
          ]} />
          <div className="sum-lines">
            <div><span>Taxable</span><Money p={b.taxable_paise} /></div>
            {b.igst_paise ? <div><span>IGST</span><Money p={b.igst_paise} /></div> : <><div><span>CGST</span><Money p={b.cgst_paise} /></div><div><span>SGST</span><Money p={b.sgst_paise} /></div></>}
            <div className="big"><span>Total</span><Money p={b.total_paise} /></div>
            {b.status === 'posted' && <div><span>Still to pay</span><Money p={b.balance_paise} /></div>}
          </div>
          {b.status === 'posted' && b.balance_paise > 0 && <p className="hint-left">Pay the supplier from Customers & suppliers → {bill.supplier} → Record payment.</p>}
        </>
      )}
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}

// ── Stock count ──
type CountLine = { variant_id: string; name: string; sku: string; system_qty: string; counted_qty: string; difference: string; difference_value_paise: number };
function Count({ me, rows, reload }: { me: Me; rows: Row[]; reload: () => void }) {
  const [id, setId] = useState(() => localStorage.getItem('stockCount') ?? '');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  const review = useLoad<{ status: string; lines: CountLine[] }>(id ? `/stock-counts/${id}` : null);
  const s = useSaving();
  useEffect(() => { if (review.data && review.data.status !== 'counting') { localStorage.removeItem('stockCount'); setId(''); } }, [review.data]);

  const start = () => s.run(async () => { const c = await api<{ id: string }>('/stock-counts', { body: {} }); localStorage.setItem('stockCount', c.id); setId(c.id); setCounts({}); });
  const save = () => s.run(async () => {
    const lines = Object.entries(counts).filter(([, v]) => v !== '').map(([variant_id, counted_qty]) => ({ variant_id, counted_qty }));
    if (!lines.length) throw new Error('Type at least one counted quantity.');
    await api(`/stock-counts/${id}/lines`, { method: 'PUT', body: { lines } });
    await review.reload();
  }, 'Counts saved');
  const post = async () => {
    if (!confirm('Post the corrections? Stock is set to what you counted and the difference goes to the books.')) return;
    if (await s.run(() => api(`/stock-counts/${id}/post`, { method: 'POST' }), 'Count posted')) { localStorage.removeItem('stockCount'); setId(''); reload(); }
  };

  if (!id) return (
    <Card title="Count the shelves">
      <p className="muted">Start a count, type what you find on the shelf for each item, then review the differences before posting. Sales can continue while you count.</p>
      <button className="btn primary" disabled={s.busy} onClick={start}>Start a stock count</button>
      {s.error && <p className="error">{s.error}</p>}
    </Card>
  );
  const n = q.trim().toLowerCase();
  const counted = new Map((review.data?.lines ?? []).map(l => [l.variant_id, l]));
  const net = review.data?.lines.reduce((t, l) => t + l.difference_value_paise, 0) ?? 0;
  return (
    <>
      <div className="toolbar">
        <input className="input search-input" type="search" placeholder="Find an item" value={q} onChange={e => setQ(e.target.value)} />
        <button className="btn" disabled={s.busy} onClick={save}>Save counts</button>
        {can(me, 'stock.count_post') && review.data?.lines.length ? <button className="btn primary" disabled={s.busy} onClick={post}>Post corrections</button> : null}
      </div>
      {review.data && review.data.lines.length > 0 && <p className="muted">Counted {review.data.lines.length} items. Difference at cost: <Money p={net} sign /></p>}
      <Card pad={false}>
        <Table rows={rows.filter(r => !n || label(r).toLowerCase().includes(n))} rowKey={r => r.id} cols={[
          { key: 'p', label: 'Item', render: r => <div><strong>{r.product}</strong>{r.option && <span className="muted"> · {r.option}</span>}<div className="muted small">{r.sku}</div></div> },
          { key: 'sys', label: 'System', align: 'right', render: r => <span className="num muted">{r.onHand}</span> },
          { key: 'count', label: 'Counted', align: 'right', render: r => (
            <input className="input count-input" inputMode="decimal" placeholder={counted.get(r.id) ? String(Number(counted.get(r.id)!.counted_qty)) : '—'}
              value={counts[r.id] ?? ''} onChange={e => setCounts(c => ({ ...c, [r.id]: e.target.value.replace(/[^\d.]/g, '') }))} aria-label={`Counted ${r.product}`} />
          ) },
          { key: 'diff', label: 'Difference', align: 'right', render: r => { const l = counted.get(r.id); if (!l) return '—'; const d = Number(l.difference); return <Pill tone={d === 0 ? 'good' : d < 0 ? 'bad' : 'warn'}>{d > 0 ? `+${d}` : d}</Pill>; } },
        ]} />
      </Card>
      {s.error && <p className="error">{s.error}</p>}
    </>
  );
}

