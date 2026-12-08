// Customers and suppliers: who owes you, whom you owe, credit limits, each one's ledger (statement),
// and recording money received or paid. Dues reminders go out on WhatsApp from your own phone.
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { api, can, newKey, qs, rupees, type Me } from '../lib/api';
import { Card, dateText, Drawer, Field, Money, MoneyInput, Page, Pill, Table, Tabs, useLoad, useSaving } from '../ui';

type Party = {
  id: string; type: 'customer' | 'supplier' | 'both'; name: string; phone: string | null; email: string | null; gstin: string | null;
  state_code: string | null; credit_limit_paise: number | null; receivable_paise: number | null; payable_paise: number | null; store_credit_paise: number | null;
};
type LedgerLine = { entry_date: string; source_type: string; narration: string; account: string; debit_paise: number; credit_paise: number; balance_paise: number };

export function Parties({ me }: { me: Me }) {
  const [type, setType] = useState<'customer' | 'supplier'>('customer');
  const [q, setQ] = useState('');
  const list = useLoad<{ parties: Party[] }>(`/parties${qs({ type, q: q.trim() || undefined })}`);
  const [open, setOpen] = useState<Party | null>(null);
  const [adding, setAdding] = useState(false);
  const owed = list.data?.parties.reduce((s, p) => s + (type === 'customer' ? p.receivable_paise ?? 0 : p.payable_paise ?? 0), 0) ?? 0;
  return (
    <Page
      title="Customers & suppliers"
      sub={list.data ? (type === 'customer' ? `Customers owe you ${rupees(owed)} in total` : `You owe suppliers ${rupees(owed)} in total`) : undefined}
      actions={<>
        <Tabs tabs={[['customer', 'Customers'], ['supplier', 'Suppliers']]} value={type} onChange={setType} />
        {can(me, 'parties.edit') && <button className="btn primary" onClick={() => setAdding(true)}>Add {type}</button>}
      </>}
    >
      <input className="input search-input" type="search" placeholder="Search by name or phone" value={q} onChange={e => setQ(e.target.value)} />
      {list.error && <p className="error">{list.error}</p>}
      <Card pad={false}>
        <Table rows={list.data?.parties ?? []} rowKey={p => p.id} onRow={setOpen} empty={list.data ? `No ${type}s yet.` : 'Loading…'} cols={[
          { key: 'name', label: 'Name', render: p => <div><strong>{p.name}</strong>{p.phone && <div className="muted small">{p.phone}</div>}</div> },
          ...(type === 'customer'
            ? [
              { key: 'owe', label: 'Owes you', align: 'right' as const, render: (p: Party) => ((p.receivable_paise ?? 0) > 0 ? <Pill tone="warn">{rupees(p.receivable_paise!)}</Pill> : '—') },
              { key: 'credit', label: 'Store credit', align: 'right' as const, hideSm: true, render: (p: Party) => ((p.store_credit_paise ?? 0) > 0 ? <Money p={p.store_credit_paise!} /> : '—') },
              { key: 'limit', label: 'Credit limit', align: 'right' as const, hideSm: true, render: (p: Party) => (p.credit_limit_paise ? <Money p={p.credit_limit_paise} /> : '—') },
            ]
            : [{ key: 'owe', label: 'You owe', align: 'right' as const, render: (p: Party) => ((p.payable_paise ?? 0) > 0 ? <Pill tone="warn">{rupees(p.payable_paise!)}</Pill> : '—') }]),
          { key: 'gstin', label: 'GSTIN', hideSm: true, render: p => p.gstin ?? '—' },
        ]} />
      </Card>
      <AnimatePresence>
        {adding && <PartyForm me={me} type={type} onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} />}
        {open && <PartyDetail me={me} party={open} onClose={() => setOpen(null)} onChanged={() => list.reload()} />}
      </AnimatePresence>
    </Page>
  );
}

