// The floating glass dock, the bag button, and items flying into the bag.
import { animate, motion, useMotionValue } from 'motion/react';
import { useEffect } from 'react';
import { flick, haptic, reducedMotion } from '../lib/motion';
import { navigate } from '../lib/router';
import { bag, createStore, ui, useStore } from '../lib/store';
import { BagIcon, ReceiptIcon, ShelfIcon } from './icons';

/** Liquid Glass reacts to touch: a soft light follows the finger or cursor across the dock. */
const shine = (e: React.PointerEvent<HTMLElement>, on: boolean) => {
  const el = e.currentTarget, r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${e.clientX - r.left}px`);
  el.style.setProperty('--my', `${e.clientY - r.top}px`);
  el.style.setProperty('--lit', on ? '1' : '0');
};

export function Dock({ page }: { page: string }) {
  return (
    <nav
      className="dock" aria-label="Main"
      onPointerMove={e => shine(e, true)} onPointerDown={e => shine(e, true)}
      onPointerLeave={e => shine(e, false)} onPointerUp={e => { if (e.pointerType !== 'mouse') shine(e, false); }}
    >
      <Tab to="/" label="Store" current={page === 'shelf'} icon={<ShelfIcon />} />
      <Tab to="/lookbook" label="Looks" current={page === 'lookbook'} icon={<LooksIcon />} />
      <Tab to="/orders" label="Orders" current={page === 'orders'} icon={<ReceiptIcon />} />
      <BagButton />
    </nav>
  );
}

function Tab({ to, label, current, icon }: { to: string; label: string; current: boolean; icon: React.ReactNode }) {
  return (
    <motion.button className="dock-tab" aria-current={current ? 'page' : undefined} whileTap={{ scale: 0.95 }} onClick={() => navigate(to)}>
      {current && <motion.span layoutId="dock-on" className="dock-on" transition={{ type: 'spring', bounce: 0.15, duration: 0.4 }} />}
      {icon}
      {label}
    </motion.button>
  );
}

/** Bumps when something lands in the bag. There can be more than one (dock + product stage). */
export function BagButton({ compact = false }: { compact?: boolean }) {
  const count = useStore(bag).reduce((s, l) => s + l.qty, 0);
  const { bump } = useStore(ui);
  const scale = useMotionValue(1);
  useEffect(() => {
    if (!bump) return;
    animate(scale, 1.16, { duration: 0.09 }).then(() => animate(scale, 1, flick));
  }, [bump, scale]);
  return (
    <motion.button
      className={compact ? 'round' : 'bag-btn'} data-bag-target style={{ scale }}
      onClick={() => ui.set(u => ({ ...u, bagOpen: true }))} aria-label={`Bag, ${count} item${count === 1 ? '' : 's'}`}
    >
      <BagIcon />
      {!compact && 'Bag'}
      {count > 0 && <span className="count num" style={compact ? { position: 'absolute', top: -4, right: -4 } : undefined}>{count}</span>}
    </motion.button>
  );
}

// ── Fly to bag: X and Y are separate springs, so the box travels in an arc ──
type Flight = { id: number; from: DOMRect; face: string; image?: string };
const flights = createStore<Flight[]>([]);
export const flyToBag = (from: DOMRect, face: string, image?: string) => flights.set(f => [...f, { id: performance.now(), from, face, image }]);

export function FlyLayer() {
  return <>{useStore(flights).map(f => <FlyingBox key={f.id} flight={f} />)}</>;
}

function FlyingBox({ flight }: { flight: Flight }) {
  const { from } = flight;
  const x = useMotionValue(from.left + from.width / 2 - 23);
  const y = useMotionValue(from.top + from.height / 2 - 28);
  const scale = useMotionValue(from.width / 46);
  const rotate = useMotionValue(0);
  useEffect(() => {
    const land = () => {
      flights.set(l => l.filter(f => f.id !== flight.id));
      ui.set(u => ({ ...u, bump: u.bump + 1 }));
      haptic(10);
    };
    const targets = document.querySelectorAll('[data-bag-target]');
    const to = targets[targets.length - 1]?.getBoundingClientRect(); // the topmost bag button on screen
    if (!to || reducedMotion()) return land();
    const t = { type: 'spring', bounce: 0, duration: 0.66 } as const;
    animate(x, to.left + to.width / 2 - 23, t);
    animate(scale, 0.42, t);
    animate(rotate, 14, t);
    animate(y, to.top + to.height / 2 - 28, { ...t, velocity: -1500 }).then(land); // thrown upward first → an arc
  }, [flight.id, from, x, y, scale, rotate]);
  return <motion.div className="flight" style={{ x, y, scale, rotate, '--face': flight.face, backgroundImage: flight.image ? `url(${flight.image})` : undefined } as never} />;
}

const LooksIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 5.5c2.5-1 5-1 8 .5v13c-3-1.5-5.5-1.5-8-.5z" /><path d="M20 5.5c-2.5-1-5-1-8 .5v13c3-1.5 5.5-1.5 8-.5z" />
  </svg>
);
