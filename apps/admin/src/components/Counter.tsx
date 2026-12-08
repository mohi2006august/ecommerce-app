// The billing counter: scan → bill → pay → receipt. Built for speed with a scanner gun:
// scan, scan, Enter (cash), type what the customer handed over, Enter (paid), scan the next customer's item.
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { api, can, newKey, optionText, qs, rupees, type ApiError, type Counter, type Invoice, type Lookup, type Me } from '../lib/api';
import { beep } from '../lib/feedback';
import { printWith } from '../lib/print';
import { cameraScanSupported, startCameraScan, useScannerKeys } from '../lib/scanner';
import { Drawer, Field, Money, MoneyInput, Table, useSaving } from '../ui';

type Line = { variant: Lookup; qty: string };
type Method = 'cash' | 'upi' | 'card' | 'credit';
type Customer = { id: string; name: string; phone: string | null; receivable_paise: number | null; credit_limit_paise: number | null };
type Approval = { permission: string; requested: number; resolve: (token: string | null) => void };
const spring = { type: 'spring', bounce: 0, duration: 0.35 } as const;
const LOOSE = new Set(['kg', 'g', 'l', 'ml', 'm']); // sold by weight or length: the quantity can be a decimal

export function CounterScreen({ me }: { me: Me }) {
  const [counters, setCounters] = useState<Counter[] | null>(null);
  const [picked, setPicked] = useState(() => localStorage.getItem('counter') ?? '');
  const [error, setError] = useState('');
  const load = () => api<{ counters: Counter[] }>('/counters').then(r => { setCounters(r.counters.filter(c => c.is_active)); setError(''); }, e => setError(e.message));
  useEffect(() => { load(); }, []);

  if (!counters) return error ? <Notice text={error} action="Try again" onAction={load} /> : <p className="empty">Loading…</p>;
  if (!counters.length) return <Notice text="This shop has no billing counters yet. An owner can add one from the back office." />;
  const counter = counters.find(c => c.id === picked) ?? (counters.length === 1 ? counters[0] : undefined);
  if (!counter) {
    return (
      <section className="center-card">
        <h2>Which counter is this?</h2>
        <div className="choices">
          {counters.map(c => (
            <motion.button key={c.id} className="choice" whileTap={{ scale: 0.97 }} onClick={() => { localStorage.setItem('counter', c.id); setPicked(c.id); }}>
              <strong>{c.code}</strong><span>{c.name}</span>
            </motion.button>
          ))}
        </div>
      </section>
    );
  }
  if (!counter.open_session_id) return <OpenShift counter={counter} onOpened={load} />;
  const change = counters.length > 1 ? () => { localStorage.removeItem('counter'); setPicked(''); } : undefined;
  return <Billing key={counter.id} me={me} counter={counter} onChangeCounter={change} onShiftClosed={load} />;
}

