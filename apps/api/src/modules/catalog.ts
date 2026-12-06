// Products and variants. Prices are paise, tax-inclusive by default (docs/GST.md §2).
import type { FastifyInstance } from 'fastify';
import { tx } from '../core/db.ts';
import { S, slugify } from '../core/http.ts';
import { staff } from '../core/auth.ts';

const paise = S.int(0, 1_000_000_000_00);
const variant = S.obj({
  sku: S.str(1, 64), price_paise: paise, mrp_paise: paise,
  option_values: { type: 'object', maxProperties: 5, additionalProperties: { type: 'string', maxLength: 50 } },
}, ['sku', 'price_paise']);

export function catalogRoutes(app: FastifyInstance) {
  app.post('/api/v1/products', {
    config: { auth: 'products.create' },
    schema: {
      body: S.obj({
        name: S.str(1, 200), slug: S.str(2, 41, '^[a-z0-9][a-z0-9-]{1,40}$'), description: S.str(0, 5000),
        hsn_code: S.str(4, 8, '^\\d{4,8}$'), tax_rate_bps: S.int(0, 10000), is_online: { type: 'boolean' },
        variants: { type: 'array', minItems: 1, maxItems: 100, items: variant },
      }, ['name', 'tax_rate_bps', 'variants']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as {
      name: string; slug?: string; description?: string; hsn_code?: string; tax_rate_bps: number; is_online?: boolean; variants: object[];
    };
    const product = await tx(a.businessId, async c => {
      const { rows: [p] } = await c.query(
        `INSERT INTO products (business_id, name, slug, description, hsn_code, tax_rate_bps, is_online)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, name, slug, hsn_code, tax_rate_bps, is_online`,
        [a.businessId, b.name, b.slug ?? slugify(b.name), b.description ?? '', b.hsn_code ?? null, b.tax_rate_bps, b.is_online ?? false]);
      const { rows: variants } = await c.query(
        `INSERT INTO product_variants (business_id, product_id, sku, option_values, price_paise, mrp_paise)
         SELECT $1, $2, v->>'sku', coalesce(v->'option_values', '{}'), (v->>'price_paise')::bigint, (v->>'mrp_paise')::bigint
         FROM jsonb_array_elements($3::jsonb) v
         RETURNING id, sku, option_values, price_paise, mrp_paise`,
        [a.businessId, p.id, JSON.stringify(b.variants)]);
      return { ...p, variants };
    });
    return reply.code(201).send(product);
  });

  // shortcut: first 500 products, one location; add cursor pagination and per-location stock when needed
  app.get('/api/v1/products', { config: { auth: 'products.view' } }, async req => {
    const a = staff(req);
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT p.id, p.name, p.slug, p.hsn_code, p.tax_rate_bps, p.is_online,
         json_agg(json_build_object('id', v.id, 'sku', v.sku, 'option_values', v.option_values,
           'price_paise', v.price_paise, 'mrp_paise', v.mrp_paise,
           'on_hand', coalesce(s.on_hand, 0)::text, 'reserved', coalesce(s.reserved, 0)::text,
           'avg_cost_paise', CASE WHEN $1 THEN coalesce(s.avg_cost_paise, 0)::text END) ORDER BY v.sku) AS variants
       FROM products p
       JOIN product_variants v ON v.product_id = p.id AND v.archived_at IS NULL
       LEFT JOIN stock_levels s ON s.variant_id = v.id
       WHERE p.archived_at IS NULL GROUP BY p.id ORDER BY p.name LIMIT 500`,
      [a.permissions.has('stock.view_cost')]));
    return { products: rows };
  });

  // Public catalog: online products only, never costs or exact stock beyond "only N left".
  app.get('/store/v1/:shop/products', { config: { auth: 'public' } }, async req => {
    const { rows } = await tx(req.shopId!, c => c.query(
      `SELECT p.id, p.name, p.slug, p.description,
         json_agg(json_build_object('id', v.id, 'sku', v.sku, 'option_values', v.option_values,
           'price_paise', v.price_paise, 'mrp_paise', v.mrp_paise,
           'in_stock', coalesce(s.on_hand - s.reserved, 0) > 0,
           'only_left', CASE WHEN s.on_hand - s.reserved BETWEEN 1 AND 5 THEN floor(s.on_hand - s.reserved)::int END
         ) ORDER BY v.sku) AS variants
       FROM products p
       JOIN product_variants v ON v.product_id = p.id AND v.archived_at IS NULL
       LEFT JOIN stock_levels s ON s.variant_id = v.id
       WHERE p.is_online AND p.archived_at IS NULL GROUP BY p.id ORDER BY p.name LIMIT 500`));
    return { products: rows };
  });
}
