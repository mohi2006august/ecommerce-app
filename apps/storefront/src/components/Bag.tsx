// The bag sheet and checkout: bag → sign in → pay → receipt. Steps slide forward and back
// along the same axis, so you always know which way "back" is.
import { AnimatePresence, motion, useMotionValue, useSpring, useTransform } from 'motion/react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { api, type ApiError, type Checkout } from '../lib/api';
import { initials, look, optionText, rupees } from '../lib/look';
import { haptic, project, spring } from '../lib/motion';
import { navigate } from '../lib/router';
import { bag, bagActions, bagView, catalog, me, refreshCatalog, shop, ui, useStore } from '../lib/store';
import { Stepper } from './ProductStage';
import { Sheet } from './Sheet';
import { SignIn } from './SignIn';

type Step = 'bag' | 'signin' | 'pay' | 'done';
type Item = ReturnType<typeof bagView>[number];
type Paid = { checkout: Checkout; items: Item[] };
const TITLES: Record<Step, string> = { bag: 'Your bag', signin: 'Sign in', pay: 'Pay', done: 'Thank you' };
// randomUUID needs a secure page; a phone testing over the LAN (http://192.168...) doesn't have one.
const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const slide = {
  enter: (d: number) => ({ x: `${d * 28}%`, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (d: number) => ({ x: `${d * -28}%`, opacity: 0 }),
};

export function BagSheet() {
  const { bagOpen } = useStore(ui);
  return <AnimatePresence>{bagOpen && <BagFlow key="bag" />}</AnimatePresence>;
}

function BagFlow() {
  const customer = useStore(me);
  const [step, setStep] = useState<Step>('bag');
  const [paid, setPaid] = useState<Paid | null>(null);
  const dir = useRef(1);
  const go = (next: Step, d = 1) => { dir.current = d; setStep(next); };
  const close = () => ui.set(u => ({ ...u, bagOpen: false }));
  const canGoBack = step === 'signin' || step === 'pay';

  return (
    <Sheet title={TITLES[step]} onClose={close} aside={canGoBack && <button className="link" onClick={() => go('bag', -1)}>Back</button>}>
      <div className="steps">
        <AnimatePresence initial={false} custom={dir.current} mode="popLayout">
          <motion.div key={step} custom={dir.current} variants={slide} initial="enter" animate="center" exit="exit" transition={spring}>
            {step === 'bag' && <BagList onCheckout={() => go(customer ? 'pay' : 'signin')} />}
            {step === 'signin' && <SignIn onDone={() => go('pay')} />}
            {step === 'pay' && <Pay onPaid={p => { setPaid(p); go('done'); }} />}
            {step === 'done' && paid && <Receipt paid={paid} onDone={() => { close(); navigate('/orders'); }} />}
          </motion.div>
        </AnimatePresence>
      </div>
    </Sheet>
  );
}

function BagList({ onCheckout }: { onCheckout: () => void }) {
  const items = bagView(useStore(bag), useStore(catalog));
  const customer = useStore(me);
  const total = items.reduce((s, i) => s + i.total, 0);
  const soldOutItems = items.filter(i => !i.variant.in_stock);
  if (!items.length) {
    return <p className="empty" style={{ padding: '36px 0' }}>Your bag is empty.<br />Things you add from the shelf show up here.</p>;
  }
  return (
    <>
      <ul className="lines">
        <AnimatePresence initial={false}>
          {items.map(i => <Line key={i.variantId} item={i} />)}
        </AnimatePresence>
      </ul>
      <p className="note">Swipe an item left to remove it.</p>
      <div className="totals">
        <div className="totals-row big"><span>Total</span><span className="num">{rupees(total)}</span></div>
        <p className="note" style={{ marginTop: 0 }}>Prices include GST. Pay now, pick up at the counter.</p>
      </div>
      {soldOutItems.length > 0 && <p className="error">Some items just sold out. Remove them to continue.</p>}
      <motion.button className="btn accent full" style={{ marginTop: 16 }} whileTap={{ scale: 0.98 }} disabled={soldOutItems.length > 0} onClick={onCheckout}>
        {customer ? `Checkout · ${rupees(total)}` : 'Continue'}
      </motion.button>
    </>
  );
}

function Line({ item }: { item: Item }) {
  const x = useMotionValue(0);
  const reveal = useTransform(x, [-150, -30, 0], [1, 0.5, 0]);
  const { face, ink } = look(item.product);
  return (
    <motion.li className="line" layout initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, height: 0, marginTop: -10 }} transition={spring}>
      <motion.div className="line-del" style={{ opacity: reveal }} aria-hidden="true">Remove</motion.div>
      <motion.div
        className="line-body" style={{ x, '--face': face, '--ink-face': ink } as never}
        drag="x" dragDirectionLock dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: 0.85, right: 0.04 }}
        onDragEnd={(_, info) => {
          if (info.offset.x + project(info.velocity.x, 0.99) < -160) { haptic(14); bagActions.remove(item.variantId); }
        }}
      >
        <div className="swatch" aria-hidden="true" style={item.product.images[0] ? { backgroundImage: `url(${item.product.images[0].url})` } : undefined}>
          {!item.product.images[0] && initials(item.product.name)}
        </div>
        <div>
          <div className="line-name">{item.product.name}</div>
          <div className="line-sub">
            {optionText(item.variant.option_values) || item.variant.sku}
            {!item.variant.in_stock && <span style={{ color: 'var(--bad)' }}> · Sold out</span>}
          </div>
        </div>
        <div className="line-end">
          <span className="num" style={{ fontWeight: 650 }}>{rupees(item.total)}</span>
          <Stepper small value={item.qty} min={0} max={item.variant.only_left ?? 99} onChange={q => bagActions.setQty(item.variantId, q)} />
        </div>
      </motion.div>
    </motion.li>
  );
}

