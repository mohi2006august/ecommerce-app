// The lookbook: every look on the rail as a magazine spread. A big number, the outfit on a loud colour,
// its chapter and story line, every piece with its price, and the whole look's total. "Try it on the
// rail" walks you into the 3D store holding it.
import { motion, useScroll, useTransform } from 'motion/react';
import type { Product } from '../lib/api';
import { details, piecesOf, priceRange, railProducts, rupees } from '../lib/look';
import { haptic } from '../lib/motion';
import { chapterFor, walkingOrder } from '../lib/story';
import { catalog, shop, useStore } from '../lib/store';
import { Ticker, Wordmark } from './Loud';

const TONES = ['#f04a14', '#d9ff3f', '#ffc8dc', '#9fd6ff', '#f3e3c3', '#cbb8ff', '#ffb547', '#b8f0d0'];
const cheapest = (p: Product) => Math.min(...p.variants.map(v => v.price_paise));

export function Lookbook({ onOpen }: { onOpen: (slug: string) => void }) {
  const s = useStore(shop);
  const all = useStore(catalog) ?? [];
  const { order: looks, today } = walkingOrder(railProducts(all)); // the same order as the rail
  const { scrollY } = useScroll();
  const squeeze = useTransform(scrollY, [0, 320], [0, 1]);
  const chapters = [...new Set(looks.map(p => chapterFor(p.category).title))];

  return (
    <main className="page lookbook">
      <header className="lb-head">
        <p className="kicker">{s?.name ?? 'The shop'} · Lookbook</p>
        <h1 className="lb-title"><Wordmark text="The Lookbook" squeeze={squeeze} /></h1>
        <p className="lede">{looks.length} looks, styled on the rail. Every piece sold on its own.</p>
      </header>
      <Ticker className="lb-ticker" items={chapters} />
      <ol className="lb-grid">
        {looks.map((p, i) => <Spread key={p.id} product={p} index={i} all={all} onOpen={onOpen} ofTheDay={i < today} />)}
      </ol>
      <section className="lb-end">
        <p className="kicker">That’s the book</p>
        <h2>Now walk it.</h2>
        <p className="story">Every look hangs on the rail. Pick one up, turn it round, take the pieces you love.</p>
        <motion.button className="btn accent" whileTap={{ scale: 0.97 }} onClick={() => looks[0] && onOpen(looks[0].slug)}>Walk the lane</motion.button>
      </section>
    </main>
  );
}

function Spread({ product: p, index, all, onOpen, ofTheDay }: { product: Product; index: number; all: Product[]; onOpen: (slug: string) => void; ofTheDay: boolean }) {
  const pieces = piecesOf(p, all);
  const line = details(p.description).para[0];
  const total = [p, ...pieces].reduce((t, x) => t + cheapest(x), 0);
  const wide = index % 5 === 0;
  return (
    <motion.li
      className="lb-card" data-wide={wide || undefined}
      initial={{ opacity: 0, y: 48 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '0px 0px -12% 0px' }}
      transition={{ type: 'spring', bounce: 0.18, duration: 0.8 }}
    >
      <button className="lb-photo" style={{ '--tone': TONES[index % TONES.length] } as React.CSSProperties} onClick={() => { haptic(6); onOpen(p.slug); }} aria-label={`Try ${p.name} on the rail`}>
        {p.images[0] && <img src={p.images[0].url} alt="" loading="lazy" />}
        <span className="lb-no">{String(index + 1).padStart(2, '0')}</span>
        {pieces.length > 0 && <span className="lb-badge">{pieces.length + 1} pieces</span>}
        {ofTheDay && <span className="lb-today">Look of the day</span>}
      </button>
      <div className="lb-text">
        <p className="lb-chapter">{chapterFor(p.category).title}</p>
        <h2>{p.name}</h2>
        {line && <p className="story">{line}</p>}
        <ul className="lb-pieces">
          {[p, ...pieces].map(x => <li key={x.id}><span>{x.name}</span><span className="num">{priceRange(x)}</span></li>)}
        </ul>
        <div className="lb-actions">
          <motion.button className="btn accent" whileTap={{ scale: 0.97 }} onClick={() => { haptic(6); onOpen(p.slug); }}>Try it on the rail</motion.button>
          {pieces.length > 0 && <span className="lb-total">Whole look <b className="num">{rupees(total)}</b></span>}
        </div>
      </div>
    </motion.li>
  );
}
