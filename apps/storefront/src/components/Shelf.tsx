// The shop as a shelf: every product is a box resting on a plank. Tap one to lift it off.
import { motion, useScroll, useTransform } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '../lib/api';
import { priceRange, soldOut } from '../lib/look';
import { enableTilt, haptic, spring, tiltNeedsPermission } from '../lib/motion';
import { navigate, setOrigin, usePath } from '../lib/router';
import { catalog, shop, useStore } from '../lib/store';
import { Box3D } from './Box3D';
import { SearchIcon } from './icons';

/** embedded: at the end of the front page, in the showpiece's place (no WebGL, or the list was chosen). */
export function Shelf({ onWalk, embedded = false }: { onWalk?: () => void; embedded?: boolean }) {
  const s = useStore(shop);
  const products = useStore(catalog);
  const path = usePath();
  const [q, setQ] = useState('');
  const [tilt, setTilt] = useState(!tiltNeedsPermission);
  const { scrollY } = useScroll();
  const titleScale = useTransform(scrollY, [0, 140], [1, 0.86]); // the big title settles as you scroll
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return products?.filter(p => p.name.toLowerCase().includes(needle)) ?? null;
  }, [products, q]);
  const lifted = path.startsWith('/p/') ? decodeURIComponent(path.slice(3)) : null;
  // A half-empty last row still gets a full plank: pad it with empty slots.
  const [shelfEl, setShelfEl] = useState<HTMLUListElement | null>(null);
  const [cols, setCols] = useState(1);
  useEffect(() => {
    if (!shelfEl) return;
    const measure = () => setCols(getComputedStyle(shelfEl).gridTemplateColumns.split(' ').length);
    const ro = new ResizeObserver(measure);
    ro.observe(shelfEl);
    return () => ro.disconnect();
  }, [shelfEl]);

  return (
    <main className={embedded ? 'page shelf-embedded' : 'page'}>
      <header className="head">
        {embedded ? <>
          <p className="kicker">Below the fold</p>
          <h2 className="title">The Showpiece of the Day</h2>
          <p className="lede">Every piece in the shop, on the shelf. Tap one to lift it off.</p>
        </> : <>
          <motion.h1 className="title" style={{ scale: titleScale }}>{s?.name}</motion.h1>
          <p className="lede">{s?.info?.tagline || 'Order online, pick up at the counter.'} <button className="link" onClick={() => navigate('/about')}>About the shop</button></p>
        </>}
        <div className="toolbar">
          <label className="search">
            <SearchIcon />
            <span className="sr">Search products</span>
            <input type="search" enterKeyHint="search" placeholder="Search the shelf" value={q} onChange={e => setQ(e.target.value)} />
          </label>
          {onWalk && <motion.button className="pill" whileTap={{ scale: 0.96 }} onClick={onWalk}>Walk the store</motion.button>}
          {!tilt && (
            <motion.button className="pill" whileTap={{ scale: 0.96 }} onClick={async () => setTilt(await enableTilt())}>
              Tilt view
            </motion.button>
          )}
        </div>
      </header>

      {list === null ? <ShelfSkeleton /> : list.length === 0 ? (
        <p className="empty">{products?.length ? `Nothing on the shelf matches "${q}".` : 'The shelf is empty for now. Check back soon.'}</p>
      ) : (
        <ul className="shelf" ref={setShelfEl}>
          {list.map((p, i) => (
            <li className="slot" key={p.id}>
              <ShelfItem product={p} brand={s?.name ?? ''} index={i} lifted={lifted === p.slug} />
            </li>
          ))}
          {Array.from({ length: (cols - (list.length % cols)) % cols }, (_, i) => <li className="slot" key={`gap-${i}`} aria-hidden="true" />)}
        </ul>
      )}
      <footer className="foot">
        {s?.address && <span>{s.address}</span>}
        <button className="link" onClick={() => navigate('/policies')}>Ordering, refunds and privacy</button>
      </footer>
    </main>
  );
}

function ShelfItem({ product, brand, index, lifted }: { product: Product; brand: string; index: number; lifted: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const open = () => {
    haptic();
    setOrigin(ref.current?.getBoundingClientRect() ?? null);
    navigate(`/p/${encodeURIComponent(product.slug)}`);
  };
  return (
    <motion.button
      className="item" onClick={open} aria-label={`${product.name}, ${priceRange(product)}${soldOut(product) ? ', sold out' : ''}`}
      initial={{ opacity: 0, y: 22 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring, delay: Math.min(index, 9) * 0.035 }}
    >
      {/* While the product is open on the stage its spot on the shelf is empty: it was lifted off. */}
      <div ref={ref} data-box={product.id} style={{ visibility: lifted ? 'hidden' : 'visible' }}>
        <Box3D product={product} brand={brand} />
      </div>
      <div className="item-meta">
        <div className="item-name">{product.name}</div>
        <div className="item-price num">{priceRange(product)}</div>
      </div>
    </motion.button>
  );
}

function ShelfSkeleton() {
  return (
    <ul className="shelf" aria-label="Loading products">
      {Array.from({ length: 6 }, (_, i) => (
        <li className="slot" key={i}>
          <div style={{ aspectRatio: '4 / 5', background: 'var(--paper-2)', borderRadius: 2 }} />
          <div style={{ height: 14, width: '70%', marginTop: 18, background: 'var(--paper-2)', borderRadius: 4 }} />
        </li>
      ))}
    </ul>
  );
}