// ── Payment ──
declare global { interface Window { Razorpay?: new (o: object) => { open: () => void } } }
let razorpayScript: Promise<void> | null = null;
const loadRazorpay = () => (razorpayScript ??= new Promise<void>((resolve, reject) => {
  const s = document.createElement('script');
  s.src = 'https://checkout.razorpay.com/v1/checkout.js';
  s.onload = () => resolve();
  s.onerror = () => { razorpayScript = null; reject(new Error('Couldn’t load Razorpay. Check your connection.')); };
  document.head.append(s);
}));

function Pay({ onPaid }: { onPaid: (p: Paid) => void }) {
  const lines = useStore(bag);
  const items = bagView(lines, useStore(catalog));
  const s = useStore(shop);
  const customer = useStore(me);
  const key = useRef(newKey());
  const order = useRef<Checkout | null>(null);
  const paidRef = useRef(false);
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  async function hold() {
    setBusy(true);
    setError('');
    try {
      const co = await api<Checkout>('/checkout', {
        body: { lines: lines.map(l => ({ variant_id: l.variantId, qty: l.qty })) }, idempotencyKey: key.current,
      });
      order.current = co;
      setCheckout(co);
    } catch (x) {
      const e = x as ApiError;
      setError(e.message);
      key.current = newKey();
      if (e.code === 'STOCK_INSUFFICIENT' || e.code === 'ITEM_UNAVAILABLE') refreshCatalog();
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    hold();
    // Leaving before paying gives the held items back to the shelf right away.
    return () => {
      if (!paidRef.current && order.current) api(`/orders/${order.current.order_id}/cancel`, { method: 'POST' }).catch(() => {});
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function finish(co: Checkout) {
    paidRef.current = true;
    const snapshot = items;
    bagActions.clear();
    haptic([10, 50, 14]);
    onPaid({ checkout: co, items: snapshot });
  }

  async function payTest() {
    if (!checkout) return;
    setBusy(true);
    try {
      const r = await api<{ status: string }>('/dev/pay', { body: { order_id: checkout.order_id } });
      if (r.status === 'placed') finish(checkout);
      else setError('The payment needs a manual check. We’ll be in touch.');
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function payRazorpay() {
    if (!checkout) return;
    setBusy(true);
    setError('');
    try {
      await loadRazorpay();
      const Razorpay = window.Razorpay!;
      new Razorpay({
        key: checkout.razorpay_key_id, order_id: checkout.razorpay_order_id, amount: checkout.amount_paise, currency: 'INR',
        name: s?.name, description: `Order ${checkout.number}`, prefill: { contact: customer?.phone, name: customer?.name },
        theme: { color: '#1c1a17' },
        handler: async (resp: object) => {
          try {
            const r = await api<{ status: string }>('/checkout/confirm', { body: resp });
            // "pending_payment" here just means Razorpay is still capturing; the webhook will finish it.
            if (r.status === 'placed' || r.status === 'pending_payment') finish(checkout);
            else setError('The payment needs a manual check. We’ll be in touch.');
          } catch (x) {
            setError((x as Error).message);
          }
        },
        modal: { ondismiss: () => setBusy(false) },
      }).open();
    } catch (x) {
      setError((x as Error).message);
      setBusy(false);
    }
  }

  if (!checkout) {
    return (
      <div style={{ padding: '24px 0' }}>
        <p className="step-title">{busy ? 'Holding your items…' : 'Couldn’t start checkout'}</p>
        {error && <p className="error" role="alert">{error}</p>}
        {!busy && <motion.button className="btn full" style={{ marginTop: 16 }} whileTap={{ scale: 0.98 }} onClick={hold}>Try again</motion.button>}
      </div>
    );
  }

  return (
    <div>
      <p className="muted">Order {checkout.number}. We’re holding your items for 15 minutes.</p>
      {checkout.payment_mode === 'mock' ? <TestCard amount={checkout.amount_paise} /> : (
        <div className="totals" style={{ borderTop: 0 }}>
          <div className="totals-row big"><span>To pay</span><span className="num">{rupees(checkout.amount_paise)}</span></div>
          <p className="note">UPI, cards, netbanking and wallets, through Razorpay.</p>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <motion.button className="btn accent full" style={{ marginTop: 18 }} whileTap={{ scale: 0.98 }} disabled={busy} onClick={checkout.payment_mode === 'mock' ? payTest : payRazorpay}>
        {busy ? 'Waiting for payment…' : `Pay ${rupees(checkout.amount_paise)}`}
      </motion.button>
      {checkout.payment_mode === 'mock' && <p className="note">Test mode: no money moves. Add Razorpay keys on the server to take real payments.</p>}
    </div>
  );
}

/** A card you can tilt with your finger, standing in for Razorpay while there are no keys. */
function TestCard({ amount }: { amount: number }) {
  const rx = useMotionValue(0), ry = useMotionValue(0);
  const sx = useSpring(rx, { stiffness: 300, damping: 30 }), sy = useSpring(ry, { stiffness: 300, damping: 30 });
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    ry.set(((e.clientX - r.left) / r.width - 0.5) * 16);
    rx.set(-((e.clientY - r.top) / r.height - 0.5) * 16);
  };
  const rest = () => { rx.set(0); ry.set(0); };
  return (
    <div style={{ perspective: 900 }} onPointerMove={point} onPointerDown={point} onPointerLeave={rest} onPointerUp={rest}>
      <motion.div className="testcard" style={{ rotateX: sx, rotateY: sy }}>
        <small>Test payment</small>
        <strong className="num">{rupees(amount)}</strong>
        <small>No money moves</small>
      </motion.div>
    </div>
  );
}

// ── Receipt: printed out of the slot ──
function Receipt({ paid, onDone }: { paid: Paid; onDone: () => void }) {
  const s = useStore(shop);
  const date = new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return (
    <div>
      <div className="printer">
        <motion.div className="receipt" initial={{ rotateX: -95, y: -24 }} animate={{ rotateX: 0, y: 0 }} transition={{ type: 'spring', bounce: 0.14, duration: 1.1 }}>
          <h3>{s?.name}</h3>
          <p className="center">Paid · {date}</p>
          <div className="rule" />
          <p className="center">Order</p>
          <p className="order-no">{paid.checkout.number}</p>
          <div className="rule" />
          {paid.items.map(i => (
            <div className="row" key={i.variantId}>
              <span>{i.qty} × {i.product.name}{optionText(i.variant.option_values) ? ` (${optionText(i.variant.option_values)})` : ''}</span>
              <span>{rupees(i.total)}</span>
            </div>
          ))}
          <div className="rule" />
          <div className="row big"><span>Total</span><span>{rupees(paid.checkout.amount_paise)}</span></div>
          <div className="rule" />
          <p className="center">Pick up at the counter.<br />Show this order number.</p>
        </motion.div>
      </div>
      <motion.button className="btn full" style={{ marginTop: 22 }} whileTap={{ scale: 0.98 }} onClick={onDone}>See my orders</motion.button>
    </div>
  );
}
