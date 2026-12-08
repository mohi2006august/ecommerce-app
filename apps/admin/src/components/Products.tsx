// Products: add, edit and remove products and their sizes/colours (variants), with prices, MRP, GST,
// barcodes and opening stock; or import a whole spreadsheet at once.
import { AnimatePresence } from 'motion/react';
import { useMemo, useState } from 'react';
import { api, can, newKey, rupees, type Me, type StaffProduct } from '../lib/api';
import { Card, Drawer, Field, MoneyInput, Page, Pill, Table, toast, useLoad, useSaving } from '../ui';

type Category = { id: string; name: string };
const RATES = [0, 5, 12, 18, 28];
const UNITS = ['pcs', 'kg', 'g', 'ltr', 'ml', 'm', 'box', 'pair', 'set'];

export function Products({ me }: { me: Me }) {
  const list = useLoad<{ products: StaffProduct[] }>('/products');
  const cats = useLoad<{ categories: Category[] }>('/categories');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<StaffProduct | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (list.data?.products ?? []).filter(p => !n || p.name.toLowerCase().includes(n) || p.variants.some(v => v.sku.toLowerCase().includes(n) || v.barcodes.some(b => b.includes(n))));
  }, [list.data, q]);
  const catName = (id: string | null) => cats.data?.categories.find(c => c.id === id)?.name ?? '—';

  return (
    <Page
      title="Products" sub={list.data ? `${list.data.products.length} products` : undefined}
      actions={<>
        {can(me, 'products.import') && <button className="btn" onClick={() => setImporting(true)}>Import spreadsheet</button>}
        {can(me, 'products.create') && <button className="btn primary" onClick={() => setEditing('new')}>Add product</button>}
      </>}
    >
      <input className="input search-input" type="search" placeholder="Search by name, SKU or barcode" value={q} onChange={e => setQ(e.target.value)} aria-label="Search products" />
      {list.error && <p className="error">{list.error}</p>}
      <Card pad={false}>
        <Table rows={rows} rowKey={p => p.id} onRow={can(me, 'products.edit') ? p => setEditing(p) : undefined} empty={list.data ? 'No products match.' : 'Loading…'} cols={[
          { key: 'name', label: 'Product', render: p => (
            <div className="cell-main">
              {p.images[0] ? <img className="thumb-sm" src={p.images[0].url} alt="" /> : <span className="thumb-sm blank" />}
              <div><strong>{p.name}</strong><span className="muted small">{p.variants.length > 1 ? `${p.variants.length} variants` : p.variants[0]?.sku}</span></div>
            </div>
          ) },
          { key: 'cat', label: 'Category', hideSm: true, render: p => catName(p.category_id) },
          { key: 'price', label: 'Price', align: 'right', render: p => {
            const ps = p.variants.map(v => v.price_paise), lo = Math.min(...ps), hi = Math.max(...ps);
            return <span className="num">{lo === hi ? rupees(lo) : `${rupees(lo)}–${rupees(hi)}`}</span>;
          } },
          { key: 'stock', label: 'In stock', align: 'right', render: p => <span className="num">{p.variants.reduce((s, v) => s + Number(v.on_hand), 0)}</span> },
          { key: 'gst', label: 'GST', align: 'right', hideSm: true, render: p => `${p.tax_rate_bps / 100}%` },
          { key: 'online', label: 'Online', hideSm: true, render: p => (p.is_online ? <Pill tone="good">In store</Pill> : <Pill>Hidden</Pill>) },
        ]} />
      </Card>
      <AnimatePresence>
        {editing && (
          <ProductEditor
            me={me} product={editing === 'new' ? null : editing} categories={cats.data?.categories ?? []} all={list.data?.products ?? []}
            onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); cats.reload(); }}
          />
        )}
        {importing && <ImportProducts onClose={() => setImporting(false)} onDone={() => { setImporting(false); list.reload(); cats.reload(); }} />}
      </AnimatePresence>
    </Page>
  );
}

type VariantRow = { id?: string; option: string; sku: string; price: number | null; mrp: number | null; reorder: string; barcode: string; openingQty: string; cost: number | null };

