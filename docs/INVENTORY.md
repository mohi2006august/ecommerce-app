# Inventory

How stock is tracked, valued and kept consistent between the counter and the online store.

---

## 1. Principles

1. **Stock is a ledger.** Every change is a row in `stock_movements`. Nobody edits a
   quantity directly. To change stock you record *why*.
2. **One stock for every channel.** POS, back office and online store read the same
   `stock_levels`. There's nothing to sync.
3. **Per location.** Stock lives at a `(variant, location)` pair from day one, even with
   one shop.
4. **Same transaction.** A movement, its `stock_levels` update and its journal entry
   commit together or not at all.

---

## 2. Movement types

| Type | Qty | Created by | Unit cost recorded | Accounting effect |
|---|---|---|---|---|
| `OPENING` | + | Opening stock at go-live | Entered cost | Dr Inventory / Cr Opening balance equity |
| `PURCHASE_IN` | + | Purchase bill posted | Bill cost after discounts, excluding recoverable GST | Dr Inventory, Dr GST input / Cr Supplier |
| `PURCHASE_RETURN_OUT` | − | Return to supplier | Original bill line cost | Dr Supplier / Cr Inventory, Cr GST input |
| `SALE_OUT` | − | Invoice posted (POS, or online order at packing) | Weighted average at that moment | Dr COGS / Cr Inventory |
| `SALE_RETURN_IN` | + | Credit note with "restock" ticked | Original invoice line's unit cost | Dr Inventory / Cr COGS |
| `ADJUSTMENT_IN` | + | Manual adjustment (found stock) | Current weighted average | Dr Inventory / Cr Stock shrinkage |
| `ADJUSTMENT_OUT` | − | Manual adjustment (damage, theft, expiry) | Current weighted average | Dr Stock shrinkage / Cr Inventory |
| `COUNT_CORRECTION` | ± | Posted stock count | Current weighted average | Same as adjustments |
| `TRANSFER_OUT` / `TRANSFER_IN` *(P5)* | − / + | Transfer between locations | Sender's weighted average | None (inventory stays inventory) |
| `VOID_REVERSAL` | ± | Voided invoice/bill | Mirror of the original movement | Mirror of the original entry |

**Returned but not resellable:** with "restock" unticked there's no stock movement. The cost
stays in COGS, which is correct because the item is lost. A separate "damaged" bin can come later.

Reservations aren't movements. They only change the `reserved` column (see §5).

---

## 3. Stock level fields

| Field | Meaning |
|---|---|
| `on_hand` | Physically in the shop = Σ movements |
| `reserved` | Held for online orders that are in checkout or paid but not yet packed |
| `available` | `on_hand − reserved`. What the online store may sell |
| `avg_cost_paise` | Current weighted average cost |

### 3.1 Concurrency

Two channels can try to sell the last unit at the same moment. For the online store, the
reservation uses a conditional update so it can never oversell:

```sql
UPDATE stock_levels
SET reserved = reserved + $qty
WHERE variant_id = $v AND location_id = $l
  AND on_hand - reserved >= $qty
RETURNING *;
-- 0 rows → STOCK_INSUFFICIENT
```

### 3.2 Negative stock at the counter

At the POS the item is physically in the customer's hand, so if the system says zero, the
**data** is wrong, not the sale. Setting `pos.allow_negative_stock` (default `true`):

- The sale goes through with a warning to the cashier.
- The variant is flagged on the "negative stock" report for recount.
- Weighted average cost is unaffected until the next purchase resets it (see §4).

The online store **never** allows negative stock.

---

## 4. Weighted average cost (WAC)

Recomputed only when stock comes **in** at a cost (`OPENING`, `PURCHASE_IN`):

```
new_avg = (on_hand × old_avg + in_qty × in_cost) / (on_hand + in_qty)
```

- If `on_hand ≤ 0` before the receipt, then `new_avg = in_cost`. This stops a negative
  balance from distorting the average.
- Sales, adjustments and counts use the current average and don't change it.
- Sales returns come back at the original line's cost. The average is recomputed as for a receipt.
- Stored as `numeric(18,4)` paise. COGS per line is rounded to whole paise when posted.

**Why WAC?** It's simple, it's accepted for retail, and it doesn't require tracking
individual purchase lots. FIFO can be added later if batch tracking arrives.

---

## 5. Reservations (online orders)

```
checkout ──► active (expires in 15 min)
               │ paid                 │ not paid in time / cancelled
               ▼                      ▼
        active, no expiry         released (reserved −= qty)
               │ order packed → invoice posted
               ▼
          consumed (reserved −= qty, SALE_OUT movement on_hand −= qty)
```

- A job runs every minute to release expired reservations. Before releasing, it asks
  Razorpay whether the order was actually paid, in case a webhook was missed (see
  [PAYMENTS.md §7](PAYMENTS.md#7-missed-webhooks-and-reconciliation)).
- Cancelling a paid order before packing releases its reservation and refunds the payment.
- Limit: a customer can hold at most 3 open checkouts, to stop stock hoarding.
- **Online safety buffer** (optional): hide the last *N* units online so the counter
  doesn't oversell against the website.

---

## 6. Adjustments

- Reasons (required): `damaged`, `expired`, `theft_or_loss`, `found`, `count_correction`,
  `opening_stock`, `other` (with note).
- Permission `stock.adjust`, with a value limit per role. Above the limit a manager
  override is required.
- Every adjustment is audit-logged with before and after quantities.

---

## 7. Stock counts (stocktake)

1. **Start:** choose scope (all, category, brand, shelf/location tag). Status `counting`.
2. **Count:** staff scan items. Each scan increments that variant's counted quantity.
   `system_qty_at_count` is captured at the moment of the first scan, so sales during the
   count don't distort the variance.
3. **Review:** show variances sorted by value. Recount anything suspicious.
4. **Post:** creates `COUNT_CORRECTION` movements and one journal entry. Needs
   `stock.count_post`.

Items in scope that weren't scanned at all are listed separately. They're **not** zeroed
automatically; the reviewer decides.

---

## 8. Low-stock alerts

- `reorder_level` per variant (0 = no alert).
- When `available` drops to or below the reorder level, raise **one** alert. It isn't
  raised again until stock goes back above the level, so there's no spam.
- In-app notification immediately, plus a daily digest (WhatsApp/email) at a configurable
  time (default 9:00 IST).
- The low-stock list can be turned into a draft purchase bill per supplier (P5, PUR-06).

---

## 9. Units and conversions *(P3)*

Each product has a **base unit** (what stock is counted in, e.g. `pcs`). A purchase unit
can have a factor (`1 box = 12 pcs`). Purchase lines in boxes are converted to base units
for movements and cost.

---

## 10. Later (schema hooks reserved)

| Feature | Notes |
|---|---|
| Batch & expiry | `batches` table; movements carry `batch_id`; sell first-expiry-first-out; expiry alerts |
| Serial / IMEI | `serials` table; one row per unit; scanned at sale; warranty lookup |
| Multi-location | Transfers with in-transit state; location-scoped users |
| Weighing-scale barcodes | Price- or weight-embedded EAN-13 (prefixes 21–29), see [POS.md §11](POS.md#11-barcodes-and-labels) |
