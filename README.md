# Retail OS

Point of sale, online store, inventory and accounting in one system, built for Indian
retail shops.

> **Status:** backend core in progress. Signups, sessions, permissions, the posting core and
> Razorpay checkout are built and tested. POS billing, purchases, GST invoices and the frontends
> are next ([roadmap](docs/ROADMAP.md)).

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

`pnpm db` starts the database in the background; `pnpm db:stop` stops it.

Run the tests with `pnpm test`. More detail is in [Development](docs/DEVELOPMENT.md#3-getting-started).

## Built so far (`apps/api`)

- **Signups:** owner (`POST /api/v1/auth/signup` creates the business), employees (invite link →
  `POST /api/v1/staff/invites/accept`), customers (phone OTP on `/store/v1/{shop}/auth/otp/*`)
- **Access:** login/logout, server-side sessions, 5 default roles with permissions and limits,
  deactivation that cuts access instantly, audit log, row-level security per business
- **Posting core:** double-entry journal (unbalanced entries are refused by the database) and stock
  ledger with weighted average cost; opening stock and adjustments
- **Catalog:** products with variants; public catalog per shop
- **Payments:** checkout with stock reservation, Razorpay orders, signed + idempotent webhooks,
  confirmation via Razorpay's API, refunds, automatic refund of late/duplicate payments, and a sweep
  that catches missed webhooks and expires unpaid orders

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
