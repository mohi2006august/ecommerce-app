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

### D-017 Storefront as a Vite + React single-page app (supersedes Next.js in D-005)
- **Date:** 2026-12-07 · **Status:** Accepted
- **Context:** The storefront is one shop's shelf, a bag and an orders list, used mostly on phones.
  The owner wanted it to feel physical: products as 3D boxes you lift off a shelf and turn over,
  sheets you throw away, items flying into the bag. That needs gestures, springs and shared
  element transitions, which are client-side work.
- **Decision:** Vite + React 19 + Motion, with CSS 3D transforms (no WebGL) and plain CSS tokens.
  No router or state library: a 20-line history router and `useSyncExternalStore` stores. In dev,
  Vite proxies `/store/v1` to the API so the customer cookie stays same-origin; in production the
  built files are served from the same origin as the API.
- **Consequences:** Small bundle, no server to run for the shop front. Product pages aren't
  server-rendered, so link previews and search indexing need the API to serve basic HTML meta
  for `/p/:slug` later. Without Razorpay keys the API runs a mock payment mode, and the storefront
  shows a test card instead of Razorpay Checkout.

### D-018 The storefront is a 3D showroom rail (Three.js), with real product photos
- **Date:** 2026-12-07 · **Status:** Accepted (refines D-017: CSS 3D stays only for the list view)
- **Context:** The owner, whose shop sells clothes, wanted customers to feel they are shopping in the
  shop: real 3D, real product images, clothes on hangers they can almost feel, and a shopping bag the
  clothes go into. A first version with gondola shelves and boxed products felt too much like a grid.
- **Decision:** Three.js through React Three Fiber, loaded on demand.
  - **Scroll-driven:** the page's own scroll drives the scene, so phone momentum, the keyboard and
    screen readers work as usual. First a showpiece garment under a spotlight, then the camera steps
    back and scrolling moves the rail.
  - **Real-looking garments:** each photo's plain background is removed in the browser (a flood fill
    bounded by edges; `store3d/garment.ts`). A photo that is already transparent is used as it is.
    The cut-out hangs on a wooden hanger, or a hook for bags, as a cloth that ripples. It's sized to
    about a body's width, so a full-length look hangs long and a shirt hangs short.
  - **Room:** a limewashed wall with arched niches and window light, all painted on canvases at load
    (no image downloads), plus dust drifting in the light.
  - **Physics:** each garment is a damped pendulum driven by the rail's acceleration, stepped in fixed
    time slices so it behaves the same at any frame rate. Its length follows the garment's, so long
    coats swing slower and less far.
  - **Buying:** Add to bag folds the garment into a 3D paper bag printed with the shop's name. It's
    counted the moment it lands.
  - **Fallback:** a list view remains for phones without WebGL, for screen-reader users (plus hidden
    product buttons in the 3D view) and for anyone who prefers it.
  - **Photo storage:** photos live in a `product_images` table plus file storage (`core/storage.ts`).
    For now that's local disk.
- **Consequences:** The store chunk adds about 250 KB gzipped, loaded after the first paint. It renders
  every frame (the garments sway), which costs some battery while the store is open. Background removal
  needs plain backdrops; on a busy photo it falls back to the full photo shape. Local disk storage only
  works with one server; moving to Supabase Storage or S3 changes only `core/storage.ts`. A catalogue of
  hundreds of products will need instancing and lazy textures.
  - **Hangers and backs:** each hanger is shaped to its garment, from the shoulder line measured on
    the cut-out's outline. We have no photos of the back, so the back is generated from the front:
    each row takes the colour at the outline's edges, the front's details are dropped, and its soft
    shading is kept.

### D-019 Shop the look: an outfit's pieces are separate products, linked to the look

- **Date:** 2026-12-07 · **Status:** Accepted
- **Context:** An outfit photo shows several things (a coat, the top under it, jeans, a bag), and
  shoppers want to buy any of them, each at its own price. Stock, barcodes and GST are tracked per
  piece, and the same jeans appear in many outfits.
- **Decision:** Every piece is an ordinary product. A `look_items` table lists the other products in
  a product's photo, in order (`PUT /api/v1/products/:id/look`, set in the staff product editor). The
  rail hangs looks, plus products that aren't just a piece of one. Pieces are bought from a look's
  panel (one at a time or "the whole look") and from the list view. A product's description can end
  with "Label: value" lines (Fabric, Fit, Care), which the store shows as a details list.
- **Consequences:** No new pricing or stock logic: a whole look is simply several bag lines. A look's
  price is the sum of its pieces at the moment, never a fixed bundle price; a bundle discount would
  need its own rule. Removing a product leaves its look links in place, but the store skips them.

### D-020 Start on one Fly.io machine in Mumbai that serves everything

- **Date:** 2026-12-08 · **Status:** Accepted (the DEPLOYMENT.md §2 reference setup comes later)
- **Context:** One shop, a small budget, and a Supabase database in Mumbai. Billing at the counter
  needs the server close to the database. Fly.io's Free plan (from Nov 2026) covers a small
  always-on machine in Mumbai (`bom`); Render and Railway are nearest in Singapore.
- **Decision:** One always-on Fly.io machine (512 MB) with a 1 GB volume for product photos. The API
  serves the built storefront at `/` and the staff app at `/staff/` when `WEB_DIR` is set, so
  pages and API share an origin: no CORS, and the session cookies work as in development. The
  store's page gets the shop's slug written in (`<meta name="shop">`), so one build fits any shop.
  Migrations run as Fly's `release_command`. On a live server only the first owner can sign up
  (`SIGNUP_OPEN=1` reopens it).
- **Consequences:** Cheap, and simple to run: one `fly deploy`. No zero-downtime deploys and no
  redundancy: a deploy restarts the shop for a few seconds, so deploy outside shop hours. Photos on
  one volume tie us to one machine; moving them to Supabase Storage or S3 (`core/storage.ts`) frees
  that. The in-process jobs need the machine always on (`auto_stop_machines = "off"`).

### D-021 Vercel's free plan for testing, with the API as one function

- **Date:** 2026-12-08 · **Status:** Accepted, for testing only
- **Context:** No card yet, so Fly.io (D-020) isn't available. Vercel's Hobby plan is free without a
  card but allows non-commercial use only, which covers testing and demos, not selling.
- **Decision:** Static store and staff app; the API bundled into one Vercel function in Mumbai
  (`scripts/vercel-build.mjs`, `apps/api/src/vercel.ts`); photos in the database
  (`FILE_STORAGE=database`); the store asks the API which shop it is (`GET /store/v1`). The
  every-minute jobs become `/api/v1/internal/run-jobs`, protected by `CRON_SECRET`, called by a free
  timer service, with a daily Vercel cron as a backstop. Migrations run during the build.
- **Consequences:** Free, no sleeping, deploys on every push. Before selling: Vercel Pro (same
  setup) or Fly.io. Rate limits are per function instance, so looser. Uploads are capped at 4.5 MB
  by Vercel. Photos in the database count against Supabase's database size (500 MB on its free plan).

---

### Template

```
### D-0NN Title
- **Date:** YYYY-MM-DD · **Status:** Proposed
- **Context:** What problem or force led to this?
- **Decision:** What we chose.
- **Consequences:** What gets easier, what gets harder, what we must now do.
```
