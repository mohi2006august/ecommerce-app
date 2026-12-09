// The front page. It opens on a cover (the shop's name with today's looks in front of it), then the look
// of the day, the departments, what's new today, how buying works and where the shop is. Last comes the
// Showpiece of the Day, the 3D rail. Parts the owner hasn't filled in are left out, never made up.
import { motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Product } from '../lib/api';
import { look, piecesOf, priceRange, railProducts } from '../lib/look';
import { reducedMotion } from '../lib/motion';
import { navigate, usePath } from '../lib/router';
import { chapterFor, todaysPicks, walkingOrder } from '../lib/story';
import { catalog, sendRailTo, shop, ui, useStore } from '../lib/store';
import { Cover, Intro, TopBar } from './Hero';

const openItem = (p: Product) => navigate(`/item/${encodeURIComponent(p.slug)}`);
const photo = (p: Product) => p.images[0] ?? null;
/** Scrolls down to the showpiece; with a product, the rail brings that one under the spotlight. */
export function toShowpiece(id?: string) {
  if (id) { sendRailTo(id); return; }
  document.getElementById('showpiece')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth' });
}

export function Home({ finale }: { finale: ReactNode }) {
  const s = useStore(shop);
  const all = useStore(catalog);
  const products = useMemo(() => all ?? [], [all]);
  const { order: rail, today } = useMemo(() => walkingOrder(railProducts(products)), [products]);
  const lead = rail[0];
  const also = rail.slice(1, Math.max(4, today));
  const plates = useMemo(() => {
    const picked = todaysPicks(products, 8);
    return picked.length ? picked : products.slice(0, 8);
  }, [products]);
  const info = s?.info ?? {};

  return (
    <main className="daily">
      <TopBar name={s?.name ?? ''} />
      <Cover name={s?.name ?? ''} looks={rail.length ? rail : products} onOpen={openItem} />
      <Intro
        tagline={info.tagline || 'Clothes styled as looks, sold by the piece.'}
        onShop={() => document.getElementById('lead-title')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' })}
        onShowpiece={() => toShowpiece()}
      />
      {lead ? <CoverStory lead={lead} all={products} also={also} /> : null}

      <div className="daily-cols">
        <Departments rail={rail} />
        <Plates plates={plates} />
      </div>

      <Notices pickup={info.pickup} returns={info.returns} />
      <Visit name={s?.name ?? ''} address={s?.address ?? null} phone={info.phone} hours={info.hours} />

      <Fold />
      <Deferred>{finale}</Deferred>
    </main>
  );
}

/** The look of the day: its name, a line about it, what it's worn with, and the other looks today. */
function CoverStory({ lead, all, also }: { lead: Product; all: Product[]; also: Product[] }) {
  const pieces = piecesOf(lead, all);
  const ch = chapterFor(lead.category);
  return (
    <section className="lead" aria-labelledby="lead-title">
      <div className="lead-text">
        <p className="kicker">Look of the day{lead.category ? ` · ${lead.category}` : ''}</p>
        <h2 id="lead-title" className="lead-title">{lead.name}</h2>
        <p className="lead-deck story">{lead.description.split('\n')[0] || ch.line || 'Styled on the rail this morning.'}</p>
      </div>
      <div className="lead-side">
        <p className="lead-byline">
          {pieces.length > 0 ? <>Worn with {pieces.map(p => p.name).join(', ')}</> : 'A piece on its own'} · <span className="num">{priceRange(lead)}</span>
        </p>
        <div className="lead-actions">
          <motion.button className="btn accent" whileTap={{ scale: 0.97 }} onClick={() => openItem(lead)}>Shop the look</motion.button>
          <motion.button className="btn quiet" whileTap={{ scale: 0.97 }} onClick={() => toShowpiece(lead.id)}>See it on the showpiece ↓</motion.button>
        </div>
        {also.length > 0 && (
          <ul className="lead-also">
            {also.map(p => (
              <li key={p.id}>
                <button onClick={() => openItem(p)}>
                  <span className="lead-also-photo" style={photo(p) ? { backgroundImage: `url(${photo(p)!.url})` } : { background: look(p).face }} />
                  <span>{p.name}<span className="num">{priceRange(p)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The departments: hover shows the first piece in one, tap goes to it on the showpiece. */
function Departments({ rail }: { rail: Product[] }) {
  const deps = useMemo(() => {
    const m = new Map<string, Product[]>();
    for (const p of rail) { const c = p.category ?? 'More'; m.set(c, [...(m.get(c) ?? []), p]); }
    return [...m];
  }, [rail]);
  const [hover, setHover] = useState<Product | null>(null);
  if (!deps.length) return null;
  return (
    <section className="index" aria-labelledby="index-title">
      <h2 id="index-title" className="section-title">Shop by department</h2>
      <ol>
        {deps.map(([cat, list]) => (
          <li key={cat}>
            <button onClick={() => toShowpiece(list[0].id)} onPointerEnter={() => setHover(list[0])} onPointerLeave={() => setHover(null)} onFocus={() => setHover(list[0])} onBlur={() => setHover(null)}>
              <span className="index-name"><b>{cat}</b></span>
              <span className="index-page num">{list.length} {list.length === 1 ? 'look' : 'looks'}</span>
              <span className="index-go" aria-hidden="true">→</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="index-peek" aria-hidden="true">
        {hover && photo(hover) && <motion.img key={hover.id} src={photo(hover)!.url} alt="" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', bounce: 0, duration: 0.4 }} />}
      </div>
    </section>
  );
}

/** New today: pieces picked fresh each morning, each with its own price. */
function Plates({ plates }: { plates: Product[] }) {
  if (!plates.length) return null;
  return (
    <section className="plates" aria-labelledby="plates-title">
      <h2 id="plates-title" className="section-title">New today</h2>
      <ul>
        {plates.map((p, i) => {
          const v = p.variants.reduce((a, b) => (b.price_paise < a.price_paise ? b : a), p.variants[0]);
          const img = photo(p);
          const off = v?.mrp_paise && v.mrp_paise > v.price_paise ? Math.round((1 - v.price_paise / v.mrp_paise) * 100) : 0;
          return (
            <motion.li
              key={p.id} initial={{ opacity: 0, y: 28 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '0px 0px -8% 0px' }}
              transition={{ type: 'spring', bounce: 0.18, duration: 0.7, delay: (i % 4) * 0.06 }}
            >
              <button onClick={() => openItem(p)}>
                <span className="plate-img">
                  {img && <img src={img.url} alt="" loading="lazy" width={img.width} height={img.height} />}
                  {off > 0 && <span className="plate-tag num">−{off}%</span>}
                </span>
                <span className="plate-name">{p.name}</span>
                <span className="plate-price num">
                  {priceRange(p)}
                  {off > 0 && <s>₹{Math.round(v.mrp_paise! / 100).toLocaleString('en-IN')}</s>}
                </span>
              </button>
            </motion.li>
          );
        })}
      </ul>
    </section>
  );
}

/** How buying works: true for every shop, plus the owner's own words where they've written them. */
function Notices({ pickup, returns }: { pickup?: string; returns?: string }) {
  const items: [string, string, (() => void)?][] = [
    ['Buy by the piece', 'Looks are styled whole, but you buy what you like: the full outfit or just the jacket, each in your own size.'],
    ['Pay online, pick up today', pickup || 'Pay on the site, then collect your order at the counter with its order number.'],
    ['GST bill with every order', 'Every order comes with a GST invoice. Track the order and its payment under Orders.', () => navigate('/orders')],
    ['Returns', returns || 'Our returns and refunds policy, in full.', () => navigate('/policies')],
  ];
  return (
    <section className="notices" aria-labelledby="notices-title">
      <h2 id="notices-title" className="section-title">How it works</h2>
      <div className="notices-cols">
        {items.map(([t, body, go], i) => (
          <article key={t}>
            <span className="notice-no num" aria-hidden="true">{i + 1}</span>
            <h3>{t}</h3>
            <p>{body}</p>
            {go && <button className="link" onClick={go}>Read more</button>}
          </article>
        ))}
      </div>
    </section>
  );
}

function Visit({ name, address, phone, hours }: { name: string; address: string | null; phone?: string; hours?: string }) {
  const map = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${address}`)}` : null;
  return (
    <section className="visit" aria-labelledby="visit-title">
      <h2 id="visit-title" className="visit-title">Visit the shop</h2>
      <dl>
        {address && <div><dt>Address</dt><dd>{address}</dd></div>}
        {hours && <div><dt>Hours</dt><dd>{hours}</dd></div>}
        {phone && <div><dt>Phone</dt><dd className="num">{phone}</dd></div>}
        {!address && !hours && !phone && <div><dt>Online</dt><dd>Order here any time, pick up at the counter.</dd></div>}
      </dl>
      <div className="visit-actions">
        {phone && <a className="btn quiet" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>Call</a>}
        {map && <a className="btn quiet" href={map} target="_blank" rel="noreferrer">Directions</a>}
        <button className="btn quiet" onClick={() => navigate('/about')}>Our story</button>
      </div>
    </section>
  );
}

/** The heading into the dark showroom below, where the Showpiece of the Day stands. */
function Fold() {
  return (
    <button className="fold" onClick={() => toShowpiece()}>
      <span className="fold-title">Showpiece of the Day</span>
      <span className="fold-cue">Today’s looks on the rail, in 3D. Scroll down ↓</span>
    </button>
  );
}

/**
 * The showpiece is heavy (3D, every garment's photo cut out), so it starts loading only when you're
 * getting close, or straight away when a link opens a garment on it.
 */
function Deferred({ children }: { children: ReactNode }) {
  const path = usePath();
  const { railTo } = useStore(ui);
  const [on, setOn] = useState(() => path.startsWith('/p/'));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (path.startsWith('/p/') || railTo) setOn(true); }, [path, railTo]);
  useEffect(() => {
    if (on || !ref.current) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setOn(true); }, { rootMargin: '1400px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [on]);
  return <div id="showpiece" ref={ref} className="showpiece">{on ? children : <div className="showpiece-wait" />}</div>;
}
