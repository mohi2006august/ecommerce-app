// Stock adjustments (opening stock, damage, counts). Every change is a movement + journal entry.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { audit, tx } from '../core/db.ts';
import { AppError, idempotent, notFound, S } from '../core/http.ts';
import { checkLimit, staff } from '../core/auth.ts';
import { ACC, mainLocation, moveStock, postJournal } from '../core/posting.ts';

// Required sign of qty per reason (0 = either). docs/INVENTORY.md §6
const REASONS: Record<string, number> = {
  opening_stock: 1, found: 1, damaged: -1, expired: -1, theft_or_loss: -1, count_correction: 0, other: 0,
};

export function inventoryRoutes(app: FastifyInstance) {
  app.post('/api/v1/stock/adjustments', {
    config: { auth: 'stock.adjust' },
    schema: {
      body: S.obj({
        variant_id: S.uuid, qty: S.str(1, 16, '^-?\\d{1,11}(\\.\\d{1,3})?$'), reason: { enum: Object.keys(REASONS) },
        unit_cost_paise: S.int(0, 1_000_000_000_00), note: S.str(0, 500),
      }, ['variant_id', 'qty', 'reason']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { variant_id: string; qty: string; reason: string; unit_cost_paise?: number; note?: string };
    const sign = Math.sign(Number(b.qty));
    if (sign === 0 || (REASONS[b.reason] && sign !== REASONS[b.reason])) {
      throw new AppError(400, 'VALIDATION_FAILED', `qty must be ${REASONS[b.reason] > 0 ? 'positive' : REASONS[b.reason] < 0 ? 'negative' : 'non-zero'} for ${b.reason}`);
    }
    const opening = b.reason === 'opening_stock';
    if (opening && b.unit_cost_paise === undefined) throw new AppError(400, 'VALIDATION_FAILED', 'Opening stock needs unit_cost_paise');

    const result = await idempotent(req, a.businessId, a.userId, () => tx(a.businessId, async c => {
      const id = randomUUID();
      const m = await moveStock(c, {
        businessId: a.businessId, variantId: b.variant_id, locationId: await mainLocation(c), qty: b.qty,
        type: opening ? 'OPENING' : sign > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        unitCostPaise: opening ? b.unit_cost_paise : null, // everything else moves at weighted average cost
        refType: 'stock_adjustment', refId: id, reason: b.note ? `${b.reason}: ${b.note}` : b.reason, userId: a.userId,
      });
      await checkLimit(c, req, a, 'stock.adjust', m.valuePaise);
      if (m.valuePaise > 0) {
        const v = m.valuePaise, other = opening ? ACC.openingEquity : ACC.shrinkage;
        await postJournal(c, {
          businessId: a.businessId, sourceType: 'stock_adjustment', sourceId: id, narration: `Stock ${b.reason}`, userId: a.userId,
          lines: sign > 0
            ? [{ account: ACC.inventory, debit: v }, { account: other, credit: v }]
            : [{ account: ACC.shrinkage, debit: v }, { account: ACC.inventory, credit: v }],
        });
      }
      await audit(c, {
        businessId: a.businessId, userId: a.userId, action: 'stock.adjusted', entityType: 'product_variant', entityId: b.variant_id,
        data: { qty: b.qty, reason: b.reason, value_paise: m.valuePaise }, ip: req.ip,
      });
      return { adjustment_id: id, on_hand: m.onHand, avg_cost_paise: m.avgCostPaise };
    }));
    return reply.code(201).send(result);
  });

  app.get('/api/v1/stock/low', { config: { auth: 'stock.view' } }, async req => {
    const a = staff(req);
    return { items: (await tx(a.businessId, c => c.query(
      `SELECT v.id AS variant_id, p.name, v.sku, v.reorder_level::text, s.on_hand::text, (s.on_hand - s.reserved)::text AS available
       FROM product_variants v JOIN products p ON p.id = v.product_id JOIN stock_levels s ON s.variant_id = v.id
       WHERE v.archived_at IS NULL AND v.reorder_level > 0 AND s.on_hand - s.reserved <= v.reorder_level
       ORDER BY s.on_hand - s.reserved - v.reorder_level`))).rows };
  });

  // ── Stock counts (docs/INVENTORY.md §7) ──
  app.post('/api/v1/stock-counts', { config: { auth: 'stock.count' }, schema: { body: S.obj({ note: S.str(0, 300) }) } }, async (req, reply) => {
    const a = staff(req);
    const { rows: [sc] } = await tx(a.businessId, async c => c.query(
      `INSERT INTO stock_counts (business_id, location_id, note, started_by) VALUES ($1, $2, $3, $4) RETURNING id, status, created_at`,
      [a.businessId, await mainLocation(c), (req.body as { note?: string } | undefined)?.note ?? null, a.userId]));
    return reply.code(201).send(sc);
  });

  // Counted quantities. The system quantity is captured at the first count of each item, so sales
  // during the count don't distort the difference.
  app.put('/api/v1/stock-counts/:id/lines', {
    config: { auth: 'stock.count' },
    schema: {
      params: S.idParam,
      body: S.obj({ lines: { type: 'array', minItems: 1, maxItems: 1000, items: S.obj({ variant_id: S.uuid, counted_qty: S.str(1, 16, '^\\d{1,11}(\\.\\d{1,3})?$') }, ['variant_id', 'counted_qty']) } }, ['lines']),
    },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const lines = (req.body as { lines: { variant_id: string; counted_qty: string }[] }).lines;
    await tx(a.businessId, async c => {
      const { rows: [sc] } = await c.query('SELECT status, location_id FROM stock_counts WHERE id = $1 FOR UPDATE', [id]);
      if (!sc) throw notFound('Stock count');
      if (sc.status !== 'counting') throw new AppError(409, 'COUNT_CLOSED', 'This count is already finished');
      const r = await c.query(
        `INSERT INTO stock_count_lines (business_id, count_id, variant_id, system_qty, counted_qty, counted_by)
         SELECT $1, $2, x.variant_id, coalesce(s.on_hand, 0), x.counted_qty, $4
         FROM jsonb_to_recordset($3::jsonb) AS x(variant_id uuid, counted_qty numeric)
         JOIN product_variants v ON v.id = x.variant_id
         LEFT JOIN stock_levels s ON s.variant_id = x.variant_id AND s.location_id = $5
         ON CONFLICT (count_id, variant_id) DO UPDATE SET counted_qty = EXCLUDED.counted_qty, counted_by = EXCLUDED.counted_by, counted_at = now()`,
        [a.businessId, id, JSON.stringify(lines), a.userId, sc.location_id]);
      if (r.rowCount !== lines.length) throw notFound('Product variant');
    });
    return reply.code(204).send();
  });

  app.get('/api/v1/stock-counts/:id', { config: { auth: 'stock.count' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      const { rows: [sc] } = await c.query('SELECT id, status, note, created_at, posted_at FROM stock_counts WHERE id = $1', [id]);
      if (!sc) throw notFound('Stock count');
      const lines = (await c.query(
        `SELECT l.variant_id, p.name, v.sku, l.system_qty::text, l.counted_qty::text, (l.counted_qty - l.system_qty)::text AS difference,
           round((l.counted_qty - l.system_qty) * coalesce(s.avg_cost_paise, 0))::bigint AS difference_value_paise
         FROM stock_count_lines l JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
         LEFT JOIN stock_levels s ON s.variant_id = l.variant_id
         WHERE l.count_id = $1 ORDER BY abs((l.counted_qty - l.system_qty) * coalesce(s.avg_cost_paise, 0)) DESC`, [id])).rows;
      return { ...sc, lines };
    });
  });

  app.post('/api/v1/stock-counts/:id/post', { config: { auth: 'stock.count_post' }, schema: { params: S.idParam } }, async req => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    return tx(a.businessId, async c => {
      const { rows: [sc] } = await c.query('SELECT status, location_id FROM stock_counts WHERE id = $1 FOR UPDATE', [id]);
      if (!sc) throw notFound('Stock count');
      if (sc.status !== 'counting') throw new AppError(409, 'COUNT_CLOSED', 'This count is already finished');
      const { rows: lines } = await c.query(
        `SELECT variant_id, (counted_qty - system_qty)::text AS diff FROM stock_count_lines WHERE count_id = $1 AND counted_qty <> system_qty`, [id]);
      let net = 0;
      for (const l of lines) {
        const m = await moveStock(c, {
          businessId: a.businessId, variantId: l.variant_id, locationId: sc.location_id, qty: l.diff, type: 'COUNT_CORRECTION',
          refType: 'stock_count', refId: id, reason: 'count_correction', userId: a.userId, allowNegative: true,
        });
        net += Number(l.diff) > 0 ? m.valuePaise : -m.valuePaise;
      }
      if (net !== 0) {
        await postJournal(c, {
          businessId: a.businessId, sourceType: 'stock_count', sourceId: id, narration: 'Stock count corrections', userId: a.userId,
          lines: net > 0
            ? [{ account: ACC.inventory, debit: net }, { account: ACC.shrinkage, credit: net }]
            : [{ account: ACC.shrinkage, debit: -net }, { account: ACC.inventory, credit: -net }],
        });
      }
      await c.query(`UPDATE stock_counts SET status = 'posted', posted_by = $2, posted_at = now() WHERE id = $1`, [id, a.userId]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'stock.count_posted', entityType: 'stock_count', entityId: id, data: { items: lines.length, net_value_paise: net } });
      return { id, corrected_items: lines.length, net_value_paise: net };
    });
  });
}
