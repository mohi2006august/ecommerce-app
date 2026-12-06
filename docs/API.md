# API design

One JSON API serves the POS, back office and storefront. This doc is the design. The routes in
`apps/api/src/modules/*.ts` are the source of truth (there's no generated OpenAPI spec yet).

> **Where the built API differs from this design**
> - Counters and devices: `POST /counters`, `POST /counters/{id}/register-device` (sets the device
>   cookie), `GET /device`, `POST /me/pin`; shift cash in/out is `POST /cash-sessions/{id}/movements`.
> - Party payments (customer dues, supplier payments): `POST /parties/{id}/payments`.
> - Accounting: `POST /accounting/opening-balances`, `POST /period-lock`, `POST /settlements/sync`.
> - Scan lookup: `GET /variants/lookup?code=` (barcode or SKU). Bulk import takes JSON rows at
>   `POST /products/bulk`; the frontend parses CSV/Excel and renders labels and receipts.
> - Reports: `/reports/{trial-balance, pnl, balance-sheet, ledger, ageing, sales, profit-by-item,
>   stock-valuation, gst, exceptions}`, with `?format=csv` on the tabular ones.
> - Not built yet: the SSE `/events` stream (the POS polls `GET /pos/upi-qr/{id}`), invoice PDFs and
>   `/send`, delivery quotes, and customer-initiated return requests (staff create returns).

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Base paths | `/api/v1` (staff apps), `/store/v1/{shop}` (public storefront; `{shop}` is the business slug), `/webhooks/*` (providers) |
| Format | JSON, UTF-8. `snake_case` field names |
| Auth (staff) | Server-side session in an HttpOnly, Secure, SameSite cookie; 30 min idle, 12 h max ([D-014](DECISIONS.md)). **No tokens in localStorage** |
| Auth (customers) | Separate cookie scope for the storefront, phone-OTP login |
| Tenant | Comes from the session's membership, **never from the request body or URL** |
| IDs | UUIDs |
| Money | Integer paise in fields ending `_paise` (e.g. `"total_paise": 118000` = ₹1,180.00) |
| Quantities | Decimal **strings** (`"qty": "1.250"`) to avoid float errors |
| Dates | Timestamps in ISO 8601 UTC. Business dates as `YYYY-MM-DD` in IST |
| Pagination | Cursor based: `?limit=50&cursor=…` → `{ "data": [...], "next_cursor": "…" }` |
| Filtering | `?q=` text search, `?status=`, `?from=&to=`, `?sort=-created_at` |
| Versioning | Breaking changes go to `/api/v2`; additive changes don't |

### 1.1 Errors

[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details (`application/problem+json`):

```json
{
  "type": "https://docs.example.in/errors/stock-insufficient",
  "title": "Not enough stock",
  "status": 409,
  "code": "STOCK_INSUFFICIENT",
  "detail": "Only 2 left of 'Cotton T-shirt / M'",
  "errors": [{ "field": "lines[0].qty", "message": "max 2" }]
}
```

Main error codes: `VALIDATION_FAILED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`,
`OVERRIDE_REQUIRED`, `STOCK_INSUFFICIENT`, `CREDIT_LIMIT_EXCEEDED`, `PERIOD_LOCKED`,
`IDEMPOTENCY_CONFLICT`, `VERSION_CONFLICT`, `NOT_FOUND`, `RATE_LIMITED`.

### 1.2 Idempotency (required for money and stock)

Every `POST` that creates an invoice, payment, refund, credit note, stock adjustment or order
**must** carry an `Idempotency-Key` header (a UUID the client generates once per action, e.g.
when the cart is created).

- Same key + same body → the original response is replayed. No duplicate bill.
- Same key + different body → `422 IDEMPOTENCY_CONFLICT`.
- Keys are kept for at least 7 days.

This is what lets the POS retry safely after a network drop.

### 1.3 Concurrency on master data

Product and price updates use `ETag` / `If-Match`. A stale write gets `412 VERSION_CONFLICT`
instead of silently overwriting someone else's change.

### 1.4 Manager override

1. The API returns `403 OVERRIDE_REQUIRED` with the permission and limit that were exceeded.
2. The POS asks for a manager PIN → `POST /api/v1/auth/override`, which returns a token scoped
   to that one action and amount, valid for 60 seconds.
3. The POS retries with `X-Override-Token`. Both users go into the audit log.

### 1.5 Realtime

`GET /api/v1/events` is a Server-Sent Events stream for staff apps: UPI payment confirmed,
new online order, stock alert. It carries notifications only; clients refetch the data.

### 1.6 Rate limits

Stricter limits on login, PIN, OTP, override and checkout endpoints. See
[SECURITY.md §9](SECURITY.md#9-web-application-controls).

---

## 2. Staff API (`/api/v1`)

Permissions are defined in [STAFF_AND_PERMISSIONS.md](STAFF_AND_PERMISSIONS.md).

### 2.1 Auth & session

| Method | Path | Purpose | Permission |
|---|---|---|---|
| POST | `/auth/login` | Phone/email + password | public |
| POST | `/auth/totp/verify` | Second factor | partial session |
| POST | `/auth/signup` | Owner creates a business (admin signup) | public |
| POST | `/staff/invites/accept` | Employee signup from an invite link | public |
| POST | `/auth/logout` | End session | session |
| POST | `/auth/pin` | Switch cashier on a registered counter | registered device |
| POST | `/auth/override` | Manager PIN → one-time override token | registered device |
| POST | `/auth/password/forgot`, `/auth/password/reset` | Password reset | public |
| GET | `/me` | Current user, business, permissions | session |

### 2.2 Staff, devices, shifts, audit

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET, POST | `/staff` | List / invite staff | `staff.manage` |
| PATCH | `/staff/{id}` | Change role, locations, PIN reset | `staff.manage` |
| POST | `/staff/{id}/deactivate` | Deactivate and revoke sessions | `staff.manage` |
| GET, POST, PATCH | `/roles` | Manage roles | `roles.manage` |
| GET | `/permissions` | Permission catalog | session |
| POST | `/devices` | Register a counter device | `devices.manage` |
| DELETE | `/devices/{id}` | Revoke device | `devices.manage` |
| POST | `/cash-sessions` | Open shift with float | `shift.open_close` |
| POST | `/cash-sessions/{id}/cash-movements` | Cash in / out | `cash.in_out` |
| POST | `/cash-sessions/{id}/close` | Close with counted cash | `shift.open_close` |
| GET | `/cash-sessions/{id}/report` | X / Z report | `shift.open_close` |
| GET | `/audit-logs` | Filterable audit log | `audit.view` |

### 2.3 Catalog

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET, POST | `/products` | List / create | `products.view` / `products.create` |
| GET, PATCH | `/products/{id}` | Read / edit (with `If-Match`) | `products.view` / `products.edit` |
| POST | `/products/{id}/archive` | Archive | `products.archive` |
| POST | `/products/import` | CSV/Excel import (async job) | `products.import` |
| GET | `/products/export` | Export | `data.export` |
| GET | `/variants/lookup?barcode=` | Scan lookup (hot path, < 50 ms) | `sales.create` |
| POST | `/barcodes/generate` | Allocate internal EAN-13s | `products.edit` |
| POST | `/labels` | Label PDF for variants × quantities | `barcodes.print` |
| POST | `/products/{id}/images` | Get a signed upload URL | `products.edit` |
| GET, POST, PATCH | `/categories`, `/units`, `/tax-rates` | Masters | `products.edit` |

### 2.4 Inventory

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET | `/stock?location_id=&q=&low=true` | Stock levels | `stock.view` |
| GET | `/stock/{variant_id}/movements` | Movement history | `stock.view` |
| POST | `/stock-adjustments` | Adjust with reason (idempotent) | `stock.adjust` |
| POST | `/stock-counts` | Start a count | `stock.count` |
| PUT | `/stock-counts/{id}/lines` | Submit counted quantities | `stock.count` |
| POST | `/stock-counts/{id}/post` | Post variances | `stock.count_post` |

### 2.5 Purchasing

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET, POST | `/purchase-bills` | List / create draft | `purchases.create` |
| POST | `/purchase-bills/{id}/post` | Post: stock in, cost update, journal | `purchases.post` |
| POST | `/purchase-bills/{id}/cancel` | Cancel (reversal) | `purchases.post` |
| POST | `/purchase-returns` | Return to supplier | `purchases.post` |

### 2.6 Sales & POS

| Method | Path | Purpose | Permission |
|---|---|---|---|
| POST | `/pos/invoices` | Create + post a bill with tenders in **one call** (idempotent) | `sales.create` |
| GET | `/invoices`, `/invoices/{id}` | List / read | `sales.view` |
| GET | `/invoices/{id}/pdf` | A4 / receipt PDF | `sales.view` |
| POST | `/invoices/{id}/void` | Void within the shift | `sales.void` |
| POST | `/invoices/{id}/send` | WhatsApp / SMS / email | `sales.view` |
| GET, POST, DELETE | `/held-bills` | Park / recall | `sales.create` |
| POST | `/credit-notes` | Return against an invoice (idempotent) | `returns.create` |
| POST | `/exchanges` | Return + new sale in one transaction | `returns.create` |

Example: `POST /api/v1/pos/invoices`

```json
{
  "counter_id": "…",
  "party_id": null,
  "lines": [
    { "variant_id": "…", "qty": "2", "unit_price_paise": 59000, "discount_paise": 0 }
  ],
  "bill_discount_paise": 0,
  "tenders": [
    { "method": "cash", "amount_paise": 100000 },
    { "method": "upi", "amount_paise": 18000, "upi_qr_request_id": "…" }
  ]
}
```

The server re-prices every line from the database, checks limits and permissions,
calculates tax, and returns the posted invoice with its number. The client's totals are
never trusted.

### 2.7 Payments

| Method | Path | Purpose | Permission |
|---|---|---|---|
| POST | `/payments` | Receive from / pay to a party (idempotent) | `payments.receive` / `payments.make` |
| GET | `/payments` | List | `payments.receive` |
| POST | `/refunds` | Refund (Razorpay or cash) | `orders.refund` / `returns.refund_cash` |
| POST | `/pos/upi-qr` | Create dynamic UPI QR for an amount | `sales.create` |
| POST | `/pos/upi-qr/{id}/close` | Cancel an unpaid QR | `sales.create` |
| GET | `/settlements` | Razorpay settlements | `accounting.view` |
| POST | `/settlements/{id}/reconcile` | Match and post | `accounting.manage` |

### 2.8 Parties

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET, POST | `/parties` | List / create | `parties.view` / `parties.edit` |
| GET, PATCH | `/parties/{id}` | Read / edit | `parties.view` / `parties.edit` |
| GET | `/parties/{id}/ledger?from=&to=` | Ledger with running balance | `parties.view` |
| GET | `/parties/{id}/statement.pdf` | Shareable statement | `parties.view` |

### 2.9 Online orders (staff side)

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET | `/orders` | Order queue | `orders.view` |
| POST | `/orders/{id}/pack` | Verify items, generate invoice, stock out | `orders.fulfil` |
| POST | `/orders/{id}/ship` | Mark shipped / ready for pickup | `orders.fulfil` |
| POST | `/orders/{id}/complete` | Delivered / collected | `orders.fulfil` |
| POST | `/orders/{id}/cancel` | Cancel (+ refund if paid) | `orders.cancel` |

### 2.10 Accounting & reports

| Method | Path | Purpose | Permission |
|---|---|---|---|
| GET, POST | `/accounts` | Chart of accounts | `accounting.view` / `accounting.manage` |
| GET | `/journal-entries` | Day book | `accounting.view` |
| POST | `/journal-entries` | Manual journal | `accounting.manual_journal` |
| GET, POST | `/expenses` | Expenses | `expenses.create` |
| POST | `/transfers` | Cash ↔ bank | `accounting.manage` |
| POST | `/period-locks` | Lock a period | `accounting.period_lock` |
| GET | `/reports/pnl`, `/reports/balance-sheet`, `/reports/trial-balance` | Financial statements | `reports.profit` |
| GET | `/reports/cash-book`, `/reports/bank-book`, `/reports/ageing` | Books | `accounting.view` |
| GET | `/reports/gst/gstr1`, `/reports/gst/gstr3b`, `/reports/gst/hsn` | GST | `reports.gst` |
| GET | `/reports/sales`, `/reports/stock-valuation`, `/reports/exceptions` | Operations | `reports.sales` / `stock.view_cost` / `audit.view` |
| GET | `/dashboard/today` | Today's numbers | `reports.sales` |

---

## 3. Storefront API (`/store/v1`)

Public, cached where possible, heavily rate-limited. It only ever exposes products marked
online, and never cost prices or internal stock numbers beyond "in stock / only N left".

| Method | Path | Purpose |
|---|---|---|
| GET | `/products`, `/products/{slug}`, `/categories`, `/search?q=` | Catalog |
| GET, POST, PATCH | `/cart` | Server-side cart (cookie) |
| POST | `/auth/otp/request`, `/auth/otp/verify` | Phone OTP login |
| GET | `/delivery/quote?pincode=` | Serviceability and fee |
| POST | `/checkout` | Create order + stock reservation + Razorpay order (idempotent) |
| POST | `/checkout/confirm` | Client callback after payment (**UX only**; the webhook decides) |
| GET | `/orders`, `/orders/{id}` | Customer's orders |
| GET | `/orders/{id}/invoice.pdf` | Invoice download |
| POST | `/orders/{id}/cancel`, `/orders/{id}/return-request` | Self-service |

## 4. Webhooks (`/webhooks`)

| Method | Path | Purpose |
|---|---|---|
| POST | `/webhooks/razorpay` | Signature-verified, idempotent; see [PAYMENTS.md §5](PAYMENTS.md#5-webhooks) |
| POST | `/webhooks/messaging` | Delivery status from the WhatsApp/SMS provider |
