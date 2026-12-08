// Staff: invite employees, choose what each role may do (and how much: discount %, cash refunds, stock
// write-offs), change someone's role, reset a counter PIN, remove access, and see who did what.
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { api, can, rupees, type Me } from '../lib/api';
import { Card, dateText, Drawer, Field, MoneyInput, Page, Pill, Table, Tabs, useLoad, useSaving } from '../ui';

type Member = { id: string; name: string; email: string; role: string; status: string; created_at: string };
type Invite = { id: string; name: string; email: string; role: string; expires_at: string };
type Role = { id: string; name: string; permissions: string[]; limits: Record<string, number> };

// Every permission in plain words, grouped the way a shop owner thinks about them.
const GROUPS: [string, [string, string][]][] = [
  ['Selling', [['sales.create', 'Make bills at the counter'], ['sales.view', 'See past bills'], ['sales.discount', 'Give discounts (up to the limit below)'], ['sales.price_override', 'Change a price on a bill'], ['sales.void', 'Cancel a bill during the shift'], ['sales.credit', 'Sell on credit'], ['sales.reprint', 'Reprint receipts']]],
  ['Returns', [['returns.create', 'Take returns and exchanges'], ['returns.refund_cash', 'Refund cash (up to the limit below)']]],
  ['Shift & cash', [['shift.open_close', 'Open and close the shift'], ['shift.view_variance', 'See expected cash before counting'], ['cash.in_out', 'Take cash in or out of the drawer'], ['drawer.open_no_sale', 'Open the drawer without a sale']]],
  ['Products', [['products.view', 'See products'], ['products.create', 'Add products'], ['products.edit', 'Edit products'], ['products.edit_price', 'Change prices'], ['products.archive', 'Remove products'], ['products.import', 'Import spreadsheets'], ['barcodes.print', 'Print barcode labels']]],
  ['Stock', [['stock.view', 'See stock'], ['stock.view_cost', 'See cost prices and stock value'], ['stock.adjust', 'Adjust stock (up to the limit below)'], ['stock.count', 'Count stock'], ['stock.count_post', 'Post stock count corrections']]],
  ['Purchases', [['purchases.create', 'Enter supplier bills'], ['purchases.post', 'Post supplier bills (bring stock in)']]],
  ['Customers & suppliers', [['parties.view', 'See customers and suppliers'], ['parties.edit', 'Add and edit them'], ['parties.credit_limit', 'Set credit limits'], ['payments.receive', 'Receive payments'], ['payments.make', 'Pay suppliers']]],
  ['Online orders', [['orders.view', 'See online orders'], ['orders.fulfil', 'Pack and hand over orders'], ['orders.cancel', 'Cancel orders'], ['orders.refund', 'Refund paid orders']]],
  ['Accounts & reports', [['accounting.view', 'See the books'], ['accounting.manage', 'Move money, opening balances'], ['accounting.manual_journal', 'Manual journal entries'], ['accounting.period_lock', 'Lock past periods'], ['expenses.create', 'Record expenses'], ['reports.sales', 'Sales reports and dashboard'], ['reports.profit', 'Profit & loss, balance sheet'], ['reports.gst', 'GST reports'], ['data.export', 'Export data']]],
  ['Shop', [['devices.manage', 'Set up billing counters'], ['settings.manage', 'Change shop settings'], ['audit.view', 'See the activity log']]],
];
const OWNER_ONLY = ['staff.manage', 'roles.manage'];
const INVITE_ROLES = ['Manager', 'Cashier', 'Stock', 'Accountant'];

export function Staff({ me }: { me: Me }) {
  const [tab, setTab] = useState<'people' | 'roles' | 'activity'>('people');
  const tabs: ['people' | 'roles' | 'activity', string][] = [['people', 'People'], ['roles', 'Roles & permissions'], ...(can(me, 'audit.view') ? [['activity', 'Activity'] as ['activity', string]] : [])];
  return (
    <Page title="Staff" sub="Everyone signs in to this same app and sees only what their role allows." actions={<Tabs tabs={tabs} value={tab} onChange={setTab} />}>
      {tab === 'people' && <People me={me} />}
      {tab === 'roles' && <Roles me={me} />}
      {tab === 'activity' && <Activity />}
    </Page>
  );
}

