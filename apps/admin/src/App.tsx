// The staff app: owner and employees sign in to the same app and each sees only the sections their
// role allows. Sections: Home, Counter, Returns, Online orders, Products, Stock, Labels, Photos,
// Customers & suppliers, Accounts, Staff, Settings.
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import { AcceptInvite, ResetPassword } from './components/Account';
import { Accounts } from './components/Accounts';
import { CounterScreen } from './components/Counter';
import { Home } from './components/Home';
import { Labels } from './components/Labels';
import { Login } from './components/Login';
import { Orders } from './components/Orders';
import { Parties } from './components/Parties';
import { Photos } from './components/Photos';
import { Products } from './components/Products';
import { Returns } from './components/Returns';
import { Settings } from './components/Settings';
import { Staff } from './components/Staff';
import { Stock } from './components/Stock';
import { api, can, type Me } from './lib/api';
import { forgetLoaded, Toaster } from './ui';

const BASE = import.meta.env.BASE_URL; // '/' in dev, '/staff/' when built (links in invite and reset emails)

// Who was signed in last, so the app opens at once while /me checks the session in the background.
// Only names and permissions: the session itself stays in its HttpOnly cookie, and the server checks
// every request, so a stale copy can show a menu but never data.
const SAVED_ME = 'staff-me';
const savedMe = (): Me | undefined => {
  try { return JSON.parse(localStorage.getItem(SAVED_ME) ?? 'null') ?? undefined; } catch { return undefined; }
};
const saveMe = (m: Me | null) => {
  try { if (m) localStorage.setItem(SAVED_ME, JSON.stringify(m)); else localStorage.removeItem(SAVED_ME); } catch { /* private mode */ }
};

type Key = 'home' | 'counter' | 'returns' | 'orders' | 'products' | 'stock' | 'labels' | 'photos' | 'parties' | 'accounts' | 'staff' | 'settings';
type Section = { key: Key; label: string; group: string; icon: ReactNode; allowed: (me: Me) => boolean; screen: (me: Me, go: (k: Key) => void) => ReactNode };

const I = (d: string) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const SECTIONS: Section[] = [
  { key: 'home', label: 'Home', group: '', icon: I('M4 11l8-7 8 7v9H4zM10 20v-5h4v5'), allowed: me => can(me, 'reports.sales'), screen: (me, go) => <Home me={me} go={go} /> },
  { key: 'counter', label: 'Counter', group: 'Sell', icon: I('M4 7V5h3M17 5h3v2M20 17v2h-3M7 19H4v-2M8 9v6M11 9v6M14 9v6M17 9v6'), allowed: me => can(me, 'sales.create'), screen: me => <CounterScreen me={me} /> },
  { key: 'returns', label: 'Returns', group: 'Sell', icon: I('M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3'), allowed: me => can(me, 'returns.create'), screen: me => <Returns me={me} /> },
  { key: 'orders', label: 'Online orders', group: 'Sell', icon: I('M6 7h12l-1 13H7zM9 7a3 3 0 016 0'), allowed: me => can(me, 'orders.view'), screen: me => <Orders me={me} /> },
  { key: 'products', label: 'Products', group: 'Stock', icon: I('M4 8l8-4 8 4-8 4zM4 8v8l8 4 8-4V8M12 12v8'), allowed: me => can(me, 'products.view'), screen: me => <Products me={me} /> },
  { key: 'stock', label: 'Stock', group: 'Stock', icon: I('M4 20V10M10 20V4M16 20v-7M22 20H2'), allowed: me => can(me, 'stock.view'), screen: me => <Stock me={me} /> },
  { key: 'labels', label: 'Barcode labels', group: 'Stock', icon: I('M4 6v12M7 6v12M11 6v12M14 6v12M18 6v12M20 6v12'), allowed: me => can(me, 'products.view'), screen: me => <Labels me={me} /> },
  { key: 'photos', label: 'Photos', group: 'Stock', icon: I('M4 7h4l2-2h4l2 2h4v12H4zM12 16a3 3 0 100-6 3 3 0 000 6z'), allowed: me => can(me, 'products.view'), screen: me => <Photos me={me} /> },
  { key: 'parties', label: 'Customers & suppliers', group: 'Money', icon: I('M9 11a3 3 0 100-6 3 3 0 000 6zM3 20a6 6 0 0112 0M17 11a3 3 0 000-6M21 20a6 6 0 00-4-5.6'), allowed: me => can(me, 'parties.view'), screen: me => <Parties me={me} /> },
  { key: 'accounts', label: 'Accounts', group: 'Money', icon: I('M4 19h16M6 16V9M10 16V6M14 16v-5M18 16V8'), allowed: me => can(me, 'accounting.view', 'expenses.create', 'reports.profit', 'reports.gst', 'reports.sales'), screen: me => <Accounts me={me} /> },
  { key: 'staff', label: 'Staff', group: 'Shop', icon: I('M12 11a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0'), allowed: me => can(me, 'staff.manage'), screen: me => <Staff me={me} /> },
  { key: 'settings', label: 'Settings', group: 'Shop', icon: I('M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 00-2-1.2L14 3h-4l-.5 2.6a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 000 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 002 1.2L10 21h4l.5-2.6a7 7 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z'), allowed: () => true, screen: me => <Settings me={me} /> },
];

