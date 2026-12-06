# Decision log

Architecture decisions and why they were made. Add new decisions at the bottom; never
rewrite old ones. If a decision changes, add a new entry that **supersedes** the old one
and update the old entry's status.

**Status values:** Proposed · Accepted · Superseded by D-xxx

---

### D-001 Modular monolith, not microservices
- **Date:** 2026-12-06 · **Status:** Accepted
- **Context:** One shop (maybe a few), small team, and a sale must update stock and accounts atomically.
- **Decision:** One backend app with strict module boundaries and one PostgreSQL database.
- **Consequences:** Simple to deploy and debug; transactions across modules are trivial.
  Boundaries must be enforced by lint rules, or the code will tangle.

### D-002 Double-entry journal as the accounting core
- **Date:** 2026-12-06 · **Status:** Accepted
- **Context:** P&L, balance sheet, party ledger, and cash & bank books are all requested.
- **Decision:** Every financial event posts a balanced journal entry automatically; reports are queries.
- **Consequences:** Four "features" become one engine. Posting rules must be designed
  carefully up front ([ACCOUNTING.md](ACCOUNTING.md)). Journals run from Phase 1.

### D-003 Stock as an immutable movement ledger
- **Date:** 2026-12-06 · **Status:** Accepted
- **Context:** Stock must be real-time across POS and online, and trustworthy.
- **Decision:** All changes are `stock_movements` rows; `stock_levels` is a cache updated in the same transaction.
- **Consequences:** Full history and audit; "sync with online store" needs no work. Direct
  quantity edits are impossible by design; adjustments need reasons.

### D-004 Money as integer paise
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** `bigint` paise in the database, integers in JSON, a `Money` type in code. Quantities as decimals.
- **Consequences:** No floating-point rounding bugs. Formatting to rupees happens only at display.

### D-005 TypeScript stack: NestJS, PostgreSQL, Next.js, React PWA
- **Date:** 2026-12-06 · **Status:** Superseded by D-013
- **Decision:** TypeScript end to end, so types and validation are shared across API, POS and storefront.
- **Consequences:** One language for the team. If the team prefers Python, Django + DRF is an
  equal alternative; the architecture stays the same.

### D-006 Multi-tenant-ready schema, single tenant at launch
- **Date:** 2026-12-06 · **Status:** Proposed (open question 1)
- **Decision:** `business_id` on every table with PostgreSQL row-level security, even with one shop.
- **Consequences:** Small cost now; avoids a painful migration if this becomes SaaS.

### D-007 Online orders: payment is an advance, invoice at packing
- **Date:** 2026-12-06 · **Status:** Accepted
- **Context:** GST on goods is tied to the invoice at dispatch; online orders can be cancelled before dispatch.
- **Decision:** A captured payment is posted as a customer advance and the stock stays reserved.
  The invoice (stock out, revenue, GST) is posted when the order is packed.
- **Consequences:** Cancellations before packing are plain refunds with no credit notes. Fulfilment
  must always go through the "pack" step.

### D-008 Razorpay webhooks are the source of truth
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** Orders become paid only from verified webhooks (plus a fetch from the Razorpay API), never from the browser callback.
- **Consequences:** Needs idempotent handlers and a safety-net job for missed webhooks ([PAYMENTS.md](PAYMENTS.md)).

### D-009 Weighted average costing
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** Inventory valued at weighted average cost, recomputed on receipts.
- **Consequences:** Simple, standard for retail. Batch-level FIFO would need batch tracking first.

### D-010 POS online-only in v1, built ready for offline
- **Date:** 2026-12-06 · **Status:** Proposed (open question 3)
- **Decision:** v1 POS needs a connection; per-counter invoice series and idempotency keys keep offline possible later.
- **Consequences:** Much simpler v1. Internet loss at the counter means falling back to a paper bill book.

### D-011 Posted documents are immutable
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** No edits or deletes after posting; corrections via void (same shift), credit notes, reversals and adjustments.
- **Consequences:** Clean audit trail and GST compliance; users need clear UI for "how to fix a mistake".

### D-012 Host in India
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** Production data, backups and logs live in Indian cloud regions.
- **Consequences:** Low latency for counters; aligns with data-residency expectations
  ([SECURITY.md §10](SECURITY.md#10-data-protection--privacy)).

### D-013 Fastify + node-postgres + plain SQL migrations (supersedes D-005)
- **Date:** 2026-12-06 · **Status:** Accepted
- **Context:** The ledger code needs row locks, conditional updates, row-level security session
  settings and a deferred constraint trigger. Those are plain SQL, which an ORM would only wrap.
- **Decision:** Fastify (built-in JSON-schema validation) and `pg` with hand-written SQL; migrations
  are numbered `.sql` files applied by a 30-line runner. Node 24 runs the TypeScript directly (no
  build step); tests use `node:test`. Local dev and tests use an embedded PostgreSQL, so no Docker.
- **Consequences:** Few dependencies and no code generation. SQL lives next to the code that uses
  it. If the team later wants an ORM or NestJS, the module layout carries over.

### D-014 Server-side sessions instead of JWT access/refresh tokens
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** A random token in an HttpOnly cookie, stored hashed in `sessions`, checked on every
  request with idle and absolute expiry. Staff and customers use separate cookies and paths.
- **Consequences:** Logout and staff deactivation take effect on the very next request (better than the
  15-minute window planned in SECURITY.md). One indexed lookup per request.

### D-015 Background jobs run in-process until there is more than one API instance
- **Date:** 2026-12-06 · **Status:** Accepted
- **Decision:** The order sweep (missed webhooks, reservation expiry) and cleanup run on timers inside
  the API. All of them are idempotent. Webhooks are processed inline and return non-2xx on failure, so
  Razorpay retries. No Redis yet.
- **Consequences:** One less service to run. Rate limits are in memory (per process). When scaling
  out, move jobs to a worker and rate limits to Redis/the database.

### D-016 Supabase as the managed PostgreSQL
- **Date:** 2026-12-07 · **Status:** Accepted
- **Context:** The owner chose Supabase. It's plain PostgreSQL (RLS, triggers, custom roles all work)
  with a Mumbai region and a free tier for development.
- **Decision:** Use Supabase only as a database. Its Data API is turned off and locked down by
  migration 002; Supabase Auth is not used. The app connects as `retail_app` through the
  transaction pooler with full SSL verification. Production runs on the Pro plan, with the
  point-in-time-recovery add-on once real money flows.
- **Consequences:** Nothing in the code is Supabase-specific, so moving to RDS or Cloud SQL later
  is a dump and restore. Supabase Storage remains an option for product images.

---

### Template

```
### D-0NN Title
- **Date:** YYYY-MM-DD · **Status:** Proposed
- **Context:** What problem or force led to this?
- **Decision:** What we chose.
- **Consequences:** What gets easier, what gets harder, what we must now do.
```