function People({ me }: { me: Me }) {
  const staff = useLoad<{ members: Member[]; invites: Invite[] }>('/staff');
  const roles = useLoad<{ roles: Role[] }>('/roles');
  const [inviting, setInviting] = useState(false);
  const [open, setOpen] = useState<Member | null>(null);
  return (
    <>
      <div className="toolbar"><span className="spacer" /><button className="btn primary" onClick={() => setInviting(true)}>Invite someone</button></div>
      <Card pad={false}>
        <Table rows={staff.data?.members ?? []} rowKey={m => m.id} onRow={m => m.role !== 'Owner' && setOpen(m)} empty={staff.data ? 'Just you so far.' : 'Loading…'} cols={[
          { key: 'name', label: 'Name', render: m => <div><strong>{m.name}</strong><div className="muted small">{m.email}</div></div> },
          { key: 'role', label: 'Role', render: m => m.role },
          { key: 'since', label: 'Joined', hideSm: true, render: m => dateText(m.created_at) },
          { key: 'status', label: 'Access', render: m => (m.status === 'active' ? <Pill tone="good">Active</Pill> : <Pill tone="bad">Removed</Pill>) },
        ]} />
      </Card>
      {!!staff.data?.invites.length && (
        <Card title="Invited, not joined yet" pad={false}>
          <Table rows={staff.data.invites} rowKey={i => i.id} cols={[
            { key: 'name', label: 'Name', render: i => <div><strong>{i.name}</strong><div className="muted small">{i.email}</div></div> },
            { key: 'role', label: 'Role', render: i => i.role },
            { key: 'exp', label: 'Link works until', render: i => dateText(i.expires_at) },
          ]} />
        </Card>
      )}
      <AnimatePresence>
        {inviting && <InviteForm onClose={() => setInviting(false)} onDone={() => staff.reload()} />}
        {open && <MemberDetail me={me} member={open} roles={roles.data?.roles ?? []} onClose={() => setOpen(null)} onDone={() => { setOpen(null); staff.reload(); }} />}
      </AnimatePresence>
    </>
  );
}

function InviteForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('Cashier');
  const [link, setLink] = useState('');
  const s = useSaving();
  async function invite() {
    await s.run(async () => {
      const r = await api<{ invite_url: string }>('/staff/invites', { body: { name: name.trim(), email: email.trim(), role } });
      setLink(r.invite_url);
      onDone();
    });
  }
  const text = `Hi ${name.split(' ')[0]}, join our shop’s staff app: ${link} (the link works for 7 days)`;
  return (
    <Drawer title="Invite someone" onClose={onClose} footer={link ? <><span className="spacer" /><button className="btn primary" onClick={onClose}>Done</button></> : <><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy || !name || !email} onClick={invite}>Create invite link</button></>}>
      {!link ? (
        <>
          <Field label="Name"><input className="input" autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
          <Field label="Email" hint="They sign in with this"><input className="input" type="email" value={email} onChange={e => setEmail(e.target.value)} /></Field>
          <Field label="Role" hint="You can fine-tune what each role may do under Roles & permissions">
            <select className="input" value={role} onChange={e => setRole(e.target.value)}>{INVITE_ROLES.map(r => <option key={r}>{r}</option>)}</select>
          </Field>
          {s.error && <p className="error">{s.error}</p>}
        </>
      ) : (
        <>
          <p>Send this link to {name}. They open it, set a password, and they’re in. It works once, for 7 days.</p>
          <div className="link-box"><code>{link}</code></div>
          <div className="toolbar">
            <button className="btn" onClick={() => navigator.clipboard?.writeText(link)}>Copy link</button>
            <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a>
            <a className="btn" href={`mailto:${email}?subject=${encodeURIComponent('Your staff account')}&body=${encodeURIComponent(text)}`}>Email it</a>
          </div>
        </>
      )}
    </Drawer>
  );
}