function PartyForm({ me, type, party, onClose, onDone }: { me: Me; type: 'customer' | 'supplier'; party?: Party; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: party?.name ?? '', phone: party?.phone?.replace(/^\+91/, '') ?? '', email: party?.email ?? '', gstin: party?.gstin ?? '',
    state_code: party?.state_code ?? '', address: '',
  });
  const [limit, setLimit] = useState<number | null>(party?.credit_limit_paise ?? null);
  const [opening, setOpening] = useState<number | null>(null);
  const [openingOwesUs, setOpeningOwesUs] = useState(type === 'customer');
  const s = useSaving();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF(x => ({ ...x, [k]: e.target.value }));
  async function save() {
    const body: Record<string, unknown> = { name: f.name.trim() };
    if (f.phone) body.phone = f.phone.replace(/\D/g, '').slice(-10);
    if (f.email) body.email = f.email;
    if (f.gstin) body.gstin = f.gstin.toUpperCase();
    if (f.state_code) body.state_code = f.state_code;
    if (f.address) body.address = f.address;
    if (limit !== null && can(me, 'parties.credit_limit')) body.credit_limit_paise = limit;
    if (await s.run(async () => {
      if (!body.name) throw new Error('Enter a name.');
      if (party) await api(`/parties/${party.id}`, { method: 'PATCH', body });
      else await api('/parties', { body: { ...body, type, ...(opening ? { opening_balance_paise: openingOwesUs ? opening : -opening } : {}) } });
    }, party ? 'Saved' : `${type === 'customer' ? 'Customer' : 'Supplier'} added`)) onDone();
  }
  return (
    <Drawer title={party ? `Edit ${party.name}` : `Add ${type}`} onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy} onClick={save}>{s.busy ? 'Saving…' : 'Save'}</button></>}>
      <div className="form-grid">
        <Field label="Name" wide><input className="input" autoFocus value={f.name} onChange={set('name')} /></Field>
        <Field label="Mobile"><span className="money-input"><span>+91</span><input className="input" inputMode="numeric" value={f.phone} onChange={set('phone')} /></span></Field>
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="GSTIN" hint="For business customers and suppliers"><input className="input" value={f.gstin} onChange={set('gstin')} maxLength={15} /></Field>
        <Field label="State code" hint="2 digits, e.g. 27 for Maharashtra"><input className="input" inputMode="numeric" maxLength={2} value={f.state_code} onChange={set('state_code')} /></Field>
        {!party && <Field label="Address" wide><input className="input" value={f.address} onChange={set('address')} /></Field>}
        {type === 'customer' && can(me, 'parties.credit_limit') && <Field label="Credit limit" hint="How much they may buy on credit"><MoneyInput value={limit} onChange={setLimit} placeholder="no credit" /></Field>}
        {!party && (
          <Field label="Old balance (optional)" hint={openingOwesUs ? 'They already owe you this' : 'You already owe them this'}>
            <MoneyInput value={opening} onChange={setOpening} />
            <label className="check"><input type="checkbox" checked={openingOwesUs} onChange={e => setOpeningOwesUs(e.target.checked)} /> They owe us</label>
          </Field>
        )}
      </div>
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}