function Notice({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  return (
    <section className="center-card">
      <p>{text}</p>
      {action && <button className="btn" onClick={onAction}>{action}</button>}
    </section>
  );
}

function OpenShift({ counter, onOpened }: { counter: Counter; onOpened: () => void }) {
  const [float, setFloat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function open(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/cash-sessions', { body: { counter_id: counter.id, opening_float_paise: Math.round(Number(float || 0) * 100) } });
      onOpened();
    } catch (x) { setError((x as Error).message); setBusy(false); }
  }
  return (
    <form className="center-card" onSubmit={open}>
      <h2>Open the shift on {counter.name}</h2>
      <p className="muted">Count the cash in the drawer before the first bill. It’s checked against the count when you close.</p>
      <label className="field-label">Cash in drawer
        <span className="money-input"><span>₹</span><input className="input" inputMode="decimal" autoFocus placeholder="0" value={float} onChange={e => setFloat(e.target.value.replace(/[^\d.]/g, ''))} /></span>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary wide" disabled={busy}>{busy ? 'Opening…' : 'Open shift'}</button>
    </form>
  );
}

function Billing({ me, counter, onChangeCounter, onShiftClosed }: { me: Me; counter: Counter; onChangeCounter?: () => void; onShiftClosed: () => void }) {
  const storeKey = `bill:${counter.id}`;
  const [lines, setLines] = useState<Line[]>(() => { try { return JSON.parse(localStorage.getItem(storeKey) ?? '[]'); } catch { return []; } });
  const [flash, setFlash] = useState<{ id: string; at: number } | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad: boolean; at: number } | null>(null);
  const [text, setText] = useState('');
  const [camera, setCamera] = useState(false);
  const [paying, setPaying] = useState<Method | null>(null);
  const [done, setDone] = useState<{ invoice: Invoice; change: number } | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [discount, setDiscount] = useState(0);
  const [panel, setPanel] = useState<'customer' | 'discount' | 'held' | 'shift' | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [heldCount, setHeldCount] = useState(0);
  const known = useRef(new Map<string, Lookup>()); // code → item, so a repeat scan adds instantly
  const key = useRef(newKey());
  const scanField = useRef<HTMLInputElement>(null);

  useEffect(() => { localStorage.setItem(storeKey, JSON.stringify(lines)); key.current = newKey(); }, [lines, storeKey]);
  useEffect(() => { key.current = newKey(); }, [customer, discount]);
  const countHeld = () => api<{ held_bills: { counter_id: string | null }[] }>('/held-bills').then(r => setHeldCount(r.held_bills.filter(h => h.counter_id === counter.id).length), () => {});
  useEffect(() => { countHeld(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(t);
  }, [notice]);

  const subtotal = lines.reduce((s, l) => s + Math.round(l.variant.price_paise * Number(l.qty)), 0);
  const off = Math.min(discount, subtotal);
  const total = Math.round((subtotal - off) / 100) * 100; // counter bills round to the rupee, like the server
  const items = lines.reduce((s, l) => s + (LOOSE.has(l.variant.unit) ? 1 : Number(l.qty)), 0);
  const say = (t: string, bad = false) => setNotice({ text: t, bad, at: Date.now() });

  async function scan(raw: string) {
    const code = raw.trim();
    if (!code) return;
    setDone(null); // the next customer's first item starts a new bill
    let v = known.current.get(code);
    if (!v) {
      try {
        v = await api<Lookup>(`/variants/lookup?code=${encodeURIComponent(code)}`);
        known.current.set(code, v);
      } catch (x) {
        const e = x as ApiError;
        beep(false);
        say(e.status === 404 ? `Nothing found for “${code}”. Check the code or add the product first.` : e.message, true);
        return;
      }
    }
    const item = v;
    beep(true);
    setLines(ls => {
      const i = ls.findIndex(l => l.variant.id === item.id);
      if (i < 0) return [{ variant: item, qty: '1' }, ...ls];
      return ls.map((l, j) => (j === i ? { ...l, qty: String(Number(l.qty) + 1) } : l));
    });
    setFlash({ id: item.id, at: Date.now() });
  }
  useScannerKeys(scan);

  const setQty = (id: string, qty: string) => setLines(ls => ls.map(l => (l.variant.id === id ? { ...l, qty } : l)));
  const remove = (id: string) => setLines(ls => ls.filter(l => l.variant.id !== id));

  function submitScan(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) { scan(text); setText(''); }
    else if (lines.length) setPaying('cash'); // Enter on an empty field: take cash
  }

  /** Over a limit (a big discount for a cashier): a manager approves on this counter with their PIN, then it goes through. */
  async function withApproval<T>(send: (token?: string) => Promise<T>): Promise<T> {
    try { return await send(); } catch (x) {
      const e = x as ApiError;
      if (e.code !== 'OVERRIDE_REQUIRED') throw e;
      const token = await new Promise<string | null>(resolve => setApproval({ permission: String(e.extra.permission), requested: Number(e.extra.requested), resolve }));
      setApproval(null);
      if (!token) throw e;
      return send(token);
    }
  }

  async function pay(method: Method, received: number, reference: string) {
    const invoice = await withApproval(token => api<Invoice>('/pos/invoices', {
      idempotencyKey: key.current, overrideToken: token,
      body: {
        counter_id: counter.id,
        lines: lines.map(l => ({ variant_id: l.variant.id, qty: l.qty })),
        ...(customer ? { party_id: customer.id } : {}),
        ...(off ? { bill_discount_paise: off } : {}),
        tenders: [{ method, amount_paise: total, ...(reference ? { reference } : {}) }],
      },
    }));
    beep(true);
    setTimeout(() => beep(true), 110);
    setDone({ invoice, change: method === 'cash' ? Math.max(0, received - invoice.total_paise) : 0 });
    setPaying(null);
    setLines([]);
    setCustomer(null);
    setDiscount(0);
  }

  async function hold() {
    const label = customer?.name ?? prompt('A name to find this bill again (optional):') ?? '';
    try {
      await api('/held-bills', { body: { counter_id: counter.id, label: label.slice(0, 50), cart: { lines, customer, discount } } });
      setLines([]);
      setCustomer(null);
      setDiscount(0);
      countHeld();
      say('Bill put on hold. Recall it any time.');
    } catch (x) { say((x as Error).message, true); }
  }
  function recall(cart: { lines: Line[]; customer: Customer | null; discount: number }) {
    setLines(cart.lines ?? []);
    setCustomer(cart.customer ?? null);
    setDiscount(cart.discount ?? 0);
    setPanel(null);
    countHeld();
  }

  return (
    <div className="counter">
      <section className="bill" aria-label="Bill">
        <form className="scan" onSubmit={submitScan}>
          <ScanIcon />
          <input
            ref={scanField} className="scan-input" autoFocus enterKeyHint="go" autoComplete="off" spellCheck={false}
            placeholder="Scan a barcode or type a SKU" aria-label="Barcode or SKU" value={text} onChange={e => setText(e.target.value)}
          />
          {cameraScanSupported && (
            <button type="button" className="btn quiet" onClick={() => setCamera(c => !c)} aria-pressed={camera}>{camera ? 'Stop camera' : 'Camera'}</button>
          )}
        </form>
        <AnimatePresence>
          {notice && (
            <motion.p key={notice.at} className={`notice${notice.bad ? ' bad' : ''}`} role="status" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring}>
              {notice.text}
            </motion.p>
          )}
        </AnimatePresence>
        <AnimatePresence>{camera && <CameraPanel onCode={scan} onClose={() => setCamera(false)} />}</AnimatePresence>

        {lines.length === 0 ? (
          <div className="bill-empty">
            <BarsArt />
            <p><strong>Scan an item to start a bill.</strong></p>
            <p className="muted">USB and Bluetooth scanners work anywhere on this screen.</p>
          </div>
        ) : (
          <ul className="bill-lines">
            <AnimatePresence initial={false}>
              {lines.map(l => (
                <BillLine key={l.variant.id} line={l} flashAt={flash?.id === l.variant.id ? flash.at : 0} onQty={q => setQty(l.variant.id, q)} onRemove={() => remove(l.variant.id)} />
              ))}
            </AnimatePresence>
          </ul>
        )}
      </section>

      <aside className="pay-panel" aria-label="Payment">
        <div className="shift-row">
          <span>{counter.name} · {counter.code}</span>
          {onChangeCounter && <button className="link" onClick={onChangeCounter}>Change</button>}
        </div>
        <div className="bill-tools">
          <button className={`tool${customer ? ' on' : ''}`} onClick={() => setPanel('customer')}>{customer ? customer.name : '+ Customer'}</button>
          {can(me, 'sales.discount') && <button className={`tool${off ? ' on' : ''}`} disabled={!lines.length} onClick={() => setPanel('discount')}>{off ? `−${rupees(off)}` : 'Discount'}</button>}
          <button className="tool" disabled={!lines.length} onClick={hold}>Hold</button>
          <button className="tool" disabled={!heldCount} onClick={() => setPanel('held')}>Recall{heldCount ? ` (${heldCount})` : ''}</button>
          {can(me, 'shift.open_close') && <button className="tool" onClick={() => setPanel('shift')}>Shift</button>}
        </div>
        <div className="sums">
          <div className="sum-row"><span>{items ? `${items} item${items === 1 ? '' : 's'}` : 'No items'}</span><span className="num">{rupees(subtotal)}</span></div>
          {off > 0 && <div className="sum-row"><span>Discount</span><span className="num">−{rupees(off)}</span></div>}
          {total !== subtotal - off && <div className="sum-row muted"><span>Round off</span><span className="num">{total > subtotal - off ? '+' : '−'}{rupees(Math.abs(total - (subtotal - off)))}</span></div>}
          <div className="grand"><span>Total</span><span className="num">{rupees(total)}</span></div>
          <p className="muted small">Prices include GST.</p>
        </div>
        <div className="tenders">
          {(['cash', 'upi', 'card'] as const).map(m => (
            <motion.button key={m} className={`tender${m === 'cash' ? ' main' : ''}`} whileTap={{ scale: 0.97 }} disabled={!lines.length} onClick={() => setPaying(m)}>
              {m === 'cash' ? 'Cash' : m === 'upi' ? 'UPI' : 'Card'}
              {m === 'cash' && <kbd>Enter</kbd>}
            </motion.button>
          ))}
          {customer && can(me, 'sales.credit') && <motion.button className="tender credit" whileTap={{ scale: 0.97 }} disabled={!lines.length} onClick={() => setPaying('credit')}>On credit</motion.button>}
        </div>
        {lines.length > 0 && <button className="link danger" onClick={() => { if (confirm('Clear this bill?')) { setLines([]); setCustomer(null); setDiscount(0); } }}>Clear bill</button>}
      </aside>

      <AnimatePresence>
        {panel === 'customer' && <CustomerPicker current={customer} onPick={c => { setCustomer(c); setPanel(null); }} onClose={() => setPanel(null)} />}
        {panel === 'discount' && <DiscountPanel subtotal={subtotal} current={off} onSet={d => { setDiscount(d); setPanel(null); }} onClose={() => setPanel(null)} />}
        {panel === 'held' && <HeldBills counterId={counter.id} onRecall={recall} onClose={() => setPanel(null)} />}
        {panel === 'shift' && <ShiftPanel me={me} counter={counter} onClose={() => setPanel(null)} onClosed={onShiftClosed} />}
        {approval && <ApprovalPanel approval={approval} />}
      </AnimatePresence>

      <AnimatePresence>
        {paying && <PaySheet method={paying} total={total} customer={customer} onCancel={() => { setPaying(null); scanField.current?.focus(); }} onPay={pay} />}
      </AnimatePresence>
      <AnimatePresence>
        {done && <Done invoice={done.invoice} change={done.change} onNext={() => { setDone(null); scanField.current?.focus(); }} />}
      </AnimatePresence>
    </div>
  );
}

