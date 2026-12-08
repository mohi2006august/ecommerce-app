// Online orders from the storefront: pack them (that makes the GST invoice and takes the stock out),
// mark them ready for pickup, hand them over, or cancel (paid orders are refunded automatically).
import { AnimatePresence } from 'motion/react';
import { useEffect, useState } from 'react';
import { api, can, optionText, type Me } from '../lib/api';
import { Card, Drawer, Money, Page, Pill, Table, Tabs, useLoad, useSaving, dateText } from '../ui';

type Order = { id: string; number: string; status: string; total_paise: number; created_at: string; customer_name: string; customer_phone: string };
type Refund = { amount_paise: number; status: 'pending' | 'processed' | 'failed'; requested_at: string };
type Payment = { id: string; method: string; amount_paise: number; received_at: string; reference: string | null; refunds: Refund[] };
type Detail = Order & {
  invoice_number: string | null; cancel_reason: string | null; payments: Payment[];
  lines: { variant_id: string; name: string; sku: string; option_values: Record<string, string>; qty: string; total_paise: number }[];
};
const STATUS: Record<string, [string, 'good' | 'warn' | 'bad' | undefined]> = {
  pending_payment: ['Awaiting payment', 'warn'], payment_review: ['Check payment', 'warn'], placed: ['Paid · to pack', 'good'],
  packed: ['Packed', undefined], ready_for_pickup: ['Ready for pickup', 'good'], collected: ['Collected', undefined],
  cancelled: ['Cancelled', 'bad'], expired: ['Expired', 'bad'], returned: ['Returned', 'bad'],
};
type Filter = 'todo' | 'ready' | 'done' | 'all';
const IN: Record<Filter, string[] | null> = { todo: ['placed', 'payment_review'], ready: ['packed', 'ready_for_pickup'], done: ['collected', 'cancelled', 'expired', 'returned'], all: null };

export function Orders({ me }: { me: Me }) {
  const list = useLoad<{ orders: Order[] }>('/orders');
  useEffect(() => { const t = setInterval(() => list.reload(), 30_000); return () => clearInterval(t); }, [list.reload]); // new orders show up by themselves
  const [filter, setFilter] = useState<Filter>('todo');
  const [open, setOpen] = useState<Order | null>(null);
  const rows = (list.data?.orders ?? []).filter(o => !IN[filter] || IN[filter]!.includes(o.status));
  const count = (f: Filter) => (list.data?.orders ?? []).filter(o => IN[f]?.includes(o.status)).length;
  return (
    <Page title="Online orders" sub="Customers pay online and collect at the counter. New orders appear here by themselves."
      actions={<Tabs tabs={[['todo', `To pack (${count('todo')})`], ['ready', `To hand over (${count('ready')})`], ['done', 'Done'], ['all', 'All']]} value={filter} onChange={setFilter} />}>
      {list.error && <p className="error">{list.error}</p>}
      <Card pad={false}>
        <Table rows={rows} rowKey={o => o.id} onRow={setOpen} empty={list.data ? 'Nothing here right now.' : 'Loading…'} cols={[
          { key: 'n', label: 'Order', render: o => <strong>{o.number}</strong> },
          { key: 'c', label: 'Customer', render: o => <div>{o.customer_name}<div className="muted small">{o.customer_phone}</div></div> },
          { key: 'w', label: 'When', hideSm: true, render: o => new Date(o.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) },
          { key: 't', label: 'Total', align: 'right', render: o => <Money p={o.total_paise} /> },
          { key: 's', label: 'Status', render: o => <Pill tone={STATUS[o.status]?.[1]}>{STATUS[o.status]?.[0] ?? o.status}</Pill> },
        ]} />
      </Card>
      <AnimatePresence>{open && <OrderDetail me={me} order={open} onClose={() => setOpen(null)} onChanged={() => list.reload()} />}</AnimatePresence>
    </Page>
  );
}