export function App() {
  const [me, setMeState] = useState<Me | null | undefined>(savedMe);
  const [key, setKey] = useState<Key>(() => location.hash.slice(1) as Key);
  const [menu, setMenu] = useState(false);
  const setMe = (m: Me | null) => {
    if (m?.user.id !== savedMe()?.user.id) forgetLoaded(); // someone else: drop the last person's screens
    saveMe(m);
    setMeState(m);
  };
  useEffect(() => { api<Me>('/me').then(setMe, () => setMe(null)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = () => setKey(location.hash.slice(1) as Key);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);

  // Links from emails work before signing in.
  if (location.pathname === `${BASE}accept-invite`) return <MotionConfig reducedMotion="user"><AcceptInvite onDone={m => { history.replaceState(null, '', BASE); setMe(m); }} /></MotionConfig>;
  if (location.pathname === `${BASE}reset-password`) return <MotionConfig reducedMotion="user"><ResetPassword /></MotionConfig>;
  if (me === undefined) return null;
  if (!me) return <MotionConfig reducedMotion="user"><Login onDone={setMe} /><Toaster /></MotionConfig>;

  const allowed = SECTIONS.filter(s => s.allowed(me));
  const current = allowed.find(s => s.key === key) ?? allowed[0];
  const go = (k: Key) => { location.hash = k; setMenu(false); };
  const groups = [...new Set(allowed.map(s => s.group))];
  document.title = `${current.label} · ${me.business.name}`;

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setMe(null);
  }

  const nav = (
    <nav className="side-nav" aria-label="Sections">
      {groups.map(g => (
        <div key={g || 'top'} className="side-group">
          {g && <p className="side-group-label">{g}</p>}
          {allowed.filter(s => s.group === g).map(s => (
            <button key={s.key} className="side-link" aria-current={s.key === current.key ? 'page' : undefined} onClick={() => go(s.key)}>
              {s.key === current.key && <motion.span layoutId="side-on" className="side-on" transition={{ type: 'spring', bounce: 0.15, duration: 0.4 }} />}
              {s.icon}<span>{s.label}</span>
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
  const user = (
    <div className="side-user">
      <div><strong>{me.user.name}</strong><span>{me.role}</span></div>
      <button className="link" onClick={signOut}>Sign out</button>
    </div>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className={`shell${current.key === 'counter' ? ' full' : ''}`}>
        <aside className="side">
          <div className="brand"><img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width="30" height="30" /><strong>{me.business.name}</strong></div>
          {nav}
          {user}
        </aside>
        <header className="mobile-bar">
          <button className="icon-btn menu-btn" onClick={() => setMenu(true)} aria-label="Open menu">☰</button>
          <strong>{current.label}</strong>
          <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width="26" height="26" />
        </header>
        <AnimatePresence>
          {menu && (
            <>
              <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMenu(false)} />
              <motion.aside className="side mobile" initial={{ x: '-104%' }} animate={{ x: 0 }} exit={{ x: '-104%' }} transition={{ type: 'spring', bounce: 0, duration: 0.35 }}>
                <div className="brand"><img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width="30" height="30" /><strong>{me.business.name}</strong></div>
                {nav}
                {user}
              </motion.aside>
            </>
          )}
        </AnimatePresence>
        <main className="workspace" key={current.key}>{current.screen(me, go)}</main>
      </div>
      <Toaster />
    </MotionConfig>
  );
}
