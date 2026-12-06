# Development guide

How the code is organised and the rules everyone (people and AI assistants) follows when
changing it.

---

## 1. Prerequisites

- Node.js **24.7+** (runs the TypeScript directly and has built-in Argon2) and pnpm
- Git
- A Razorpay **test mode** account, for trying real payments locally

No Docker: `pnpm db` runs an embedded PostgreSQL.

## 2. Repository layout

```
apps/
  api/
    src/
      app.ts            Fastify app: hooks, error handler, routes
      server.ts         entry point + background jobs
      config.ts         environment variables
      core/
        db.ts           pool, tx() scoped to one business (row-level security), audit()
        auth.ts         Argon2id passwords, sessions, devices, permission + limit/override checks
        http.ts         AppError, cookies, rate limit, idempotency, schema helpers
        permissions.ts  permission catalog + default roles
        posting.ts      the posting core: journal + stock ledger
        gst.ts          GST per line, bill discounts, round-off, financial year
        sales.ts        posting a sale (POS and online packing), voids
        crypto.ts       AES-GCM for stored secrets, TOTP
        messaging.ts    SMS/email senders (dev: console)
      modules/
        identity.ts     owner signup, login, 2FA, password reset, staff invites
        customers.ts    phone-OTP signup/login for the storefront
        admin.ts        business settings, roles, audit log, notifications, integrity checks
        devices.ts      counters, device registration, PIN switching, manager overrides
        catalog.ts      products, variants, categories, barcodes, bulk import
        inventory.ts    adjustments, low stock, stock counts
        parties.ts      customers/suppliers, statements, payments
        purchases.ts    supplier bills, cancellation, returns to supplier
        pos.ts          counter bills, voids, held bills, shifts, UPI QR
        returns.ts      credit notes, exchanges
        orders.ts       checkout, cancellation, packing, pickup
        payments.ts     Razorpay client, webhooks, refunds, missed-webhook sweep
        accounting.ts   accounts, opening balances, expenses, transfers, journals, period lock, settlements
        reports.ts      financial, GST, sales, stock and staff reports; dashboard
    migrations/         numbered .sql files
    scripts/            db.ts (embedded Postgres), migrate.ts, seed.ts, test.ts
    test/               node:test suites
  admin/                (later) React PWA: back office + POS
  storefront/           (later) Next.js
docs/
```

New modules follow the same pattern: one file per module in `modules/`, money and stock only
through `core/posting.ts` (and `core/sales.ts` for sales).

## 3. Getting started

Install once:

```powershell
pnpm install
```

Start the local PostgreSQL on port 5433. It keeps running in the background; `pnpm db:stop` stops it:

```powershell
pnpm db
```

Apply migrations and run the API on http://localhost:3000 with auto-reload:

```powershell
pnpm dev
```

Tests (each run gets a fresh database on port 5434) and type check:

```powershell
pnpm test
```

```powershell
pnpm typecheck
```

In dev, customer OTP codes and password-reset emails are printed in the API console (no SMS or
email provider yet). For demo data, run `pnpm seed`: a shop, products with stock, a counter, a
supplier, a customer and test logins (listed in `apps/api/scripts/seed.ts`). To see server errors
while testing, run `LOG_LEVEL=error pnpm test`.

### Using Supabase instead of the local database

Tests always use the embedded database; only `pnpm dev` and production talk to Supabase.

1. **Create the project in the Mumbai region (`ap-south-1`).** The region can't be changed later.
2. **Turn off the Data API** (project settings), or at least remove `public` from its exposed
   schemas. Our API does all data access. Migration `002_lock_down_public_api.sql` also revokes the
   `anon` and `authenticated` roles' access, as a second layer.
3. **Create the app's database role** once, in the SQL Editor (pick a long random password):

   ```sql
   CREATE ROLE retail_app LOGIN PASSWORD 'choose-a-long-random-password';
   GRANT USAGE ON SCHEMA public TO retail_app;
   ```

   The app must connect as `retail_app`, never as `postgres`. Supabase's `postgres` role skips
   row-level security, so the server warns about it in dev and refuses to start in production.
4. **Download the SSL certificate** (database settings → SSL configuration) and save it as
   `apps/api/supabase-ca.crt`. It's a public CA certificate, not a secret.
5. **Set the two connection strings** in `apps/api/.env`. Examples are in `.env.example`.
   - `MIGRATION_DATABASE_URL`: user `postgres.<project-ref>`, session pooler, port 5432
   - `DATABASE_URL`: user `retail_app.<project-ref>`, transaction pooler, port 6543
   - both end with `?sslmode=verify-full&sslrootcert=./supabase-ca.crt`
6. Run `pnpm dev` (no `pnpm db` needed). It applies the migrations to Supabase, then starts the API.

---

## 4. Module boundaries

The modular monolith only stays healthy if the boundaries hold.

1. Each module exposes a **service** (its public API) and keeps its repositories and
   database tables private.
2. A module **never** imports another module's repository, Prisma models or internal
   files. It calls the other module's service.
3. Writes that touch stock or money go through **`PostingService`**, which accepts a
   document and writes movements + journal entries atomically.
4. Side effects that can happen later (WhatsApp, emails, alerts) go through the
   **transactional outbox**, never inline in the request.
5. Boundaries are enforced by a lint rule (dependency-cruiser or eslint-plugin-boundaries)
   in CI.

## 5. Domain conventions

