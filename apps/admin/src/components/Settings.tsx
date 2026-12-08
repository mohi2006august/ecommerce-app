// Settings: the shop's details (for bills and GST), your counter PIN, two-factor sign-in, and billing
// counters (registering this browser as a counter turns on cashier PIN switching and manager approvals).
import { useMemo, useState } from 'react';
import { renderSVG } from 'uqr';
import { api, can, type Counter, type Me } from '../lib/api';
import { Card, Field, Page, Pill, Table, useLoad, useSaving } from '../ui';

type StoreInfo = { tagline?: string; about?: string; phone?: string; hours?: string; pickup?: string; returns?: string };
type Business = { name: string; slug: string; gstin: string | null; state_code: string | null; gst_scheme: string; address: string | null; settings: { pos_allow_negative_stock?: boolean; store?: StoreInfo } };

export function Settings({ me }: { me: Me }) {
  return (
    <Page title="Settings">
      {can(me, 'settings.manage') && <ShopDetails />}
      {can(me, 'settings.manage') && <StoreDetails />}
      <MyPin />
      <TwoFactor />
      {can(me, 'devices.manage') && <Counters />}
    </Page>
  );
}

function ShopDetails() {
  const biz = useLoad<Business>('/business');
  const b = biz.data;
  return b ? <ShopForm b={b} onSaved={biz.reload} /> : <Card title="Shop details"><p className="empty">Loading…</p></Card>;
}
function ShopForm({ b, onSaved }: { b: Business; onSaved: () => void }) {
  const [f, setF] = useState({ name: b.name, gstin: b.gstin ?? '', state_code: b.state_code ?? '', address: b.address ?? '', gst_scheme: b.gst_scheme });
  const [negative, setNegative] = useState(!!b.settings?.pos_allow_negative_stock);
  const s = useSaving();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF(x => ({ ...x, [k]: e.target.value }));
  const save = () => s.run(async () => {
    await api('/business', { method: 'PATCH', body: { name: f.name, gst_scheme: f.gst_scheme, address: f.address, ...(f.gstin ? { gstin: f.gstin.toUpperCase() } : {}), ...(f.state_code ? { state_code: f.state_code } : {}), settings: { pos_allow_negative_stock: negative } } });
    onSaved();
  }, 'Shop details saved');
  return (
    <Card title="Shop details" actions={<button className="btn primary" disabled={s.busy} onClick={save}>Save</button>}>
      <p className="muted">These print on every bill. Your online store is at /{b.slug}.</p>
      <div className="form-grid">
        <Field label="Shop name"><input className="input" value={f.name} onChange={set('name')} /></Field>
        <Field label="GSTIN"><input className="input" maxLength={15} value={f.gstin} onChange={set('gstin')} placeholder="27ABCDE1234F1Z5" /></Field>
        <Field label="State code" hint="27 Maharashtra, 29 Karnataka, 07 Delhi…"><input className="input" inputMode="numeric" maxLength={2} value={f.state_code} onChange={set('state_code')} /></Field>
        <Field label="GST scheme">
          <select className="input" value={f.gst_scheme} onChange={set('gst_scheme')}><option value="regular">Regular</option><option value="composition">Composition (no GST on bills)</option></select>
        </Field>
        <Field label="Address" wide><input className="input" value={f.address} onChange={set('address')} /></Field>
        <Field label="Selling without stock" wide>
          <label className="check"><input type="checkbox" checked={negative} onChange={e => setNegative(e.target.checked)} /> Allow bills even when the system shows no stock (fix it later with a count)</label>
        </Field>
      </div>
      {s.error && <p className="error">{s.error}</p>}
    </Card>
  );
}

/** What the online store tells shoppers: shown on its About page and at the end of the rail. */
function StoreDetails() {
  const biz = useLoad<Business>('/business');
  return biz.data ? <StoreForm info={biz.data.settings?.store ?? {}} onSaved={biz.reload} /> : null;
}
function StoreForm({ info, onSaved }: { info: StoreInfo; onSaved: () => void }) {
  const [f, setF] = useState<Required<StoreInfo>>({
    tagline: info.tagline ?? '', about: info.about ?? '', phone: info.phone ?? '', hours: info.hours ?? '', pickup: info.pickup ?? '', returns: info.returns ?? '',
  });
  const s = useSaving();
  const set = (k: keyof StoreInfo) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF(x => ({ ...x, [k]: e.target.value }));
  const save = () => s.run(async () => {
    await api('/business', { method: 'PATCH', body: { settings: { store: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()])) } } });
    onSaved();
  }, 'Store information saved');
  return (
    <Card title="Online store information" actions={<button className="btn primary" disabled={s.busy} onClick={save}>Save</button>}>
      <p className="muted">Anyone can read this on your online store’s About page.</p>
      <div className="form-grid">
        <Field label="Tagline" wide hint="One line under your shop’s name"><input className="input" maxLength={120} value={f.tagline} onChange={set('tagline')} placeholder="Everyday clothes, chosen with care" /></Field>
        <Field label="About the shop" wide><textarea className="input area" rows={3} maxLength={1500} value={f.about} onChange={set('about')} placeholder="Who you are and what you sell" /></Field>
        <Field label="Phone"><input className="input" inputMode="tel" maxLength={20} value={f.phone} onChange={set('phone')} placeholder="+91 98765 43210" /></Field>
        <Field label="Opening hours"><input className="input" maxLength={300} value={f.hours} onChange={set('hours')} placeholder="Mon–Sat 10 am – 9 pm" /></Field>
        <Field label="Pickup" wide><textarea className="input area" rows={2} maxLength={600} value={f.pickup} onChange={set('pickup')} placeholder="When orders are ready and where to collect them" /></Field>
        <Field label="Returns and exchanges" wide><textarea className="input area" rows={2} maxLength={1000} value={f.returns} onChange={set('returns')} placeholder="Your rules: how many days, what you need to bring" /></Field>
      </div>
      {s.error && <p className="error">{s.error}</p>}
    </Card>
  );
}

