// Small building blocks shared by the back-office screens: pages, cards, tables, fields, panels, tabs.
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, createStoreLite, rupees } from './lib/api';

const spring = { type: 'spring', bounce: 0, duration: 0.35 } as const;

// The last answer for each address, so a screen opened before shows at once while it refreshes.
// Memory only, and emptied when someone signs in or out.
const loaded = new Map<string, unknown>();
export const forgetLoaded = () => loaded.clear();

/** Loads a GET endpoint (showing the last answer meanwhile); reload() after changes. Pass null to wait. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(() => (path ? (loaded.get(path) as T | undefined) ?? null : null));
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    if (!path) return Promise.resolve();
    return api<T>(path).then(d => { loaded.set(path, d); setData(d); setError(''); }, e => setError((e as Error).message));
  }, [path]);
  useEffect(() => {
    if (path && loaded.has(path)) setData(loaded.get(path) as T);
    reload();
  }, [path, reload]);
  return { data, error, reload };
}

export function Page({ title, sub, actions, children }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {sub && <p className="muted">{sub}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, actions, children, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean }) {
  return (
    <section className={`card${pad ? '' : ' flush'}`}>
      {(title || actions) && <div className="card-head">{title && <h2>{title}</h2>}{actions}</div>}
      {children}
    </section>
  );
}

export type Col<T> = { key: string; label: string; render?: (r: T) => ReactNode; align?: 'right'; hideSm?: boolean };
export function Table<T>({ rows, cols, onRow, empty = 'Nothing here yet.', rowKey }: {
  rows: T[]; cols: Col<T>[]; onRow?: (r: T) => void; empty?: ReactNode; rowKey: (r: T) => string;
}) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{cols.map(c => <th key={c.key} className={`${c.align ?? ''}${c.hideSm ? ' hide-sm' : ''}`}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={rowKey(r)} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'clickable' : undefined}>
              {cols.map(c => (
                <td key={c.key} className={`${c.align ?? ''}${c.hideSm ? ' hide-sm' : ''}`}>
                  {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`field-label${wide ? ' wide' : ''}`}>
      {label}
      {children}
      {hint && <span className="hint-left">{hint}</span>}
    </label>
  );
}

/** Rupees in the box, paise in the state. Empty means null. */
export function MoneyInput({ value, onChange, placeholder, autoFocus }: { value: number | null; onChange: (paise: number | null) => void; placeholder?: string; autoFocus?: boolean }) {
  const [text, setText] = useState(value === null ? '' : String(value / 100));
  useEffect(() => { if (value === null && text !== '') setText(''); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span className="money-input">
      <span>₹</span>
      <input
        className="input" inputMode="decimal" placeholder={placeholder ?? '0'} value={text} autoFocus={autoFocus}
        onChange={e => {
          const t = e.target.value.replace(/[^\d.]/g, '');
          setText(t);
          onChange(t === '' ? null : Math.round(Number(t) * 100));
        }}
      />
    </span>
  );
}

/** A panel that slides in from the right (bottom on phones) for forms and details. */
export function Drawer({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <>
      <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
      <motion.aside
        className={`drawer${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}
        initial={{ x: '104%' }} animate={{ x: 0 }} exit={{ x: '104%' }} transition={spring}
      >
        <div className="drawer-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close">×</button></div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </motion.aside>
    </>
  );
}

export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: [K, string][]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="seg" role="tablist">
      {tabs.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} className="seg-btn" onClick={() => onChange(k)}>
          {value === k && <motion.span layoutId="seg-on" className="seg-on" transition={spring} />}
          {label}
        </button>
      ))}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className={`stat${tone ? ` ${tone}` : ''}`}>
      <span className="stat-label">{label}</span>
      <strong className="num">{value}</strong>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

export const Money = ({ p, sign }: { p: number; sign?: boolean }) => (
  <span className={`num${sign && p < 0 ? ' neg' : ''}`}>{p < 0 ? `−${rupees(-p)}` : rupees(p)}</span>
);
export const Pill = ({ tone, children }: { tone?: 'good' | 'bad' | 'warn'; children: ReactNode }) => <span className={`pill ${tone ?? ''}`}>{children}</span>;

/** Today in India, as YYYY-MM-DD (what the API's date filters expect). */
export const todayIST = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const monthStart = () => `${todayIST().slice(0, 8)}01`;
export const dateText = (d: string) => new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

// A small toast for "Saved" messages.
export const toastStore = createStoreLite<{ text: string; bad: boolean; at: number } | null>(null);
export const toast = (text: string, bad = false) => toastStore.set({ text, bad, at: Date.now() });
export function Toaster() {
  const [t, setT] = useState(toastStore.get());
  useEffect(() => toastStore.subscribe(() => setT(toastStore.get())), []);
  useEffect(() => {
    if (!t) return;
    const id = setTimeout(() => toastStore.set(null), 2800);
    return () => clearTimeout(id);
  }, [t]);
  return (
    <AnimatePresence>
      {t && <motion.div key={t.at} className={`toaster${t.bad ? ' bad' : ''}`} role="status" initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={spring}>{t.text}</motion.div>}
    </AnimatePresence>
  );
}

/** Runs a save: shows the error inline, a toast on success. */
export function useSaving() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      if (done) toast(done);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}