function MemberDetail({ me, member, roles, onClose, onDone }: { me: Me; member: Member; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [roleId, setRoleId] = useState(roles.find(r => r.name === member.role)?.id ?? '');
  const s = useSaving();
  const active = member.status === 'active';
  const saveRole = async () => { if (await s.run(() => api(`/staff/${member.id}`, { method: 'PATCH', body: { role_id: roleId } }), `${member.name} is now ${roles.find(r => r.id === roleId)?.name}`)) onDone(); };
  const resetPin = () => s.run(() => api(`/staff/${member.id}`, { method: 'PATCH', body: { reset_pin: true } }), 'PIN cleared. They can set a new one in Settings.');
  const remove = async () => {
    if (!confirm(`Remove ${member.name}’s access? They’re signed out everywhere right away. Their past bills stay.`)) return;
    if (await s.run(() => api(`/staff/${member.id}/deactivate`, { method: 'POST' }), 'Access removed')) onDone();
  };
  return (
    <Drawer title={member.name} onClose={onClose} footer={<>{active && <button className="btn danger-quiet" disabled={s.busy} onClick={remove}>Remove access</button>}<span className="spacer" />{active && <button className="btn primary" disabled={s.busy} onClick={saveRole}>Save role</button>}</>}>
      <p className="muted">{member.email}</p>
      {active ? (
        <>
          <Field label="Role"><select className="input" value={roleId} onChange={e => setRoleId(e.target.value)}>{roles.filter(r => r.name !== 'Owner').map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
          <Field label="Counter PIN" hint="For quick switching between cashiers on a counter"><button className="btn" disabled={s.busy} onClick={resetPin}>Clear their PIN</button></Field>
        </>
      ) : <p>Access was removed. To bring them back, invite them again.</p>}
      {me.user.email === member.email && <p className="hint-left">That’s you.</p>}
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}

function Roles({ me }: { me: Me }) {
  const roles = useLoad<{ roles: Role[] }>('/roles');
  const [open, setOpen] = useState<Role | 'new' | null>(null);
  return (
    <>
      <div className="toolbar"><p className="muted">Roles decide what people can do. The Owner can always do everything.</p><span className="spacer" />{can(me, 'roles.manage') && <button className="btn primary" onClick={() => setOpen('new')}>New role</button>}</div>
      <Card pad={false}>
        <Table rows={roles.data?.roles ?? []} rowKey={r => r.id} onRow={r => r.name !== 'Owner' && can(me, 'roles.manage') && setOpen(r)} cols={[
          { key: 'name', label: 'Role', render: r => <strong>{r.name}</strong> },
          { key: 'n', label: 'Can do', render: r => (r.name === 'Owner' ? 'Everything' : `${r.permissions.length} things`) },
          { key: 'lim', label: 'Limits', hideSm: true, render: r => Object.entries(r.limits).map(([k, v]) => (k === 'sales.discount' ? `discount ≤ ${v}%` : k === 'returns.refund_cash' ? `cash refunds ≤ ${rupees(v)}` : `stock write-offs ≤ ${rupees(v)}`)).join(' · ') || '—' },
        ]} />
      </Card>
      <AnimatePresence>{open && <RoleEditor role={open === 'new' ? null : open} templates={roles.data?.roles ?? []} onClose={() => setOpen(null)} onDone={() => { setOpen(null); roles.reload(); }} />}</AnimatePresence>
    </>
  );
}

function RoleEditor({ role, templates, onClose, onDone }: { role: Role | null; templates: Role[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(role?.name ?? '');
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const [discount, setDiscount] = useState(role?.limits['sales.discount'] !== undefined ? String(role.limits['sales.discount']) : '');
  const [refund, setRefund] = useState<number | null>(role?.limits['returns.refund_cash'] ?? null);
  const [writeoff, setWriteoff] = useState<number | null>(role?.limits['stock.adjust'] ?? null);
  const s = useSaving();
  const toggle = (p: string) => setPerms(x => { const n = new Set(x); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  async function save() {
    const limits: Record<string, number> = {};
    if (discount !== '') limits['sales.discount'] = Number(discount);
    if (refund !== null) limits['returns.refund_cash'] = refund;
    if (writeoff !== null) limits['stock.adjust'] = writeoff;
    const permissions = [...perms].filter(p => !OWNER_ONLY.includes(p));
    if (await s.run(() => (role
      ? api(`/roles/${role.id}`, { method: 'PATCH', body: { permissions, limits } })
      : api('/roles', { body: { name: name.trim(), permissions, limits } })), 'Role saved')) onDone();
  }
  return (
    <Drawer title={role ? `${role.name} role` : 'New role'} onClose={onClose} wide footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={s.busy || (!role && !name.trim())} onClick={save}>Save</button></>}>
      {!role && (
        <div className="form-grid">
          <Field label="Name"><input className="input" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Senior cashier" /></Field>
          <Field label="Start from">
            <select className="input" defaultValue="" onChange={e => { const t = templates.find(x => x.id === e.target.value); if (t) { setPerms(new Set(t.permissions)); setDiscount(t.limits['sales.discount'] !== undefined ? String(t.limits['sales.discount']) : ''); setRefund(t.limits['returns.refund_cash'] ?? null); setWriteoff(t.limits['stock.adjust'] ?? null); } }}>
              <option value="">Nothing</option>{templates.filter(t => t.name !== 'Owner').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
        </div>
      )}
      <div className="perm-groups">
        {GROUPS.map(([g, list]) => (
          <fieldset key={g} className="perm-group">
            <legend>{g}</legend>
            {list.map(([p, l]) => <label key={p} className="check"><input type="checkbox" checked={perms.has(p)} onChange={() => toggle(p)} /> {l}</label>)}
          </fieldset>
        ))}
      </div>
      <div className="sub-head"><h3>Limits</h3><span className="muted small">Above these, a manager approves on the counter with their PIN. Leave empty for no limit.</span></div>
      <div className="form-grid">
        <Field label="Biggest discount (%)"><input className="input" inputMode="decimal" value={discount} onChange={e => setDiscount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="no limit" /></Field>
        <Field label="Biggest cash refund"><MoneyInput value={refund} onChange={setRefund} placeholder="no limit" /></Field>
        <Field label="Biggest stock write-off"><MoneyInput value={writeoff} onChange={setWriteoff} placeholder="no limit" /></Field>
      </div>
      {s.error && <p className="error">{s.error}</p>}
    </Drawer>
  );
}

type Log = { id: string; created_at: string; action: string; user_name: string | null; entity_type: string | null; data: Record<string, unknown> | null };
const ACTIONS: Record<string, string> = {
  'auth.login': 'Signed in', 'auth.pin_login': 'Switched in with PIN', 'product.archived': 'Removed a product', 'stock.adjusted': 'Adjusted stock',
  'stock.count_posted': 'Posted a stock count', 'sales.returned': 'Took a return', 'staff.invited': 'Invited someone', 'staff.joined': 'Joined',
  'staff.deactivated': 'Removed someone’s access', 'staff.changed': 'Changed someone’s role', 'role.created': 'Created a role', 'role.changed': 'Changed a role',
  'settings.changed': 'Changed settings', 'shift.opened': 'Opened the shift', 'shift.closed': 'Closed the shift', 'cash.moved': 'Moved cash',
  'override.granted': 'Approved an over-limit action', 'override.used': 'Used a manager approval', 'order.cancelled': 'Cancelled an order',
  'order.packed': 'Packed an order', 'payment.in': 'Received a payment', 'payment.out': 'Made a payment', 'product.image_added': 'Added a photo',
};
function Activity() {
  const logs = useLoad<{ logs: Log[] }>('/audit-logs');
  return (
    <Card pad={false}>
      <Table rows={logs.data?.logs ?? []} rowKey={l => l.id} empty={logs.data ? 'No activity yet.' : 'Loading…'} cols={[
        { key: 'when', label: 'When', render: l => new Date(l.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) },
        { key: 'who', label: 'Who', render: l => l.user_name ?? 'System' },
        { key: 'what', label: 'What', render: l => ACTIONS[l.action] ?? l.action.replace(/[._]/g, ' ') },
      ]} />
    </Card>
  );
}
