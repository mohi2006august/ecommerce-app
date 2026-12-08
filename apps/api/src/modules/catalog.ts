// Products, variants, categories, barcodes. Prices are paise, tax-inclusive by default (docs/GST.md §2).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { audit, SYSTEM, tx, type Db } from '../core/db.ts';
import { AppError, notFound, S, slugify } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { ACC, mainLocation, moveStock, nextNumber, postJournal } from '../core/posting.ts';

const paise = S.int(0, 1_000_000_000_00);
const qty = S.str(1, 16, '^\\d{1,11}(\\.\\d{1,3})?$');
const options = { type: 'object', maxProperties: 5, additionalProperties: { type: 'string', maxLength: 50 } };
const variant = S.obj({
  sku: S.str(1, 64), price_paise: paise, mrp_paise: paise, option_values: options, reorder_level: qty, barcode: S.str(4, 32, '^[0-9A-Za-z-]+$'),
}, ['sku', 'price_paise']);
const productFields = {
  name: S.str(1, 200), slug: S.str(2, 41, '^[a-z0-9][a-z0-9-]{1,40}$'), description: S.str(0, 5000),
  hsn_code: S.str(4, 8, '^\\d{4,8}$'), tax_rate_bps: S.int(0, 10000), is_online: { type: 'boolean' },
  category_id: S.uuid, unit: { enum: ['pcs', 'kg', 'g', 'ltr', 'ml', 'm', 'box', 'pair', 'set'] },
};

/** A product's photos in display order, as a JSON column. */
const IMAGES = `(SELECT coalesce(json_agg(json_build_object('id', i.id, 'url', '/media/' || i.file_key, 'width', i.width, 'height', i.height)
  ORDER BY i.position), '[]') FROM product_images i WHERE i.product_id = p.id)`;

/** The other products in a product's look, in order. Online-only lists pass a filter for the pieces. */
const LOOK = (filter = '') => `(SELECT coalesce(json_agg(li.item_product_id ORDER BY li.position), '[]') FROM look_items li
  JOIN products ip ON ip.id = li.item_product_id AND ip.archived_at IS NULL ${filter} WHERE li.product_id = p.id)`;

/** The shop a single-shop server runs: the first one created ('' before the owner sets it up). */
let first = '';
export async function firstShop() {
  if (!first) first = (await tx(SYSTEM, c => c.query('SELECT slug FROM businesses ORDER BY created_at LIMIT 1'))).rows[0]?.slug ?? '';
  return first;
}

/** Variants in shelf order: clothing sizes smallest first (S, M, L, XL rather than by SKU), then by SKU. */
const VARIANT_ORDER = `array_position(ARRAY['XXS','XS','S','M','L','XL','XXL','2XL','3XL','4XL'],
  upper(coalesce(v.option_values->>'Size', v.option_values->>'size'))) NULLS LAST, v.sku`;

