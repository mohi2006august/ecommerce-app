// Barcode labels: give every item a barcode (an internal EAN-13 if it came without one), pick how
// many labels, and print them on a label printer roll or an A4 sticker sheet.
import { motion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, optionText, rupees, type Me, type StaffProduct, type StaffVariant } from '../lib/api';
import { asEan13 } from '../lib/ean13';
import { printWith } from '../lib/print';
import { Barcode } from './Barcode';

type Size = 'roll' | 'a4';
const SIZES: Record<Size, { label: string; page: string }> = {
  roll: { label: 'Label printer · 50 × 25 mm', page: 'size: 50mm 25mm; margin: 0' },
  a4: { label: 'A4 sticker sheet · 65 per page', page: 'size: A4; margin: 10.7mm 4.7mm' },
};
type Row = { product: StaffProduct; variant: StaffVariant };
const printable = (v: StaffVariant) => v.barcodes.find(c => asEan13(c)) ?? null;

export function Labels({ me }: { me: Me }) {
  const [products, setProducts] = useState<StaffProduct[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [size, setSize] = useState<Size>(() => (localStorage.getItem('labelSize') === 'a4' ? 'a4' : 'roll'));
  const [busy, setBusy] = useState<string | null>(null);
  const canEdit = me.permissions.includes('products.edit');

  const load = () => api<{ products: StaffProduct[] }>('/products').then(r => { setProducts(r.products); setError(''); }, e => setError(e.message));
  useEffect(() => { load(); }, []);
  useEffect(() => { localStorage.setItem('labelSize', size); }, [size]);

  const rows: Row[] = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (products ?? []).flatMap(p => p.variants.map(v => ({ product: p, variant: v })))
      .filter(r => !needle || `${r.product.name} ${r.variant.sku} ${r.variant.barcodes.join(' ')}`.toLowerCase().includes(needle));
  }, [products, q]);
  const missing = rows.filter(r => !printable(r.variant));
  const queue = rows.filter(r => (copies[r.variant.id] ?? 0) > 0 && printable(r.variant));
  const totalLabels = queue.reduce((s, r) => s + copies[r.variant.id], 0);

  async function generate(list: Row[]) {
    setError('');
    for (const r of list) {
      setBusy(r.variant.id);
      try {
        const b = await api<{ code: string }>(`/variants/${r.variant.id}/barcodes`, { body: {} });
        setProducts(ps => ps && ps.map(p => ({ ...p, variants: p.variants.map(v => (v.id === r.variant.id ? { ...v, barcodes: [...v.barcodes, b.code] } : v)) })));
      } catch (x) { setError((x as Error).message); break; }
    }
    setBusy(null);
  }
  const set = (id: string, n: number) => setCopies(c => ({ ...c, [id]: Math.max(0, Math.min(999, n)) }));
  const matchStock = () => setCopies(Object.fromEntries(rows.filter(r => printable(r.variant)).map(r => [r.variant.id, Math.max(0, Math.floor(Number(r.variant.on_hand)))])));

  if (!products) {
    return error ? <section className="center-card"><p>{error}</p><button className="btn" onClick={load}>Try again</button></section> : <p className="empty">Loading…</p>;
  }
  const sample = queue[0] ?? rows.find(r => printable(r.variant));

  return (
    <div className="labels">
      <section className="labels-list">
        <div className="labels-tools">
          <input className="input" type="search" placeholder="Search name, SKU or barcode" value={q} onChange={e => setQ(e.target.value)} aria-label="Search products" />
          {canEdit && missing.length > 0 && (
            <button className="btn quiet" disabled={!!busy} onClick={() => generate(missing)}>
              {busy ? 'Generating…' : `Give ${missing.length} item${missing.length === 1 ? '' : 's'} a barcode`}
            </button>
          )}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {rows.length === 0 ? <p className="empty">{products.length ? 'Nothing matches.' : 'No products yet.'}</p> : (
          <ul className="label-rows">
            {rows.map(r => {
              const code = printable(r.variant);
              const n = copies[r.variant.id] ?? 0;
              return (
                <li key={r.variant.id} className={`label-row${n ? ' on' : ''}`}>
                  <div className="lr-code">
                    {code ? <Barcode code={code} height={34} /> : (
                      <div className="no-code">
                        <span>{r.variant.barcodes[0] ?? 'No barcode'}</span>
                        {canEdit && <button className="link" disabled={!!busy} onClick={() => generate([r])}>{busy === r.variant.id ? 'Generating…' : 'Generate'}</button>}
                      </div>
                    )}
                  </div>
                  <div className="lr-main">
                    <div className="bl-name">{r.product.name}{optionText(r.variant.option_values) && <span className="muted"> · {optionText(r.variant.option_values)}</span>}</div>
                    <div className="bl-sub">{r.variant.sku} · {rupees(r.variant.price_paise)} · {Number(r.variant.on_hand)} in stock</div>
                  </div>
                  <span className="stepper" aria-label={`Labels for ${r.product.name}`}>
                    <button onClick={() => set(r.variant.id, n - 1)} disabled={!code || n === 0} aria-label="One less">−</button>
                    <input className="num" inputMode="numeric" value={n} disabled={!code} aria-label="Copies" onChange={e => set(r.variant.id, Number(e.target.value.replace(/\D/g, '') || 0))} />
                    <button onClick={() => set(r.variant.id, n + 1)} disabled={!code} aria-label="One more">+</button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="labels-side">
        <label className="field-label">Paper
          <select className="input" value={size} onChange={e => setSize(e.target.value as Size)}>
            {(Object.keys(SIZES) as Size[]).map(s => <option key={s} value={s}>{SIZES[s].label}</option>)}
          </select>
        </label>
        <div className={`label-preview ${size}`} aria-label="Label preview">
          {sample ? <Label row={sample} shop={me.business.name} /> : <p className="muted small">Generate a barcode to see a preview.</p>}
        </div>
        <button className="link" onClick={matchStock}>One label per item in stock</button>
        <motion.button className="btn primary wide" whileTap={{ scale: 0.98 }} disabled={!totalLabels} onClick={() => printWith(SIZES[size].page)}>
          {totalLabels ? `Print ${totalLabels} label${totalLabels === 1 ? '' : 's'}` : 'Pick how many to print'}
        </motion.button>
        {totalLabels > 0 && <button className="link" onClick={() => setCopies({})}>Clear</button>}
      </aside>

      {totalLabels > 0 && createPortal(
        <div className={`print-root labels-print ${size}`}>
          {queue.flatMap(r => Array.from({ length: copies[r.variant.id] }, (_, i) => <Label key={`${r.variant.id}-${i}`} row={r} shop={me.business.name} />))}
        </div>,
        document.body,
      )}
    </div>
  );
}

function Label({ row, shop }: { row: Row; shop: string }) {
  const { product, variant } = row;
  const opts = optionText(variant.option_values);
  return (
    <div className="label">
      <div className="lb-shop">{shop}</div>
      <div className="lb-name">{product.name}{opts && ` · ${opts}`}</div>
      <Barcode code={printable(variant)!} height={30} className="lb-bars" />
      <div className="lb-price">
        <strong>{rupees(variant.price_paise)}</strong>
        {variant.mrp_paise && variant.mrp_paise > variant.price_paise && <span>MRP {rupees(variant.mrp_paise)} incl. of all taxes</span>}
      </div>
    </div>
  );
}