function BillLine({ line, flashAt, onQty, onRemove }: { line: Line; flashAt: number; onQty: (q: string) => void; onRemove: () => void }) {
  const v = line.variant;
  const loose = LOOSE.has(v.unit);
  const qty = Number(line.qty);
  const short = qty > Number(v.on_hand);
  return (
    <motion.li className="bill-line" layout initial={{ opacity: 0, y: -14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -30 }} transition={spring}>
      {flashAt > 0 && <motion.span key={flashAt} className="line-flash" initial={{ opacity: 1 }} animate={{ opacity: 0 }} transition={{ duration: 1.1 }} aria-hidden="true" />}
      <div className="bl-main">
        <div className="bl-name">{v.name}{optionText(v.option_values) ? <span className="muted"> · {optionText(v.option_values)}</span> : null}</div>
        <div className="bl-sub">{v.sku} · {rupees(v.price_paise)}{loose ? ` per ${v.unit}` : ''}{short && <span className="warn"> · only {Number(v.on_hand)} in stock</span>}</div>
      </div>
      {loose ? (
        <span className="qty-input">
          <input
            className="input" inputMode="decimal" aria-label={`Quantity in ${v.unit}`} value={line.qty}
            onChange={e => onQty(e.target.value.replace(/[^\d.]/g, ''))}
            onBlur={e => onQty(String(Math.max(0.001, Math.round(Number(e.target.value || 0) * 1000) / 1000)))}
          />
          {v.unit}
        </span>
      ) : (
        <span className="stepper">
          <button onClick={() => (qty <= 1 ? onRemove() : onQty(String(qty - 1)))} aria-label="One less">−</button>
          <output className="num">{qty}</output>
          <button onClick={() => onQty(String(qty + 1))} aria-label="One more">+</button>
        </span>
      )}
      <span className="bl-total num">{rupees(Math.round(v.price_paise * qty))}</span>
      <button className="icon-btn" onClick={onRemove} aria-label={`Remove ${v.name}`}>×</button>
    </motion.li>
  );
}

