// A product as a physical box: six faces in real 3D. It leans toward your finger (or cursor) the
// instant you touch it, settles back on release, and follows the phone's tilt.
import { motion, useMotionValue, useSpring, useTransform, type MotionValue } from 'motion/react';
import type { PointerEvent } from 'react';
import type { Product, Variant } from '../lib/api';
import { bars, look, optionsSummary, priceRange, rupees, soldOut } from '../lib/look';
import { gyroX, gyroY } from '../lib/motion';

const SETTLE = { stiffness: 320, damping: 34 }; // ≈ critically damped: no wobble when it settles

type Props = { product: Product; brand: string; variant?: Variant; spin?: MotionValue<number>; back?: boolean };

export function Box3D({ product, brand, variant, spin, back = false }: Props) {
  const { face, ink } = look(product);
  const tx = useMotionValue(0), ty = useMotionValue(0);
  const sx = useSpring(tx, SETTLE), sy = useSpring(ty, SETTLE);
  const rotateX = useTransform(() => sx.get() + gyroX.get());
  const rotateY = useTransform(() => sy.get() + gyroY.get() + (spin?.get() ?? 0));
  const lean = useTransform(() => Math.min(1, Math.hypot(sx.get(), sy.get()) / 12));
  const floorScale = useTransform(lean, [0, 1], [1, 0.86]);
  const floorOpacity = useTransform(lean, [0, 1], [1, 0.65]);

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    ty.set(((e.clientX - r.left) / r.width - 0.5) * 20);
    tx.set(-((e.clientY - r.top) / r.height - 0.5) * 20);
  };
  const rest = () => { tx.set(0); ty.set(0); };
  const out = variant ? !variant.in_stock : soldOut(product);

  return (
    <div className="box-wrap" onPointerDown={point} onPointerMove={point} onPointerUp={rest} onPointerLeave={rest} onPointerCancel={rest}>
      <motion.div className="box" data-out={out} style={{ rotateX, rotateY, '--face': face, '--ink-face': ink } as never}>
        <div className="face front"><Label product={product} brand={brand} variant={variant} out={out} /></div>
        {back && <div className="face back"><BackLabel product={product} variant={variant} /></div>}
        <div className="face side r" />
        <div className="face side l" />
        <div className="face cap t" />
        <div className="face cap b" />
      </motion.div>
      <motion.div className="floor" style={{ scaleX: floorScale, opacity: floorOpacity }} />
    </div>
  );
}

function Label({ product, brand, variant, out }: { product: Product; brand: string; variant?: Variant; out: boolean }) {
  const v = variant ?? (product.variants.length === 1 ? product.variants[0] : undefined);
  const photo = product.images[0]?.url;
  return (
    <div className={`label${photo ? ' photo' : ''}`}>
      {photo && <img className="label-photo" src={photo} alt="" loading="lazy" draggable={false} />}
      <div className="label-brand">{brand}</div>
      <div className="label-name">{product.name}</div>
      {!variant && optionsSummary(product) && <div className="label-opts">{optionsSummary(product)}</div>}
      <div className="label-foot">
        <div>
          {v?.mrp_paise && v.mrp_paise > v.price_paise ? <span className="label-mrp num">{rupees(v.mrp_paise)}</span> : null}
          <span className="label-price num">{v ? rupees(v.price_paise) : priceRange(product)}</span>
        </div>
        <Barcode sku={(v ?? product.variants[0]).sku} />
      </div>
      {out && <div className="stamp">Sold out</div>}
    </div>
  );
}

function BackLabel({ product, variant }: { product: Product; variant?: Variant }) {
  const v = variant ?? product.variants[0];
  return (
    <div className="back-label">
      <h3>About</h3>
      <p>{product.description || 'No description yet. Ask at the counter and we’ll tell you all about it.'}</p>
      <div className="fine">
        {v.mrp_paise ? <>MRP {rupees(v.mrp_paise)} incl. of all taxes<br /></> : null}
        SKU {v.sku}<br />
        Pay online · pick up at the counter
      </div>
    </div>
  );
}

function Barcode({ sku }: { sku: string }) {
  let x = 0;
  const rects = bars(sku).map((w, i) => {
    const r = i % 2 === 0 ? <rect key={i} x={x} width={w} height={10} /> : null;
    x += w;
    return r;
  });
  return <svg className="barcode" viewBox={`0 0 ${x} 10`} preserveAspectRatio="none" fill="currentColor" aria-hidden="true">{rects}</svg>;
}
