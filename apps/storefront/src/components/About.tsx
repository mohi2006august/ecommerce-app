// About the shop, told as a story: the name huge, the owner's own words (Settings → Online store
// information) with the first line as a pull quote, three promises that describe how the shop really
// works, the numbers, and how to visit. Parts the owner hasn't filled in are left out, never made up.
import { motion, useScroll, useTransform } from 'motion/react';
import { railProducts } from '../lib/look';
import { navigate } from '../lib/router';
import { catalog, shop, useStore } from '../lib/store';
import { Sticker, Ticker, Wordmark } from './Loud';

const PROMISES = [
  ['Styled on the rail', 'Every outfit is put together on a hanger, the way you would actually wear it.'],
  ['Sold by the piece', 'Take the whole look or only the jeans. Every piece has its own price and its own size.'],
  ['Pick up today', 'Pay online, then collect it at the counter with your order number.'],
];

export function About() {
  const s = useStore(shop);
  const all = useStore(catalog) ?? [];
  const looks = railProducts(all).length, pieces = Math.max(0, all.length - looks);
  const info = s?.info ?? {};
  const name = s?.name ?? 'This shop';
  const story = (info.about ?? '').split('\n').map(p => p.trim()).filter(Boolean);
  const map = s?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, ${s.address}`)}` : null;
  const { scrollY } = useScroll();
  const squeeze = useTransform(scrollY, [0, 300], [0, 1]);
  const rise = { initial: { opacity: 0, y: 36 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, margin: '0px 0px -10% 0px' }, transition: { type: 'spring' as const, bounce: 0.18, duration: 0.8 } };

  return (
    <main className="page about">
      <header className="about-hero">
        <p className="kicker">The story of</p>
        <h1 className="about-name"><Wordmark text={name} squeeze={squeeze} /></h1>
        {info.tagline && <p className="lede">{info.tagline}</p>}
        <Sticker className="about-sticker" ring="STYLED ON THE RAIL • SOLD BY THE PIECE • " middle={<><b>{pieces}</b>pieces</>} />
      </header>
      {import.meta.env.DEV && !story.length && <p className="callout">Add your shop’s story in the staff app: Settings → Online store information.</p>}

      <Ticker className="about-ticker" items={PROMISES.map(p => p[0])} />

      {story.length > 0 && (
        <section className="about-story">
          <motion.p className="about-quote" {...rise}>“{story[0]}”</motion.p>
          {story.slice(1).map((p, i) => <motion.p key={i} {...rise}>{p}</motion.p>)}
        </section>
      )}

      <ol className="about-promises">
        {PROMISES.map(([title, text], i) => (
          <motion.li key={title} {...rise} transition={{ ...rise.transition, delay: i * 0.08 }}>
            <span className="about-promise-no">{String(i + 1).padStart(2, '0')}</span>
            <h2>{title}</h2>
            <p>{text}</p>
          </motion.li>
        ))}
      </ol>

      <motion.section className="about-stats" {...rise} aria-label="The rail in numbers">
        <div><b>{looks}</b><span>looks on the rail</span></div>
        <div><b>{pieces}</b><span>pieces, priced one by one</span></div>
        <div><b>1</b><span>counter to pick them up</span></div>
      </motion.section>

      <div className="about-grid">
        {(s?.address || info.hours || info.phone) && (
          <section className="about-card">
            <h2>Visit us</h2>
            {s?.address && <p>{s.address}</p>}
            {info.hours && <p><span className="muted">Open</span> {info.hours}</p>}
            <p className="about-actions">
              {info.phone && <a className="btn quiet" href={`tel:${info.phone.replace(/[^\d+]/g, '')}`}>Call {info.phone}</a>}
              {map && <a className="btn quiet" href={map} target="_blank" rel="noopener noreferrer">Directions</a>}
            </p>
          </section>
        )}
        <section className="about-card">
          <h2>Pickup</h2>
          <p>{info.pickup || 'Pay online and we hold your items. Collect them at the counter with your order number.'}</p>
        </section>
        <section className="about-card">
          <h2>Returns and exchanges</h2>
          <p>{info.returns || 'Ask at the counter about returns and exchanges. Bring your invoice.'}</p>
          <button className="link" onClick={() => navigate('/policies')}>Ordering, refunds and privacy</button>
        </section>
        <section className="about-card">
          <h2>Prices</h2>
          <p>All prices are in rupees and include GST. Your invoice shows the tax.</p>
        </section>
      </div>

      <section className="lb-end">
        <p className="kicker">Enough reading</p>
        <h2>Walk the lane.</h2>
        <div className="about-end-actions">
          <motion.button className="btn accent" whileTap={{ scale: 0.97 }} onClick={() => navigate('/')}>Open the store</motion.button>
          <motion.button className="btn quiet" whileTap={{ scale: 0.97 }} onClick={() => navigate('/lookbook')}>See the lookbook</motion.button>
        </div>
      </section>
    </main>
  );
}