function CameraPanel({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const cb = useRef(onCode);
  cb.current = onCode;
  const [error, setError] = useState('');
  useEffect(() => startCameraScan(video.current!, c => cb.current(c), setError), []);
  return (
    <motion.div className="camera" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={spring}>
      <div className="camera-frame">
        <video ref={video} muted playsInline />
        <span className="camera-line" aria-hidden="true" />
        {error && <p className="camera-error">{error}</p>}
      </div>
      <div className="camera-bar"><span className="muted">Hold the barcode inside the frame. Each item adds when it’s read.</span><button className="link" onClick={onClose}>Done</button></div>
    </motion.div>
  );
}

const METHOD_NAME: Record<Method, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', credit: 'On credit' };

function PaySheet({ method, total, customer, onCancel, onPay }: { method: Method; total: number; customer: Customer | null; onCancel: () => void; onPay: (m: Method, received: number, ref: string) => Promise<void> }) {
  const [given, setGiven] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const received = given ? Math.round(Number(given) * 100) : total;
  const short = method === 'cash' && received < total;
  // Notes a customer is likely to hand over for this total.
  const quick = [...new Set([50000, 10000, 5000, 2000, 1000].map(n => Math.ceil(total / n) * n))].filter(n => n > total).sort((a, b) => a - b).slice(0, 3);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onCancel();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [busy, onCancel]);

  async function confirm(e?: FormEvent) {
    e?.preventDefault();
    if (short || busy) return;
    setBusy(true);
    setError('');
    try { await onPay(method, received, reference.trim()); } catch (x) {
      const err = x as ApiError;
      beep(false);
      setError(err.code === 'TENDER_MISMATCH' ? `The server’s total is ${rupees(Number(err.extra.total_paise))}. Check the bill and try again.` : err.message);
      setBusy(false);
    }
  }

  return (
    <>
      <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => !busy && onCancel()} />
      <motion.form
        className="pay-sheet" role="dialog" aria-modal="true" aria-label={`Pay by ${method}`} onSubmit={confirm}
        initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 24, scale: 0.98 }} transition={spring}
      >
        <p className="muted">{METHOD_NAME[method]}{method === 'credit' ? '' : ' payment'}</p>
        <p className="sheet-total num">{rupees(total)}</p>
        {method === 'cash' ? (
          <>
            <label className="field-label">Cash received
              <span className="money-input big"><span>₹</span><input className="input" inputMode="decimal" autoFocus placeholder={String(total / 100)} value={given} onChange={e => setGiven(e.target.value.replace(/[^\d.]/g, ''))} /></span>
            </label>
            <div className="quick">
              <button type="button" className="chip" onClick={() => setGiven('')}>Exact</button>
              {quick.map(n => <button type="button" key={n} className="chip" onClick={() => setGiven(String(n / 100))}>{rupees(n)}</button>)}
            </div>
            <p className={`change${short ? ' bad' : ''}`}>{short ? `${rupees(total - received)} more needed` : <>Change <strong className="num">{rupees(received - total)}</strong></>}</p>
          </>
        ) : method === 'credit' && customer ? (
          <p className="muted">
            Goes on {customer.name}’s account. They’ll owe <strong className="num">{rupees((customer.receivable_paise ?? 0) + total)}</strong> in total
            {customer.credit_limit_paise ? ` (credit limit ${rupees(customer.credit_limit_paise)})` : ''}.
          </p>
        ) : (
          <>
            <p className="muted">
              {method === 'upi' ? 'Ask the customer to pay to the shop’s UPI QR. Confirm only after the payment shows up.' : 'Charge this amount on the card machine. Confirm when it’s approved.'}
            </p>
            <label className="field-label">{method === 'upi' ? 'UPI reference (optional)' : 'Approval code (optional)'}
              <input className="input" autoFocus value={reference} onChange={e => setReference(e.target.value.slice(0, 100))} />
            </label>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="sheet-actions">
          <button type="button" className="btn quiet" onClick={onCancel} disabled={busy}>Back</button>
          <button className="btn primary" disabled={busy || short}>{busy ? 'Saving…' : { cash: 'Paid', upi: 'UPI received', card: 'Card approved', credit: 'Put on their account' }[method]} <kbd>Enter</kbd></button>
        </div>
      </motion.form>
    </>
  );
}