function OrderDetail({ me, order, onClose, onChanged }: { me: Me; order: Order; onClose: () => void; onChanged: () => void }) {
  const d = useLoad<Detail>(`/orders/${order.id}`);
  const s = useSaving();
  const o = d.data;
  const act = async (step: 'pack' | 'ready' | 'complete', done: string) => { if (await s.run(() => api(`/orders/${order.id}/${step}`, { method: 'POST' }), done)) { await d.reload(); onChanged(); } };
  const cancel = async () => {
    const reason = prompt('Why is this order being cancelled? (The customer sees this.)');
    if (!reason) return;
    if (await s.run(() => api(`/orders/${order.id}/cancel`, { body: { reason } }), 'Order cancelled')) { await d.reload(); onChanged(); }
  };
  // A refund Razorpay turned down stays as store credit until someone tries again.
  const retry = async (p: Payment) => {
    if (await s.run(() => api(`/payments/${p.id}/refund`, { method: 'POST' }), 'Refund sent to Razorpay')) { await d.reload(); onChanged(); }
  };
  const call = o?.customer_phone ? `tel:${o.customer_phone}` : undefined;
  const wa = o?.customer_phone ? `https://wa.me/${o.customer_phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${o.customer_name}, your order ${o.number} from ${me.business.name} is ready to collect. Please show the order number at the counter.`)}` : undefined;
  return (
    <Drawer title={`Order ${order.number}`} onClose={onClose} footer={o && <>
      {['placed', 'payment_review', 'pending_payment'].includes(o.status) && can(me, 'orders.cancel') && <button className="btn danger-quiet" disabled={s.busy} onClick={cancel}>Cancel order</button>}
      <span className="spacer" />
      {o.status === 'placed' && can(me, 'orders.fulfil') && <button className="btn primary" disabled={s.busy} onClick={() => act('pack', 'Packed: invoice made, stock taken out')}>Mark packed</button>}
      {o.status === 'packed' && can(me, 'orders.fulfil') && <button className="btn" disabled={s.busy} onClick={() => act('ready', 'Ready for pickup')}>Ready for pickup</button>}
      {['packed', 'ready_for_pickup'].includes(o.status) && can(me, 'orders.fulfil') && <button className="btn primary" disabled={s.busy} onClick={() => act('complete', 'Handed over')}>Handed over</button>}
    </>}>
      {!o ? <p className="empty">Loading…</p> : (
        <>
          <p><Pill tone={STATUS[o.status]?.[1]}>{STATUS[o.status]?.[0] ?? o.status}</Pill>{o.invoice_number && <span className="muted"> · Invoice {o.invoice_number}</span>}</p>
          <p><strong>{o.customer_name}</strong> <span className="muted">{o.customer_phone}</span></p>
          <div className="toolbar">{call && <a className="btn" href={call}>Call</a>}{wa && o.status === 'ready_for_pickup' && <a className="btn" href={wa} target="_blank" rel="noreferrer">Tell them it’s ready (WhatsApp)</a>}</div>
          <Table rows={o.lines} rowKey={l => l.variant_id} cols={[
            { key: 'i', label: 'Item', render: l => <div>{l.name}{optionText(l.option_values) && <span className="muted"> · {optionText(l.option_values)}</span>}<div className="muted small">{l.sku}</div></div> },
            { key: 'q', label: 'Qty', align: 'right', render: l => Number(l.qty) },
            { key: 't', label: 'Total', align: 'right', render: l => <Money p={l.total_paise} /> },
          ]} />
          <div className="sum-lines"><div className="big"><span>Paid</span><Money p={o.total_paise} /></div></div>
          {o.payments.map(p => {
            const back = p.refunds.filter(r => r.status !== 'failed').reduce((t, r) => t + r.amount_paise, 0);
            const stuck = p.refunds.length > 0 && back < p.amount_paise && p.refunds.at(-1)!.status === 'failed';
            return (
              <div key={p.id} className="pay-box">
                <p><strong><Money p={p.amount_paise} /></strong> paid {p.method === 'razorpay' ? 'online' : p.method} · {dateText(p.received_at)}{p.reference && <span className="muted small"> · {p.reference}</span>}</p>
                {p.refunds.map((r, i) => (
                  <p key={i} className="small">
                    Refund <Money p={r.amount_paise} />: <Pill tone={r.status === 'processed' ? 'good' : r.status === 'failed' ? 'bad' : undefined}>{r.status === 'processed' ? 'Done' : r.status === 'failed' ? 'Failed' : 'On its way'}</Pill>
                  </p>
                ))}
                {stuck && can(me, 'orders.refund') && (
                  <p className="small">Razorpay didn’t accept the refund; the money is held as the customer’s store credit. <button className="link" disabled={s.busy} onClick={() => retry(p)}>Retry refund</button></p>
                )}
              </div>
            );
          })}
          {o.cancel_reason && <p className="muted">Cancelled: {o.cancel_reason}</p>}
          {o.status === 'payment_review' && <p className="hint-left">The payment didn’t match the order total. Check it in your Razorpay dashboard before packing.</p>}
        </>
      )}
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}