function ProductEditor({ me, product, categories, all, onClose, onSaved }: { me: Me; product: StaffProduct | null; categories: Category[]; all: StaffProduct[]; onClose: () => void; onSaved: () => void }) {
  const firstOption = product ? Object.keys(product.variants[0]?.option_values ?? {})[0] ?? '' : 'Size';
  const [name, setName] = useState(product?.name ?? '');
  const [categoryId, setCategoryId] = useState(product?.category_id ?? '');
  const [newCategory, setNewCategory] = useState('');
  const [rate, setRate] = useState((product?.tax_rate_bps ?? 500) / 100);
  const [hsn, setHsn] = useState(product?.hsn_code ?? '');
  const [unit, setUnit] = useState(product?.unit ?? 'pcs');
  const [online, setOnline] = useState(product?.is_online ?? true);
  const [description, setDescription] = useState(product?.description ?? '');
  const [look, setLook] = useState<string[]>(product?.look ?? []);
  const [optionName, setOptionName] = useState(firstOption);
  const [variants, setVariants] = useState<VariantRow[]>(() => product
    ? product.variants.map(v => ({ id: v.id, option: Object.values(v.option_values)[0] ?? '', sku: v.sku, price: v.price_paise, mrp: v.mrp_paise, reorder: String(Number(v.reorder_level)), barcode: v.barcodes[0] ?? '', openingQty: '', cost: null }))
    : [{ option: '', sku: '', price: null, mrp: null, reorder: '', barcode: '', openingQty: '', cost: null }]);
  const s = useSaving();
  const set = (i: number, patch: Partial<VariantRow>) => setVariants(vs => vs.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  const canPrice = can(me, 'products.edit_price') || !product;

  async function save() {
    const ok = await s.run(async () => {
      if (!name.trim()) throw new Error('Give the product a name.');
      if (variants.some(v => !v.sku.trim() || v.price === null)) throw new Error('Every variant needs a SKU and a price.');
      if (variants.some(v => Number(v.openingQty) > 0 && v.cost === null)) throw new Error('Opening stock needs its cost price (what you paid per piece).');
      let category = categoryId || null;
      if (newCategory.trim()) category = (await api<Category>('/categories', { body: { name: newCategory.trim() } })).id;
      const fields = {
        name: name.trim(), tax_rate_bps: Math.round(rate * 100), unit, is_online: online,
        ...(category ? { category_id: category } : {}), ...(hsn ? { hsn_code: hsn } : {}),
        ...(description || product?.description ? { description } : {}),
      };
      const variantBody = (v: VariantRow) => ({
        sku: v.sku.trim(), price_paise: v.price!, ...(v.mrp !== null ? { mrp_paise: v.mrp } : {}),
        ...(v.option && optionName ? { option_values: { [optionName]: v.option } } : {}),
        ...(v.reorder ? { reorder_level: v.reorder } : {}), ...(v.barcode ? { barcode: v.barcode.trim() } : {}),
      });
      let created: { id: string; sku: string }[] = [];
      const lookChanged = look.join() !== (product?.look ?? []).join();
      if (!product) {
        const p = await api<{ id: string; variants: { id: string; sku: string }[] }>('/products', { body: { ...fields, variants: variants.map(variantBody) } });
        created = p.variants;
        if (look.length) await api(`/products/${p.id}/look`, { method: 'PUT', body: { items: look } });
      } else {
        if (lookChanged) await api(`/products/${product.id}/look`, { method: 'PUT', body: { items: look } });
        await api(`/products/${product.id}`, { method: 'PATCH', body: fields });
        for (const v of variants.filter(x => x.id)) {
          const old = product.variants.find(o => o.id === v.id)!;
          const patch: Record<string, unknown> = {};
          if (canPrice && v.price !== old.price_paise) patch.price_paise = v.price;
          if (canPrice && v.mrp !== null && v.mrp !== old.mrp_paise) patch.mrp_paise = v.mrp;
          if (v.reorder && Number(v.reorder) !== Number(old.reorder_level)) patch.reorder_level = v.reorder;
          if (Object.keys(patch).length) await api(`/variants/${v.id}`, { method: 'PATCH', body: patch });
        }
        const fresh = variants.filter(x => !x.id);
        if (fresh.length) created = (await api<{ variants: { id: string; sku: string }[] }>(`/products/${product.id}/variants`, { body: { variants: fresh.map(variantBody) } })).variants;
      }
      // Opening stock for new variants: brings it in at the cost you paid.
      for (const v of variants.filter(x => !x.id && Number(x.openingQty) > 0)) {
        const id = created.find(c => c.sku === v.sku.trim())?.id;
        if (id) await api('/stock/adjustments', { body: { variant_id: id, qty: v.openingQty, reason: 'opening_stock', unit_cost_paise: v.cost }, idempotencyKey: newKey() });
      }
    }, product ? 'Product saved' : 'Product added');
    if (ok) onSaved();
  }
  async function archive() {
    if (!product || !confirm(`Remove “${product.name}”? It disappears from the counter and the online store. Past bills keep it.`)) return;
    if (await s.run(() => api(`/products/${product.id}/archive`, { method: 'POST' }), 'Product removed')) onSaved();
  }

  return (
    <Drawer
      title={product ? 'Edit product' : 'Add product'} onClose={onClose} wide
      footer={<>
        {product && can(me, 'products.archive') && <button className="btn danger-quiet" onClick={archive} disabled={s.busy}>Remove</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={save} disabled={s.busy}>{s.busy ? 'Saving…' : 'Save'}</button>
      </>}
    >
      <div className="form-grid">
        <Field label="Name" wide><input className="input" value={name} onChange={e => setName(e.target.value)} autoFocus={!product} placeholder="Cotton T-shirt" /></Field>
        <Field label="Category">
          <select className="input" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
            <option value="">None</option>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="…or a new category"><input className="input" value={newCategory} onChange={e => setNewCategory(e.target.value)} placeholder="Shirts" /></Field>
        <Field label="GST rate">
          <select className="input" value={rate} onChange={e => setRate(Number(e.target.value))}>
            {RATES.map(r => <option key={r} value={r}>{r}%</option>)}
          </select>
        </Field>
        <Field label="HSN code" hint="4–8 digits, on your purchase bills"><input className="input" inputMode="numeric" value={hsn} onChange={e => setHsn(e.target.value.replace(/\D/g, '').slice(0, 8))} /></Field>
        <Field label="Sold by">
          <select className="input" value={unit} onChange={e => setUnit(e.target.value)}>{UNITS.map(u => <option key={u}>{u}</option>)}</select>
        </Field>
        <Field label="Online store">
          <label className="check"><input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)} /> Show in the online store</label>
        </Field>
        <Field label="Description" wide hint="Shown in the online store. Lines like “Fabric: Cotton” become a details list.">
          <textarea className="input area" rows={4} value={description} onChange={e => setDescription(e.target.value)} placeholder={'What it’s like, in a sentence or two.\nFabric: 100% cotton\nFit: Relaxed\nCare: Machine wash cold'} />
        </Field>
        <LookPicker all={all.filter(p => p.id !== product?.id)} value={look} onChange={setLook} />
      </div>

      <div className="sub-head">
        <h3>Variants</h3>
        <span className="muted small">Each size or colour you sell, with its own SKU, price and stock.</span>
      </div>
      <Field label="What varies"><input className="input short" value={optionName} onChange={e => setOptionName(e.target.value)} placeholder="Size" /></Field>
      <div className="variant-list">
        {variants.map((v, i) => (
          <div key={v.id ?? i} className="variant-row">
            <Field label={optionName || 'Option'}><input className="input" value={v.option} disabled={!!v.id} onChange={e => set(i, { option: e.target.value })} placeholder="M" /></Field>
            <Field label="SKU"><input className="input" value={v.sku} disabled={!!v.id} onChange={e => set(i, { sku: e.target.value })} placeholder="TS-M" /></Field>
            <Field label="Price (incl. GST)">{canPrice ? <MoneyInput value={v.price} onChange={p => set(i, { price: p })} /> : <span className="num readonly">{v.price !== null ? rupees(v.price) : ''}</span>}</Field>
            <Field label="MRP">{canPrice ? <MoneyInput value={v.mrp} onChange={p => set(i, { mrp: p })} placeholder="optional" /> : <span className="num readonly">{v.mrp !== null ? rupees(v.mrp) : '—'}</span>}</Field>
            <Field label="Alert below"><input className="input" inputMode="decimal" value={v.reorder} onChange={e => set(i, { reorder: e.target.value.replace(/[^\d.]/g, '') })} placeholder="5" /></Field>
            <Field label="Barcode"><input className="input" value={v.barcode} disabled={!!v.id} onChange={e => set(i, { barcode: e.target.value.replace(/[^0-9A-Za-z-]/g, '') })} placeholder="scan or leave empty" /></Field>
            {!v.id && <>
              <Field label="Opening stock"><input className="input" inputMode="decimal" value={v.openingQty} onChange={e => set(i, { openingQty: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0" /></Field>
              <Field label="Cost per piece"><MoneyInput value={v.cost} onChange={p => set(i, { cost: p })} placeholder="what you paid" /></Field>
            </>}
            {!v.id && variants.length > 1 && <button className="icon-btn" onClick={() => setVariants(vs => vs.filter((_, j) => j !== i))} aria-label="Remove variant">×</button>}
          </div>
        ))}
      </div>
      <button className="link" onClick={() => setVariants(vs => [...vs, { option: '', sku: '', price: vs[vs.length - 1]?.price ?? null, mrp: vs[vs.length - 1]?.mrp ?? null, reorder: '', barcode: '', openingQty: '', cost: null }])}>+ Add a variant</button>
      {product && <p className="hint-left">Stock changes go through Stock (adjustments, purchases and counts) so the books stay right.</p>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}

/** Shop the look: the other products you can see in this product's photo, each sold on its own. */
function LookPicker({ all, value, onChange }: { all: StaffProduct[]; value: string[]; onChange: (ids: string[]) => void }) {
  const byId = new Map(all.map(p => [p.id, p]));
  const left = all.filter(p => !value.includes(p.id));
  return (
    <Field label="In this look" wide hint="Other products worn in this photo. Shoppers can buy each one, or the whole look.">
      <div className="look-pick">
        {value.map((id, i) => {
          const p = byId.get(id);
          return (
            <span key={id} className="look-chip">
              {p?.images[0] ? <img src={p.images[0].url} alt="" /> : null}
              {p?.name ?? 'Removed product'}
              <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label={`Take ${p?.name ?? 'it'} out of the look`}>×</button>
            </span>
          );
        })}
        {value.length < 12 && (
          <select className="input" value="" onChange={e => e.target.value && onChange([...value, e.target.value])} aria-label="Add a product to the look">
            <option value="">Add a product…</option>
            {left.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>
    </Field>
  );
}

// ── Spreadsheet import ──
const TEMPLATE = 'name,sku,price,mrp,gst_rate,hsn,category,barcode,size,opening_qty,cost,online\nCotton T-shirt,TS-L,590,699,5,6109,Shirts,,L,10,300,yes\n';

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

function ImportProducts({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [problem, setProblem] = useState('');
  const s = useSaving();
  const paise = (v: string) => (v.trim() ? Math.round(Number(v.replace(/[^\d.]/g, '')) * 100) : undefined);

  async function read(file: File) {
    setProblem('');
    const [head, ...body] = parseCsv(await file.text());
    const col = (name: string) => head.findIndex(h => h.trim().toLowerCase() === name);
    if (col('name') < 0 || col('sku') < 0 || col('price') < 0) { setProblem('The first row must have at least the columns name, sku and price. Download the template to see the format.'); return; }
    const get = (r: string[], k: string) => (col(k) >= 0 ? (r[col(k)] ?? '').trim() : '');
    setRows(body.map(r => {
      const qty = get(r, 'opening_qty'), size = get(r, 'size');
      return {
        name: get(r, 'name'), sku: get(r, 'sku'), price_paise: paise(get(r, 'price')), tax_rate_bps: Math.round(Number(get(r, 'gst_rate') || 0) * 100),
        ...(get(r, 'mrp') ? { mrp_paise: paise(get(r, 'mrp')) } : {}), ...(get(r, 'hsn') ? { hsn_code: get(r, 'hsn') } : {}),
        ...(get(r, 'category') ? { category: get(r, 'category') } : {}), ...(get(r, 'barcode') ? { barcode: get(r, 'barcode') } : {}),
        ...(size ? { option_values: { Size: size } } : {}), ...(Number(qty) > 0 ? { opening_qty: qty, unit_cost_paise: paise(get(r, 'cost')) } : {}),
        is_online: /^(y|yes|true|1)$/i.test(get(r, 'online')),
      };
    }));
  }
  async function run() {
    if (!rows) return;
    let result: { products: number; variants: number } | undefined;
    if (await s.run(async () => { result = await api('/products/bulk', { body: { rows } }); })) {
      toast(`Imported ${result!.products} products (${result!.variants} variants)`);
      onDone();
    }
  }
  return (
    <Drawer title="Import a spreadsheet" onClose={onClose} footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!rows?.length || s.busy} onClick={run}>{s.busy ? 'Importing…' : rows ? `Import ${rows.length} rows` : 'Import'}</button></>}>
      <p className="muted">Save your sheet as CSV (Excel and Google Sheets: File → Save as / Download → CSV). Rows with the same name become sizes of one product. It’s all or nothing: if a row has a problem, nothing is imported.</p>
      <a className="link" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="products-template.csv">Download the template</a>
      <label className="file-drop">
        <input type="file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && read(e.target.files[0])} />
        <span>{rows ? `${rows.length} rows read. Choose another file to replace.` : 'Choose a CSV file'}</span>
      </label>
      {problem && <p className="error">{problem}</p>}
      {rows && rows.length > 0 && (
        <Table rows={rows.slice(0, 8)} rowKey={r => String(r.sku)} cols={[
          { key: 'name', label: 'Name' }, { key: 'sku', label: 'SKU' },
          { key: 'price', label: 'Price', align: 'right', render: r => (typeof r.price_paise === 'number' ? rupees(r.price_paise) : '—') },
          { key: 'opening_qty', label: 'Opening', align: 'right', render: r => String(r.opening_qty ?? '') },
        ]} />
      )}
      {rows && rows.length > 8 && <p className="hint-left">…and {rows.length - 8} more.</p>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
    </Drawer>
  );
}