function Done({ invoice, change, onNext }: { invoice: Invoice; change: number; onNext: () => void }) {
  const [printing, setPrinting] = useState<Invoice | null>(null);
  async function print() {
    // The full invoice has the shop's GSTIN and address; fall back to what the sale returned.
    const full = await api<Invoice>(`/invoices/${invoice.id}`).catch(() => invoice);
    setPrinting(full);
    printWith('size: 80mm auto; margin: 3mm');
  }
  return (
    <>
      <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
      <motion.div className="done" role="dialog" aria-modal="true" aria-label="Bill paid" initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ type: 'spring', bounce: 0.18, duration: 0.45 }}>
        <svg className="done-tick" viewBox="0 0 52 52" aria-hidden="true">
          <circle cx="26" cy="26" r="24" />
          <motion.path d="M15 27l7 7 15-16" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.35, delay: 0.12 }} />
        </svg>
        <h2>Paid · {rupees(invoice.total_paise)}</h2>
        <p className="muted num">{invoice.number}</p>
        {change > 0 && <p className="change">Give change <strong className="num">{rupees(change)}</strong></p>}
        <div className="sheet-actions">
          <button className="btn quiet" onClick={print}>Print receipt</button>
          <button className="btn primary" autoFocus onClick={onNext}>New bill <kbd>Enter</kbd></button>
        </div>
        <p className="muted small">Or just scan the next item.</p>
      </motion.div>
      {printing && createPortal(<Receipt invoice={printing} />, document.body)}
    </>
  );
}

function Receipt({ invoice }: { invoice: Invoice }) {
  const date = new Date(invoice.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <div className="print-root receipt-print">
      {invoice.shop && <h1>{invoice.shop.name}</h1>}
      {invoice.shop?.address && <p className="c">{invoice.shop.address}</p>}
      {invoice.shop?.gstin && <p className="c">GSTIN {invoice.shop.gstin}</p>}
      <p className="c">Tax invoice {invoice.number}<br />{date}</p>
      <hr />
      {invoice.lines.map(l => (
        <div key={l.id} className="rl">
          <div>{l.description}</div>
          <div className="r"><span>{Number(l.qty)} × {rupees(l.unit_price_paise)}</span><span>{rupees(l.total_paise)}</span></div>
        </div>
      ))}
      <hr />
      <div className="r"><span>Taxable value</span><span>{rupees(invoice.taxable_paise)}</span></div>
      {invoice.igst_paise > 0 ? <div className="r"><span>IGST</span><span>{rupees(invoice.igst_paise)}</span></div> : (
        <>
          <div className="r"><span>CGST</span><span>{rupees(invoice.cgst_paise)}</span></div>
          <div className="r"><span>SGST</span><span>{rupees(invoice.sgst_paise)}</span></div>
        </>
      )}
      {invoice.round_off_paise !== 0 && <div className="r"><span>Round off</span><span>{rupees(invoice.round_off_paise)}</span></div>}
      <div className="r big"><span>Total</span><span>{rupees(invoice.total_paise)}</span></div>
      {invoice.payments.map((p, i) => <div key={i} className="r"><span>Paid by {p.method.toUpperCase()}</span><span>{rupees(p.amount_paise)}</span></div>)}
      <hr />
      <p className="c">Thank you. Please visit again.</p>
    </div>
  );
}

const ScanIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M11 8v8M14 8v8M17 8v8" />
  </svg>
);

