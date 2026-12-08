// The product, lifted off the shelf: it flies from its exact spot to the stage, can be turned
// around with a drag (the back label has the details), and flies back to its spot on close.
import { animate, motion, useMotionValue, useTransform } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Product } from '../lib/api';
import { look, rupees } from '../lib/look';
import { flick, haptic, project, reducedMotion, spring } from '../lib/motion';
import { back, takeOrigin } from '../lib/router';
import { bag, bagActions, shop, toast, useStore } from '../lib/store';
import { Box3D } from './Box3D';
import { BagButton, flyToBag } from './Dock';
import { CloseIcon, ShareIcon, TurnIcon } from './icons';
import { Details, ShopTheLook, type Line } from './Look';
import { shareProduct } from '../lib/share';

export function ProductStage({ product }: { product: Product }) {
  const s = useStore(shop);
  const lines = useStore(bag);
  const [variantId, setVariantId] = useState((product.variants.find(v => v.in_stock) ?? product.variants[0]).id);
  const variant = product.variants.find(v => v.id === variantId)!;
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);
  const [turned, setTurned] = useState(false);
  const closing = useRef(false);

  const boxRef = useRef<HTMLDivElement>(null);
  const fx = useMotionValue(0), fy = useMotionValue(0), fs = useMotionValue(1); // the flight to/from the shelf
  const spin = useMotionValue(0);
  const pull = useMotionValue(0); // pull-down-to-close
  const fade = useMotionValue(0);
  const veil = useTransform(() => fade.get() * (1 - Math.min(pull.get() / 420, 0.6)));
  const contentY = useTransform(pull, v => v * 0.9);

  useLayoutEffect(() => {
    const from = takeOrigin(), el = boxRef.current;
    if (from && el && !reducedMotion()) {
      const to = el.getBoundingClientRect();
      fx.set(from.left + from.width / 2 - (to.left + to.width / 2));
      fy.set(from.top + from.height / 2 - (to.top + to.height / 2));
      fs.set(from.width / to.width);
    } else {
      fy.set(reducedMotion() ? 0 : 60);
    }
    animate(fx, 0, spring);
    animate(fy, 0, spring);
    animate(fs, 1, spring);
    animate(fade, 1, { duration: 0.25 });
  }, [fx, fy, fs, fade]);

  async function close() {
    if (closing.current) return;
    closing.current = true;
    const el = boxRef.current;
    const home = document.querySelector(`[data-box="${product.id}"]`)?.getBoundingClientRect();
    animate(fade, 0, { duration: 0.3 });
    if (el && home && !reducedMotion()) {
      const now = el.getBoundingClientRect();
      animate(spin, Math.round(spin.get() / 360) * 360, spring); // face forward before going back
      animate(pull, 0, spring);
      await Promise.all([
        animate(fx, fx.get() + home.left + home.width / 2 - (now.left + now.width / 2), spring),
        animate(fy, fy.get() + home.top + home.height / 2 - (now.top + now.height / 2), spring),
        animate(fs, (fs.get() * home.width) / now.width, spring),
      ]);
    }
    back();
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });

  function add() {
    if (!variant.in_stock) return;
    bagActions.add(variant.id, qty);
    haptic(12);
    const r = boxRef.current?.querySelector('.box')?.getBoundingClientRect();
    if (r) flyToBag(r, look(product).face);
    setAdded(true);
    setTimeout(() => setAdded(false), 1500);
  }

  function addLook(all: Line[]) {
    for (const l of all) bagActions.add(l.variantId, l.qty);
    haptic(12);
    const r = boxRef.current?.querySelector('.box')?.getBoundingClientRect();
    if (r) flyToBag(r, look(product).face);
    toast(`The whole look is in your bag (${all.length} pieces)`);
  }

  const optionKey = Object.keys(product.variants[0].option_values)[0];
  const maxQty = Math.min(variant.only_left ?? 20, 20);
  const inBag = lines.find(l => l.variantId === variant.id)?.qty ?? 0;

  return (
    <motion.div className="stage" role="dialog" aria-modal="true" aria-label={product.name} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
      <motion.div className="scrim" style={{ background: 'var(--paper)', opacity: veil, position: 'fixed' }} />
      <motion.div className="stage-inner" style={{ y: contentY, position: 'relative' }}>
        {/* Pull this bar down to put the product back. */}
        <motion.div
          className="stage-top" style={{ touchAction: 'none', opacity: fade }}
          onPan={(_, i) => pull.set(Math.max(0, i.offset.y))}
          onPanEnd={(_, i) => (pull.get() + project(i.velocity.y) > 220 ? close() : animate(pull, 0, { ...spring, velocity: i.velocity.y }))}
        >
          <motion.button className="round" whileTap={{ scale: 0.92 }} onClick={close} aria-label="Back to the shelf"><CloseIcon /></motion.button>
          <span className="handle" aria-hidden="true" />
          <span className="stage-tools"><motion.button className="round" whileTap={{ scale: 0.92 }} onClick={() => shareProduct(product, s?.name ?? '')} aria-label={`Share ${product.name}`}><ShareIcon /></motion.button><span style={{ position: 'relative' }}><BagButton compact /></span></span>
        </motion.div>

        <div className="stage-box">
          <motion.div
            ref={boxRef} style={{ x: fx, y: fy, scale: fs }}
            onPan={(_, i) => { if (Math.abs(i.offset.x) > Math.abs(i.offset.y)) spin.set(spin.get() + i.delta.x * 0.6); }}
            onPanEnd={(_, i) => {
              const v = i.velocity.x * 0.6;
              const target = Math.round((spin.get() + project(v, 0.995)) / 180) * 180; // lands on a face, front or back
              animate(spin, target, { ...flick, velocity: v });
              setTurned(true);
              haptic(6);
            }}
          >
            <Box3D product={product} brand={s?.name ?? ''} variant={variant} spin={spin} back />
          </motion.div>
          <motion.p className="hint" style={{ opacity: fade }} aria-hidden="true">
            {!turned && <><TurnIcon /> Drag sideways to read the back</>}
          </motion.p>
        </div>

        <motion.div className="info" style={{ opacity: fade }}>
          <h2>{product.name}</h2>
          <div className="price-row">
            <span className="price num">{rupees(variant.price_paise)}</span>
            {variant.mrp_paise && variant.mrp_paise > variant.price_paise && <span className="mrp num">{rupees(variant.mrp_paise)}</span>}
            <span className={`tag ${!variant.in_stock ? 'bad' : variant.only_left ? 'warn' : ''}`}>
              {!variant.in_stock ? 'Sold out' : variant.only_left ? `Only ${variant.only_left} left` : 'In stock'}
            </span>
          </div>
          <p className="muted" style={{ marginTop: 6, fontSize: '0.9rem' }}>Inclusive of GST · pick up at the counter</p>

          {product.variants.length > 1 && (
            <div className="group" role="radiogroup" aria-label={optionKey ?? 'Option'}>
              <div className="group-label">{optionKey ?? 'Option'}</div>
              <div className="chips">
                {product.variants.map(v => (
                  <motion.button
                    key={v.id} className="chip" role="radio" aria-checked={v.id === variantId} disabled={!v.in_stock}
                    whileTap={{ scale: 0.94 }} onClick={() => { setVariantId(v.id); setQty(1); haptic(5); }}
                  >
                    {v.id === variantId && <motion.span layoutId={`chip-${product.id}`} className="chip-on" transition={{ type: 'spring', bounce: 0.15, duration: 0.35 }} />}
                    {Object.values(v.option_values).join(' / ') || v.sku}
                  </motion.button>
                ))}
              </div>
            </div>
          )}

          <ShopTheLook product={product} lead={{ variantId: variant.id, qty: variant.in_stock ? qty : 0, price: variant.price_paise, size: Object.values(variant.option_values)[0] }} onAddAll={addLook} />
          <Details product={product} />
        </motion.div>
      </motion.div>

      <motion.div className="buybar" initial={{ y: 120 }} animate={{ y: 0 }} transition={{ ...spring, delay: 0.08 }}>
        {variant.in_stock && <Stepper value={qty} min={1} max={maxQty} onChange={setQty} />}
        <motion.button className="btn accent" whileTap={{ scale: 0.97 }} disabled={!variant.in_stock} onClick={add}>
          {!variant.in_stock ? 'Sold out' : added ? `Added · ${inBag} in bag` : `Add to bag · ${rupees(variant.price_paise * qty)}`}
        </motion.button>
      </motion.div>
    </motion.div>
  );
}

export function Stepper({ value, min, max, onChange, small = false }: { value: number; min: number; max: number; onChange: (n: number) => void; small?: boolean }) {
  return (
    <div className={`stepper${small ? ' small' : ''}`}>
      <motion.button whileTap={{ scale: 0.85 }} onClick={() => onChange(value - 1)} disabled={value <= min} aria-label="Fewer">−</motion.button>
      <output className="num" aria-live="polite">{value}</output>
      <motion.button whileTap={{ scale: 0.85 }} onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="More">+</motion.button>
    </div>
  );
}