| Topic | Rule |
|---|---|
| Money | Integer paise everywhere (`bigint` in SQL, safe integers in JS). Never rupees with decimals |
| Quantities | `numeric` in the database, decimal strings in JSON; arithmetic happens in SQL |
| Tax | Only through the shared GST helpers ([GST.md §4](GST.md#4-calculating-tax)); never inline maths |
| Dates | Store `timestamptz` (UTC). Business dates (invoice date, report ranges) are IST calendar dates |
| IDs | UUIDv7 generated in the app |
| Naming | `snake_case` in the database and JSON; `camelCase` in TypeScript; mapping in one place |
| Document numbers | Only allocated by the sales/purchasing services inside the posting transaction |
| Errors | Throw `AppError(status, code, message)` → RFC 9457 problem details ([API.md §1.1](API.md#11-errors)) |
| Permissions | Every route sets `config: { auth }`: `public`, `customer`, `staff` or a permission like `products.create`. The app refuses to start if a route doesn't. See [STAFF_AND_PERMISSIONS.md §10](STAFF_AND_PERMISSIONS.md#10-enforcement-rules-for-developers) |
| Validation | Fastify JSON schemas on every route body and param (`S` helpers in `core/http.ts`) |
| Tenancy | Run queries inside `tx(businessId, …)`; row-level security then hides every other business's rows. `tx(SYSTEM, …)` only for login, webhooks and jobs |

## 6. Database and migrations

- Plain SQL files in `apps/api/migrations/`, applied in name order by `scripts/migrate.ts` as the
  `retail_owner` role. The app connects as `retail_app`, which row-level security applies to (it has
  no UPDATE/DELETE on journals, stock movements or the audit log).
- **Never edit a migration that has been applied** anywhere shared; add a new one.
- Use the **expand → migrate → contract** pattern for renames and removals so deploys stay
  zero-downtime ([DEPLOYMENT.md §4](DEPLOYMENT.md#4-database-migrations)).
- Row-level security policies, the balanced-journal trigger and audit-log grants are part of
  migrations, not manual steps.
- Every new business table gets `business_id`, an RLS policy and an isolation test.

---

## 7. Testing strategy

| Layer | What | Tools |
|---|---|---|
| Unit | Money, tax, rounding, WAC, numbering, permission limits | `node:test` (add fast-check for property tests when GST maths lands) |
| Integration | The HTTP API against a **real PostgreSQL** (no DB mocks): signups, posting, reservations, webhooks, refunds | `node:test` + `app.inject()` + embedded PostgreSQL (`pnpm test`) |
| Accounting invariants | After every integration test: all journals balanced, stock = Σ movements | Shared assertion helper |
| Authorization | Every endpoint × every default role → expected allow/deny | Generated from the permission matrix |
| Tenant isolation | Business A can't read/write business B through any endpoint | Generated suite |
| Webhooks | Recorded Razorpay payloads: valid, forged, duplicate, out of order | Fixtures |
| End to end | POS sale with scan, online checkout (Razorpay test mode), return, shift close | Playwright |
| Performance | Scan lookup and bill commit latency on a seeded 50k-SKU database | k6 or autocannon, in CI nightly |

Coverage target: **≥ 90 % on `core/posting`, tax and money helpers**; meaningful coverage
elsewhere. Don't chase a number on UI code.

---

## 8. Code review checklist

For every PR:

- [ ] Requirement ID(s) in the PR description
- [ ] Tests for the happy path **and** the failure/abuse cases
- [ ] No floats for money; tax via shared helpers
- [ ] New endpoint declares a permission; limits checked server-side
- [ ] New table has `business_id`, RLS policy and an isolation test
- [ ] Money/stock `POST` endpoints require `Idempotency-Key`
- [ ] Sensitive actions write an audit log entry
- [ ] Posted documents aren't edited or deleted anywhere
- [ ] No secrets, tokens or personal data in logs or error messages
- [ ] Migration is backwards-compatible with the currently deployed code
- [ ] Docs updated if behaviour or the API changed

For changes touching **money, auth, permissions or personal data**, also include a
3–5 line threat review: what could go wrong and what prevents it.

## 9. Git workflow

- `main` is always deployable and protected (PR + review + green CI).
- Short-lived branches: `feat/pos-split-tender`, `fix/webhook-dup`.
- Conventional commit messages (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
- Squash-merge PRs. Keep PRs small: under ~400 changed lines where possible.

## 10. Definition of done

A requirement is done when:

1. Code merged with tests, and CI green
2. Deployed to staging and checked against the requirement's acceptance criteria
3. Permissions, audit logging and error states handled
4. Docs updated (this folder and API spec)
5. For POS features: tried on the real counter hardware

---

## 11. Environment variables

Names only. Values come from the secret manager ([SECURITY.md §14](SECURITY.md#14-secrets-management)).
`.env.example` lists these with placeholders.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | App connection, as the `retail_app` role |
| `MIGRATION_DATABASE_URL` | Migrations, as the `retail_owner` role |
| `SESSION_SECRET` | Keys the OTP code hashes |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay API and webhook verification |
| `APP_BASE_URL` | Base of invite links |
| `ALLOWED_ORIGINS` | Origins allowed to POST (CSRF check) |
| `PORT`, `LOG_LEVEL`, `TRUST_PROXY` | Server settings |
| *Later:* `STORAGE_*`, `MESSAGING_*`, `SENTRY_DSN` | Images, SMS/WhatsApp, error tracking |
