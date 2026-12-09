// One screen at a time (store, looks, orders, policies) under a floating dock. The store is the shop's
// daily paper; at its end, the Showpiece of the Day, a 3D rail you walk by scrolling. Phones without
// WebGL, or people who prefer it, get the same products as a shelf there instead.
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { About } from './components/About';
import { BagSheet } from './components/Bag';
import { Dock, FlyLayer } from './components/Dock';
import { GlassFilter } from './components/Glass';
import { Home } from './components/Home';
import { Lookbook } from './components/Lookbook';
import { Orders } from './components/Orders';
import { Policies } from './components/Policies';
import { ProductStage } from './components/ProductStage';
import { Shelf } from './components/Shelf';
import { quick, spring } from './lib/motion';
import { navigate, usePath } from './lib/router';
import { catalog, loadMe, loadShop, shop, ui, useStore } from './lib/store';

const Store3D = lazy(() => import('./store3d/Store3D'));
const webgl = (() => {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') ?? c.getContext('webgl')); } catch { return false; }
})();

export function App() {
  const path = usePath();
  const s = useStore(shop);
  const products = useStore(catalog);
  const { toast } = useStore(ui);
  const [failed, setFailed] = useState('');
  const [view, setView] = useState<'3d' | 'list'>(() => (webgl && localStorage.getItem('view') !== 'list' ? '3d' : 'list'));
  /** Switching between the rail and the shelf keeps you at the end of the paper, where they live. */
  const choose = (v: '3d' | 'list') => {
    localStorage.setItem('view', v);
    setView(v);
    requestAnimationFrame(() => document.getElementById('showpiece')?.scrollIntoView());
  };

  const load = () => { setFailed(''); loadShop().catch(e => setFailed(e.message)); };
  useEffect(() => { load(); loadMe(); }, []);
  useEffect(() => { if (s) document.title = s.name; }, [s]);

  const page = path === '/orders' ? 'orders' : path === '/policies' ? 'policies' : path === '/about' ? 'about' : path === '/lookbook' ? 'lookbook' : 'shelf';
  /** From the lookbook: into the 3D store (when the phone can show it) holding that look. */
  const openOnRail = (slug: string) => { if (webgl) { localStorage.setItem('view', '3d'); setView('3d'); } navigate(`/p/${encodeURIComponent(slug)}`); };
  // /p/<slug>: a garment in your hand on the rail (or lifted off the shelf); /item/<slug>: a product
  // opened from the paper, on its own page over it.
  const slug = path.startsWith('/p/') ? decodeURIComponent(path.slice(3)) : null;
  const item = path.startsWith('/item/') ? decodeURIComponent(path.slice(6)) : null;
  const list = view === 'list';
  const wanted = item ?? (list ? slug : null);
  const product = wanted ? products?.find(p => p.slug === wanted) : undefined;
  useEffect(() => { if (wanted && products && !product) navigate('/', { replace: true }); }, [wanted, products, product]);
  useEffect(() => { if (!slug && !item) scrollTo(0, 0); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

  const finale = list ? <Shelf embedded onWalk={webgl ? () => choose('3d') : undefined} /> : (
    <Suspense fallback={<div className="s3-loading"><p>The Showpiece of the Day</p><span /></div>}>
      <Store3D onListView={() => choose('list')} />
    </Suspense>
  );
  const storeFront = failed && !products ? (
    <main className="page">
      <div className="empty">
        <p>{failed}</p>
        <motion.button className="btn quiet" style={{ marginTop: 14 }} whileTap={{ scale: 0.97 }} onClick={load}>Try again</motion.button>
      </div>
    </main>
  ) : <Home finale={finale} />;

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div key={page} className="app" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={quick}>
          {page === 'orders' ? <Orders /> : page === 'policies' ? <Policies /> : page === 'about' ? <About /> : page === 'lookbook' ? <Lookbook onOpen={openOnRail} /> : storeFront}
        </motion.div>
      </AnimatePresence>

      <Dock page={page} />
      <AnimatePresence>{product && <ProductStage key={product.id} product={product} />}</AnimatePresence>
      <BagSheet />
      <FlyLayer />
      <GlassFilter />

      <AnimatePresence>
        {toast && (
          <motion.div key={toast} className="toast" role="status" initial={{ opacity: 0, y: -16, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -16, scale: 0.96 }} transition={spring}>
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
