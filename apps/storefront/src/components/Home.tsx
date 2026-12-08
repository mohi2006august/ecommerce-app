// The front page: the shop's own fashion daily, printed fresh every morning. The masthead (the shop's
// name, with today's issue number), the lead story (today's first look), a market report of prices, the
// index of departments, the day's fashion plates, the notices (how the shop works) and where to find it.
// Below the fold: the Showpiece of the Day, the 3D rail. Parts the owner hasn't filled in are left out,
// never made up.
import { motion, useMotionValue, useScroll, useSpring, useTransform } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { Product } from '../lib/api';
import { look, piecesOf, priceRange, railProducts } from '../lib/look';
import { reducedMotion } from '../lib/motion';
import { navigate, usePath } from '../lib/router';
import { chapterFor, edition, todaysPicks, walkingOrder } from '../lib/story';
import { catalog, sendRailTo, shop, ui, useStore } from '../lib/store';
import { Ticker, Wordmark } from './Loud';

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
  const ed = useMemo(() => edition(), []);
  const { order: rail, today } = useMemo(() => walkingOrder(railProducts(products)), [products]);
  const lead = rail[0];
  const also = rail.slice(1, Math.max(3, today));
  const plates = useMemo(() => {
    const picked = todaysPicks(products, 8);
    return picked.length ? picked : products.slice(0, 8);
  }, [products]);
  const info = s?.info ?? {};
  const looks = rail.length, pieces = Math.max(0, products.length - looks);

  const { scrollY } = useScroll();
  const squeeze = useTransform(scrollY, [0, 420], [0, 1]); // the masthead thins as you read on

  return (
    <main className="daily">
      <header className="mast">
        <div className="folio">
          <span>Vol. {ed.vol} · No. {ed.no}</span>
          <span className="folio-date">{ed.date}</span>
          <span>Free to browse</span>
        </div>
        <div className="mast-row">
          <Ear label="Open today" value={info.hours || 'Order any time'} />
          <h1 className="mast-name">{s?.name ? <Wordmark text={s.name} squeeze={squeeze} /> : <span>&nbsp;</span>}</h1>
          <Ear label="On the rail" value={looks ? `${looks} looks · ${pieces} pieces` : 'New looks daily'} right />
        </div>
        <div className="mast-strap">
          <span>The daily edition</span>
          <em>{info.tagline || 'Clothes styled as looks, sold by the piece.'}</em>
          <span>{s?.address ? s.address.split(',').slice(-2).join(',').trim() : 'Pay online · pick up today'}</span>
        </div>
      </header>

      {lead ? <Lead lead={lead} all={products} also={also} /> : <LeadSkeleton />}

      {products.length > 0 && <Ticker className="market" items={products.slice(0, 16).map(quote)} />}

      <div className="daily-cols">
        <Departments rail={rail} />
        <Plates plates={plates} date={ed.date} />
      </div>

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

function Ear({ label, value, right = false }: { label: string; value: string; right?: boolean }) {
  return (
    <div className={`ear${right ? ' right' : ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/** The lead story: today's first look, its photo leaning towards your pointer and drifting as you scroll. */
function Lead({ lead, all, also }: { lead: Product; all: Product[]; also: Product[] }) {
  const pieces = piecesOf(lead, all);
  const ch = chapterFor(lead.category);
  const img = photo(lead);
  const calm = useMemo(() => reducedMotion(), []);
  const box = useRef<HTMLDivElement>(null);
  const px = useMotionValue(0), py = useMotionValue(0);
  const rx = useSpring(useTransform(py, v => v * -6), { stiffness: 140, damping: 18 });
  const ry = useSpring(useTransform(px, v => v * 8), { stiffness: 140, damping: 18 });
  const { scrollYProgress } = useScroll({ target: box, offset: ['start end', 'end start'] });
  const drift = useTransform(scrollYProgress, [0, 1], calm ? [0, 0] : [22, -22]);
  const lean = (e: PointerEvent) => {
    if (calm || e.pointerType !== 'mouse' || !box.current) return;
    const r = box.current.getBoundingClientRect();
    px.set((e.clientX - r.left) / r.width - 0.5);
    py.set((e.clientY - r.top) / r.height - 0.5);
  };
  return (
    <section className="lead" aria-labelledby="lead-title">
      <div className="lead-text">
        <p className="kicker">Today’s lead · {ch.title}</p>
        <h2 id="lead-title" className="lead-title">{lead.name}</h2>
        <p className="lead-deck story">{lead.description.split('\n')[0] || ch.line || 'Styled on the rail this morning.'}</p>
        <p className="lead-byline">
          {pieces.length > 0 ? `Worn with ${pieces.map(p => p.name).join(', ')}` : 'A piece on its own'} · <span className="num">{priceRange(lead)}</span>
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
      <motion.figure
        ref={box} className="lead-fig" onPointerMove={lean} onPointerLeave={() => { px.set(0); py.set(0); }}
        style={{ rotateX: rx, rotateY: ry, transformPerspective: 900 }} onClick={() => openItem(lead)}
      >
        <div className="lead-plate" style={{ background: `color-mix(in oklab, ${look(lead).face} 34%, var(--paper-2))` }}>
          {img && <motion.img src={img.url} alt={lead.name} width={img.width} height={img.height} style={{ y: drift }} />}
        </div>
        <figcaption><span>Fig. 1</span> {lead.name}, as styled on the rail this morning.</figcaption>
      </motion.figure>
    </section>
  );
}

function LeadSkeleton() {
  return <section className="lead" aria-hidden="true"><div className="lead-text"><div className="skel" style={{ height: 120 }} /></div><div className="lead-fig"><div className="lead-plate skel" /></div></section>;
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

/** The day's fashion plates: pieces picked fresh each morning, each with its own price. */
function Plates({ plates, date }: { plates: Product[]; date: string }) {
  if (!plates.length) return null;
  return (
    <section className="plates" aria-labelledby="plates-title">
      <h2 id="plates-title" className="section-title">The plates <span>{date}</span></h2>
      <ul>
        {plates.map((p, i) => {
          const v = p.variants.reduce((a, b) => (b.price_paise < a.price_paise ? b : a), p.variants[0]);
          const img = photo(p);
          return (
            <motion.li
              key={p.id} initial={{ opacity: 0, y: 28 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '0px 0px -8% 0px' }}
              transition={{ type: 'spring', bounce: 0.18, duration: 0.7, delay: (i % 4) * 0.06 }}
            >
              <button onClick={() => openItem(p)}>
                <span className="plate-img" style={{ background: `color-mix(in oklab, ${look(p).face} 26%, var(--paper-2))` }}>
                  {img && <img src={img.url} alt="" loading="lazy" width={img.width} height={img.height} />}
                  <span className="plate-no">Pl. {String(i + 1).padStart(2, '0')}</span>
                </span>
                <span className="plate-name">{p.name}</span>
                <span className="plate-price num">
                  {priceRange(p)}
                  {v?.mrp_paise && v.mrp_paise > v.price_paise ? <s>₹{Math.round(v.mrp_paise / 100).toLocaleString('en-IN')}</s> : null}
                </span>
              </button>
            </motion.li>
          );
        })}
      </ul>
    </section>
  );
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
        {items.map(([t, body, go]) => (
          <article key={t}>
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

/** The fold: below it, the Showpiece of the Day. The rule draws itself across as you reach it. */
function Fold({ no }: { no: number }) {
  return (
    <motion.button className="fold" onClick={() => toShowpiece()} initial="off" whileInView="on" viewport={{ once: true, margin: '0px 0px -15% 0px' }}>
      <motion.span className="fold-rule" variants={{ off: { scaleX: 0 }, on: { scaleX: 1 } }} transition={{ duration: 0.9, ease: [0.2, 0.8, 0.2, 1] }} />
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