function MyPin() {
  const [pin, setPin] = useState('');
  const s = useSaving();
  const save = async () => { if (await s.run(() => api('/me/pin', { body: { pin } }), 'PIN saved')) setPin(''); };
  return (
    <Card title="Your counter PIN">
      <p className="muted">On a registered billing counter, staff switch in with a 4–6 digit PIN instead of a password. Managers also use it to approve big discounts and refunds.</p>
      <div className="toolbar">
        <input className="input short" type="password" inputMode="numeric" maxLength={6} placeholder="New PIN" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} aria-label="New PIN" />
        <button className="btn" disabled={s.busy || pin.length < 4} onClick={save}>Set PIN</button>
      </div>
      {s.error && <p className="error">{s.error}</p>}
    </Card>
  );
}

function TwoFactor() {
  const [setup, setSetup] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [code, setCode] = useState('');
  const [done, setDone] = useState(false);
  const s = useSaving();
  // Drawn here in the browser: the key never goes to an outside QR service.
  const qr = useMemo(() => setup && `data:image/svg+xml,${encodeURIComponent(renderSVG(setup.otpauth_url, { border: 2 }))}`, [setup]);
  return (
    <Card title="Two-factor sign-in">
      {done ? <p>✓ On. From now on, signing in asks for a code from your authenticator app.</p> : !setup ? (
        <>
          <p className="muted">Adds a 6-digit code from an app such as Google Authenticator to your password. Recommended for owners and managers.</p>
          <button className="btn" disabled={s.busy} onClick={() => s.run(async () => setSetup(await api('/me/totp/setup', { method: 'POST' })))}>Turn on</button>
        </>
      ) : (
        <>
          <p>Scan this with your authenticator app (Google Authenticator, Microsoft Authenticator or Authy):</p>
          {qr && <img className="qr" src={qr} width={180} height={180} alt="QR code for your authenticator app" />}
          <p className="muted small">On this phone? <a className="link" href={setup.otpauth_url}>Open it in the authenticator app</a></p>
          <p className="muted small">Can't scan? Enter this key instead. Keep a copy somewhere safe: it moves your codes to a new phone.</p>
          <div className="link-box"><code>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code></div>
          <div className="toolbar">
            <input className="input short code" inputMode="numeric" maxLength={6} placeholder="Code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} aria-label="Code from the app" />
            <button className="btn primary" disabled={s.busy || code.length !== 6} onClick={async () => { if (await s.run(() => api('/me/totp/enable', { body: { code } }), 'Two-factor sign-in is on')) setDone(true); }}>Confirm</button>
          </div>
        </>
      )}
      {s.error && <p className="error">{s.error}</p>}
    </Card>
  );
}

function Counters() {
  const counters = useLoad<{ counters: Counter[] }>('/counters');
  const device = useLoad<{ counter: { id: string } }>('/device');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const s = useSaving();
  const add = async () => { if (await s.run(() => api('/counters', { body: { name: name.trim(), code: code.toUpperCase() } }), 'Counter added')) { setName(''); setCode(''); counters.reload(); } };
  const register = async (c: Counter) => {
    if (!confirm(`Make this browser “${c.name}”? Staff can then switch in here with their PIN. Do this on the billing PC or tablet itself.`)) return;
    if (await s.run(() => api(`/counters/${c.id}/register-device`, { method: 'POST' }), `This browser is now ${c.name}`)) { counters.reload(); device.reload(); localStorage.setItem('counter', c.id); }
  };
  const revoke = async (c: Counter) => { if (confirm(`Stop ${c.name}’s registered device? PIN switching there stops until it’s registered again.`) && await s.run(() => api(`/counters/${c.id}/revoke-device`, { method: 'POST' }), 'Device removed')) { counters.reload(); device.reload(); } };
  const here = device.data?.counter.id;
  return (
    <Card title="Billing counters">
      <p className="muted">Each counter has its own bill numbers and cash drawer. Register the billing computer or tablet as its counter to turn on PIN switching and manager approvals there.</p>
      <Table rows={counters.data?.counters ?? []} rowKey={c => c.id} cols={[
        { key: 'name', label: 'Counter', render: c => <div><strong>{c.name}</strong> <span className="muted">({c.code})</span>{c.id === here && <div><Pill tone="good">This browser</Pill></div>}</div> },
        { key: 'shift', label: 'Shift', render: c => (c.open_session_id ? <Pill tone="good">Open</Pill> : <Pill>Closed</Pill>) },
        { key: 'dev', label: 'Device', align: 'right', render: c => (c.id === here ? <button className="link" onClick={() => revoke(c)}>Unregister</button> : <button className="link" onClick={() => register(c)}>{c.device_registered ? 'Move to this browser' : 'Use this browser'}</button>) },
      ]} />
      <div className="toolbar">
        <input className="input" placeholder="Name, e.g. Counter 2" value={name} onChange={e => setName(e.target.value)} />
        <input className="input short" placeholder="Code, e.g. C2" maxLength={4} value={code} onChange={e => setCode(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} />
        <button className="btn" disabled={s.busy || !name || !code} onClick={add}>Add counter</button>
      </div>
      {s.error && <p className="error">{s.error}</p>}
    </Card>
  );
}