/** Internal EAN-13 from the "20" in-store range (docs/POS.md §11). */
export function ean13(seq: number) {
  const body = `20${String(seq).padStart(10, '0')}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

async function addVariants(c: Db, businessId: string, productId: string, variants: Record<string, unknown>[]) {
  const { rows } = await c.query(
    `INSERT INTO product_variants (business_id, product_id, sku, option_values, price_paise, mrp_paise, reorder_level)
     SELECT $1, $2, v->>'sku', coalesce(v->'option_values', '{}'), (v->>'price_paise')::bigint, (v->>'mrp_paise')::bigint,
       coalesce((v->>'reorder_level')::numeric, 0)
     FROM jsonb_array_elements($3::jsonb) v
     RETURNING id, sku, option_values, price_paise, mrp_paise, reorder_level::text`,
    [businessId, productId, JSON.stringify(variants)]);
  for (const [i, v] of variants.entries()) {
    if (v.barcode) await c.query('INSERT INTO barcodes (business_id, variant_id, code) VALUES ($1, $2, $3)', [businessId, rows[i].id, v.barcode]);
  }
  return rows;
}

export function catalogRoutes(app: FastifyInstance) {
  app.get('/api/v1/categories', { config: { auth: 'products.view' } }, async req => {
    const a = staff(req);
    return { categories: (await tx(a.businessId, c => c.query('SELECT id, name FROM categories ORDER BY name'))).rows };
  });

  app.post('/api/v1/categories', { config: { auth: 'products.edit' }, schema: { body: S.obj({ name: S.str(1, 100) }, ['name']) } }, async (req, reply) => {
    const a = staff(req);
    const { rows: [cat] } = await tx(a.businessId, c => c.query(
      'INSERT INTO categories (business_id, name) VALUES ($1, $2) RETURNING id, name', [a.businessId, (req.body as { name: string }).name]));
    return reply.code(201).send(cat);
  });

  app.post('/api/v1/products', {
    config: { auth: 'products.create' },
    schema: { body: S.obj({ ...productFields, variants: { type: 'array', minItems: 1, maxItems: 100, items: variant } }, ['name', 'tax_rate_bps', 'variants']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as Record<string, any>;
    const product = await tx(a.businessId, async c => {
      const { rows: [p] } = await c.query(
        `INSERT INTO products (business_id, name, slug, description, hsn_code, tax_rate_bps, is_online, category_id, unit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, name, slug, hsn_code, tax_rate_bps, is_online, category_id, unit`,
        [a.businessId, b.name, b.slug ?? slugify(b.name), b.description ?? '', b.hsn_code ?? null, b.tax_rate_bps, b.is_online ?? false,
          b.category_id ?? null, b.unit ?? 'pcs']);
      return { ...p, variants: await addVariants(c, a.businessId, p.id, b.variants) };
    });
    return reply.code(201).send(product);
  });

  app.patch('/api/v1/products/:id', {
    config: { auth: 'products.edit' },
    schema: { params: S.idParam, body: { ...S.obj(productFields), minProperties: 1 } },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as Record<string, unknown>;
    const cols = Object.keys(b); // keys are limited to productFields by the schema
    const { rows: [p] } = await tx(a.businessId, c => c.query(
      `UPDATE products SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 AND archived_at IS NULL
       RETURNING id, name, slug, hsn_code, tax_rate_bps, is_online, category_id, unit`,
      [(req.params as { id: string }).id, ...cols.map(k => b[k])]));
    if (!p) throw notFound('Product');
    return reply.send(p);
  });

  app.post('/api/v1/products/:id/variants', {
    config: { auth: 'products.edit' },
    schema: { params: S.idParam, body: S.obj({ variants: { type: 'array', minItems: 1, maxItems: 100, items: variant } }, ['variants']) },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const rows = await tx(a.businessId, async c => {
      if (!(await c.query('SELECT 1 FROM products WHERE id = $1 AND archived_at IS NULL', [id])).rowCount) throw notFound('Product');
      return addVariants(c, a.businessId, id, (req.body as { variants: Record<string, unknown>[] }).variants);
    });
    return reply.code(201).send({ variants: rows });
  });

  // Price and MRP changes need products.edit_price and are kept in price history.
  app.patch('/api/v1/variants/:id', {
    config: { auth: 'products.edit' },
    schema: { params: S.idParam, body: { ...S.obj({ price_paise: paise, mrp_paise: paise, reorder_level: qty, option_values: options }), minProperties: 1 } },
  }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const b = req.body as { price_paise?: number; mrp_paise?: number; reorder_level?: string; option_values?: object };
    if ((b.price_paise !== undefined || b.mrp_paise !== undefined) && !a.permissions.has('products.edit_price')) {
      throw new AppError(403, 'PERMISSION_DENIED', 'You need the "products.edit_price" permission', { permission: 'products.edit_price' });
    }
    return tx(a.businessId, async c => {
      const { rows: [old] } = await c.query('SELECT price_paise, mrp_paise FROM product_variants WHERE id = $1 AND archived_at IS NULL FOR UPDATE', [id]);
      if (!old) throw notFound('Variant');
      const { rows: [v] } = await c.query(
        `UPDATE product_variants SET price_paise = coalesce($2, price_paise), mrp_paise = coalesce($3, mrp_paise),
           reorder_level = coalesce($4::numeric, reorder_level), option_values = coalesce($5, option_values)
         WHERE id = $1 RETURNING id, sku, option_values, price_paise, mrp_paise, reorder_level::text`,
        [id, b.price_paise ?? null, b.mrp_paise ?? null, b.reorder_level ?? null, b.option_values ?? null]);
      for (const f of ['price_paise', 'mrp_paise'] as const) {
        if (b[f] !== undefined && b[f] !== old[f]) {
          await c.query('INSERT INTO price_history (business_id, variant_id, field, old_paise, new_paise, changed_by) VALUES ($1, $2, $3, $4, $5, $6)',
            [a.businessId, id, f, old[f], b[f], a.userId]);
        }
      }
      return v;
    });
  });

  app.get('/api/v1/variants/:id/price-history', { config: { auth: 'products.view' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    return { history: (await tx(a.businessId, c => c.query(
      'SELECT field, old_paise, new_paise, changed_by, changed_at FROM price_history WHERE variant_id = $1 ORDER BY changed_at DESC',
      [(req.params as { id: string }).id]))).rows };
  });

  app.post('/api/v1/products/:id/archive', { config: { auth: 'products.archive' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    await tx(a.businessId, async c => {
      const r = await c.query('UPDATE products SET archived_at = now() WHERE id = $1 AND archived_at IS NULL', [id]);
      if (!r.rowCount) throw notFound('Product');
      await c.query('UPDATE product_variants SET archived_at = now() WHERE product_id = $1 AND archived_at IS NULL', [id]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'product.archived', entityType: 'product', entityId: id });
    });
    return reply.code(204).send();
  });

  // Shop the look: the other products in this product's photo, in display order (replaces the list).
  app.put('/api/v1/products/:id/look', {
    config: { auth: 'products.edit' },
    schema: { params: S.idParam, body: S.obj({ items: { type: 'array', maxItems: 12, uniqueItems: true, items: S.uuid } }, ['items']) },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id, items = (req.body as { items: string[] }).items;
    if (items.includes(id)) throw new AppError(400, 'VALIDATION_FAILED', 'A product can’t be part of its own look');
    await tx(a.businessId, async c => {
      if (!(await c.query('SELECT 1 FROM products WHERE id = $1 AND archived_at IS NULL', [id])).rowCount) throw notFound('Product');
      // Row-level security limits this to the shop's own products, so another shop's id never counts.
      const { rows: [found] } = await c.query('SELECT count(*)::int AS n FROM products WHERE id = ANY($1) AND archived_at IS NULL', [items]);
      if (found.n !== items.length) throw notFound('Product in the look');
      await c.query('DELETE FROM look_items WHERE product_id = $1', [id]);
      await c.query(
        `INSERT INTO look_items (business_id, product_id, item_product_id, position)
         SELECT $1, $2, item, ord FROM unnest($3::uuid[]) WITH ORDINALITY AS t(item, ord)`, [a.businessId, id, items]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'product.look_changed', entityType: 'product', entityId: id, data: { items } });
    });
    return reply.code(204).send();
  });

  // Adds a barcode; without a code, generates an internal EAN-13 for items that have none.
  app.post('/api/v1/variants/:id/barcodes', {
    config: { auth: 'products.edit' },
    schema: { params: S.idParam, body: S.obj({ code: S.str(4, 32, '^[0-9A-Za-z-]+$') }) },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const given = (req.body as { code?: string } | undefined)?.code;
    const row = await tx(a.businessId, async c => {
      if (!(await c.query('SELECT 1 FROM product_variants WHERE id = $1', [id])).rowCount) throw notFound('Variant');
      const code = given ?? ean13(await nextNumber(c, a.businessId, 'ean13'));
      return (await c.query('INSERT INTO barcodes (business_id, variant_id, code, is_internal) VALUES ($1, $2, $3, $4) RETURNING code, is_internal',
        [a.businessId, id, code, !given])).rows[0];
    });
    return reply.code(201).send(row);
  });

  // The counter's scan lookup: barcode or SKU → what to put on the bill.
  app.get('/api/v1/variants/lookup', {
    config: { auth: 'sales.create' },
    schema: { querystring: S.obj({ code: S.str(1, 64) }, ['code']) },
  }, async req => {
    const a = staff(req);
    const { rows: [v] } = await tx(a.businessId, c => c.query(
      `SELECT v.id, v.sku, v.option_values, v.price_paise, v.mrp_paise, p.name, p.hsn_code, p.tax_rate_bps, p.unit,
         coalesce(s.on_hand, 0.000)::text AS on_hand
       FROM product_variants v JOIN products p ON p.id = v.product_id LEFT JOIN stock_levels s ON s.variant_id = v.id
       WHERE v.archived_at IS NULL AND (v.sku = $1 OR v.id = (SELECT variant_id FROM barcodes WHERE code = $1))`,
      [(req.query as { code: string }).code]));
    if (!v) throw notFound('Product with this barcode');
    return v;
  });

  // Bulk create from a spreadsheet (the frontend parses CSV/Excel into rows). Rows with the same
  // name become variants of one product. Opening stock is posted at the given cost. All or nothing.
  app.post('/api/v1/products/bulk', {
    config: { auth: 'products.import' },
    schema: {
      body: S.obj({
        rows: {
          type: 'array', minItems: 1, maxItems: 5000,
          items: S.obj({
            name: S.str(1, 200), sku: S.str(1, 64), price_paise: paise, mrp_paise: paise, tax_rate_bps: S.int(0, 10000),
            hsn_code: S.str(4, 8, '^\\d{4,8}$'), category: S.str(1, 100), barcode: S.str(4, 32, '^[0-9A-Za-z-]+$'), option_values: options,
            reorder_level: qty, opening_qty: qty, unit_cost_paise: paise, is_online: { type: 'boolean' },
          }, ['name', 'sku', 'price_paise', 'tax_rate_bps']),
        },
      }, ['rows']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const rows = (req.body as { rows: Record<string, any>[] }).rows;
    if (rows.some(r => Number(r.opening_qty ?? 0) > 0 && r.unit_cost_paise === undefined)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Rows with opening_qty need unit_cost_paise');
    }
    const result = await tx(a.businessId, async c => {
      const categories = new Map<string, string>();
      for (const name of new Set(rows.filter(r => r.category).map(r => r.category as string))) {
        const { rows: [cat] } = await c.query(
          `INSERT INTO categories (business_id, name) VALUES ($1, $2) ON CONFLICT (business_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [a.businessId, name]);
        categories.set(name, cat.id);
      }
      const byName = Map.groupBy(rows, r => r.name as string);
      const locationId = await mainLocation(c), importId = randomUUID();
      let value = 0, variants = 0;
      for (const [name, group] of byName) {
        const first = group[0];
        const { rows: [p] } = await c.query(
          `INSERT INTO products (business_id, name, slug, hsn_code, tax_rate_bps, is_online, category_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [a.businessId, name, slugify(name), first.hsn_code ?? null, first.tax_rate_bps, first.is_online ?? false, categories.get(first.category) ?? null]);
        const created = await addVariants(c, a.businessId, p.id, group);
        variants += created.length;
        for (const [i, r] of group.entries()) {
          if (Number(r.opening_qty ?? 0) <= 0) continue;
          const m = await moveStock(c, {
            businessId: a.businessId, variantId: created[i].id, locationId, qty: r.opening_qty, type: 'OPENING',
            unitCostPaise: r.unit_cost_paise, refType: 'product_import', refId: importId, reason: 'opening_stock', userId: a.userId,
          });
          value += m.valuePaise;
        }
      }
      if (value > 0) {
        await postJournal(c, {
          businessId: a.businessId, sourceType: 'product_import', sourceId: importId, narration: 'Opening stock from import', userId: a.userId,
          lines: [{ account: ACC.inventory, debit: value }, { account: ACC.openingEquity, credit: value }],
        });
      }
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'products.imported', data: { products: byName.size, variants, stock_value_paise: value } });
      return { products: byName.size, variants, opening_stock_value_paise: value };
    });
    return reply.code(201).send(result);
  });

  // shortcut: first 500 products, one location; add cursor pagination and per-location stock when needed
  app.get('/api/v1/products', { config: { auth: 'products.view' } }, async req => {
    const a = staff(req);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT p.id, p.name, p.slug, p.description, p.hsn_code, p.tax_rate_bps, p.is_online, p.category_id, p.unit, ${IMAGES} AS images, ${LOOK()} AS look,
         json_agg(json_build_object('id', v.id, 'sku', v.sku, 'option_values', v.option_values,
           'price_paise', v.price_paise, 'mrp_paise', v.mrp_paise, 'reorder_level', v.reorder_level::text,
           'barcodes', (SELECT coalesce(json_agg(b.code), '[]') FROM barcodes b WHERE b.variant_id = v.id),
           'on_hand', coalesce(s.on_hand, 0.000)::text, 'reserved', coalesce(s.reserved, 0.000)::text,
           'avg_cost_paise', CASE WHEN $1 THEN coalesce(s.avg_cost_paise, 0)::text END) ORDER BY ${VARIANT_ORDER}) AS variants
       FROM products p
       JOIN product_variants v ON v.product_id = p.id AND v.archived_at IS NULL
       LEFT JOIN stock_levels s ON s.variant_id = v.id
       WHERE p.archived_at IS NULL GROUP BY p.id ORDER BY p.name LIMIT 500`,
      [a.permissions.has('stock.view_cost')]));
    return { products: rows };
  });

  // Which shop this server runs, for a storefront that wasn't told (a static build on Vercel).
  app.get('/store/v1', { config: { auth: 'public' } }, async () => ({ slug: await firstShop() }));

  app.get('/store/v1/:shop', { config: { auth: 'public' } }, async req =>
    (await tx(req.shopId!, c => c.query(
      `SELECT name, slug, address, coalesce(settings->'store', '{}') AS info FROM businesses WHERE id = $1`, [req.shopId]))).rows[0]);

  // Public catalog: online products only, never costs or exact stock beyond "only N left".
  app.get('/store/v1/:shop/products', { config: { auth: 'public' } }, async req => {
    const { rows } = await tx(req.shopId!, c => c.query(
      `SELECT p.id, p.name, p.slug, p.description, cat.name AS category, ${IMAGES} AS images, ${LOOK("AND ip.is_online")} AS look,
         json_agg(json_build_object('id', v.id, 'sku', v.sku, 'option_values', v.option_values,
           'price_paise', v.price_paise, 'mrp_paise', v.mrp_paise,
           'in_stock', coalesce(s.on_hand - s.reserved, 0) > 0,
           'only_left', CASE WHEN s.on_hand - s.reserved BETWEEN 1 AND 5 THEN floor(s.on_hand - s.reserved)::int END
         ) ORDER BY ${VARIANT_ORDER}) AS variants
       FROM products p
       LEFT JOIN categories cat ON cat.id = p.category_id
       JOIN product_variants v ON v.product_id = p.id AND v.archived_at IS NULL
       LEFT JOIN stock_levels s ON s.variant_id = v.id
       WHERE p.is_online AND p.archived_at IS NULL GROUP BY p.id, cat.name ORDER BY cat.name NULLS LAST, p.name LIMIT 500`));
    return { products: rows };
  });
}
