# Data model

The PostgreSQL schema, table by table. This is the design. Once code exists, the
migrations are the source of truth and this doc should be kept in step with them.

---

## 1. Conventions

| Rule | Detail |
|---|---|
| Primary keys | `id uuid` (`gen_random_uuid()`; switch to `uuidv7()` once production runs PostgreSQL 18) |
| Tenancy | Every business table has `business_id uuid not null`, protected by Postgres **row-level security** (see [SECURITY.md §6](SECURITY.md#6-authorization--tenant-isolation)) |
| Audit columns | `created_at`, `updated_at` (`timestamptz`), `created_by` (user id) |
| Money | `bigint` **paise**, column suffix `_paise`. Never floats |
| Average cost | `numeric(18,4)` paise (weighted average needs fractions of a paisa) |
| Quantities | `numeric(14,3)` (supports kg / litre with 3 decimals) |
| Tax rates | `integer` basis points, suffix `_bps` (18 % = `1800`) |
| Master data | Archived with `archived_at`, never hard-deleted |
| Transactions | **Never deleted or edited once posted.** Corrected through void/reversal/credit note |
| Snapshots | Invoices copy customer name, GSTIN, address, product description, HSN and rate at posting time, so later edits can't change history |
| Enums | `text` with `CHECK` constraints (easier to evolve than Postgres enums) |

---

## 2. Core relationships

```mermaid
erDiagram
    BUSINESSES ||--o{ LOCATIONS : has
    LOCATIONS ||--o{ COUNTERS : has
    PRODUCTS ||--o{ PRODUCT_VARIANTS : has
    PRODUCT_VARIANTS ||--o{ BARCODES : has
    PRODUCT_VARIANTS ||--o{ STOCK_LEVELS : "per location"
    PRODUCT_VARIANTS ||--o{ STOCK_MOVEMENTS : records
    PARTIES ||--o{ SALES_INVOICES : buys
    PARTIES ||--o{ PURCHASE_BILLS : supplies
    SALES_INVOICES ||--o{ SALES_INVOICE_LINES : contains
    SALES_INVOICES ||--o{ CREDIT_NOTES : "returned via"
    ORDERS ||--o| SALES_INVOICES : "invoiced as"
    PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : "settles"
    JOURNAL_ENTRIES ||--o{ JOURNAL_LINES : contains
    ACCOUNTS ||--o{ JOURNAL_LINES : "posted to"
```

Every posted document (invoice, credit note, purchase bill, payment, expense, stock
adjustment) points to **one journal entry** (`journal_entries.source_type/source_id`) and
zero or more **stock movements** (`stock_movements.ref_type/ref_id`).

---

## 3. Tables

### 3.1 Tenancy, staff & security

| Table | Key columns |
|---|---|
| `businesses` | name, legal_name, gstin, state_code, address (jsonb), phone, email, fy_start_month (default 4), gst_scheme (`regular`/`composition`), settings (jsonb) |
| `locations` | business_id, name, type (`store`/`warehouse`), address, state_code, is_active |
| `counters` | business_id, location_id, name, invoice_series_id, device_id, is_active |
| `users` | name, phone, email, password_hash, totp_secret_enc, status, last_login_at |
| `memberships` | business_id, user_id, role_id, pin_hash, status (`invited`/`active`/`deactivated`). A user can belong to several businesses |
| `roles` | business_id, name, permissions (`text[]`), limits (jsonb, e.g. `{"sales.discount": 5}`). Default roles are copied into each business at signup |
| `invites` | business_id, role_id, name, email, token_hash, invited_by, expires_at, accepted_at |
| `membership_locations` | membership_id, location_id (empty = all locations) |
| `devices` | business_id, name, type (`pos`/`admin`), fingerprint_hash, registered_by, revoked_at |
| `sessions` | user_id, business_id, device_id, refresh_token_hash, expires_at, revoked_at, ip, user_agent |
| `cash_sessions` | business_id, counter_id, opened_by, opened_at, opening_float_paise, closed_by, closed_at, expected_cash_paise, counted_cash_paise, denominations (jsonb), variance_paise, status |
| `audit_logs` | business_id, user_id, override_user_id, action, entity_type, entity_id, before (jsonb), after (jsonb), ip, device_id, created_at. **Append-only**: the app's DB role has no UPDATE/DELETE on it |

### 3.2 Catalog

| Table | Key columns |
|---|---|
| `categories` | business_id, parent_id, name, slug, sort_order |
| `units` | business_id, code (`pcs`, `kg`, `ltr`, `box`), name, allows_decimals |
| `tax_rates` | business_id, name, rate_bps, cess_bps, effective_from, effective_to |
| `products` | business_id, category_id, name, brand, hsn_code, tax_rate_id, unit_id, description, is_online, slug, archived_at |
| `product_variants` | business_id, product_id, sku, option_values (jsonb, e.g. `{"size":"M"}`), mrp_paise, price_paise, online_price_paise (nullable), price_includes_tax (default true), reorder_level, archived_at. `UNIQUE(business_id, sku)` |
| `barcodes` | business_id, variant_id, code, symbology (`ean13`/`upca`/`code128`), is_internal, is_primary. `UNIQUE(business_id, code)` |
| `barcode_sequences` | business_id, prefix, next_value (allocated with `SELECT … FOR UPDATE`) |
| `product_images` | business_id, product_id, storage_key, sort_order, alt_text |
| `price_history` | business_id, variant_id, field, old_paise, new_paise, changed_by, changed_at |
| `unit_conversions` *(P3)* | business_id, product_id, from_unit_id, factor (e.g. 1 box = 12 pcs) |

### 3.3 Inventory

| Table | Key columns |
|---|---|
| `stock_levels` | business_id, variant_id, location_id, on_hand, reserved, avg_cost_paise, last_movement_at. `PRIMARY KEY(variant_id, location_id)`. A cache of the movements, updated in the same transaction |
| `stock_movements` | business_id, variant_id, location_id, qty (signed), type, unit_cost_paise, ref_type, ref_id, ref_line_id, reason, created_by, created_at. Index `(variant_id, location_id, created_at)` |
| *(reservations)* | No separate table: an order's lines are reserved while it's `pending_payment`, `placed` or `payment_review`; `stock_levels.reserved` is updated in the same transaction |
| `stock_counts` | business_id, location_id, scope (jsonb), status (`draft`/`counting`/`review`/`posted`), started_by, posted_by, posted_at |
| `stock_count_lines` | count_id, variant_id, system_qty_at_count, counted_qty, counted_at, counted_by |

Movement types and their effects are defined in [INVENTORY.md §2](INVENTORY.md#2-movement-types).

### 3.4 Parties

| Table | Key columns |
|---|---|
| `parties` | business_id, type (`customer`/`supplier`/`both`), name, phone, email, gstin, state_code, billing_address, shipping_addresses (jsonb), credit_limit_paise, opening_balance_paise, archived_at. Partial unique index on `(business_id, phone)` |
| `customer_accounts` | business_id, party_id, phone, verified_at (storefront login identity) |

### 3.5 Sales

| Table | Key columns |
|---|---|
| `invoice_series` | business_id, doc_type (`invoice`/`credit_note`/`bill_of_supply`), prefix (e.g. `C1/2627/`), fy, next_number. Locked `FOR UPDATE` when allocating, so numbers have no gaps |
| `sales_invoices` | business_id, location_id, counter_id, cash_session_id, series_id, number, invoice_date, channel (`pos`/`online`), party_id, customer_snapshot (jsonb), place_of_supply_state, subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, cess_paise, round_off_paise, total_paise, paid_paise, balance_paise, status (`posted`/`void`), void_reason, voided_by, order_id, idempotency_key. `UNIQUE(business_id, series_id, number)` |
| `sales_invoice_lines` | invoice_id, variant_id, description, hsn_code, qty, unit, mrp_paise, unit_price_paise, discount_paise, taxable_paise, tax_rate_bps, cgst_paise, sgst_paise, igst_paise, cess_paise, total_paise, unit_cost_paise (weighted average at sale time, for COGS) |
| `held_bills` | business_id, counter_id, user_id, cart (jsonb), label, created_at |
| `credit_notes` | business_id, series_id, number, note_date, invoice_id, party_id, reason, totals (same columns as invoice), refund_mode (`cash`/`original`/`store_credit`), status |
| `credit_note_lines` | credit_note_id, invoice_line_id, qty, restock (bool), amounts. Returned qty per invoice line ≤ sold qty (checked in a transaction) |

### 3.6 Online store

| Table | Key columns |
|---|---|
| `carts` | business_id, customer_account_id, session_token_hash, items (jsonb), expires_at |
| `orders` | business_id, number, customer_account_id, party_id, status, fulfilment_type (`pickup`/`local_delivery`/`courier`), shipping_address (jsonb), place_of_supply_state, items_total_paise, shipping_paise, total_paise, payment_method (`razorpay`/`cod`), payment_status, razorpay_order_id, invoice_id, tracking (jsonb), placed_at, cancelled_at, cancel_reason |
| `order_lines` | order_id, variant_id, qty, unit_price_paise, tax_rate_bps, total_paise |
| `order_events` | order_id, from_status, to_status, actor_type, actor_id, note, created_at |

### 3.7 Purchasing

| Table | Key columns |
|---|---|
| `purchase_bills` | business_id, location_id, party_id, supplier_invoice_no, bill_date, due_date, place_of_supply_state, taxable_paise, cgst/sgst/igst/cess_paise, total_paise, paid_paise, status (`draft`/`posted`/`cancelled`), attachment_key. `UNIQUE(business_id, party_id, supplier_invoice_no)` |
| `purchase_bill_lines` | bill_id, variant_id, qty, unit_cost_paise, discount_paise, tax_rate_bps, taxes, total_paise |
| `purchase_returns` + lines *(P3)* | bill_id, party_id, return_date, reason, amounts |

### 3.8 Payments

| Table | Key columns |
|---|---|
| `payments` | business_id, direction (`in`/`out`), method (`cash`/`upi`/`card`/`bank_transfer`/`razorpay`/`cheque`/`store_credit`), amount_paise, account_id, party_id, cash_session_id, external_ref (UTR, Razorpay payment id, card approval code), status (`pending`/`succeeded`/`failed`), received_at, idempotency_key |
| `payment_allocations` | payment_id, document_type, document_id, amount_paise. One payment can settle several invoices |
| `refunds` | business_id, payment_id, credit_note_id, order_id, amount_paise, method, external_ref, status |
| `gateway_events` | provider, event_id, event_type, payload (jsonb), signature_valid, received_at, processed_at, error. `UNIQUE(provider, event_id)` makes webhooks idempotent |
| `upi_qr_requests` | business_id, counter_id, amount_paise, provider_qr_id, status (`open`/`paid`/`closed`), payment_id, expires_at |
| `settlements` | business_id, provider_settlement_id, amount_paise, fees_paise, tax_on_fees_paise, utr, settled_at, reconciled_at |

### 3.9 Accounting

| Table | Key columns |
|---|---|
| `accounts` | business_id, code, name, type (`asset`/`liability`/`equity`/`income`/`expense`), subtype (`cash`/`bank`/`receivable`/`payable`/`inventory`/`tax`/`clearing`/…), parent_id, is_system, archived_at. `UNIQUE(business_id, code)` |
| `journal_entries` | business_id, number, entry_date, source_type, source_id, narration, reversal_of, created_by, created_at |
| `journal_lines` | entry_id, business_id, account_id, party_id, debit_paise, credit_paise. `CHECK (debit_paise >= 0 AND credit_paise >= 0 AND (debit_paise = 0) <> (credit_paise = 0))` |
| `expenses` | business_id, expense_date, account_id (expense account), amount_paise, gst amounts, paid_from_account_id, party_id, bill_no, attachment_key, notes, journal_entry_id |
| `period_locks` | business_id, locked_until (date), locked_by, locked_at |

**Balanced-entry guarantee:** a `DEFERRABLE INITIALLY DEFERRED` constraint trigger on
`journal_lines` checks `SUM(debit) = SUM(credit)` per entry at commit. A bug in the app
can't commit an unbalanced entry.

### 3.10 Platform

| Table | Key columns |
|---|---|
| `idempotency_keys` | business_id, key, request_hash, response (jsonb), status_code, created_at (kept ≥ 7 days) |
| `outbox_events` | business_id, type, payload, created_at, processed_at (transactional outbox for async work) |
| `notifications` | business_id, user_id, type, payload, read_at |
| `outbound_messages` | business_id, channel (`whatsapp`/`sms`/`email`), recipient, template, payload, status, provider_ref, attempts, last_error |

---

## 4. Integrity checks (nightly job)

Each check alerts the owner/developer on failure. All of them should return **zero rows**.

1. `stock_levels.on_hand` ≠ `SUM(stock_movements.qty)` for the same variant and location
2. Journal entries where total debits ≠ total credits (defence in depth)
3. Invoices whose header totals ≠ the sum of their lines
4. Payments whose allocations exceed the payment amount
5. Posted documents with no journal entry
6. Accounts-receivable control balance ≠ the sum of customer balances
7. Gaps in invoice numbers within a series (should be impossible; voided numbers stay used)
8. Reservations still `active` past `expires_at` (the expiry job is stuck)
