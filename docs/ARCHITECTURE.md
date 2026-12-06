# Retail OS — Architecture (draft v0.1)

One system that runs a shop end to end: billing counter (POS) with barcode scanning,
an online store with Razorpay, stock, staff, and basic accounting.

> Status: discussion draft. Open questions at the bottom change parts of this design.
> Until they're answered, the docs follow the working assumptions in
> [REQUIREMENTS.md §2](REQUIREMENTS.md#2-assumptions).

This is the overview. Each area has its own detailed doc:
[Requirements](REQUIREMENTS.md) · [Roadmap](ROADMAP.md) · [Data model](DATA_MODEL.md) ·
[API](API.md) · [Inventory](INVENTORY.md) · [POS](POS.md) · [Accounting](ACCOUNTING.md) ·
[Payments](PAYMENTS.md) · [Online store](ONLINE_STORE.md) · [GST](GST.md) ·
[Staff & permissions](STAFF_AND_PERMISSIONS.md) · [Security](SECURITY.md) ·
[Development](DEVELOPMENT.md) · [Deployment](DEPLOYMENT.md) · [Decisions](DECISIONS.md) ·
[Glossary](GLOSSARY.md)

---

## 1. The big idea (read this first)

Everything in the feature list collapses onto **two ledgers**:

| Ledger | What it records | Features it gives you "for free" |
|---|---|---|
| **Stock ledger** | Every unit that moves in or out (purchase, sale, return, damage, transfer, adjustment) | Real-time stock, low-stock alerts, POS + online store always in sync, stock valuation |
| **Accounting journal** (double-entry) | Every rupee that moves (sale, purchase, payment, expense, refund) | Profit & loss, balance sheet, party ledger, cash & bank book, GST summaries |

Every module (POS, online store, purchases, returns, expenses) is just a different
*front door* that writes to these two ledgers **inside one database transaction**.
Reports only read them.

Consequences:

- **"Sync products with inventory" needs no sync.** The online store and the POS read the
  same product and stock tables. There's one source of truth, so there's nothing to copy.
- **P&L, balance sheet, party ledger, and cash & bank aren't four features.** They're four
  reports over one journal. Users never type debits and credits; the system posts them.
- Stock is **never an editable number**. To change it you record *why* (adjustment,
  damage, count correction), and that becomes a movement row. This is what makes stock
  numbers trustworthy and auditable.

---

## 2. Modules ("regions")

A **modular monolith**: one backend app, one PostgreSQL database, split into modules
with strict boundaries. A module owns its tables; other modules call its service, never
its tables. Microservices would be overkill here and make the two-ledger transaction
much harder.

| # | Module | Owns | Your features covered |
|---|---|---|---|
| 1 | **Identity & Staff** | users, roles, permissions, locations, audit log, cashier shifts | Staff management, multi-user access, staff permissions |
| 2 | **Catalog** | products, variants, categories, units, tax rates, barcodes, images | Adding / editing / removing products, barcode generation, share products online |
| 3 | **Inventory** | stock levels, stock movements, reservations, reorder levels | Real-time stock, low-stock alerts, sync with online store |
| 4 | **Purchasing** *(missing from list — needed)* | supplier bills, purchase returns | Stock-in with cost price (needed for profit) |
| 5 | **Sales / POS** | sales invoices, invoice series, returns (credit notes), exchanges | Quick billing counter, barcode checkout, returns & exchange |
| 6 | **Online Store** | storefront, carts, online orders, fulfilment status | Online store, share products |
| 7 | **Payments** | payments in/out, tenders, Razorpay orders/webhooks/refunds | Razorpay, cash/UPI/card/credit at counter |
| 8 | **Parties** | customers, suppliers, credit limits | Credit/debit customer management, party ledger |
| 9 | **Accounting** | chart of accounts, journal entries, expenses, cash & bank accounts | Basic accounting, expenses, cash & bank, P&L, balance sheet |
| 10 | **Reports** | read-only queries, dashboards | All reports |
| 11 | **Notifications & Jobs** | background jobs, alerts, WhatsApp/SMS/email | Low-stock alerts, payment reminders, receipts |

### Feature → module map (your original list)

| Feature | Module(s) |
|---|---|
| Payment gateway – Razorpay | Payments, Online Store |
| Online store / share products online | Online Store, Catalog |
| Barcode scanning for checkout | Sales/POS (+ Catalog lookup) |
| Barcode generation | Catalog |
| Billing / POS / quick billing counter | Sales/POS |
| Stock management (add/remove/edit products) | Catalog, Inventory |
| Real-time stock, low-stock alerts | Inventory, Notifications |
| Sync products with inventory | *Free* — shared catalog + stock ledger |
| Credit/debit customers, party ledger | Parties, Accounting |
| Returns & exchanges | Sales/POS, Inventory, Payments |
| P&L, balance sheet, expenses, cash & bank | Accounting, Reports |
| Staff, multi-user, permissions | Identity & Staff |

---

## 3. System overview

```
             Customers                    Cashier / counter                Owner / staff
                │                               │                                │
     ┌──────────▼─────────┐        ┌────────────▼───────────┐        ┌───────────▼──────────┐
     │  Online store      │        │  POS (PWA)             │        │  Back office (web)   │
     │  Next.js, SSR/SEO  │        │  scanner + printer     │        │  stock, accounts,    │
     │  product share links│       │  keyboard-first        │        │  staff, reports      │
     └──────────┬─────────┘        └────────────┬───────────┘        └───────────┬──────────┘
                └──────────────────────┬────────┴────────────────────────────────┘
                                       │ HTTPS / JSON API
             ┌─────────────────────────▼─────────────────────────────┐
             │                API  (modular monolith)                │
             │  Identity · Catalog · Inventory · Purchasing · Sales  │
             │  Online store · Payments · Parties · Accounting       │
             │  Reports · Notifications                              │
             │  ┌─────────────────────────────────────────────────┐  │
             │  │ Posting core:  stock ledger  +  journal         │  │
             │  └─────────────────────────────────────────────────┘  │
             └───────┬───────────────────┬──────────────────┬────────┘
                     │                   │                  │
              PostgreSQL          Redis + workers      Object storage
              (all data)          (jobs, alerts)       (product images)

   External:  Razorpay (checkout, webhooks, refunds, UPI QR) · WhatsApp/SMS/email provider
```

Three front-ends, one API:

1. **Online store** — Next.js for server-rendered, SEO-friendly product pages and rich
   link previews when a product is shared on WhatsApp/Instagram.
2. **POS** — installable PWA on the billing PC/tablet. Full-screen, keyboard-first,
   always-focused scan box. Talks to receipt printer and cash drawer.
3. **Back office** — products, stock, purchases, parties, expenses, reports, staff.
   (POS and back office can be one React app with two layouts.)

---

## 4. Key flows

### 4.1 Counter sale (POS)

1. Cashier scans → `barcode → variant` lookup (unique per business) → line added.
2. Discounts checked against the cashier's permission (e.g. max 10 %); above that needs a
   **manager PIN override** (logged in the audit log).
3. Tender: cash / UPI (dynamic QR) / card (external machine, just recorded) /
   credit (udhaar → party ledger) / split.
4. **One DB transaction** commits:
   - invoice + lines (number from a gap-free series per financial year, per counter)
   - stock movements `SALE_OUT` (−qty) and updated stock levels
   - journal entry (see 4.4)
   - payment rows
5. After commit (async): print receipt, send WhatsApp e-receipt, check low-stock threshold.

### 4.2 Online order (Razorpay)

> Full detail: [PAYMENTS.md](PAYMENTS.md) and [ONLINE_STORE.md](ONLINE_STORE.md).

```mermaid
sequenceDiagram
    participant C as Customer
    participant S as Storefront
    participant API
    participant R as Razorpay
    C->>S: Checkout
    S->>API: Create order (cart)
    API->>API: Price from DB, reserve stock (15 min hold)
    API->>R: Create Razorpay order (server-side amount)
    API-->>S: razorpay_order_id
    S->>R: Razorpay Checkout
    R-->>API: Webhook payment.captured
    API->>API: Verify HMAC signature, dedupe event id
    API->>API: Record payment as customer advance, keep stock reserved
    API-->>C: Confirmation (email/WhatsApp)
    Note over API: Later, when staff pack the order
    API->>API: Invoice via SAME sales service as POS → stock out, post journal
```

Rules:
- **Amount always comes from the server**, never from the browser.
- **Webhook is the source of truth**; the browser success callback is only for UX.
- Webhooks are **idempotent** (store Razorpay event IDs; ignore repeats).
- A job releases unpaid reservations after expiry.
- **Available = on hand − reserved.** Online can never oversell; the stock update uses a
  conditional `UPDATE … WHERE on_hand - reserved >= qty` (or row lock).
- POS may optionally **allow negative stock** (the item is physically in the customer's
  hand, so the data is what's wrong). That gets flagged for a stock count. Online never
  allows negative stock.

### 4.3 Returns & exchanges

- A return references the **original invoice line**, and you can't return more than was sold.
- It creates a **credit note** (invoices are never edited or deleted, only reversed).
- Stock comes back as `RETURN_IN` (resellable) or goes to `DAMAGED`.
- Refund options: cash, original method (Razorpay Refund API for online), or **store
  credit** (credit balance on the customer's party ledger).
- **Exchange = return + new sale in one transaction**; you collect or refund only the difference.

### 4.4 Automatic journal postings (examples)

> Full chart of accounts and every posting rule: [ACCOUNTING.md](ACCOUNTING.md).

| Event | Debit | Credit |
|---|---|---|
| Sale ₹1,180 (₹1,000 + 18 % GST), paid by UPI | Bank / UPI 1,180 | Sales 1,000 · GST output 180 |
| …and its cost (avg cost ₹700) | Cost of goods sold 700 | Inventory 700 |
| Same sale on credit to Ravi | Receivable – Ravi 1,180 | Sales 1,000 · GST output 180 |
| Ravi pays ₹500 cash later | Cash 500 | Receivable – Ravi 500 |
| Online order paid via Razorpay (before packing) | Razorpay clearing | Customer advances |
| …same order packed → invoice posted | Customer advances | Sales · GST output |
| Purchase bill from supplier | Inventory · GST input | Payable – Supplier |
| Shop rent paid from bank | Rent expense | Bank |
| Razorpay settlement | Bank (net) · Gateway fees | Razorpay clearing |

The P&L is income minus expense accounts. The balance sheet is assets, liabilities and
equity. Party ledger = journal lines filtered by party. Cash & bank book = journal lines
on cash/bank accounts.

**The posting engine must run from Phase 1**, even before the reports exist.
Back-filling journals later from old invoices is painful and error-prone.

---

## 5. Barcodes

> Full detail: [POS.md](POS.md) (scanning, printing, §11 barcode generation and labels).

**Scanning**
- USB/Bluetooth scanners act as a **keyboard**: they type the code and press Enter.
  The POS keeps a focused scan input and treats a fast keystroke burst plus Enter as a scan.
  No driver integration needed.
- Phone/tablet: camera scanning (browser `BarcodeDetector` API, ZXing fallback).
- A variant can have **multiple barcodes** (manufacturer EAN + your own).
- Later: weighing-scale barcodes (price/weight embedded) for loose items.

**Generation**
- Products without a manufacturer barcode get an **internal EAN-13 in the 200–299
  prefix range** (reserved for in-store use, so it won't clash with real products), or Code 128.
- Rendered with `bwip-js`; printed as **label sheets / thermal labels (e.g. 50×25 mm)**.
- "Print labels for this purchase bill" prints exactly the quantity received.

**Printing receipts**
- 58/80 mm thermal printers (ESC/POS). Start with browser print and a receipt CSS layout.
  Move to a small local print agent (e.g. QZ Tray) later for silent printing and cash-drawer kick.

---

## 6. Staff, roles & permissions

> Full permission catalog and default role matrix: [STAFF_AND_PERMISSIONS.md](STAFF_AND_PERMISSIONS.md).

- **Role templates:** Owner, Manager, Cashier, Inventory staff, Accountant. The owner can clone and edit them.
- **Permissions are strings**, checked in the API (never only in the UI):
  `sales.create`, `sales.discount.max_pct`, `sales.void`, `returns.create`,
  `products.edit_price`, `stock.adjust`, `purchases.create`, `reports.profit.view`,
  `accounting.manage`, `staff.manage`.
- **Location scoping:** a user works only in the stores/counters assigned to them.
- **Manager override:** a cashier action above their limit asks for a manager PIN at the counter.
- **Audit log:** who, what, when, before/after for voids, discounts, price edits, stock
  adjustments, refunds, and permission changes.
- **Cashier shifts:** open with a cash float, close with a counted amount. The system shows
  expected vs. counted and records the variance. This feeds cash management.

---

## 7. Data model (core tables)

> Every table and column: [DATA_MODEL.md](DATA_MODEL.md).

```
Tenancy & staff   businesses, locations, users, roles, role_permissions,
                  user_locations, cash_sessions, audit_logs
Catalog           categories, products, product_variants (sku, mrp, price, hsn, tax_rate_id),
                  barcodes, units, tax_rates, product_images
Inventory         stock_levels (variant × location: on_hand, reserved, avg_cost, reorder_level)
                  stock_movements (variant, location, qty ±, type, unit_cost, ref_type, ref_id)
                  stock_reservations
Parties           parties (customer | supplier | both, credit_limit, gstin)
Sales             invoice_series, sales_invoices, sales_invoice_lines,
                  credit_notes, credit_note_lines
Online            carts, orders, order_lines
Purchasing        purchase_bills, purchase_bill_lines
Payments          payments (in/out, method, account_id, party_id, ref), gateway_events
Accounting        accounts (chart of accounts), journal_entries, journal_lines
                  (account, party?, debit, credit), expenses, expense_categories
```

Conventions:
- **Money in integer paise** (`bigint`), never floats. Quantities as `numeric` (for kg/litre items).
- `business_id` on **every** row, even if you start with one shop (see open question 1).
- Finalized documents are **immutable**. Corrections happen through credit notes,
  reversals or adjustments.
- Costing method: **weighted average cost**, updated on each purchase. Simple and good for retail.

---

## 8. Recommended tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript everywhere** | Shared types/validation between POS, store and API |
| API | **Fastify** on Node 24 (runs TypeScript directly) | Small, fast, built-in schema validation ([D-013](DECISIONS.md)) |
| Database | **PostgreSQL** | Transactions, row locks, constraints. Accounting needs these. |
| Data access | `pg` + plain SQL migrations | The ledger needs locks, RLS and triggers, which are plain SQL anyway |
| Jobs | In-process timers now; a worker (Redis + BullMQ) when scaling out | Reservation expiry, missed-webhook sweep, cleanup ([D-015](DECISIONS.md)) |
| Storefront | **Next.js** | SSR/SEO, share-link previews |
| POS + back office | React (Vite) PWA | Installable, fast, keyboard-first |
| Images | S3-compatible storage + CDN | Product photos |
| Hosting | India region (e.g. Mumbai) | Low latency for counter billing |
| Repo | pnpm monorepo (Turborepo) | One repo, shared packages |

Proposed folder layout:

```
ecom/
  apps/
    api/            Fastify modular monolith
      src/core/     db, auth, http, permissions, posting (stock ledger + journal)
      src/modules/  identity  customers  catalog  inventory  orders  payments
                    (later: purchasing  sales  parties  accounting  reports  notifications)
      migrations/   numbered .sql files
    admin/          React PWA: back office + POS screens
    storefront/     Next.js online store
  packages/
    shared/         types, zod schemas, money & GST helpers
  docs/             design docs (index in the root README.md)
```

(If you're more comfortable in Python, Django + DRF is an equally good backend choice.
The architecture stays the same.)

---

## 9. Build phases

> Deliverables and exit criteria per phase: [ROADMAP.md](ROADMAP.md).

| Phase | Scope | Outcome |
|---|---|---|
| **1. Counter in a box** | Staff & roles, catalog, barcode generation + labels, stock ledger, purchases (stock-in), POS billing with scanning, cash/UPI/card, receipts, customers, **journal posting running underneath** | You can run the shop counter |
| **2. Online store** | Storefront, cart, Razorpay checkout + webhooks, reservations, order fulfilment, share links | Same stock sells online |
| **3. Credit & returns** | Party ledger, credit sales, payments in/out, returns & exchanges, credit notes, cashier shifts, low-stock alerts | Udhaar and returns handled |
| **4. Accounting reports** | Expenses, cash & bank, P&L, balance sheet, GST summaries, Razorpay settlement reconciliation | Owner sees the money |
| **5. Grow** | Multi-location transfers, offline POS, owner mobile app, WhatsApp reminders, purchase suggestions | Scale |

---

## 10. Gaps I'm adding to your list

1. **Purchases / supplier bills.** Without stock-in at a cost price there's no profit
   number and no supplier ledger.
2. **GST.** HSN codes, CGST+SGST (same state) vs IGST (other state, common for online
   orders), tax-inclusive MRP pricing, GST invoice format, GSTR-1/3B summaries.
3. **Stock counts (stocktake)** and adjustment reasons.
4. **Invoice numbering** per financial year and counter (legal requirement and needed for offline).
5. **Audit log** for sensitive actions.
6. **Data backups & export** (Excel/CSV/Tally export is a common ask from accountants).

---

## 11. Open questions (these change the design)

Until these are answered, the docs use the working assumptions in
[REQUIREMENTS.md §2](REQUIREMENTS.md#2-assumptions).

1. **Your own shop, or software you'll sell to many shops (SaaS)?**
   SaaS adds tenant isolation, sign-up/onboarding, subscription billing, per-shop branding/domains.
2. **What kind of shop?** Grocery/pharmacy → batch & expiry, loose weight items.
   Clothing/footwear → size/colour variants. Electronics → serial/IMEI numbers, warranty.
3. **Must billing work when the internet is down?** Offline-first POS (local DB + sync
   queue + per-counter invoice series) is the biggest single jump in complexity.
4. **GST registered?** Do you need proper GST invoices and return summaries from day one?
5. **How many stores / counters?** One, or several plus a warehouse?
6. **Your stack and team.** TypeScript/Node vs Python? Building solo or with others?
