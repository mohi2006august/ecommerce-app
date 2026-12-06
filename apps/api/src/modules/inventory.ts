// Stock adjustments (opening stock, damage, counts). Every change is a movement + journal entry.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { audit, tx } from '../core/db.ts';
import { AppError, idempotent, S } from '../core/http.ts';
import { staff, withinLimit } from '../core/auth.ts';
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
      withinLimit(a, 'stock.adjust', m.valuePaise);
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
}
