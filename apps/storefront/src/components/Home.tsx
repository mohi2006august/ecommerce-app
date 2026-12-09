// The front page: the shop's own fashion daily, printed fresh every morning. It opens on the shop itself
// at opening time (Shopfront: the shutter goes up and you walk in), then the lead story, a market report
// of prices, the index of departments, the day's fashion plates, a pull quote, the notices (how the shop
// works) and where to find it. Below the fold, cut with pinking shears: the Showpiece of the Day, the 3D
// rail. Parts the owner hasn't filled in are left out, never made up.
import { motion, useScroll, useTransform, type MotionValue } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Product } from '../lib/api';
import { look, piecesOf, priceRange, railProducts } from '../lib/look';
import { reducedMotion } from '../lib/motion';
import { navigate, usePath } from '../lib/router';
import { chapterFor, edition, todaysPicks, walkingOrder } from '../lib/story';
import { catalog, sendRailTo, shop, ui, useStore } from '../lib/store';
import { Ticker } from './Loud';
import { Shopfront } from './Shopfront';

const openItem = (p: Product) => navigate(`/item/${encodeURIComponent(p.slug)}`);
const photo = (p: Product) => p.images[0] ?? null;
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];
/** Scrolls down to the showpiece; with a product, the rail brings that one under the spotlight. */
export function toShowpiece(id?: string) {
  if (id) { sendRailTo(id); return; }
  document.getElementById('showpiece')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth' });
}

export function Home({ finale }: { finale: ReactNode }) {
  const s = useStore(shop);
  const all = useStore(catalog);
  const products = useMemo(() => all ?? [], [all]);
  const ed = useMemo(() => edition(), []);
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
      <Shopfront name={s?.name ?? ''} no={ed.no} vol={ed.vol} date={ed.date} tagline={info.tagline || 'Clothes styled as looks, sold by the piece.'} />
      {lead ? <CoverStory lead={lead} all={products} also={also} /> : null}

      {products.length > 0 && <Ticker className="market" items={products.slice(0, 16).map(quote)} />}

      <div className="daily-cols">
        <Departments rail={rail} />
        <Plates plates={plates} date={ed.date} />
      </div>

      <PullQuote text="Every look is styled whole on the rail, and every piece in it is yours to take on its own." by={s?.name ? `The ${s.name} rail` : 'The rail'} />
      <Notices pickup={info.pickup} returns={info.returns} />
      <Visit name={s?.name ?? ''} address={s?.address ?? null} phone={info.phone} hours={info.hours} />

      <Fold no={ed.no} />
      <Deferred>{finale}</Deferred>
    </main>
  );
}

/** "OVERSHIRT ₹1,399 ▼22%": a price quote from the market report (the drop is the saving on MRP). */
function quote(p: Product) {
  const v = p.variants.reduce((a, b) => (b.price_paise < a.price_paise ? b : a), p.variants[0]);
  const off = v?.mrp_paise && v.mrp_paise > v.price_paise ? Math.round((1 - v.price_paise / v.mrp_paise) * 100) : 0;
  return `${p.name.toUpperCase()}  ${priceRange(p).replace('from ', '')}  ${off ? `▼${off}%` : '● NEW'}`;
}

