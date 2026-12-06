# Roadmap

Build order, what each phase delivers, and how we know it's done. Requirement IDs refer to
[REQUIREMENTS.md](REQUIREMENTS.md).

```
Phase 0  Foundations
Phase 1  Counter in a box          ← the shop can run its counter
Phase 2  Online store              ← same stock sells online
Phase 3  Credit, returns & shifts  ← udhaar, returns, cash control
Phase 4  Accounting & GST reports  ← the owner sees the money
Phase 5  Grow                      ← multi-store, offline, integrations
```

**The accounting journal runs from Phase 1.** Phase 4 only adds screens and reports on top
of entries that have been posted all along.

---

## Before Phase 0: decisions

- [ ] Answer the open questions ([Architecture §11](ARCHITECTURE.md#11-open-questions-these-change-the-design)) or accept the working assumptions ([Requirements §2](REQUIREMENTS.md#2-assumptions))
- [ ] Confirm GST scheme, HSN codes and invoice format with the CA ([GST.md §10](GST.md#10-checklist-to-confirm-with-the-ca))
- [ ] Buy/borrow one of each counter device for testing (scanner, 80 mm printer, label printer)

---

## Phase 0: Foundations

**Goal:** an empty but production-shaped system that deploys.

- Monorepo (api, admin, storefront, shared), lint, formatting, typecheck
- CI pipeline with tests, SAST, dependency audit, secret scanning ([DEVELOPMENT.md](DEVELOPMENT.md))
- PostgreSQL with migrations, row-level security scaffolding, seed data
- Auth: login, 2FA, sessions, roles & permission guard, audit log (STF-01…08 skeleton)
- Posting core: `PostingService` writing stock movements + journal entries in one transaction, with the balanced-entry constraint
- Money / tax / quantity helpers in `packages/shared` with property-based tests
- Staging environment deployed from `main`

**Exit criteria**
- A deploy to staging takes one merge
- A test posts a fake document and proves: journal balanced, stock updated, audit row written, all rolled back on error
- Tenant-isolation test harness in place

---

## Phase 1: Counter in a box

**Goal:** run the shop's billing counter for a full day.

| Area | Requirements |
|---|---|
| Staff | STF-01…08 |
| Catalog | CAT-01…07 (products, variants, barcodes, generation, labels, import, price history) |
| Inventory | INV-01…04 (ledger, real-time stock, adjustments, negative-stock policy) |
| Purchasing | PUR-01…03 (bills, cost update, labels from bill) |
| POS | POS-01…09 (scan, search, discounts, hold, customer, cash/UPI static/card/split, receipts, void, keyboard) |
| Parties | PTY-01 (basic customers & suppliers) |
| Payments | PAY-01 |
| Accounting | ACC-01…03 (auto-posting, chart of accounts, opening balances) |
| Reports | RPT-01 (today dashboard) |

**Side task:** start **Razorpay KYC** now. It needs the policy pages and takes time.

**Exit criteria**
- Opening stock and products imported from a spreadsheet
- One full day of real billing in parallel with the shop's current method; totals match
- Zero unbalanced journal entries; nightly integrity checks green for 7 days
- 20 random items physically counted; stock matches the system (or the variance is explained)
- A new cashier bills unaided after 30 minutes of training
- Scan-to-line p95 < 200 ms measured on the real counter PC

---

## Phase 2: Online store

**Goal:** customers buy online from the same stock.

| Area | Requirements |
|---|---|
| Catalog | CAT-08, CAT-09 (images, online flag/price, share links, QR) |
| Inventory | INV-05 (reservations) |
| Storefront | WEB-01…09 |
| Payments | PAY-02 (Razorpay orders + webhooks) |
| Notifications | NTF-01 |

**Exit criteria**
- Razorpay live mode activated; a real ₹1 order paid, packed, invoiced and refunded end to end
- Duplicate / out-of-order / missing webhook scenarios pass in integration tests
- Last-unit race test: counter sale and online checkout at the same moment never oversells
- Lighthouse mobile performance ≥ 90 on product pages
- Product links show correct previews on WhatsApp

---

## Phase 3: Credit, returns & shifts

**Goal:** handle udhaar, returns and cash control properly.

| Area | Requirements |
|---|---|
| Staff | STF-09 (shifts) |
| Catalog | CAT-10 (unit conversions) |
| Inventory | INV-06, INV-07 (low-stock alerts, stock counts) |
| Purchasing | PUR-04, PUR-05 (supplier payments, purchase returns) |
| POS | POS-10…15 (credit sales, returns, exchanges, cash in/out, dynamic UPI QR, e-receipts) |
| Online | WEB-10 (online returns) |
| Payments | PAY-03 (refunds) |
| Parties | PTY-02, PTY-03 (credit limits, party ledger) |
| Reports | RPT-02, RPT-03 (sales reports, exception report) |
| Notifications | NTF-02 (WhatsApp/SMS/email) |

**Exit criteria**
- A full week of shifts closed with variances recorded and explained
- Return of a credit sale, a UPI sale and an online order each reconcile in the party ledger and journal
- Exception report reviewed by the owner and trusted

---

## Phase 4: Accounting & GST reports

**Goal:** the owner and accountant get the books and GST numbers from the system.

| Area | Requirements |
|---|---|
| Inventory | INV-08 (stock valuation) |
| Payments | PAY-04 (settlement reconciliation) |
| Parties | PTY-04 (ageing) |
| Accounting | ACC-04…09 (expenses, cash & bank, statements, GST reports, period lock, exports) |
| Reports | RPT-04 (profit by item/category) |

**Exit criteria**
- One month's P&L and balance sheet reviewed and accepted by the CA
- GSTR-1 / 3B summaries match what the CA computes independently
- Razorpay clearing account reconciles to zero for settled periods
- Period lock prevents back-dated changes

---

## Phase 5: Grow

Pick based on need:

- Multi-location: transfers, location-scoped staff (INV-09, STF-10)
- Offline-first POS (assumption A3)
- Batch & expiry, or serial/IMEI tracking (INV-10)
- Courier integration and tracking (WEB-11)
- Purchase suggestions (PUR-06), payment reminders (PTY-05), owner daily summary (NTF-03)
- Tally export (ACC-10), GSTR-2B reconciliation, GST portal export
- Loyalty points and coupons
- SaaS: sign-up, subscriptions, per-shop domains (assumption A1)

---

## Risks to watch

| Risk | Mitigation |
|---|---|
| Razorpay activation delays | Start KYC in Phase 1; storefront can launch with pickup + pay-at-store |
| Printer / scanner quirks on real hardware | Test on the actual devices from Phase 1 week one |
| GST details wrong | CA sign-off on invoice format and reports before Phase 1 and Phase 4 exits |
| Scope creep | Every new idea gets a requirement ID and a phase before anyone builds it |
| Bad opening data (stock, balances) | Import tools with validation + a stock count right after go-live |
