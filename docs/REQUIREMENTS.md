# Requirements

What the system must do, written as numbered requirements so they can be traced to the
[roadmap](ROADMAP.md), tests and pull requests.

- **ID format:** `<MODULE>-<NN>`, e.g. `POS-06`. Reference IDs in PRs and tests.
- **Phase:** the [roadmap](ROADMAP.md) phase where it ships (P1 … P5).

---

## 1. Purpose & scope

One system for a retail shop to sell at the counter and online from a single catalog and a
single stock, and to see where the money is: who owes what, what was spent, and what was
earned. See [Architecture](ARCHITECTURE.md) for how it fits together.

## 2. Assumptions

These are working answers to the open questions in
[Architecture §11](ARCHITECTURE.md#11-open-questions-these-change-the-design). If an
answer changes, update this table and the docs it affects.

| # | Assumption | If it changes |
|---|---|---|
| A1 | **One business at launch**, but the schema is multi-tenant-ready (`business_id` on every row, Postgres row-level security) | SaaS adds sign-up, subscription billing, per-shop domains |
| A2 | **General retail with variants** (size/colour). Batch/expiry and serial numbers come later | Pharmacy/grocery moves batch & expiry to P1; electronics moves serial/IMEI to P1 |
| A3 | **POS needs internet in v1**, but invoice numbering is per counter so offline can be added in P5 without rework | Offline-first POS becomes a P1 epic (local DB, sync, conflict rules) |
| A4 | **GST registered, regular scheme.** Composition scheme is a settings flag | Composition: bills of supply, no tax collected, no input credit |
| A5 | **One store, multiple counters.** `location_id` exists from day one | Multi-store pulls transfers and location scoping into an earlier phase |
| A6 | **TypeScript stack** (NestJS, PostgreSQL, Next.js, React) | Python/Django is equally viable; the architecture doesn't change |

## 3. Users

| Persona | Uses | Main goals |
|---|---|---|
| **Owner** | Back office, phone | See sales, profit, dues and stock at a glance; control staff |
| **Manager** | Back office, POS | Run the floor, approve overrides, receive stock, close shifts |
| **Cashier** | POS | Bill fast, take payments, handle returns without errors |
| **Stock staff** | Back office, phone scanner | Receive purchases, print labels, count stock |
| **Accountant** | Back office | Expenses, payments, GST reports, period close |
| **Online customer** | Storefront (mobile) | Browse, pay easily, track orders, return items |

---

## 4. Functional requirements

### 4.1 Staff & access (STF)

| ID | Requirement | Phase |
|---|---|---|
| STF-01 | Owner creates the business: name, address, GSTIN, state, financial-year start, GST scheme | P1 |
| STF-02 | Owner invites staff by phone or email; staff set their own password | P1 |
| STF-03 | Roles come from templates (Owner, Manager, Cashier, Stock, Accountant); owner can create custom roles from the permission catalog | P1 |
| STF-04 | Cashiers switch users on a registered counter with a personal PIN | P1 |
| STF-05 | Actions above a cashier's limit need a manager PIN override on the same screen | P1 |
| STF-06 | Deactivating a staff member immediately ends all their sessions | P1 |
| STF-07 | Owner can view and filter the audit log by user, action and date | P1 |
| STF-08 | Owner and managers must use two-factor authentication (TOTP) | P1 |
| STF-09 | Cashier shift open/close with opening float, counted cash and variance | P3 |
| STF-10 | Users can be restricted to specific locations and counters | P5 |

### 4.2 Catalog (CAT)

| ID | Requirement | Phase |
|---|---|---|
| CAT-01 | Create, edit and archive products: name, category, brand, unit, HSN, tax rate, MRP, selling price | P1 |
| CAT-02 | Products can have variants (e.g. size, colour), each with its own SKU, barcodes and price | P1 |
| CAT-03 | A variant can have several barcodes; a barcode is unique within the business | P1 |
| CAT-04 | Generate internal EAN-13 barcodes for items without a manufacturer barcode | P1 |
| CAT-05 | Print barcode labels: single, batch, or the quantities from a purchase bill; 50×25 mm thermal and A4 sheets | P1 |
| CAT-06 | Bulk import and export products via CSV/Excel | P1 |
| CAT-07 | Every price change is kept in price history (who, when, old, new) | P1 |
| CAT-08 | Product images, online description, "show online" toggle, optional online price | P2 |
| CAT-09 | Shareable product link, QR code and WhatsApp share button | P2 |
| CAT-10 | Unit conversions: buy in boxes, sell in pieces | P3 |

### 4.3 Inventory (INV)

| ID | Requirement | Phase |
|---|---|---|
| INV-01 | Every stock change is a movement row: type, quantity, cost, reference, user, time | P1 |
| INV-02 | Stock on hand is real-time and identical across POS, back office and online store | P1 |
| INV-03 | Stock adjustments need a reason (damage, theft, expiry, count correction, opening stock) | P1 |
| INV-04 | POS can be set to allow negative stock with a warning (default on); the online store never can | P1 |
| INV-05 | Online orders reserve stock at checkout; unpaid reservations expire after 15 minutes | P2 |
| INV-06 | Reorder level per variant; low-stock alert in app plus a daily digest | P3 |
| INV-07 | Stock count: choose scope, scan to count, review variances, post corrections | P3 |
| INV-08 | Stock valuation report at weighted average cost | P4 |
| INV-09 | Transfers between locations | P5 |
| INV-10 | Batch and expiry tracking (see A2) | P5 |

### 4.4 Purchasing (PUR)

| ID | Requirement | Phase |
|---|---|---|
| PUR-01 | Record supplier purchase bills with lines (variant, quantity, cost, discount, tax) | P1 |
| PUR-02 | Posting a bill increases stock and updates weighted average cost | P1 |
| PUR-03 | Print labels for the quantities received on a bill | P1 |
| PUR-04 | Supplier payments (full or partial) and supplier balances | P3 |
| PUR-05 | Purchase returns to supplier | P3 |
| PUR-06 | Reorder suggestions from low stock and sales velocity | P5 |

### 4.5 Sales & POS (POS)

| ID | Requirement | Phase |
|---|---|---|
| POS-01 | Add items by barcode scan, by name/SKU search, or from a quick-pick grid | P1 |
| POS-02 | Scan-to-line in under 200 ms (p95) on counter hardware | P1 |
| POS-03 | Edit quantity; price and discounts allowed within role limits | P1 |
| POS-04 | Hold (park) a bill and recall it later | P1 |
| POS-05 | Attach a customer by phone number, creating one on the fly | P1 |
| POS-06 | Tenders: cash with change, UPI, card (recorded), split payments | P1 |
| POS-07 | GST-compliant invoice; print 58/80 mm receipt or A4 | P1 |
| POS-08 | Reprint (marked duplicate); void within the same shift with permission | P1 |
| POS-09 | Every common action works from the keyboard alone | P1 |
| POS-10 | Credit sale to a customer's party ledger, with credit-limit check | P3 |
| POS-11 | Return against the original invoice (scan the receipt QR); refund as cash, original method or store credit | P3 |
| POS-12 | Exchange in one transaction, collecting or refunding the difference | P3 |
| POS-13 | Cash in/out (petty cash, owner withdrawal) with a reason | P3 |
| POS-14 | Dynamic UPI QR per bill that confirms automatically | P3 |
| POS-15 | E-receipt via WhatsApp/SMS link | P3 |

### 4.6 Online store (WEB)

| ID | Requirement | Phase |
|---|---|---|
| WEB-01 | Pages for online products: home, category, search, product with variants | P2 |
| WEB-02 | Cart and checkout; phone OTP verification even for guest checkout | P2 |
| WEB-03 | Delivery options: store pickup and local delivery by pincode zone | P2 |
| WEB-04 | Razorpay payment (UPI, cards, netbanking, wallets); cash on delivery optional | P2 |
| WEB-05 | Order lifecycle: placed → packed → shipped/ready → delivered/collected, with cancellations | P2 |
| WEB-06 | Customers see order history and download invoices | P2 |
| WEB-07 | Order notifications to customer and shop | P2 |
| WEB-08 | SEO: server-rendered pages, sitemap, share-preview tags | P2 |
| WEB-09 | Policy pages: terms, privacy, refund/cancellation, shipping, contact (needed for Razorpay activation) | P2 |
| WEB-10 | Online return request → approval → refund | P3 |
| WEB-11 | Courier integration and shipment tracking | P5 |

### 4.7 Payments (PAY)

| ID | Requirement | Phase |
|---|---|---|
| PAY-01 | Every payment in or out is recorded with method, amount, account, party and reference | P1 |
| PAY-02 | Razorpay orders are created server-side; payment status comes from verified webhooks | P2 |
| PAY-03 | Refunds through the Razorpay API for online payments | P3 |
| PAY-04 | Settlement reconciliation: match payouts to payments and record gateway fees | P4 |

### 4.8 Parties (PTY)

| ID | Requirement | Phase |
|---|---|---|
| PTY-01 | Customers and suppliers: name, phone, GSTIN, address, state, opening balance | P1 |
| PTY-02 | Credit limit per customer; credit sales warn or block above it | P3 |
| PTY-03 | Party ledger with running balance, shareable as PDF / WhatsApp | P3 |
| PTY-04 | Receivables and payables ageing (0–30, 31–60, 61–90, 90+ days) | P4 |
| PTY-05 | Automatic payment reminders for overdue dues | P5 |

### 4.9 Accounting (ACC)

| ID | Requirement | Phase |
|---|---|---|
| ACC-01 | Every financial event posts a balanced journal entry automatically; unbalanced entries are rejected | P1 |
| ACC-02 | Default chart of accounts; owner/accountant can add accounts | P1 |
| ACC-03 | Opening balances (cash, bank, stock, parties) at go-live | P1 |
| ACC-04 | Expense entry: category, paid-from account, GST input, bill attachment | P4 |
| ACC-05 | Cash and bank accounts, transfers between them, cash book and bank book | P4 |
| ACC-06 | Reports: profit & loss, balance sheet, trial balance, day book, party ledger | P4 |
| ACC-07 | GST reports: sales/purchase registers, GSTR-1 and GSTR-3B summaries, HSN summary | P4 |
| ACC-08 | Period lock: nothing can be posted before the lock date | P4 |
| ACC-09 | Export reports to Excel/CSV | P4 |
| ACC-10 | Tally export | P5 |

### 4.10 Reports & dashboard (RPT)

| ID | Requirement | Phase |
|---|---|---|
| RPT-01 | Today dashboard: sales, bill count, average bill, payment split, top items, low stock | P1 |
| RPT-02 | Sales by item, category, staff and period | P3 |
| RPT-03 | Exception report: voids, big discounts, refunds, no-sale drawer opens, price overrides | P3 |
| RPT-04 | Profit by item and category | P4 |

### 4.11 Notifications (NTF)

| ID | Requirement | Phase |
|---|---|---|
| NTF-01 | In-app notifications (low stock, new online order, failed payment) | P2 |
| NTF-02 | WhatsApp / SMS / email through a provider, with templates | P3 |
| NTF-03 | Owner's end-of-day summary | P5 |

---

## 5. Non-functional requirements

| Area | Requirement |
|---|---|
| **Speed** | Scan-to-line p95 < 200 ms; bill commit p95 < 1 s; storefront LCP < 2.5 s on 4G; reports over one year of data < 5 s |
| **Availability** | 99.5 % monthly. Network blips at the counter must not lose or duplicate a bill (retries with idempotency keys) |
| **Data integrity** | Zero unbalanced journal entries; stock on hand always equals the sum of movements (nightly check, alert on mismatch) |
| **Security** | As specified in [SECURITY.md](SECURITY.md) |
| **Scale (per business)** | Up to 5 counters, 50,000 SKUs, 2,000 bills/day, 500 online orders/day |
| **Usability** | A new cashier is productive within 30 minutes; works on 1366×768 screens |
| **Devices** | POS/back office: latest Chrome/Edge on Windows 10+ and Android tablets. Storefront: mobile-first, all modern browsers |
| **Localisation** | INR with Indian digit grouping (1,23,456.00), DD-MM-YYYY, IST, financial year April–March. English first; i18n-ready for Hindi and regional languages |
| **Accessibility** | Storefront meets WCAG 2.1 AA |
| **Data retention** | Financial records kept at least 8 years (covers GST's record-keeping rule and company law; confirm with your CA) |
| **Data residency** | Data stored in India |

## 6. Out of scope for v1

- Marketplace integrations (Amazon, Flipkart, etc.)
- Multi-currency, exports
- Payroll and attendance
- Manufacturing / bill of materials
- Loyalty points and coupons (candidate for P5)
- Fully offline POS (P5, see A3)
- Native mobile apps (the PWA covers phones)
- E-invoicing (IRN) until turnover requires it (see [GST.md §9](GST.md#9-e-invoicing-and-e-way-bills))
