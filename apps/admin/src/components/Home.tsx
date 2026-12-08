// Today at a glance: sales, how people paid, what sold, what's running low, online orders to pack.
import { api, can, rupees, type Me } from '../lib/api';
import { Card, Money, Page, Pill, Stat, Table, useLoad } from '../ui';

type Today = {
  date: string; bills: number; sales_paise: number; average_bill_paise: number; low_stock_items: number; orders_to_pack: number;
  payment_split: { method: string; amount_paise: number }[]; top_items: { description: string; qty: string; sales_paise: number }[];
};
type Low = { variant_id: string; name: string; sku: string; reorder_level: string; available: string };
type Note = { id: string; type: string; title: string; created_at: string; read_at: string | null };
const METHOD: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', upi_qr: 'UPI QR', razorpay: 'Online', credit: 'On credit', store_credit: 'Store credit', advance: 'Advance' };

export function Home({ me, go }: { me: Me; go: (k: 'stock' | 'orders' | 'counter') => void }) {
  const today = useLoad<Today>('/dashboard/today');
  const low = useLoad<{ items: Low[] }>(can(me, 'stock.view') ? '/stock/low' : null);
  const notes = useLoad<{ notifications: Note[] }>('/notifications');
  const t = today.data;
  const unread = notes.data?.notifications.filter(n => !n.read_at) ?? [];
  const totalIn = t?.payment_split.reduce((s, p) => s + p.amount_paise, 0) ?? 0;

  return (
    <Page
      title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${me.user.name.split(' ')[0]}`}
      sub={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
      actions={can(me, 'sales.create') && <button className="btn primary" onClick={() => go('counter')}>Open the counter</button>}
    >
      {today.error && <p className="error">{today.error}</p>}
      <div className="stats">
        <Stat label="Sales today" value={t ? rupees(t.sales_paise) : '…'} hint={t ? `${t.bills} bill${t.bills === 1 ? '' : 's'}` : ''} />
        <Stat label="Average bill" value={t ? rupees(t.average_bill_paise) : '…'} />
        <button className="stat-btn" onClick={() => go('stock')}><Stat label="Running low" value={t?.low_stock_items ?? '…'} hint="Tap to see" tone={t && t.low_stock_items > 0 ? 'warn' : undefined} /></button>
        <button className="stat-btn" onClick={() => go('orders')}><Stat label="Online orders to pack" value={t?.orders_to_pack ?? '…'} hint="Tap to see" tone={t && t.orders_to_pack > 0 ? 'good' : undefined} /></button>
      </div>

      <div className="grid-2">
        <Card title="How people paid today">
          {t && t.payment_split.length ? (
            <div className="bars">
              {t.payment_split.map(p => (
                <div key={p.method} className="bar-row">
                  <span>{METHOD[p.method] ?? p.method}</span>
                  <span className="bar"><span style={{ width: `${Math.max(4, (p.amount_paise / totalIn) * 100)}%` }} /></span>
                  <Money p={p.amount_paise} />
                </div>
              ))}
            </div>
          ) : <p className="empty">No payments yet today.</p>}
        </Card>
        <Card title="Best sellers today">
          <Table rows={t?.top_items ?? []} rowKey={r => r.description} empty="Nothing sold yet today." cols={[
            { key: 'description', label: 'Item' },
            { key: 'qty', label: 'Qty', align: 'right', render: r => Number(r.qty) },
            { key: 'sales', label: 'Sales', align: 'right', render: r => <Money p={r.sales_paise} /> },
          ]} />
        </Card>
      </div>

      {can(me, 'stock.view') && (
        <Card title="Low stock" actions={<button className="link" onClick={() => go('stock')}>Restock</button>}>
          <Table rows={low.data?.items ?? []} rowKey={r => r.variant_id} empty="Nothing is below its reorder level." cols={[
            { key: 'name', label: 'Product' },
            { key: 'sku', label: 'SKU', hideSm: true },
            { key: 'available', label: 'Available', align: 'right', render: r => <Pill tone={Number(r.available) <= 0 ? 'bad' : 'warn'}>{Number(r.available)}</Pill> },
            { key: 'reorder_level', label: 'Reorder at', align: 'right', render: r => Number(r.reorder_level) },
          ]} />
        </Card>
      )}

      {unread.length > 0 && (
        <Card title="Alerts">
          <ul className="alerts">
            {unread.slice(0, 8).map(n => (
              <li key={n.id}>
                <span>{n.title}</span>
                <button className="link" onClick={async () => { await api(`/notifications/${n.id}/read`, { method: 'POST' }); notes.reload(); }}>Dismiss</button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
