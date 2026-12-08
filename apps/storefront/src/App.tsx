// One screen at a time (store, orders, policies) under a floating dock. The store is a 3D shop you walk
// through; phones without WebGL, or people who prefer it, get the same products as a list.
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { About } from './components/About';
import { BagSheet } from './components/Bag';
import { Dock, FlyLayer } from './components/Dock';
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
  const choose = (v: '3d' | 'list') => { localStorage.setItem('view', v); setView(v); };

  const load = () => { setFailed(''); loadShop().catch(e => setFailed(e.message)); };
  useEffect(() => { load(); loadMe(); }, []);
  useEffect(() => { if (s) document.title = s.name; }, [s]);

  const page = path === '/orders' ? 'orders' : path === '/policies' ? 'policies' : path === '/about' ? 'about' : path === '/lookbook' ? 'lookbook' : 'shelf';
  /** From the lookbook: into the 3D store (when the phone can show it) holding that look. */
  const openOnRail = (slug: string) => { if (webgl) choose('3d'); navigate(`/p/${encodeURIComponent(slug)}`); };
  const slug = path.startsWith('/p/') ? decodeURIComponent(path.slice(3)) : null;
  const list = view === 'list';
  const product = list && slug ? products?.find(p => p.slug === slug) : undefined;
  useEffect(() => { if (list && slug && products && !product) navigate('/', { replace: true }); }, [list, slug, products, product]);
  useEffect(() => { if (!slug) scrollTo(0, 0); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

  const storeFront = failed && !products ? (
    <main className="page">
      <div className="empty">
        <p>{failed}</p>
        <motion.button className="btn quiet" style={{ marginTop: 14 }} whileTap={{ scale: 0.97 }} onClick={load}>Try again</motion.button>
      </div>
    </main>
  ) : list ? <Shelf onWalk={webgl ? () => choose('3d') : undefined} /> : (
    <Suspense fallback={<div className="s3-loading"><p>{s?.name ?? 'Opening the store'}</p><span /></div>}>
      <Store3D onListView={() => choose('list')} />
    </Suspense>
  );

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div key={page === 'shelf' ? view : page} className="app" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={quick}>
          {page === 'orders' ? <Orders /> : page === 'policies' ? <Policies /> : page === 'about' ? <About /> : page === 'lookbook' ? <Lookbook onOpen={openOnRail} /> : storeFront}
        </motion.div>
      </AnimatePresence>

      <Dock page={page} />
      <AnimatePresence>{product && <ProductStage key={product.id} product={product} />}</AnimatePresence>
      <BagSheet />
      <FlyLayer />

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
