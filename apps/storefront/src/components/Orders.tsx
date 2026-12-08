// Your orders as a stack of receipts. Tap one for its progress, items and (while it's still open) cancel.
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { api, type OrderDetail, type OrderPayment, type OrderSummary } from '../lib/api';
import { optionText, rupees } from '../lib/look';
import { haptic, spring } from '../lib/motion';
import { me, refreshCatalog, toast, useStore } from '../lib/store';
import { Sheet } from './Sheet';
import { SignIn } from './SignIn';

const STATUS: Record<string, [label: string, tone: 'good' | 'wait' | 'bad']> = {
  pending_payment: ['Awaiting payment', 'wait'],
  payment_review: ['Checking payment', 'wait'],
  placed: ['Paid', 'good'],
  packed: ['Packed', 'good'],
  ready_for_pickup: ['Ready to collect', 'good'],
  collected: ['Collected', 'good'],
  cancelled: ['Cancelled', 'bad'],
  expired: ['Expired', 'bad'],
  returned: ['Returned', 'bad'],
};
const STEPS = ['Paid', 'Packed', 'Ready to collect', 'Collected'];
const REACHED: Record<string, number> = { placed: 1, packed: 2, ready_for_pickup: 3, collected: 4 };
const CANCELLABLE = ['pending_payment', 'payment_review', 'placed'];
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function Status({ status }: { status: string }) {
  const [label, tone] = STATUS[status] ?? [status, 'wait'];
  return <span className="status" data-tone={tone}>{label}</span>;
}