const BarsArt = () => (
  <svg className="bars-art" viewBox="0 0 120 60" aria-hidden="true">
    {[0, 6, 9, 15, 21, 24, 30, 36, 39, 45, 51, 54, 60, 66, 69, 75, 81, 84, 90, 96, 99, 105, 111, 114].map((x, i) => (
      <rect key={x} x={x + 2} y="4" width={i % 3 === 0 ? 3 : 1.6} height="52" rx="0.5" />
    ))}
  </svg>
);

// ── Counter extras ──

function CustomerPicker({ current, onPick, onClose }: { current: Customer | null; onPick: (c: Customer | null) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Customer[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const s = useSaving();
  useEffect(() => {
    const t = setTimeout(() => {
      api<{ parties: Customer[] }>(`/parties${qs({ type: 'customer', q: q.trim() || undefined })}`).then(r => setFound(r.parties), () => {});
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  const add = () => s.run(async () => {
    if (!name.trim()) throw new Error('Enter their name.');
    const c = await api<Customer>('/parties', { body: { type: 'customer', name: name.trim(), ...(phone ? { phone: phone.replace(/\D/g, '').slice(-10) } : {}) } });
    onPick({ ...c, receivable_paise: 0 });
  });
  return (
    <Drawer title="Customer on this bill" onClose={onClose} footer={current ? <><button className="btn danger-quiet" onClick={() => onPick(null)}>Remove customer</button><span className="spacer" /></> : undefined}>
      <input className="input" autoFocus placeholder="Search name or phone" value={q} onChange={e => setQ(e.target.value)} aria-label="Search customers" />
      <ul className="pick-list">
        {found.map(c => (
          <li key={c.id}>
            <button onClick={() => onPick(c)}>
              <span><strong>{c.name}</strong>{c.phone && <span className="muted small"> {c.phone}</span>}</span>
              {(c.receivable_paise ?? 0) > 0 && <span className="pill warn">owes {rupees(c.receivable_paise!)}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="sub-head"><h3>New customer</h3></div>
      <div className="form-grid">
        <Field label="Name"><input className="input" value={name} onChange={e => setName(e.target.value)} /></Field>
        <Field label="Mobile"><input className="input" inputMode="numeric" value={phone} onChange={e => setPhone(e.target.value)} /></Field>
      </div>
      <button className="btn" disabled={s.busy} onClick={add}>Add and use</button>
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}

function DiscountPanel({ subtotal, current, onSet, onClose }: { subtotal: number; current: number; onSet: (paise: number) => void; onClose: () => void }) {
  const [percent, setPercent] = useState(false);
  const [rs, setRs] = useState<number | null>(current || null);
  const [pc, setPc] = useState('');
  const off = percent ? Math.round((subtotal * Number(pc || 0)) / 100) : rs ?? 0;
  return (
    <Drawer title="Discount on the bill" onClose={onClose} footer={<>{current > 0 && <button className="btn danger-quiet" onClick={() => onSet(0)}>Remove discount</button>}<span className="spacer" /><button className="btn primary" disabled={off <= 0 || off > subtotal} onClick={() => onSet(off)}>Apply</button></>}>
      <div className="seg small">
        <button className="seg-btn" aria-selected={!percent} onClick={() => setPercent(false)}>{!percent && <span className="seg-on" />}In ₹</button>
        <button className="seg-btn" aria-selected={percent} onClick={() => setPercent(true)}>{percent && <span className="seg-on" />}In %</button>
      </div>
      {percent
        ? <Field label="Percent off"><input className="input" inputMode="decimal" autoFocus value={pc} onChange={e => setPc(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
        : <Field label="Amount off"><MoneyInput value={rs} onChange={setRs} autoFocus /></Field>}
      <div className="sum-lines">
        <div><span>Bill</span><Money p={subtotal} /></div>
        <div><span>Discount{subtotal ? ` (${((off / subtotal) * 100).toFixed(1)}%)` : ''}</span><span className="num">−{rupees(off)}</span></div>
        <div className="big"><span>New total</span><Money p={Math.round((subtotal - Math.min(off, subtotal)) / 100) * 100} /></div>
      </div>
      <p className="hint-left">The discount is spread across the items, so GST stays right. Above your limit, a manager approves with their PIN.</p>
    </Drawer>
  );
}

type Held = { id: string; counter_id: string | null; label: string | null; cart: { lines: Line[]; customer: Customer | null; discount: number }; created_at: string };
function HeldBills({ counterId, onRecall, onClose }: { counterId: string; onRecall: (cart: Held['cart']) => void; onClose: () => void }) {
  const [list, setList] = useState<Held[] | null>(null);
  const load = () => api<{ held_bills: Held[] }>('/held-bills').then(r => setList(r.held_bills.filter(h => h.counter_id === counterId)), () => setList([]));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const take = async (h: Held) => { await api(`/held-bills/${h.id}`, { method: 'DELETE' }); onRecall(h.cart); };
  const drop = async (h: Held) => { if (confirm('Throw this held bill away?')) { await api(`/held-bills/${h.id}`, { method: 'DELETE' }); load(); } };
  return (
    <Drawer title="Bills on hold" onClose={onClose}>
      {!list ? <p className="empty">Loading…</p> : !list.length ? <p className="empty">Nothing on hold.</p> : (
        <ul className="pick-list">
          {list.map(h => {
            const total = (h.cart.lines ?? []).reduce((s, l) => s + Math.round(l.variant.price_paise * Number(l.qty)), 0) - (h.cart.discount ?? 0);
            return (
              <li key={h.id} className="held">
                <button onClick={() => take(h)}>
                  <span><strong>{h.label || 'Unnamed bill'}</strong><span className="muted small"> · {(h.cart.lines ?? []).length} items · {new Date(h.created_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></span>
                  <Money p={total} />
                </button>
                <button className="icon-btn" onClick={() => drop(h)} aria-label="Throw away">×</button>
              </li>
            );
          })}
        </ul>
      )}
    </Drawer>
  );
}

type Shift = {
  id: string; status: string; counter_code: string; opened_at: string; opening_float_paise: number; expected_paise?: number; counted_paise: number | null; variance_paise: number | null;
  bills: number; voids: number; sales_paise: number; discount_paise: number; credit_sales_paise: number; returns: number; returns_paise: number;
  tenders: { method: string; direction: string; count: number; amount_paise: number }[]; movements: { kind: string; direction: string; amount_paise: number; note: string }[];
};
const MOVES: [string, string][] = [['petty_expense', 'Shop expense paid from the drawer'], ['bank_deposit', 'Cash taken to the bank'], ['owner_withdrawal', 'Owner took cash'], ['owner_deposit', 'Owner put cash in'], ['change_from_bank', 'Change brought from the bank']];

function ShiftPanel({ me, counter, onClose, onClosed }: { me: Me; counter: Counter; onClose: () => void; onClosed: () => void }) {
  const [report, setReport] = useState<Shift | null>(null);
  const [kind, setKind] = useState('petty_expense');
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [counted, setCounted] = useState<number | null>(null);
  const [closed, setClosed] = useState<Shift | null>(null);
  const s = useSaving();
  const load = () => api<Shift>(`/cash-sessions/${counter.open_session_id}`).then(setReport, () => {});
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const move = async () => { if (await s.run(() => { if (!amount || !note.trim()) throw new Error('Enter the amount and what it was for.'); return api(`/cash-sessions/${counter.open_session_id}/movements`, { body: { kind, amount_paise: amount, note: note.trim() } }); }, 'Saved')) { setAmount(null); setNote(''); load(); } };
  const close = async () => {
    if (counted === null) { s.setError('Count the cash in the drawer and enter it.'); return; }
    if (!confirm('Close the shift? No more bills on this counter until a new shift is opened.')) return;
    await s.run(async () => setClosed(await api<Shift>(`/cash-sessions/${counter.open_session_id}/close`, { body: { counted_paise: counted } })));
  };
  const z = closed ?? report;
  const cashIn = (z?.tenders ?? []).filter(t => t.method === 'cash');
  return (
    <Drawer title={closed ? 'Shift closed' : `Shift on ${counter.name}`} onClose={closed ? () => { onClose(); onClosed(); } : onClose} footer={closed
      ? <><button className="btn" onClick={() => printWith('size: 80mm auto; margin: 3mm')}>Print Z report</button><span className="spacer" /><button className="btn primary" onClick={() => { onClose(); onClosed(); }}>Done</button></>
      : <><span className="spacer" /><button className="btn primary" disabled={s.busy} onClick={close}>Close shift</button></>}>
      {!z ? <p className="empty">Loading…</p> : (
        <>
          <p className="muted">Opened {new Date(z.opened_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} with <Money p={z.opening_float_paise} /> in the drawer.</p>
          <div className="sum-lines">
            <div><span>Bills</span><span className="num">{z.bills}{z.voids ? ` (${z.voids} cancelled)` : ''}</span></div>
            <div><span>Sales</span><Money p={z.sales_paise} /></div>
            {z.discount_paise > 0 && <div><span>Discounts given</span><Money p={z.discount_paise} /></div>}
            {z.credit_sales_paise > 0 && <div><span>Sold on credit</span><Money p={z.credit_sales_paise} /></div>}
            {z.returns > 0 && <div><span>Returns ({z.returns})</span><Money p={z.returns_paise} /></div>}
            {(z.tenders ?? []).map(t => <div key={`${t.method}${t.direction}`}><span>{t.direction === 'in' ? '' : 'Refunds: '}{METHOD_NAME[t.method as Method] ?? t.method.toUpperCase()} ({t.count})</span><Money p={t.amount_paise} /></div>)}
            {(z.movements ?? []).map((m, i) => <div key={i}><span>{m.direction === 'in' ? 'Cash in' : 'Cash out'}: {m.note}</span><Money p={m.amount_paise} /></div>)}
            {z.expected_paise !== undefined && <div className="big"><span>Cash that should be in the drawer</span><Money p={z.expected_paise} /></div>}
            {closed && <div><span>Counted</span><Money p={closed.counted_paise ?? 0} /></div>}
            {closed && <div className="big"><span>{(closed.variance_paise ?? 0) === 0 ? 'Matches exactly' : (closed.variance_paise ?? 0) < 0 ? 'Short' : 'Over'}</span><Money p={Math.abs(closed.variance_paise ?? 0)} /></div>}
          </div>
          {!closed && (
            <>
              {can(me, 'cash.in_out') && (
                <>
                  <div className="sub-head"><h3>Cash in or out</h3></div>
                  <div className="form-grid">
                    <Field label="What"><select className="input" value={kind} onChange={e => setKind(e.target.value)}>{MOVES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                    <Field label="Amount"><MoneyInput value={amount} onChange={setAmount} /></Field>
                    <Field label="Note" wide><input className="input" value={note} onChange={e => setNote(e.target.value)} placeholder="Tea and snacks, deposit slip no.…" /></Field>
                  </div>
                  <button className="btn" disabled={s.busy} onClick={move}>Save</button>
                </>
              )}
              <div className="sub-head"><h3>Close the shift</h3><span className="muted small">Count the notes and coins in the drawer.</span></div>
              <Field label="Cash counted"><MoneyInput value={counted} onChange={setCounted} /></Field>
            </>
          )}
          {cashIn.length === 0 && !closed && <p className="hint-left">No cash bills yet in this shift.</p>}
        </>
      )}
      {s.error && <p className="error">{s.error}</p>}
      {closed && createPortal(
        <div className="print-root receipt-print">
          <h1>Z report · {closed.counter_code}</h1>
          <p className="c">{new Date(closed.opened_at).toLocaleString('en-IN')}<br />to {new Date().toLocaleString('en-IN')}</p>
          <hr />
          <div className="r"><span>Opening cash</span><span>{rupees(closed.opening_float_paise)}</span></div>
          <div className="r"><span>Bills</span><span>{closed.bills}</span></div>
          <div className="r"><span>Sales</span><span>{rupees(closed.sales_paise)}</span></div>
          {closed.tenders.map(t => <div className="r" key={`${t.method}${t.direction}`}><span>{t.direction === 'in' ? '' : '− '}{t.method.toUpperCase()} ({t.count})</span><span>{rupees(t.amount_paise)}</span></div>)}
          <hr />
          <div className="r"><span>Expected cash</span><span>{rupees(closed.expected_paise ?? 0)}</span></div>
          <div className="r"><span>Counted</span><span>{rupees(closed.counted_paise ?? 0)}</span></div>
          <div className="r big"><span>Difference</span><span>{rupees(closed.variance_paise ?? 0)}</span></div>
        </div>,
        document.body,
      )}
    </Drawer>
  );
}

/** A manager approves an over-limit action on this counter with their PIN (needs a registered counter). */
function ApprovalPanel({ approval }: { approval: Approval }) {
  const [staff, setStaff] = useState<{ user_id: string; name: string }[] | null>(null);
  const [problem, setProblem] = useState('');
  const [who, setWho] = useState('');
  const [pin, setPin] = useState('');
  const s = useSaving();
  useEffect(() => {
    api<{ staff: { user_id: string; name: string }[] }>('/device').then(r => { setStaff(r.staff); setWho(r.staff[0]?.user_id ?? ''); }, () => setProblem('Manager approval works on a registered billing counter. The owner can set this browser up in Settings → Billing counters.'));
  }, []);
  const what = approval.permission === 'sales.discount' ? `a ${approval.requested}% discount` : approval.permission === 'returns.refund_cash' ? `a cash refund of ${rupees(approval.requested)}` : `a stock change worth ${rupees(approval.requested)}`;
  const approve = () => s.run(async () => {
    const r = await api<{ override_token: string }>('/auth/override', { body: { user_id: who, pin, permission: approval.permission, max_value: approval.requested } });
    approval.resolve(r.override_token);
  });
  return (
    <Drawer title="Manager approval" onClose={() => approval.resolve(null)} footer={<><span className="spacer" /><button className="btn" onClick={() => approval.resolve(null)}>Cancel</button>{staff && <button className="btn primary" disabled={s.busy || pin.length < 4 || !who} onClick={approve}>Approve</button>}</>}>
      <p>This bill has {what}, which is more than you can give on your own.</p>
      {problem ? <p className="error">{problem}</p> : !staff ? <p className="empty">Loading…</p> : (
        <>
          <Field label="Manager"><select className="input" value={who} onChange={e => setWho(e.target.value)}>{staff.map(m => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</select></Field>
          <Field label="Their PIN"><input className="input code" type="password" inputMode="numeric" maxLength={6} autoFocus value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></Field>
        </>
      )}
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}
