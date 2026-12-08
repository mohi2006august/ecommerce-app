// Returns and exchanges at the counter. Find the bill, pick what's coming back (and whether it goes back
// on the shelf), then refund it or swap it for other items. Bills are never edited: a return is a
// credit note against the bill, which keeps GST and the books right.
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { api, can, newKey, qs, rupees, type Counter, type Invoice, type Lookup, type Me } from '../lib/api';
import { Card, dateText, Field, Money, Page, Table, Tabs, useSaving } from '../ui';

type Found = { id: string; number: string; invoice_date: string; customer: string | null; total_paise: number; status: string };
type Pick = { qty: string; restock: boolean };
type NewLine = { variant: Lookup; qty: number };
const REFUNDS: [string, string][] = [['cash', 'Cash from the drawer'], ['upi', 'UPI'], ['card', 'Card'], ['store_credit', 'Store credit (needs a customer on the bill)'], ['account', 'Reduce what they owe (credit bills)'], ['original', 'Back to the online payment']];

export function Returns({ me }: { me: Me }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [bill, setBill] = useState<(Invoice & { party_id: string | null; status: string }) | null>(null);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [mode, setMode] = useState<'refund' | 'exchange'>('refund');
  const [refund, setRefund] = useState('cash');
  const [reason, setReason] = useState('');
  const [newLines, setNewLines] = useState<NewLine[]>([]);
  const [code, setCode] = useState('');
  const [payBy, setPayBy] = useState('cash');
  const [done, setDone] = useState<string | null>(null);
  const [counter, setCounter] = useState<Counter | null>(null);
  const s = useSaving();

  useEffect(() => {
    api<{ counters: Counter[] }>('/counters').then(r => {
      const mine = r.counters.find(c => c.id === localStorage.getItem('counter')) ?? r.counters.find(c => c.open_session_id) ?? null;
      setCounter(mine);
    }, () => {});
  }, []);

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (!q.trim()) return;
    await s.run(async () => setFound((await api<{ invoices: Found[] }>(`/invoices${qs({ q: q.trim() })}`)).invoices));
  }
  async function open(id: string) {
    await s.run(async () => {
      const inv = await api<Invoice & { party_id: string | null; status: string }>(`/invoices/${id}`);
      setBill(inv);
      setPicks(Object.fromEntries(inv.lines.map(l => [l.id, { qty: '', restock: true }])));
      setNewLines([]);
      setDone(null);
    });
  }

  const chosen = bill ? bill.lines.filter(l => Number(picks[l.id]?.qty) > 0) : [];
  // What comes back: each line's price paid, in proportion (the server does the exact split).
  const back = chosen.reduce((t, l) => t + Math.round((l.total_paise * Number(picks[l.id].qty)) / Number(l.qty)), 0);
  const newTotal = Math.round(newLines.reduce((t, l) => t + l.variant.price_paise * l.qty, 0) / 100) * 100;
  const diff = newTotal - back;

  async function addItem(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    await s.run(async () => {
      const v = await api<Lookup>(`/variants/lookup${qs({ code: code.trim() })}`);
      setNewLines(ls => (ls.some(l => l.variant.id === v.id) ? ls.map(l => (l.variant.id === v.id ? { ...l, qty: l.qty + 1 } : l)) : [...ls, { variant: v, qty: 1 }]));
      setCode('');
    });
  }

  async function submit() {
    if (!bill) return;
    const lines = chosen.map(l => ({ invoice_line_id: l.id, qty: picks[l.id].qty, restock: picks[l.id].restock }));
    await s.run(async () => {
      if (!lines.length) throw new Error('Choose what’s coming back.');
      if (!reason.trim()) throw new Error('Add a short reason (wrong size, damaged…).');
      if (mode === 'refund') {
        if (refund === 'cash' && !counter?.open_session_id) throw new Error('Cash refunds come out of an open shift. Open the shift on the Counter first.');
        const r = await api<{ number: string; total_paise: number; refund: { error?: string } | null }>('/credit-notes', {
          idempotencyKey: newKey(),
          body: { invoice_id: bill.id, lines, reason: reason.trim(), refund_method: refund, ...(refund === 'cash' ? { counter_id: counter!.id } : {}) },
        });
        setDone(`Return ${r.number}: ${rupees(r.total_paise)} ${refund === 'store_credit' ? 'added as store credit' : refund === 'account' ? 'taken off what they owe' : 'refunded'}.${r.refund?.error ? ` The online refund didn’t go through (${r.refund.error}); it’s kept as store credit to retry.` : ''}`);
      } else {
        if (!newLines.length) throw new Error('Scan or type what they’re taking instead.');
        if (!counter?.open_session_id) throw new Error('Exchanges need an open shift. Open it on the Counter first.');
        const r = await api<{ credit_note: { number: string }; invoice: { number: string; total_paise: number }; cash_back_paise: number }>('/exchanges', {
          idempotencyKey: newKey(),
          body: {
            invoice_id: bill.id, counter_id: counter.id, return_lines: lines, reason: reason.trim(),
            new_lines: newLines.map(l => ({ variant_id: l.variant.id, qty: String(l.qty) })),
            ...(bill.party_id ? { party_id: bill.party_id } : {}),
            tenders: diff > 0 ? [{ method: payBy, amount_paise: diff }] : [],
          },
        });
        setDone(`Exchanged: return ${r.credit_note.number}, new bill ${r.invoice.number}.${r.cash_back_paise ? ` Give back ${rupees(r.cash_back_paise)} in cash.` : diff > 0 ? ` Collected ${rupees(diff)}.` : ''}`);
      }
      setBill(null);
      setFound(null);
      setQ('');
      setReason('');
    });
  }

  return (
    <Page title="Returns & exchanges" sub={counter ? `Counter ${counter.name}${counter.open_session_id ? '' : ' · shift not open'}` : undefined}>
      <AnimatePresence>
        {done && <motion.p className="done-banner" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{done}</motion.p>}
      </AnimatePresence>
      {!bill && (
        <Card title="Find the bill">
          <form className="toolbar" onSubmit={search}>
            <input className="input search-input" autoFocus placeholder="Bill number, e.g. C1/2627/000012" value={q} onChange={e => setQ(e.target.value)} />
            <button className="btn primary" disabled={s.busy}>Find</button>
          </form>
          {found && (
            <Table rows={found} rowKey={f => f.id} onRow={f => open(f.id)} empty="No bill with that number." cols={[
              { key: 'number', label: 'Bill' }, { key: 'date', label: 'Date', render: f => dateText(f.invoice_date) },
              { key: 'customer', label: 'Customer', hideSm: true, render: f => f.customer ?? '—' },
              { key: 'total', label: 'Total', align: 'right', render: f => <Money p={f.total_paise} /> },
            ]} />
          )}
          {s.error && <p className="error">{s.error}</p>}
        </Card>
      )}

      {bill && (
        <>
          <Card title={`Bill ${bill.number}`} actions={<button className="link" onClick={() => setBill(null)}>Choose another bill</button>}>
            <p className="muted">{dateText(bill.invoice_date)} · <Money p={bill.total_paise} /></p>
            <Table rows={bill.lines} rowKey={l => l.id} cols={[
              { key: 'item', label: 'Item', render: l => l.description },
              { key: 'sold', label: 'Sold', align: 'right', render: l => Number(l.qty) },
              { key: 'price', label: 'Paid', align: 'right', render: l => <Money p={l.total_paise} /> },
              { key: 'ret', label: 'Returning', align: 'right', render: l => (
                <input className="input count-input" inputMode="decimal" placeholder="0" value={picks[l.id]?.qty ?? ''} aria-label={`Return how many ${l.description}`}
                  onChange={e => { const v = e.target.value.replace(/[^\d.]/g, ''); setPicks(p => ({ ...p, [l.id]: { ...p[l.id], qty: Number(v) > Number(l.qty) ? String(Number(l.qty)) : v } })); }} />
              ) },
              { key: 'shelf', label: 'Back on shelf', render: l => (
                <label className="check"><input type="checkbox" checked={picks[l.id]?.restock ?? true} onChange={e => setPicks(p => ({ ...p, [l.id]: { ...p[l.id], restock: e.target.checked } }))} /> {picks[l.id]?.restock ? 'Yes' : 'Damaged'}</label>
              ) },
            ]} />
          </Card>

          <Card>
            {can(me, 'sales.create') && <Tabs tabs={[['refund', 'Refund'], ['exchange', 'Exchange']]} value={mode} onChange={setMode} />}
            <Field label="Reason"><input className="input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Wrong size, damaged, changed mind…" /></Field>
            {mode === 'refund' ? (
              <Field label="Refund by">
                <select className="input" value={refund} onChange={e => setRefund(e.target.value)}>{REFUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              </Field>
            ) : (
              <>
                <form className="toolbar" onSubmit={addItem}>
                  <input className="input search-input" placeholder="Scan or type the new item’s barcode / SKU" value={code} onChange={e => setCode(e.target.value)} />
                  <button className="btn">Add</button>
                </form>
                <Table rows={newLines} rowKey={l => l.variant.id} empty="Nothing added yet." cols={[
                  { key: 'item', label: 'Taking instead', render: l => `${l.variant.name} (${l.variant.sku})` },
                  { key: 'qty', label: 'Qty', align: 'right', render: l => (
                    <span className="stepper"><button onClick={() => setNewLines(ls => ls.flatMap(x => (x.variant.id !== l.variant.id ? [x] : x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : [])))}>−</button><output className="num">{l.qty}</output><button onClick={() => setNewLines(ls => ls.map(x => (x.variant.id === l.variant.id ? { ...x, qty: x.qty + 1 } : x)))}>+</button></span>
                  ) },
                  { key: 'price', label: 'Price', align: 'right', render: l => <Money p={l.variant.price_paise * l.qty} /> },
                ]} />
                {diff > 0 && (
                  <Field label={`They pay the difference: ${rupees(diff)}`}>
                    <select className="input" value={payBy} onChange={e => setPayBy(e.target.value)}><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option></select>
                  </Field>
                )}
              </>
            )}
            <div className="sum-lines">
              <div><span>Coming back</span><Money p={back} /></div>
              {mode === 'exchange' && <div><span>Taking instead</span><Money p={newTotal} /></div>}
              <div className="big"><span>{mode === 'refund' ? 'Refund' : diff > 0 ? 'They pay' : 'You give back'}</span><Money p={mode === 'refund' ? back : Math.abs(diff)} /></div>
            </div>
            {s.error && <p className="error" role="alert">{s.error}</p>}
            <button className="btn primary wide" disabled={s.busy || !chosen.length} onClick={submit}>{s.busy ? 'Saving…' : mode === 'refund' ? `Refund ${rupees(back)}` : 'Complete exchange'}</button>
          </Card>
        </>
      )}
    </Page>
  );
}