/** The lead story: the headline, the deck, what it's worn with, and the other looks of the day. */
function CoverStory({ lead, all, also }: { lead: Product; all: Product[]; also: Product[] }) {
  const pieces = piecesOf(lead, all);
  const ch = chapterFor(lead.category);
  return (
    <section className="lead" aria-labelledby="lead-title">
      <div className="lead-text">
        <p className="kicker">Today’s lead · {ch.title}</p>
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
                  <span><b>Also today</b>{p.name}<span className="num">{priceRange(p)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The index: each department with its chapter title; hover shows its first piece, tap goes there on the rail. */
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
      <h2 id="index-title" className="section-title">In this edition</h2>
      <ol>
        {deps.map(([cat, list], i) => (
          <li key={cat}>
            <button onClick={() => toShowpiece(list[0].id)} onPointerEnter={() => setHover(list[0])} onPointerLeave={() => setHover(null)} onFocus={() => setHover(list[0])} onBlur={() => setHover(null)}>
              <span className="index-no num">{String(i + 1).padStart(2, '0')}</span>
              <span className="index-name"><b>{cat}</b><i>{chapterFor(cat).title}</i></span>
              <span className="index-leader" />
              <span className="index-page num">{list.length} {list.length === 1 ? 'look' : 'looks'}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="index-peek" aria-hidden="true">
        {hover && photo(hover) && <motion.img key={hover.id} src={photo(hover)!.url} alt="" initial={{ opacity: 0, y: 12, rotate: -3 }} animate={{ opacity: 1, y: 0, rotate: -1.5 }} transition={{ type: 'spring', bounce: 0.25, duration: 0.5 }} />}
        {!hover && <p className="story">Point at a department to peek. Tap to see it on the showpiece.</p>}
      </div>
    </section>
  );
}

/** The day's fashion plates: pieces picked fresh each morning, each on a studio sweep with its own price. */
function Plates({ plates, date }: { plates: Product[]; date: string }) {
  if (!plates.length) return null;
  return (
    <section className="plates" aria-labelledby="plates-title">
      <h2 id="plates-title" className="section-title">The plates <span>{date}</span></h2>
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
                  <span className="plate-no">Pl. {ROMAN[i] ?? i + 1}</span>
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

/** A pull quote that inks itself in, word by word, as you scroll past it. */
function PullQuote({ text, by }: { text: string; by: string }) {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 85%', 'center 45%'] });
  const words = text.split(' ');
  return (
    <figure ref={ref} className="pull">
      <span className="pull-mark" aria-hidden="true">“</span>
      <blockquote aria-label={text}>
        {words.map((w, i) => <Word key={i} p={scrollYProgress} from={i / words.length} to={(i + 1) / words.length}>{w}</Word>)}
      </blockquote>
      <figcaption>{by}</figcaption>
    </figure>
  );
}
function Word({ p, from, to, children }: { p: MotionValue<number>; from: number; to: number; children: string }) {
  const calm = useMemo(() => reducedMotion(), []);
  const opacity = useTransform(p, [from, to], calm ? [1, 1] : [0.16, 1]);
  return <motion.span aria-hidden="true" style={{ opacity }}>{children} </motion.span>;
}

/** How the shop works, set as the paper's notices: true for every shop, plus the owner's own words. */
function Notices({ pickup, returns }: { pickup?: string; returns?: string }) {
  const items: [string, string, (() => void)?][] = [
    ['Every piece, its own price', 'Outfits are styled whole on the rail, but you buy what you like: the whole look, or only the jacket. Each piece has its own size.'],
    ['Pay online, pick up today', pickup || 'Pay on the site, then collect your order at the counter with its order number.'],
    ['A proper bill', 'Every order comes with a GST invoice, and you can follow it, and its payment, under Orders.', () => navigate('/orders')],
    ['Returns', returns || 'How returns and refunds work is written down in full, so there are no surprises.', () => navigate('/policies')],
  ];
  return (
    <section className="notices" aria-labelledby="notices-title">
      <h2 id="notices-title" className="section-title">Notices to customers</h2>
      <div className="notices-cols">
        {items.map(([t, body, go], i) => (
          <article key={t}>
            <span className="notice-no" aria-hidden="true">{ROMAN[i]}</span>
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
      <p className="kicker">Classified</p>
      <h2 id="visit-title" className="visit-title">Find the shop</h2>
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

/**
 * The fold: the paper is cut with pinking shears into the dark showroom below. A pair of scissors runs
 * along the cutting line as you scroll down to it.
 */
function Fold({ no }: { no: number }) {
  const ref = useRef<HTMLButtonElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'start 35%'] });
  const cut = useTransform(scrollYProgress, [0, 1], ['0%', '100%']);
  return (
    <motion.button ref={ref} className="fold" onClick={() => toShowpiece()}>
      <span className="fold-line" aria-hidden="true">
        <motion.span className="fold-cut" style={{ width: cut }} />
        <motion.span className="fold-scissors" style={{ left: cut }}>✂</motion.span>
      </span>
      <span className="fold-text">Below the fold · No. {no}</span>
      <span className="fold-title">The Showpiece of the Day</span>
      <span className="fold-cue">Keep scrolling, the lights come up ↓</span>
    </motion.button>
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
