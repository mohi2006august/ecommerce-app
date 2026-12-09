// Staff sign-in: email and password, then the authenticator code if two-factor is on,
// and a shop picker for people who work at more than one shop. On a brand-new server, the owner
// sets up the shop here first (the server closes that once the shop exists).
import { motion } from 'motion/react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type Me } from '../lib/api';
import { ForgotPassword } from './Account';

type Shop = { slug: string; name: string };

export function Login({ onDone }: { onDone: (me: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [shop, setShop] = useState('');
  const [ticket, setTicket] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forgot, setForgot] = useState(false);
  const [canSetUp, setCanSetUp] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [byEmail, setByEmail] = useState(true);
  useEffect(() => { api<{ open: boolean; reset_by_email?: boolean }>('/auth/signup').then(r => { setCanSetUp(r.open); setByEmail(r.reset_by_email !== false); }, () => {}); }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await fn(); } catch (x) {
      const e = x as ApiError;
      if (e.code === 'CHOOSE_SHOP') { setShops(e.extra.shops as Shop[]); setShop((e.extra.shops as Shop[])[0]?.slug ?? ''); }
      else setError(e.message);
    } finally { setBusy(false); }
  }

  const signIn = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const r = await api<Me | { totp_required: true; ticket: string }>('/auth/login', { body: { email, password, ...(shop ? { shop } : {}) } });
      if ('totp_required' in r) setTicket(r.ticket);
      else onDone(r);
    });
  };
  const verify = (c: string) => run(async () => onDone(await api<Me>('/auth/totp', { body: { ticket, code: c } })));

  return (
    <main className="login">
      <motion.div className="login-card" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.45 }}>
        <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width="48" height="48" />
        <h1>{settingUp ? 'Set up your shop' : forgot ? 'Reset your password' : 'Staff sign in'}</h1>
        {settingUp ? <SetUpShop onDone={onDone} onBack={() => setSettingUp(false)} /> : forgot ? <ForgotPassword byEmail={byEmail} onBack={() => setForgot(false)} /> : !ticket ? (
          <form onSubmit={signIn}>
            <label className="field-label">Email<input className="input" type="email" autoComplete="username" required autoFocus value={email} onChange={e => setEmail(e.target.value)} /></label>
            <label className="field-label">Password<input className="input" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
            {shops && (
              <label className="field-label">Shop
                <select className="input" value={shop} onChange={e => setShop(e.target.value)}>
                  {shops.map(s => <option key={s.slug} value={s.slug}>{s.name}</option>)}
                </select>
              </label>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn primary wide" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            <button type="button" className="link" onClick={() => setForgot(true)}>Forgot password?</button>
            {canSetUp && !import.meta.env.DEV && <button type="button" className="link" onClick={() => setSettingUp(true)}>New shop? Set it up</button>}
            {import.meta.env.DEV && <p className="hint">Local testing: the demo logins are in apps/api/scripts/seed.ts.</p>}
          </form>
        ) : (
          <form onSubmit={e => { e.preventDefault(); verify(code); }}>
            <label className="field-label">Code from your authenticator app
              <input
                className="input code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code}
                onChange={e => { const c = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(c); if (c.length === 6) verify(c); }}
              />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn primary wide" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Continue'}</button>
          </form>
        )}
      </motion.div>
    </main>
  );
}

/** The first owner creates the shop and their own account, and is signed in straight away. */
function SetUpShop({ onDone, onBack }: { onDone: (me: Me) => void; onBack: () => void }) {
  const [f, setF] = useState({ business_name: '', name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF(x => ({ ...x, [k]: e.target.value }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (f.password.length < 10) { setError('Use at least 10 characters for the password.'); return; }
    setBusy(true);
    setError('');
    try { onDone(await api<Me>('/auth/signup', { body: { ...f, business_name: f.business_name.trim(), name: f.name.trim(), email: f.email.trim() } })); }
    catch (x) { setError((x as ApiError).message); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit}>
      <label className="field-label">Shop name<input className="input" required autoFocus maxLength={100} value={f.business_name} onChange={set('business_name')} placeholder="As it should appear on bills" /></label>
      <label className="field-label">Your name<input className="input" required maxLength={100} autoComplete="name" value={f.name} onChange={set('name')} /></label>
      <label className="field-label">Email<input className="input" type="email" required autoComplete="username" value={f.email} onChange={set('email')} /></label>
      <label className="field-label">Password<input className="input" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set('password')} placeholder="At least 10 characters" /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary wide" disabled={busy}>{busy ? 'Setting up…' : 'Create the shop'}</button>
      <button type="button" className="link" onClick={onBack}>Back to sign in</button>
      <p className="hint">You’ll be the owner. Add your team afterwards from Staff → Invite.</p>
    </form>
  );
}
