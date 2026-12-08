// Bulk-adds product photos from a folder, matched by file name to the product's slug:
//   cotton-t-shirt.jpg, cotton-t-shirt-2.jpg → the product with slug "cotton-t-shirt".
// Usage (database running): pnpm --filter @retail/api photos <folder> [--shop demo-store]
// Products that already have photos are skipped, so running it twice adds nothing twice.
import { readdir, readFile } from 'node:fs/promises';
import { join, parse, resolve } from 'node:path';
import { pool, SYSTEM, tx } from '../src/core/db.ts';
import { removeStored, saveFile, sniffImage } from '../src/core/storage.ts';

const args = process.argv.slice(2);
const at = args.indexOf('--shop');
const shop = at >= 0 ? args[at + 1] : 'demo-store';
const folder = args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1));
if (!folder) {
  console.log('Usage: pnpm --filter @retail/api photos <folder> [--shop demo-store]');
  process.exit(1);
}

try {
  const { rows: [biz] } = await tx(SYSTEM, c => c.query('SELECT id FROM businesses WHERE slug = $1', [shop]));
  if (!biz) throw new Error(`No shop "${shop}". Run pnpm seed first, or pass --shop.`);
  const done = new Set<string>();
  for (const file of (await readdir(resolve(folder))).sort()) {
    const { name } = parse(file);
    const data = await readFile(join(resolve(folder), file));
    const info = sniffImage(data);
    if (!info || info.width > 6000 || info.height > 6000) { console.log(`skip ${file}: not a JPEG, PNG or WebP up to 6000 px`); continue; }
    await tx(biz.id, async c => {
      const { rows: [p] } = await c.query(
        `SELECT p.id, p.slug, (SELECT count(*)::int FROM product_images i WHERE i.product_id = p.id) AS n
         FROM products p WHERE p.slug = $1 OR p.slug = $2 ORDER BY p.slug = $1 DESC LIMIT 1`, [name, name.replace(/-\d+$/, '')]);
      if (!p) return console.log(`skip ${file}: no product with slug "${name.replace(/-\d+$/, '')}"`);
      if (p.n > 0 && !done.has(p.id)) return console.log(`skip ${file}: ${p.slug} already has photos`);
      const key = await saveFile(data, info.type);
      try {
        await c.query(
          `INSERT INTO product_images (business_id, product_id, file_key, content_type, bytes, width, height, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [biz.id, p.id, key, info.type, data.length, info.width, info.height, p.n]);
      } catch (e) { await removeStored(key); throw e; }
      done.add(p.id);
      console.log(`added ${file} → ${p.slug} (${info.width}×${info.height})`);
    });
  }
} finally {
  await pool.end();
}