function PartyDetail({ me, party, onClose, onChanged }: { me: Me; party: Party; onClose: () => void; onChanged: () => void }) {
  const detail = useLoad<Party>(`/parties/${party.id}`);
  const ledger = useLoad<{ lines: LedgerLine[] }>(`/parties/${party.id}/ledger`);
  const [paying, setPaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const p = detail.data ?? party;
  const owes = p.receivable_paise ?? 0, weOwe = p.payable_paise ?? 0;
  const reminder = p.phone && owes > 0
    ? `https://wa.me/${p.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Namaste ${p.name}, a gentle reminder that ${rupees(owes)} is due at ${me.business.name}. Thank you!`)}`
    : null;
  return (
    <Drawer title={p.name} onClose={onClose} wide footer={<>
      {can(me, 'parties.edit') && <button className="btn" onClick={() => setEditing(true)}>Edit details</button>}
      {reminder && <a className="btn" href={reminder} target="_blank" rel="noreferrer">Send WhatsApp reminder</a>}
      <span className="spacer" />
      {can(me, 'payments.receive', 'payments.make') && <button className="btn primary" onClick={() => setPaying(true)}>Record payment</button>}
    </>}>
      <div className="stats small">
        {(p.type !== 'supplier') && <div className="stat"><span className="stat-label">Owes you</span><strong className="num">{rupees(owes)}</strong></div>}
        {(p.type !== 'customer') && <div className="stat"><span className="stat-label">You owe</span><strong className="num">{rupees(weOwe)}</strong></div>}
        {(p.store_credit_paise ?? 0) > 0 && <div className="stat"><span className="stat-label">Store credit</span><strong className="num">{rupees(p.store_credit_paise!)}</strong></div>}
        {p.credit_limit_paise ? <div className="stat"><span className="stat-label">Credit limit</span><strong className="num">{rupees(p.credit_limit_paise)}</strong></div> : null}
      </div>
      <p className="muted small">{[p.phone, p.email, p.gstin && `GSTIN ${p.gstin}`].filter(Boolean).join(' · ')}</p>
      <div className="sub-head"><h3>Ledger</h3><span className="muted small">Balance above zero: they owe you. Below zero: you owe them.</span></div>
      <Table rows={ledger.data?.lines ?? []} rowKey={l => `${l.entry_date}${l.narration}${l.balance_paise}${l.debit_paise}`} empty="No entries yet." cols={[
        { key: 'date', label: 'Date', render: l => dateText(l.entry_date) },
        { key: 'what', label: 'Entry', render: l => l.narration },
        { key: 'dr', label: 'Debit', align: 'right', render: l => (l.debit_paise ? <Money p={l.debit_paise} /> : '') },
        { key: 'cr', label: 'Credit', align: 'right', render: l => (l.credit_paise ? <Money p={l.credit_paise} /> : '') },
        { key: 'bal', label: 'Balance', align: 'right', render: l => <Money p={l.balance_paise} sign /> },
      ]} />
      <AnimatePresence>
        {paying && <Payment me={me} party={p} onClose={() => setPaying(false)} onDone={() => { setPaying(false); detail.reload(); ledger.reload(); onChanged(); }} />}
        {editing && <PartyForm me={me} type={p.type === 'supplier' ? 'supplier' : 'customer'} party={p} onClose={() => setEditing(false)} onDone={() => { setEditing(false); detail.reload(); onChanged(); }} />}
      </AnimatePresence>
    </Drawer>
  );
}

function Payment({ me, party, onClose, onDone }: { me: Me; party: Party; onClose: () => void; onDone: () => void }) {
  const canIn = can(me, 'payments.receive'), canOut = can(me, 'payments.make');
  const [direction, setDirection] = useState<'in' | 'out'>(party.type === 'supplier' || !canIn ? 'out' : 'in');
  const [amount, setAmount] = useState<number | null>(direction === 'in' ? party.receivable_paise || null : party.payable_paise || null);
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const s = useSaving();
  async function save() {
    if (await s.run(() => {
      if (!amount) throw new Error('Enter the amount.');
      return api(`/parties/${party.id}/payments`, { body: { direction, amount_paise: amount, method, ...(note ? { note } : {}) }, idempotencyKey: newKey() });
    }, direction === 'in' ? 'Payment received' : 'Payment recorded')) onDone();
  }
  return (
    <Drawer title="Record payment" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy} onClick={save}>{s.busy ? 'Saving…' : 'Save'}</button></>}>
      {canIn && canOut && (
        <Tabs tabs={[['in', `Received from ${party.name.split(' ')[0]}`], ['out', `Paid to ${party.name.split(' ')[0]}`]]} value={direction} onChange={setDirection} />
      )}
      <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} autoFocus /></Field>
      <Field label="How">
        <select className="input" value={method} onChange={e => setMethod(e.target.value)}>
          <option value="cash">Cash</option><option value="upi">UPI</option><option value="bank">Bank transfer / cheque</option><option value="card">Card</option>
        </select>
      </Field>
      <Field label="Note (optional)"><input className="input" value={note} onChange={e => setNote(e.target.value)} placeholder="Cheque no., UTR…" /></Field>
      <p className="hint-left">Money is applied to their oldest unpaid bills first.</p>
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}
