# Retail OS

Point of sale, online store, inventory and accounting in one system, built for Indian
retail shops.

> **Status:** the backend for roadmap phases 1–4 is built and tested (50 tests). It runs with mock
> keys: SMS/email print to the console, and Razorpay is faked in tests. The frontends (POS, back
> office, storefront) are next ([roadmap](docs/ROADMAP.md)).

## Run it

Needs Node.js 24.7+ and pnpm. No Docker: the database is an embedded PostgreSQL.

```powershell
pnpm install
```

```powershell
pnpm db
```

```powershell
pnpm dev
```

`pnpm db` starts the database in the background; `pnpm db:stop` stops it. `pnpm seed` adds a demo
shop with products, a counter and test logins (listed in `apps/api/scripts/seed.ts`).

Run the tests with `pnpm test`. More detail is in [Development](docs/DEVELOPMENT.md#3-getting-started).

## Built so far (`apps/api`)

- **Signups & access:** owner signup (creates the business), employee invite links, customer phone
  OTP; server-side sessions; 2FA (TOTP) with enforcement in production; password reset; counter
  devices with cashier PIN switching; one-time manager overrides; default + custom roles with limits;
  instant deactivation; audit log; row-level security per business
- **Catalog:** products, variants, categories, edits with price history, archiving, barcodes
  (internal EAN-13 generation), scan lookup, bulk import with opening stock
- **POS:** GST bills (CGST/SGST/IGST, composition scheme, round-off), gap-free numbering per
  counter and financial year, cash/UPI/card/credit/store-credit/split tenders, dynamic UPI QR,
  discount and price rules, credit limits, voids within the shift, held bills, shifts with cash
  in/out, blind count, X/Z reports and cash short/over
- **Returns:** credit notes with restock, refunds by cash/card/UPI/store credit/account/original
  online payment (partial Razorpay refunds), exchanges that settle only the difference
- **Purchases:** supplier bills with GST input, weighted average cost, cancellation, returns to
  supplier; supplier and customer payments matched to the oldest bills
- **Online store:** catalog, checkout with stock reservation, Razorpay orders, signed + idempotent
  webhooks, missed-webhook sweep, cancellation with refund, packing (invoice from the advance),
  ready/collected, online returns
- **Accounting:** automatic double-entry for everything (the database refuses unbalanced entries),
  opening balances, expenses, transfers, manual journals (system accounts protected), period lock,
  Razorpay settlement sync
- **Reports:** trial balance, P&L, balance sheet, account ledgers, party statements, ageing, sales,
  profit by item, stock valuation, GST summary (GSTR-1/3B, HSN), staff exceptions, today dashboard,
  CSV export
- **Inventory:** stock ledger, adjustments with limits, stock counts, low-stock alerts
- **Platform:** CORS for the frontends, health checks, nightly integrity checks, demo seed,
  Dockerfile, GitHub Actions CI

## What it does

- **Billing counter (POS):** barcode scanning, fast keyboard billing, thermal receipts,
  cash / UPI / card / credit / split payments, returns and exchanges, cashier shifts
- **Online store:** your catalog online, Razorpay checkout, pickup or delivery, and
  shareable product links, all selling from the **same stock** as the counter
- **Inventory:** real-time stock, purchases from suppliers, low-stock alerts, stock
  counts, barcode generation and label printing
- **Parties:** customer credit (udhaar), supplier dues, party ledger statements
- **Accounting:** automatic double-entry bookkeeping, expenses, cash & bank, profit &
  loss, balance sheet, GST reports
- **Staff:** multiple users, roles, permissions, manager overrides, audit log

## Documentation

Start with **Architecture**, then **Requirements**, then **Roadmap**.

| Doc | What's inside |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | The big picture: modules, the two ledgers, key flows, tech stack |
| [Requirements](docs/REQUIREMENTS.md) | Every feature as a numbered requirement, non-functional targets, assumptions |
| [Roadmap](docs/ROADMAP.md) | Build phases, deliverables and exit criteria |
| [Data model](docs/DATA_MODEL.md) | Database tables, columns, constraints, integrity checks |
| [API](docs/API.md) | API conventions and endpoint list per module |
| [Inventory](docs/INVENTORY.md) | Stock ledger, movement types, costing, reservations, stock counts |
| [POS](docs/POS.md) | Billing counter: scanning, tenders, receipts, shifts, returns, barcodes & labels |
| [Accounting](docs/ACCOUNTING.md) | Chart of accounts, automatic posting rules, reports |
| [Payments](docs/PAYMENTS.md) | Razorpay integration, webhooks, refunds, settlements, counter UPI |
| [Online store](docs/ONLINE_STORE.md) | Storefront, checkout, order lifecycle, fulfilment, product sharing |
| [GST](docs/GST.md) | Tax calculation, invoice rules, credit notes, GST reports |
| [Staff & permissions](docs/STAFF_AND_PERMISSIONS.md) | Roles, permission catalog, overrides, audit events |
| [Security](docs/SECURITY.md) | Vulnerability reporting, threat model, security controls, incident response |
| [Development](docs/DEVELOPMENT.md) | Repo layout, conventions, testing strategy, code review checklist |
| [Deployment](docs/DEPLOYMENT.md) | Environments, CI/CD, backups, monitoring, runbooks, go-live checklist |
| [Decisions](docs/DECISIONS.md) | Log of architecture decisions and why they were made |
| [Glossary](docs/GLOSSARY.md) | Retail, GST and accounting terms used across the docs |

## Tech stack

TypeScript everywhere: a Fastify API (modular monolith) on Node 24 with PostgreSQL and plain SQL
migrations. Later come a Next.js storefront and a React PWA for POS and back office. Hosted in an
Indian cloud region. Details are in [Architecture §8](docs/ARCHITECTURE.md#8-recommended-tech-stack)
and [Decisions](docs/DECISIONS.md).

## Repository layout

```
apps/
  api/          Fastify modular monolith (all business logic)    ← built
  admin/        React PWA: back office + POS screens             ← later
  storefront/   Next.js online store                             ← later
docs/           the documents listed above
```

## Working assumptions

A few open questions still change the design: SaaS or single shop, shop type, offline
billing, GST scheme, number of stores, and stack. Until they're answered, the docs follow
the assumptions in [Requirements §2](docs/REQUIREMENTS.md#2-assumptions).

## Security

To report a vulnerability, see [docs/SECURITY.md](docs/SECURITY.md). Please don't open
a public issue for it.
