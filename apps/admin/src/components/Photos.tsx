// Product photos for the online store. On a phone, "Add photo" can open the camera: photograph the item
// on a plain background and it's on the shelf in the 3D store. The first photo is the one on the pack.
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { api, shrinkPhoto, uploadPhoto, type Me, type StaffProduct } from '../lib/api';

export function Photos({ me }: { me: Me }) {
  const [products, setProducts] = useState<StaffProduct[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const canEdit = me.permissions.includes('products.edit');

  const load = () => api<{ products: StaffProduct[] }>('/products').then(r => { setProducts(r.products); setError(''); }, e => setError(e.message));
  useEffect(() => { load(); }, []);
  const patch = (id: string, fn: (p: StaffProduct) => StaffProduct) => setProducts(ps => ps && ps.map(p => (p.id === id ? fn(p) : p)));

  async function add(p: StaffProduct, files: FileList | null) {
    if (!files?.length) return;
    setBusy(p.id);
    setError('');
    try {
      for (const f of [...files]) {
        const photo = await uploadPhoto(p.id, await shrinkPhoto(f));
        patch(p.id, x => ({ ...x, images: [...x.images, photo] }));
      }
    } catch (x) { setError((x as Error).message); } finally { setBusy(null); }
  }
  async function remove(p: StaffProduct, photoId: string) {
    if (!confirm('Remove this photo from the store?')) return;
    try {
      await api(`/products/${p.id}/images/${photoId}`, { method: 'DELETE' });
      patch(p.id, x => ({ ...x, images: x.images.filter(i => i.id !== photoId) }));
    } catch (x) { setError((x as Error).message); }
  }

  if (!products) return error ? <section className="center-card"><p>{error}</p><button className="btn" onClick={load}>Try again</button></section> : <p className="empty">Loading…</p>;
  const needle = q.trim().toLowerCase();
  const list = products.filter(p => !needle || p.name.toLowerCase().includes(needle));
  const missing = products.filter(p => !p.images.length).length;

  return (
    <div className="photos">
      <div className="labels-tools">
        <input className="input" type="search" placeholder="Search products" value={q} onChange={e => setQ(e.target.value)} aria-label="Search products" />
      </div>
      <p className="muted small">
        {missing ? `${missing} product${missing === 1 ? '' : 's'} without a photo show as plain packs in the store. ` : 'Every product has a photo. '}
        Best results: the item alone on a plain, light background, filling most of the frame.
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="photo-rows">
        {list.map(p => (
          <li key={p.id} className="photo-row">
            <div className="photo-name">
              <div className="bl-name">{p.name}</div>
              <div className="bl-sub">{p.images.length ? `${p.images.length} photo${p.images.length === 1 ? '' : 's'}` : 'No photo yet'}</div>
            </div>
            <div className="photo-strip">
              <AnimatePresence initial={false}>
                {p.images.map((img, i) => (
                  <motion.figure key={img.id} className="thumb" layout initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }}>
                    <img src={img.url} alt={`${p.name}, photo ${i + 1}`} loading="lazy" />
                    {i === 0 && <figcaption>On the pack</figcaption>}
                    {canEdit && <button className="thumb-del" onClick={() => remove(p, img.id)} aria-label={`Remove photo ${i + 1}`}>×</button>}
                  </motion.figure>
                ))}
              </AnimatePresence>
              {canEdit && p.images.length < 8 && (
                <label className={`thumb add${busy === p.id ? ' busy' : ''}`}>
                  <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!!busy} onChange={e => { add(p, e.target.files); e.target.value = ''; }} />
                  <span>{busy === p.id ? 'Uploading…' : '+ Add photo'}</span>
                </label>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