export function Orders() {
  const customer = useStore(me);
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = () => api<{ orders: OrderSummary[] }>('/orders').then(r => { setOrders(r.orders); setError(''); }, e => setError(e.message));
  useEffect(() => {
    if (!customer) return;
    load();
    // Coming back to the tab (e.g. from the shop counter) shows the latest status.
    const onShow = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [customer?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    me.set(null);
    setOrders(null);
  }

  return (
    <main className="page">
      <header className="head">
        <h1 className="title">Orders</h1>
        <p className="lede">{customer ? `Signed in as ${customer.name || customer.phone.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2')}` : 'Sign in to see your orders.'}</p>
      </header>

      {customer === undefined ? null : customer === null ? (
        <div className="panel"><SignIn onDone={() => {}} /></div>
      ) : orders === null ? (
        error ? <Retry message={error} onRetry={load} /> : <p className="empty">Loading…</p>
      ) : orders.length === 0 ? (
        <p className="empty">No orders yet.<br />When you check out, your receipt shows up here.</p>
      ) : (
        <ul className="orders">
          {orders.map((o, i) => (
            <motion.li key={o.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring, delay: Math.min(i, 8) * 0.03 }}>
              <motion.button className="order-card" whileTap={{ scale: 0.98 }} onClick={() => { haptic(5); setOpen(o.id); }}>
                <div className="row"><span className="no">{o.number}</span><Status status={o.status} /></div>
                <div className="row" style={{ marginTop: 8 }}><span>{when(o.created_at)}</span><span>{rupees(o.total_paise)}</span></div>
              </motion.button>
            </motion.li>
          ))}
        </ul>
      )}

      {customer && <div style={{ textAlign: 'center', marginTop: 36 }}><button className="link" onClick={signOut}>Sign out</button></div>}

      <AnimatePresence>
        {open && <OrderSheet key={open} id={open} onClose={() => setOpen(null)} onChanged={load} />}
      </AnimatePresence>
    </main>
  );
}

function Retry({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="empty">
      <p>{message}</p>
      <motion.button className="btn quiet" style={{ marginTop: 14 }} whileTap={{ scale: 0.97 }} onClick={onRetry}>Try again</motion.button>
    </div>
  );
}

function OrderSheet({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => api<OrderDetail>(`/orders/${id}`).then(setOrder, e => setError(e.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function cancel() {
    setBusy(true);
    try {
      await api(`/orders/${id}/cancel`, { method: 'POST' });
      haptic([8, 40, 8]);
      toast(order?.status === 'placed' ? 'Cancelled. Your refund is on its way.' : 'Order cancelled.');
      refreshCatalog().catch(() => {});
      onChanged();
      await load();
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  const reached = order ? REACHED[order.status] ?? 0 : 0;
  const ended = order && ['cancelled', 'expired', 'returned'].includes(order.status);
  return (
    <Sheet title={order?.number ?? 'Order'} onClose={onClose} aside={order && <Status status={order.status} />}>
      {!order ? (
        error ? <Retry message={error} onRetry={load} /> : <p className="empty">Loading…</p>
      ) : (
        <>
          <p className="muted">Ordered {when(order.created_at)}{order.invoice_number ? ` · Invoice ${order.invoice_number}` : ''}</p>

          {ended ? (
            <p className="callout" style={{ margin: '16px 0 0' }}>
              {order.status === 'expired' ? 'This order wasn’t paid in time, so the items went back on the shelf.'
                : order.status === 'returned' ? 'This order was returned.'
                : `This order was cancelled${order.cancel_reason ? ` (${order.cancel_reason})` : ''}. Any payment is refunded to where it came from.`}
            </p>
          ) : order.status === 'pending_payment' || order.status === 'payment_review' ? (
            <p className="callout" style={{ margin: '16px 0 0' }}>
              {order.status === 'payment_review' ? 'We’re confirming your payment with the bank. This usually takes a few minutes.'
                : `Waiting for payment.${order.expires_at ? ` Items are held until ${new Date(order.expires_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}.` : ''}`}
            </p>
          ) : (
            <ol className="timeline">
              {STEPS.map((s, i) => <li key={s} data-done={i < reached}>{s}</li>)}
            </ol>
          )}

          <div className="lines" style={{ marginTop: 18 }}>
            {order.lines.map(l => (
              <div className="totals-row" key={l.variant_id} style={{ padding: '6px 0' }}>
                <span>{Number(l.qty)} × {l.name}{optionText(l.option_values) ? ` (${optionText(l.option_values)})` : ''}</span>
                <span className="num">{rupees(l.total_paise)}</span>
              </div>
            ))}
          </div>
          <div className="totals">
            <div className="totals-row big"><span>Total</span><span className="num">{rupees(order.total_paise)}</span></div>
          </div>
          {order.payments.length > 0 && <Payments payments={order.payments} />}
          {order.status === 'ready_for_pickup' && <p className="note">Show the order number at the counter to collect it.</p>}
          {error && <p className="error" role="alert">{error}</p>}

          {CANCELLABLE.includes(order.status) && (
            <div style={{ marginTop: 22 }}>
              <AnimatePresence mode="popLayout" initial={false}>
                {confirming ? (
                  <motion.div key="confirm" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={spring}>
                    <p className="note" style={{ marginTop: 0, marginBottom: 10 }}>
                      {order.status === 'placed' ? 'You’ll get a full refund to the way you paid, usually in 5 to 7 days.' : 'The held items go back on the shelf.'}
                    </p>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <motion.button className="btn quiet" style={{ flex: 1 }} whileTap={{ scale: 0.97 }} disabled={busy} onClick={() => setConfirming(false)}>Keep it</motion.button>
                      <motion.button className="btn danger" style={{ flex: 1 }} whileTap={{ scale: 0.97 }} disabled={busy} onClick={cancel}>
                        {busy ? 'Cancelling…' : 'Cancel order'}
                      </motion.button>
                    </div>
                  </motion.div>
                ) : (
                  <motion.button key="ask" className="btn quiet full" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} whileTap={{ scale: 0.98 }} onClick={() => setConfirming(true)}>
                    Cancel order
                  </motion.button>
                )}
              </AnimatePresence>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}

const REFUND: Record<string, string> = {
  pending: 'on its way: usually 5 to 7 working days to reach you',
  processed: 'sent back',
  failed: 'didn’t go through; the shop will try again',
};
const PAID_BY: Record<string, string> = { razorpay: 'online', upi_qr: 'by UPI' };

/** How the order was paid and where any refund has got to, with references to quote to the bank. */
function Payments({ payments }: { payments: OrderPayment[] }) {
  return (
    <section className="pay-info" aria-label="Payment">
      <h3>Payment</h3>
      {payments.map(p => (
        <div key={p.reference ?? p.received_at}>
          <p className="pay-row">
            <span>Paid {PAID_BY[p.method] ?? p.method} · {when(p.received_at)}</span>
            <span className="num">{rupees(p.amount_paise)}</span>
          </p>
          {p.reference && <p className="pay-ref">Reference {p.reference}</p>}
          {/* Only the latest attempt matters to the customer: a failed one is retried by the shop. */}
          {p.refunds.slice(-1).map(r => (
            <p key={r.requested_at} className="pay-row refund" data-status={r.status}>
              <span>Refund {REFUND[r.status]}{r.status === 'processed' ? ` · ${when(r.updated_at)}` : ''}</span>
              <span className="num">{r.status === 'failed' ? rupees(r.amount_paise) : `−${rupees(r.amount_paise)}`}</span>
            </p>
          ))}
        </div>
      ))}
    </section>
  );
}
