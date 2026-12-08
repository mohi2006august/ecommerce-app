// What you read while holding a garment: price, size, the details, every other piece in the look with
// its own price, and Add to bag. Swipe the top down (or tap the showroom behind) to hang it back.
import { motion, useDragControls } from 'motion/react';
import { useState } from 'react';
import type { Product } from '../lib/api';
import { rupees } from '../lib/look';
import { haptic, project, sheet } from '../lib/motion';
import { CloseIcon, ShareIcon } from '../components/icons';
import { Details, ShopTheLook, type Line } from '../components/Look';
import { Stepper } from '../components/ProductStage';
import { shareProduct } from '../lib/share';
import { shop, useStore } from '../lib/store';

type Props = { product: Product; turned: boolean; onAdd: (lines: Line[]) => void; onClose: () => void };

export function PickPanel({ product, turned, onAdd, onClose }: Props) {
  const shopName = useStore(shop)?.name ?? '';
  const [variantId, setVariantId] = useState((product.variants.find(v => v.in_stock) ?? product.variants[0]).id);
  const variant = product.variants.find(v => v.id === variantId)!;
  const [qty, setQty] = useState(1);
  const optionKey = Object.keys(product.variants[0].option_values)[0];
  const size = Object.values(variant.option_values)[0];
  const drag = useDragControls();

  return (
    <motion.section
      className="pick" role="dialog" aria-label={product.name}
      initial={{ y: '110%' }} animate={{ y: 0 }} exit={{ y: '110%' }} transition={sheet}
      drag="y" dragListener={false} dragControls={drag} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0.04, bottom: 0.9 }}
      onDragEnd={(_, i) => { if (i.offset.y + project(i.velocity.y) > 150) onClose(); }}
    >
      {/* The top is the handle; the middle scrolls. */}
      <div className="pick-top" onPointerDown={e => drag.start(e)}>
        <div className="pick-grab" aria-hidden="true" />
        <div className="pick-head">
          <div>
            <h2>{product.name}</h2>
            <div className="price-row">
              <span className="price num">{rupees(variant.price_paise)}</span>
              {variant.mrp_paise && variant.mrp_paise > variant.price_paise && <span className="mrp num">{rupees(variant.mrp_paise)}</span>}
              <span className={`tag ${!variant.in_stock ? 'bad' : variant.only_left ? 'warn' : ''}`}>
                {!variant.in_stock ? 'Sold out' : variant.only_left ? `Only ${variant.only_left} left` : 'In stock'}
              </span>
            </div>
          </div>
          <div className="pick-tools">
            <motion.button className="round" whileTap={{ scale: 0.92 }} onClick={() => shareProduct(product, shopName)} aria-label={`Share ${product.name}`}><ShareIcon /></motion.button>
            <motion.button className="round" whileTap={{ scale: 0.92 }} onClick={onClose} aria-label="Hang it back"><CloseIcon /></motion.button>
          </div>
        </div>
      </div>

      <div className="pick-body">
        {product.variants.length > 1 && (
          <div className="chips" role="radiogroup" aria-label={optionKey ?? 'Option'}>
            {product.variants.map(v => (
              <motion.button
                key={v.id} className="chip" role="radio" aria-checked={v.id === variantId} disabled={!v.in_stock}
                whileTap={{ scale: 0.94 }} onClick={() => { setVariantId(v.id); setQty(1); haptic(5); }}
              >
                {v.id === variantId && <motion.span layoutId={`pick-chip-${product.id}`} className="chip-on" transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }} />}
                {Object.values(v.option_values).join(' / ') || v.sku}
              </motion.button>
            ))}
          </div>
        )}
        <div className="pick-buy">
          {variant.in_stock && <Stepper value={qty} min={1} max={Math.min(variant.only_left ?? 20, 20)} onChange={setQty} />}
          <motion.button className="btn accent" whileTap={{ scale: 0.97 }} disabled={!variant.in_stock} onClick={() => { haptic(10); onAdd([{ variantId: variant.id, qty }]); }}>
            {variant.in_stock ? `Add to bag · ${rupees(variant.price_paise * qty)}` : 'Sold out'}
          </motion.button>
        </div>
        <ShopTheLook product={product} lead={{ variantId: variant.id, qty: variant.in_stock ? qty : 0, price: variant.price_paise, size }} onAddAll={onAdd} />
        <Details product={product} />
      </div>
      <p className="pick-hint" aria-hidden="true">{turned ? 'Prices include GST · pick up at the counter' : 'Drag the garment to see the back'}</p>
    </motion.section>
  );
}
