// The shop as a showroom rail. Plain page scrolling drives it (so phone momentum, the keyboard and screen
// readers all work): first a showpiece, then the camera steps back and the rail of garments moves past.
// Tap a garment to take it off the rail, drag to see the back, add it to a paper shopping bag.
import { Canvas } from '@react-three/fiber';
import {
  AnimatePresence, animate, motion, useMotionValue, useMotionValueEvent, useScroll, useTransform,
} from 'motion/react';
import { useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { SearchIcon } from '../components/icons';
import type { Product } from '../lib/api';
import { look, priceRange, railProducts } from '../lib/look';
import { chapterFor, TODAY, walkingOrder } from '../lib/story';
import { Sticker, Ticker, Wordmark } from '../components/Loud';
import type { Line } from '../components/Look';
import { flick, haptic, project, quick, reducedMotion, spring } from '../lib/motion';
import { back, navigate, usePath } from '../lib/router';
import { bagActions, catalog, shop, ui, useStore } from '../lib/store';
import { garmentArt, type GarmentArt } from './garment';
import { PickPanel } from './PickPanel';
import { ENTER, FOV, itemFor, Rack, type RailState } from './Rack';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
type Turn = { id: number; x: number; y: number; spin: number; moved: boolean; s: { t: number; x: number }[] };

export default function Store3D({ onListView }: { onListView: () => void }) {
  const s = useStore(shop);
  const products = useStore(catalog);
  // The rail: whole looks (their pieces are bought from the look); everything is still in the finder.
  // Today's looks open the rail; everything else follows by category.
  const { order: list, today } = useMemo(() => walkingOrder(railProducts(products ?? [])), [products]);
  /** Where a product hangs: its own place, or the first look it's part of. */
  const indexOf = (id: string) => { const i = list.findIndex(p => p.id === id); return i >= 0 ? i : list.findIndex(p => p.look.includes(id)); };
  const path = usePath();
  const [vp, setVp] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setVp({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  const wide = vp.w >= vp.h;
  const heroPx = vp.h * 0.85, itemPx = vp.h * 0.55;
  const height = heroPx + Math.max(0, list.length - 1) * itemPx + vp.h * 1.4;
  const scrollFor = (i: number) => heroPx + i * itemPx;

  // Cut-out garments, as their photos finish loading.
  const [arts, setArts] = useState<Map<string, GarmentArt>>(new Map());
  useEffect(() => {
    let live = true;
    for (const p of list) garmentArt(p).then(a => { if (live) setArts(m => new Map(m).set(p.id, a)); });
    return () => { live = false; };
  }, [list]);
  const items = useMemo(() => list.map((p, i) => itemFor(p, i, arts.get(p.id) ?? null)), [list, arts]);

  const rail = useRef<RailState>({ off: -ENTER, vel: 0, acc: 0, intro: 0 }); // the lane starts empty
  const restock = useRef<{ i: number; at: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const hold = useMotionValue(0), spin = useMotionValue(0), tilt = useMotionValue(0);
  const drop = useMotionValue(0), bagRise = useMotionValue(0), bagAway = useMotionValue(0), squash = useMotionValue(1);
  const [held, setHeld] = useState<number | null>(null);
  const [bagging, setBagging] = useState(false);
  const [turned, setTurned] = useState(false);
  const [focus, setFocus] = useState(0);
  const [searching, setSearching] = useState(false);
  const busy = useRef(false);
  const lastMoved = useRef(false);
  const turn = useRef<Turn | null>(null);

  const { scrollY, scrollYProgress } = useScroll();
  const introFade = useTransform(scrollY, [0, heroPx * 0.5], [1, 0]);
  const labelFade = useTransform(scrollY, [heroPx * 0.72, heroPx * 0.98], [0, 1]); // once the clothes have arrived
  const squeeze = useTransform(scrollY, [0, heroPx * 0.45], [0, 1]); // the wordmark thins as you set off
  const looks = list.length, pieces = Math.max(0, (products?.length ?? 0) - list.length);
  const categories = useMemo(() => [...new Set(list.slice(today).map(p => p.category))], [list, today]);
  const offRail = useMemo(() => { const on = new Set(list.map(p => p.id)); return (products ?? []).filter(p => !on.has(p.id)); }, [products, list]);
  /** A piece that isn't hung on its own: its page in the list view. */
  const openPiece = (slug: string) => { onListView(); navigate(`/p/${encodeURIComponent(slug)}`); };
  useMotionValueEvent(scrollY, 'change', y => setFocus(Math.round(clamp((y - heroPx) / itemPx, 0, Math.max(0, list.length - 1)))));

  // While a garment is in your hand the page doesn't scroll (the rail stays where it is).
  useEffect(() => {
    if (held === null) return;
    const html = document.documentElement;
    html.style.overflow = 'hidden';
    return () => { html.style.overflow = ''; };
  }, [held]);

  function pick(i: number) {
    if (held !== null) { if (!bagging) putBack(); return; }
    if (busy.current) return;
    haptic(8);
    setTurned(false);
    spin.set(0);
    tilt.set(0);
    setHeld(i);
    animate(hold, 1, { type: 'spring', bounce: 0.15, duration: 0.65 });
    if (!path.startsWith('/p/')) navigate(`/p/${encodeURIComponent(list[i].slug)}`);
  }
  function putBack(fromHistory = false) {
    if (held === null || busy.current) return;
    busy.current = true;
    const i = held;
    animate(tilt, 0, spring);
    animate(spin, Math.round(spin.get() / (2 * Math.PI)) * 2 * Math.PI, spring);
    animate(hold, 0, { type: 'spring', bounce: 0, duration: 0.55 }).then(() => {
      busy.current = false;
      setHeld(h => (h === i ? null : h));
    });
    if (!fromHistory && location.pathname.startsWith('/p/')) back();
  }

  /** The bag: rises to catch the garment, which folds and drops in; the bag bounces and goes to your bag. */
  async function bagIt(lines: Line[]) {
    if (held === null || busy.current) return;
    busy.current = true;
    const i = held;
    setBagging(true);
    animate(spin, Math.round(spin.get() / (2 * Math.PI)) * 2 * Math.PI, spring);
    animate(tilt, 0, spring);
    const fast = reducedMotion();
    await animate(bagRise, 1, { type: 'spring', bounce: 0.2, duration: fast ? 0.2 : 0.5 });
    await animate(drop, 1, { duration: fast ? 0.25 : 0.7, ease: [0.45, 0, 0.7, 1] });
    for (const l of lines) bagActions.add(l.variantId, l.qty); // counted the moment it lands in the bag
    haptic([10, 30, 14]);
    animate(squash, [1, 0.82, 1.06, 1], { duration: 0.5, ease: 'easeOut' });
    await wait(fast ? 100 : 450);
    await animate(bagAway, 1, { type: 'spring', bounce: 0, duration: fast ? 0.25 : 0.55 });
    ui.set(u => ({ ...u, bump: u.bump + 1 }));
    restock.current = { i, at: performance.now() / 1000 };
    [hold, drop, bagRise, bagAway, spin, tilt].forEach(v => v.set(0));
    squash.set(1);
    setHeld(null);
    setBagging(false);
    busy.current = false;
    if (location.pathname.startsWith('/p/')) back();
  }

  function goTo(p: Product) {
    const i = indexOf(p.id);
    if (i < 0) return;
    setSearching(false);
    scrollTo({ top: scrollFor(i), behavior: reducedMotion() ? 'auto' : 'smooth' });
    setTimeout(() => pick(i), 650);
  }

  // The URL follows what's in your hand: /p/<product> while holding it, so Back hangs it up and links open it.
  useEffect(() => {
    const slug = path.startsWith('/p/') ? decodeURIComponent(path.slice(3)) : null;
    if (!slug) { if (held !== null && !bagging) putBack(true); return; }
    if (!products || (held !== null && list[held]?.slug === slug)) return;
    const p = products.find(x => x.slug === slug), i = p ? indexOf(p.id) : -1;
    if (i < 0) { navigate('/', { replace: true }); return; }
    if (list[i].slug !== slug) { navigate(`/p/${encodeURIComponent(list[i].slug)}`, { replace: true }); return; }
    if (held === null) { scrollTo({ top: scrollFor(i) }); setTimeout(() => pick(i), 60); }
  }, [path, products]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && held !== null && !bagging) putBack(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });

  // Turning the garment in your hand: follows the finger, a flick carries it to its front or back.
  function down(e: PointerEvent<HTMLDivElement>) {
    lastMoved.current = false;
    if (held === null || bagging || turn.current) return;
    turn.current = { id: e.pointerId, x: e.clientX, y: e.clientY, spin: spin.get(), moved: false, s: [{ t: e.timeStamp, x: e.clientX }] };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const g = turn.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) > 6) g.moved = true;
    g.s.push({ t: e.timeStamp, x: e.clientX });
    if (g.s.length > 8) g.s.shift();
    if (!g.moved) return;
    spin.set(g.spin + dx * 0.012);
    tilt.set(clamp(dy * 0.004, -0.35, 0.35));
    if (!turned) setTurned(true);
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const g = turn.current;
    if (!g || g.id !== e.pointerId) return;
    turn.current = null;
    lastMoved.current = g.moved;
    if (!g.moved) return;
    const from = g.s.find(p => e.timeStamp - p.t < 100) ?? g.s[0];
    const v = ((e.clientX - from.x) / (Math.max(8, e.timeStamp - from.t) / 1000)) * 0.012;
    animate(spin, Math.round((spin.get() + project(v, 0.995)) / Math.PI) * Math.PI, { ...flick, velocity: v });
    animate(tilt, 0, spring);
    haptic(6);
  }

  const current = list[focus];
  const isToday = focus < today, now = new Date();
  const chapter = isToday ? { title: TODAY.title, line: TODAY.line(now) } : chapterFor(current?.category ?? null);
  const chapterNo = isToday ? String(now.getDate()).padStart(2, '0') : String(categories.indexOf(current?.category ?? null) + 1).padStart(2, '0');
  return (
    <div className="rack" style={{ height }}>
      <div
        ref={wrap} className={`rack-canvas${held !== null ? ' holding' : ''}`} aria-hidden="true"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      >
        <Canvas
          eventSource={wrap as RefObject<HTMLElement>} dpr={[1, 1.6]} gl={{ antialias: true }}
          camera={{ fov: FOV, near: 0.05, far: 60, position: [0, 1.27, 1.6] }}
          onPointerMissed={() => { if (held !== null && !bagging && !lastMoved.current) putBack(); }}
        >
          <Rack
            items={items} brand={s?.name ?? ''} heroPx={heroPx} itemPx={itemPx} wide={wide} rail={rail} held={held}
            hold={hold} spin={spin} tilt={tilt} drop={drop} bagRise={bagRise} bagAway={bagAway} squash={squash}
            restock={restock} onPick={pick}
          />
        </Canvas>
      </div>

      <motion.header className="s3-top" animate={{ opacity: held !== null ? 0 : 1, y: held !== null ? -12 : 0 }} transition={quick} style={{ pointerEvents: held !== null ? 'none' : 'auto' }}>
        <div className="s3-title">
          <h1>{s?.name}</h1>
          <p>{s?.info?.tagline || 'Order online · pick up at the counter'}</p>
        </div>
        <motion.button className="round glass" whileTap={{ scale: 0.92 }} onClick={() => setSearching(v => !v)} aria-label="Find a product" aria-expanded={searching}><SearchIcon /></motion.button>
        <motion.button className="round glass" whileTap={{ scale: 0.92 }} onClick={onListView} aria-label="Show as a list"><ListIcon /></motion.button>
      </motion.header>

      {held === null && (
        <>
          <motion.div className="rack-hero-extras" style={{ opacity: introFade }} aria-hidden="true">
            <Ticker className="rack-ticker" items={['New on the lane', `${looks} looks`, `${pieces} pieces`, 'Every piece priced on its own', 'Pay online', 'Pick up today']} />
            <Sticker className="rack-sticker" ring="STYLED ON THE RAIL • SOLD BY THE PIECE • " middle={<><b>{looks}</b>looks</>} />
          </motion.div>
          <motion.div className="rack-intro" style={{ opacity: introFade }} aria-hidden="true">
            <p className="rack-kicker">New on the lane</p>
            <p className="rack-shop">{s?.name && <Wordmark text={s.name} squeeze={squeeze} />}</p>
            <p className="rack-tagline">{s?.info?.tagline || 'Order online · pick up at the counter'}</p>
            <p className="rack-cue">Scroll to walk the lane <span>↓</span></p>
          </motion.div>
          {current && (
            <motion.div className="rack-chapter" style={{ opacity: labelFade }} aria-hidden="true">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                  key={isToday ? 'today' : current.category ?? ''} className="rack-chapter-in"
                  initial={{ opacity: 0, x: -40, filter: 'blur(6px)' }} animate={{ opacity: 1, x: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, x: 40, filter: 'blur(6px)' }}
                  transition={{ type: 'spring', bounce: 0.2, duration: 0.6 }}
                >
                  <span className="rack-chapter-no">{chapterNo}</span>
                  <span className="rack-chapter-title">{chapter.title}</span>
                  {chapter.line && <span className="rack-chapter-line">{chapter.line}</span>}
                </motion.div>
              </AnimatePresence>
            </motion.div>
          )}
          {current && (
            <motion.button className="rack-label" style={{ opacity: labelFade }} onClick={() => pick(focus)}>
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={current.id} className="rack-label-in" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={quick}>
                  <span className="rack-label-meta">
                    {isToday && <i>Look of the day</i>}
                    <span className="num">{String(focus + 1).padStart(2, '0')} / {list.length}</span>
                  </span>
                  <strong>{current.name}</strong>
                  <span className="num">{priceRange(current)}</span>
                  <em>Tap to pick it up</em>
                </motion.span>
              </AnimatePresence>
            </motion.button>
          )}
        </>
      )}

      <AnimatePresence>
        {searching && held === null && <Finder products={products ?? []} suggested={list} onPick={goTo} onClose={() => setSearching(false)} />}
      </AnimatePresence>

      {held === null && <motion.div className="rack-progress" style={{ scaleX: scrollYProgress }} aria-hidden="true" />}
      <MoreOffTheRail pieces={offRail} looks={looks} onPiece={openPiece} onListView={onListView} />

      {createPortal(
        <AnimatePresence>
          {held !== null && !bagging && list[held] && (
            <PickPanel key={list[held].id} product={list[held]} turned={turned} onAdd={bagIt} onClose={() => putBack()} />
          )}
        </AnimatePresence>,
        document.body,
      )}

      {/* For screen readers and keyboards: every product as a button; focusing one brings it to the front. */}
      <ul className="sr">
        {list.map((p, i) => (
          <li key={p.id}>
            <button onFocus={() => scrollTo({ top: scrollFor(i) })} onClick={() => pick(i)}>{p.name}, {priceRange(p)}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Finder({ products, suggested, onPick, onClose }: { products: Product[]; suggested: Product[]; onPick: (p: Product) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const list = (needle ? products.filter(p => p.name.toLowerCase().includes(needle)) : suggested).slice(0, 6);
  return (
    <motion.div className="finder" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={quick}>
      <label className="search">
        <SearchIcon />
        <input
          type="search" autoFocus enterKeyHint="go" placeholder="Find a product" aria-label="Find a product" value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') onClose(); if (e.key === 'Enter' && list[0]) onPick(list[0]); }}
        />
      </label>
      {list.length ? (
        <ul>
          {list.map(p => (
            <li key={p.id}>
              <button onClick={() => onPick(p)}>
                <span className="finder-thumb" style={p.images[0] ? { backgroundImage: `url(${p.images[0].url})` } : { background: look(p).face }} />
                <span className="finder-name">{p.name}</span>
                <span className="num">{priceRange(p)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="finder-empty">Nothing matches “{q}”.</p>}
    </motion.div>
  );
}

const ListIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </svg>
);

/**
 * The end of the rail is not the end of the shop: every piece that isn't hung on its own, in a strip you
 * can filter by kind, plus the ways on (the lookbook, the full list, round again).
 */
function MoreOffTheRail({ pieces, looks, onPiece, onListView }: { pieces: Product[]; looks: number; onPiece: (slug: string) => void; onListView: () => void }) {
  const [kind, setKind] = useState<string | null>(null);
  const kinds = [...new Set(pieces.map(p => p.category ?? 'More'))];
  const shown = kind ? pieces.filter(p => (p.category ?? 'More') === kind) : pieces;
  return (
    <section className="rack-end more">
      <p className="kicker">End of the lane · not the end of the shop</p>
      <h2>{pieces.length ? 'There’s more off the rail' : 'That’s the whole rail'}</h2>
      <p className="story">
        {pieces.length ? `${pieces.length} more pieces, sold one by one, besides the ${looks} looks you just walked past.` : `${looks} looks, every piece priced on its own.`}
        {' '}Pay online, pick up at the counter today.
      </p>
      {pieces.length > 0 && <>
        <div className="more-kinds" role="group" aria-label="Show">
          <button className="more-kind" aria-pressed={!kind} onClick={() => setKind(null)}>All <b>{pieces.length}</b></button>
          {kinds.map(k => (
            <button key={k} className="more-kind" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k} <b>{pieces.filter(p => (p.category ?? 'More') === k).length}</b>
            </button>
          ))}
        </div>
        <ul className="more-strip">
          {shown.map(p => (
            <li key={p.id}>
              <motion.button whileTap={{ scale: 0.97 }} onClick={() => onPiece(p.slug)}>
                <span className="more-photo" style={p.images[0] ? { backgroundImage: `url(${p.images[0].url})` } : { background: look(p).face }} />
                <span className="more-name">{p.name}</span>
                <span className="num more-price">{priceRange(p)}</span>
              </motion.button>
            </li>
          ))}
        </ul>
      </>}
      <div className="rack-end-actions">
        <button className="btn accent" onClick={() => navigate('/lookbook')}>Open the lookbook</button>
        <button className="btn quiet" onClick={onListView}>See everything</button>
        <button className="btn quiet" onClick={() => scrollTo({ top: 0, behavior: 'smooth' })}>Walk it again</button>
      </div>
      <p className="rack-end-links">
        <button className="link" onClick={() => navigate('/about')}>About the shop</button>
        <button className="link" onClick={() => navigate('/policies')}>Ordering, refunds and privacy</button>
      </p>
    </section>
  );
}
