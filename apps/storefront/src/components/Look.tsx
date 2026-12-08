// A product's details (its description and "Fabric: Cotton" lines) and "Shop the look": every other
// piece in its photo with its own price and size, to add one at a time or all together.
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import type { Product } from '../lib/api';
import { details, look, piecesOf, rupees, startVariant } from '../lib/look';
import { haptic, quick } from '../lib/motion';
import { bagActions, catalog, toast, ui, useStore } from '../lib/store';

export function Details({ product }: { product: Product }) {
  const { para, facts } = details(product.description);
  if (!para.length && !facts.length) return null;
  return (
    <div className="details">
      {para.map((p, i) => <p key={i}>{p}</p>)}
      {facts.length > 0 && (
        <dl>
          {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
    </div>
  );
}

export type Line = { variantId: string; qty: number };

/**
 * lead: the product whose photo this is, with the size and quantity chosen for it, so "the whole look"
 * includes it. onAddAll gets every line at once (the 3D store folds the outfit into its bag).
 */
export function ShopTheLook({ product, lead, onAddAll }: { product: Product; lead: Line & { price: number; size?: string }; onAddAll: (lines: Line[]) => void }) {
  const all = useStore(catalog) ?? [];
  const pieces = piecesOf(product, all);
  const [chosen, setChosen] = useState<Record<string, string>>(() =>
    Object.fromEntries(pieces.map(p => [p.id, startVariant(p, lead.size).id])));
  const [added, setAdded] = useState<string | null>(null);
  if (!pieces.length) return null;

  const variantOf = (p: Product) => p.variants.find(v => v.id === chosen[p.id]) ?? startVariant(p);
  const inStock = pieces.filter(p => variantOf(p).in_stock);
  const total = lead.price * lead.qty + inStock.reduce((s, p) => s + variantOf(p).price_paise, 0);

  function addOne(p: Product) {
    const v = variantOf(p);
    if (!v.in_stock) return;
    bagActions.add(v.id, 1);
    haptic(8);
    ui.set(u => ({ ...u, bump: u.bump + 1 }));
    toast(`${p.name} is in your bag`);
    setAdded(p.id);
    setTimeout(() => setAdded(a => (a === p.id ? null : a)), 1400);
  }

  return (
    <section className="stl" aria-label="Shop the look">
      <h3>Shop the look <span>{pieces.length + 1} pieces, priced one by one</span></h3>
      <ul>
        {pieces.map(p => {
          const v = variantOf(p), sizes = p.variants.length > 1;
          return (
            <li key={p.id}>
              <span className="stl-thumb" style={p.images[0] ? { backgroundImage: `url(${p.images[0].url})` } : { background: look(p).face }} />
              <span className="stl-name">
                <strong>{p.name}</strong>
                <span className="num">
                  {rupees(v.price_paise)}
                  {v.mrp_paise && v.mrp_paise > v.price_paise ? <s>{rupees(v.mrp_paise)}</s> : null}
                  {!v.in_stock && <em className="bad">Sold out</em>}
                </span>
              </span>
              {sizes && (
                <select
                  className="stl-size" value={v.id} aria-label={`${p.name} size`}
                  onChange={e => setChosen(c => ({ ...c, [p.id]: e.target.value }))}
                >
                  {p.variants.map(x => <option key={x.id} value={x.id} disabled={!x.in_stock}>{Object.values(x.option_values).join(' / ') || x.sku}{x.in_stock ? '' : ' (sold out)'}</option>)}
                </select>
              )}
              <motion.button className="stl-add" whileTap={{ scale: 0.9 }} disabled={!v.in_stock} onClick={() => addOne(p)} aria-label={`Add ${p.name} to bag`}>
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span key={added === p.id ? 'ok' : 'add'} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }} transition={quick}>
                    {added === p.id ? '✓' : '+'}
                  </motion.span>
                </AnimatePresence>
              </motion.button>
            </li>
          );
        })}
      </ul>
      <motion.button
        className="btn quiet full" whileTap={{ scale: 0.98 }} disabled={!inStock.length}
        onClick={() => {
          haptic(10);
          onAddAll([{ variantId: lead.variantId, qty: lead.qty }, ...inStock.map(p => ({ variantId: variantOf(p).id, qty: 1 }))].filter(l => l.qty > 0));
        }}
      >
        Add the whole look · <span className="num">{rupees(total)}</span>
      </motion.button>
    </section>
  );
}
