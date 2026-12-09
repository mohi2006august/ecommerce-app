# Deployment & operations

Where the system runs, how changes reach production, and what to do when something breaks.

---

## 1. Environments

| Environment | Purpose | Data | Razorpay |
|---|---|---|---|
| **Local** | Development | Seed data | Test mode, dev webhook secret |
| **Staging** | Every merge to `main`; demos; end-to-end tests | Seed data, never real customer data | Test mode |
| **Production** | The shop | Real | **Live** mode |

Each environment has its own database, secrets, storage bucket and domains.

---

## 2. Reference infrastructure (v1)

Small and managed. A single shop doesn't need Kubernetes.

```
                    ┌──────────── CDN / WAF ────────────┐
   customers ──────►│ shop.example.in  (storefront)     │
   staff ──────────►│ app.example.in   (admin + POS)    │
                    │ api.example.in   (API, webhooks)  │
                    └───────────────┬───────────────────┘
                                    │
             ┌──────────────────────┼─────────────────────────┐
             │   Container platform (Indian region)           │
             │   ┌──────────┐ ┌──────────┐ ┌──────────────┐   │
             │   │ api (×2) │ │ worker   │ │ storefront   │   │
             │   └────┬─────┘ └────┬─────┘ └──────────────┘   │
             └────────┼────────────┼──────────────────────────┘
                      │ private network
        ┌─────────────▼──┐  ┌──────▼──────┐  ┌───────────────┐
        │ Managed         │  │ Managed     │  │ Object storage│
        │ PostgreSQL      │  │ Redis       │  │ (images, PDFs)│
        │ (PITR, backups) │  │             │  │               │
        └─────────────────┘  └─────────────┘  └───────────────┘
```

| Component | Choice |
|---|---|
| Region | An Indian region (e.g. Mumbai) for latency and data residency |
| API | 2 instances behind the load balancer (zero-downtime deploys) |
| Worker | 1 instance running BullMQ jobs (webhooks, outbox, scheduled jobs) |
| Admin/POS app | Static build served from the CDN |
| Storefront | Next.js server (or the platform's Next.js hosting) in the same region |
| Database | Supabase PostgreSQL, Mumbai, Pro plan + point-in-time recovery add-on, Data API off ([D-016](DECISIONS.md)). Any managed PostgreSQL works |
| Redis | Managed, private network only |
| Storage | S3-compatible bucket, private, served through the CDN with signed URLs where needed |

---

## 2a. Vercel: free, for testing (decision D-021)

Vercel's free Hobby plan needs no card, but **it allows non-commercial use only**: fine for testing
and showing the shop (Razorpay test mode), not for selling. Before taking real orders, move to Vercel
Pro (same setup) or Fly.io (§2b).

How it runs: the store (`/`) and staff app (`/staff`) are static files; the API is one function in
Mumbai (`bom1`) that Vercel starts on demand; photos are in the database (`FILE_STORAGE=database`).
Nothing runs between requests, so a free timer service calls `/api/v1/internal/run-jobs` every few
minutes (expiring unpaid orders, catching missed payments), plus a daily Vercel cron as a backstop.
The files: `vercel.json`, `scripts/vercel-build.mjs`, `apps/api/src/vercel.ts`.

### First deploy

1. **Supabase** set up (DEVELOPMENT.md "Using Supabase"), with the two database addresses in
   `apps/api/.env` (they can stay switched off with `# `) and `apps/api/supabase-ca.crt` committed.
2. **The code on GitHub:** commit and push; Vercel builds from the repository.
3. **Vercel project:** sign up at vercel.com with GitHub (Hobby), **Add New → Project**, import the
   repository. Leave Framework Preset as *Other*; the commands come from `vercel.json`. Don't deploy
   yet if it offers; note the address it will use (`https://<project>.vercel.app`).
4. **Settings file:** in PowerShell, in the project folder:
   ```powershell
   node scripts/make-vercel-env.mjs https://<project>.vercel.app
   ```
   It writes `apps/api/.env.vercel` (git-ignored). If it lists anything still to fill in (Razorpay
   test keys from the Razorpay dashboard), open the file and replace the `PASTE_..._HERE` values.
5. **Paste the settings:** Vercel → Project → **Settings → Environment Variables**, paste the whole
   file's contents into the first box (Vercel splits them), choose Production, **Save**. Don't add
   `NODE_ENV`: the build sets production itself.
6. **Deploy:** Deployments → **Redeploy** (or push a commit). The build applies the database
   migrations first.
7. **Create the shop:** open `https://<project>.vercel.app/staff` → **New shop? Set it up**.
8. **Timer:** at cron-job.org (free), create a job: URL
   `https://<project>.vercel.app/api/v1/internal/run-jobs`, every 5 minutes, with a request header
   `Authorization` = `Bearer ` followed by `CRON_SECRET` from `apps/api/.env.vercel`.
9. **Razorpay webhook:** URL `https://<project>.vercel.app/webhooks/razorpay`, secret =
   `RAZORPAY_WEBHOOK_SECRET` from `apps/api/.env.vercel`, events `payment.captured`, `order.paid`,
   `refund.processed`, `refund.failed`.

**Updating:** push to GitHub; Vercel rebuilds and migrates. **Limits to know:** uploads are capped
at 4.5 MB (the staff app shrinks photos well below that); rate limits are kept per function
instance, so they're looser than on one server; customer login codes need 2Factor (§2c), and
password-reset email isn't connected yet.

---

## 2b. Fly.io: one always-on machine (decision D-020)

The reference setup above is where we grow to. Here one machine on Fly.io in Mumbai runs the
whole shop: the storefront at `/`, the staff app at `/staff`, and the API (which serves both
apps). It sits next to the Supabase database, also in Mumbai. The files involved are `Dockerfile`
and `fly.toml` at the repo root.

**Cost:** Fly's Free plan covers $5 of usage a month once a card is added. One 512 MB machine plus a
1 GB volume is about $3.84 at Fly's US prices; check the Mumbai price in Fly's billing page.

### First deploy

Run these in PowerShell from the repo folder. **Never paste keys or passwords into chat or
commit them:** they go only into the `fly secrets set` command.

1. **Supabase:** follow DEVELOPMENT.md "Using Supabase" up to step 4: a Mumbai project, Data API
   off, the `retail_app` role, and the certificate saved as `apps/api/supabase-ca.crt`. The image
   includes that file; it isn't a secret.
2. **Fly account:** sign up at fly.io and add a card under Billing (this turns on the Free plan).
3. **Install Fly's tool and sign in** (Fly's official installer; open a new PowerShell window
   afterwards so `fly` is found):
   ```powershell
   iwr https://fly.io/install.ps1 -useb | iex
   ```
   ```powershell
   fly auth login
   ```
4. **Create the app** (the name becomes `https://<name>.fly.dev`, so pick something like your
   shop's name), then put the same name in `fly.toml` (`app = "..."`):
   ```powershell
   fly apps create <name>
   ```
5. **Create the photo volume** in Mumbai:
   ```powershell
   fly volumes create shop_data --region bom --size 1
   ```
6. **Make three random secrets.** Run this three times and keep each output (session, encryption,
   webhook):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
7. **Set the secrets.** Use single quotes so PowerShell leaves `$` and `&` alone. The two database
   addresses follow `.env.example`; Razorpay test keys come from the Razorpay dashboard.
   ```powershell
   fly secrets set --stage DATABASE_URL='postgres://retail_app.<ref>:<password>@<pooler-host>:6543/postgres?sslmode=verify-full&sslrootcert=./supabase-ca.crt' MIGRATION_DATABASE_URL='postgres://postgres.<ref>:<password>@<pooler-host>:5432/postgres?sslmode=verify-full&sslrootcert=./supabase-ca.crt' SESSION_SECRET='<secret 1>' FIELD_ENCRYPTION_KEY='<secret 2>' RAZORPAY_WEBHOOK_SECRET='<secret 3>' RAZORPAY_KEY_ID='rzp_test_...' RAZORPAY_KEY_SECRET='<key secret>' STAFF_APP_URL='https://<name>.fly.dev/staff' ALLOWED_ORIGINS='https://<name>.fly.dev'
   ```
8. **Deploy.** Fly builds the image, applies the database migrations (`release_command`), then
   starts one machine:
   ```powershell
   fly deploy --ha=false
   ```
9. **Create the shop:** open `https://<name>.fly.dev/staff`, choose **New shop? Set it up**, and
   enter the shop name and your owner account. Sign-up then closes; the team joins by invite. Until
   this is done, the store page shows an error.
10. **Razorpay webhook:** URL `https://<name>.fly.dev/webhooks/razorpay`, secret = secret 3, events
    `payment.captured`, `order.paid`, `refund.processed`, `refund.failed`.

### Afterwards

- **Updating:** `fly deploy --ha=false` again. Migrations run first; photos stay on the volume.
- **Logs and health:** `fly logs`, `fly status`.
- **Changing a secret** (for example switching to live Razorpay keys): `fly secrets set NAME='value'`
  restarts the machine with it.
- **Your own domain:** `fly certs add yourshop.in`, point the domain's DNS where Fly says, then add
  `https://yourshop.in` to `ALLOWED_ORIGINS` and update `STAFF_APP_URL`.
- **SMS login codes:** add the 2Factor settings (§2c) with `fly secrets set`. Email isn't connected
  yet, so password-reset emails fail; staff sign-in, the counter and invite links work.
- **More shops on one server:** set `SIGNUP_OPEN=1` to let anyone create a shop.

---

## 2c. SMS login codes: 2Factor

Customers sign in with a one-time code by SMS. Without a provider, codes only print in the API's log
in development, and the live site refuses to send them, so online customers can't sign in to pay.
India requires every business sending SMS to register on a telecom DLT portal (the business, a sender
name and each message template). 2Factor offers free help with that, usually 1–3 working days; the
shop's documents (PAN, maybe GST) are needed.

1. **Sign up at 2factor.in** and follow its DLT onboarding: register the shop, a 6-letter sender
   name, and an OTP template, for example
   `{#var#} is your login code for <Shop name>. It expires in 5 minutes.`
2. **When the template is approved**, find in the 2Factor dashboard: the **API key**, and the
   **template's name** as 2Factor shows it.
3. **Check the API** in 2Factor's docs or dashboard: the code calls
   `GET https://2factor.in/API/V1/{key}/SMS/{phone}/{code}/{template}` and expects
   `{"Status":"Success",...}` (`twoFactorSender` in `apps/api/src/core/messaging.ts`). If 2Factor
   shows a different format, adjust that one function.
4. **Settings:** `TWOFACTOR_API_KEY` and `TWOFACTOR_TEMPLATE` in `apps/api/.env` (local testing sends
   real SMS), then in the live settings: re-run `node scripts/make-vercel-env.mjs <address>` and paste
   again on Vercel, or `fly secrets set` on Fly.

A failed send shows customers "Couldn't send the code just now"; the server log records 2Factor's
reason (never the key, which travels in the request address).

## 2d. Password-reset emails: Brevo

Staff who forget their password get a reset link by email. Without a provider the link only prints in
the API's log in development, and on the live site the staff app says reset by email isn't switched on.
Brevo sends up to 300 emails a day free, from an address you verify (a domain isn't required, though a
shop domain lands in fewer spam folders).

1. **Sign up at brevo.com** (free plan). If Brevo asks to review the account before it sends, answer
   its form; that can take a day.
2. **Verify the sender:** Senders, Domains & Dedicated IPs → Senders → Add a sender. Use the shop's
   name and the address emails should come from; Brevo emails that address a link or code to confirm it.
3. **Create an API key:** SMTP & API → API keys → Generate a new API key (copy it once; Brevo won't
   show it again).
4. **Settings:** in `apps/api/.env`, `BREVO_API_KEY` (the key), `EMAIL_FROM` (the verified address) and
   `EMAIL_FROM_NAME` (for example the shop's name); then in the live settings: re-run
   `node scripts/make-vercel-env.mjs <address>` and paste again on Vercel (or `fly secrets set` on Fly),
   and redeploy.

The code posts to `https://api.brevo.com/v3/smtp/email` (`brevoEmailSender` in
`apps/api/src/core/messaging.ts`). A failed send never shows on the reset screen (the answer is the same
whether or not the email has an account); the server log records Brevo's reason, never the key.

---

## 3. CI/CD pipeline

> **Built so far:** `.github/workflows/ci.yml` runs the type check and all tests on every push to
> `main` and every pull request. Deploys: Vercel builds on every push (§2a); Fly.io by hand (§2b). The steps below come later.

**On every pull request**

1. Install with frozen lockfile
2. Lint, typecheck, module-boundary check
3. Unit + integration tests (Testcontainers PostgreSQL)
4. Authorization and tenant-isolation suites
5. SAST, dependency audit, secret scan
6. Build all apps

**On merge to `main`**

1. Build container images tagged with the commit SHA
2. Deploy to **staging**: run migrations, then roll out the apps
3. Smoke tests + Playwright end-to-end suite against staging
4. **Manual approval** → deploy the same images to production
5. Post-deploy smoke test; automatic rollback if health checks fail

Production deploys happen outside peak shop hours. No deploys during festival rush days
unless it's a fix.

---

## 4. Database migrations

- Migrations run **before** the new app version rolls out, so they must work with both the
  old and new code.
- **Expand → migrate → contract:** add the new column/table, deploy code that writes both
  and reads the new one, backfill, then remove the old one in a later release.
- No destructive change (drop, rename, type narrowing) in the same release that stops using it.
- Long backfills run as background jobs, not inside the migration.

## 5. Releases and rollback

- Rollback = redeploy the previous image. Because migrations are backwards-compatible, the
  old code still works on the new schema.
- Migrations are forward-only. A bad migration is fixed with a new migration.
- Feature flags (settings per business) let risky features be switched off without a deploy.

## 6. Configuration and secrets

- Non-secret config: environment variables in the platform's config.
- Secrets: the platform's secret manager, injected at runtime
  ([SECURITY.md §14](SECURITY.md#14-secrets-management)).
- Variable names: [DEVELOPMENT.md §11](DEVELOPMENT.md#11-environment-variables).

---

## 7. Backups

| What | How | Retention |
|---|---|---|
| Database | Managed point-in-time recovery | 7–35 days (max available) |
| Database | Daily encrypted logical dump to a separate account/second Indian region | 35 daily, 12 monthly |
| Object storage | Versioning on; daily replication | 35 days of versions |
| Restore drill | Quarterly, into a scratch environment + integrity checks | Record the duration (RTO ≤ 4 h) |

---

## 8. Monitoring and alerting

| Signal | Tool / method | Alert when |
|---|---|---|
| Uptime | External checks on storefront, app, `/health/ready` | Down for 2 min |
| Errors | Error tracking (e.g. Sentry) on api, admin, storefront | New error type or spike |
| Latency | Request metrics | Bill commit p95 > 1 s or scan lookup p95 > 200 ms for 10 min |
| Queue | BullMQ depth and failed jobs | Webhook queue backlog > 5 min, any job failing repeatedly |
| Webhooks | Signature failures, processing errors | Any spike |
| Database | CPU, connections, storage, replication | > 80 % sustained |
| Integrity | Nightly checks ([DATA_MODEL.md §4](DATA_MODEL.md#4-integrity-checks-nightly-job)) | Any failure |
| Security | See [SECURITY.md §16](SECURITY.md#16-logging--monitoring) | As listed there |

Alerts go to the developer on call **and** the owner's phone (WhatsApp/SMS/email) for
anything that affects the counter or payments.

**Health endpoints:** `/health/live` (process up) and `/health/ready` (database and Redis
reachable).

---

## 9. Scheduled jobs

| Job | Schedule (IST) | Purpose |
|---|---|---|
| Release expired reservations | Every minute | [INVENTORY.md §5](INVENTORY.md#5-reservations-online-orders) |
| Pending-order Razorpay check | Every 5 min | [PAYMENTS.md §7](PAYMENTS.md#7-missed-webhooks-and-reconciliation) |
| Outbox dispatcher | Continuous | WhatsApp/SMS/email, notifications |
| Low-stock digest | Daily 09:00 | [INVENTORY.md §8](INVENTORY.md#8-low-stock-alerts) |
| Razorpay payments sweep | Daily 02:00 | Unmatched captured payments |
| Settlement fetch & match | Daily 06:00 | [PAYMENTS.md §10](PAYMENTS.md#10-settlements-and-reconciliation-p4) |
| Integrity checks | Daily 03:00 | Stock, ledger, totals |
| Idempotency key cleanup | Daily | Delete keys older than 7 days |
| Backup verification | Daily | Confirm last backup exists and is recent |

---

## 10. Runbooks

### Counter can't bill (API down)
1. Check the uptime alert and error tracker for the cause.
2. Tell the counter to use the fallback: handwritten bill book with serial numbers.
   Enter those bills later with their original date.
3. If a deploy caused it, roll back (§5).

### Printer not printing
Billing continues; reprint from the invoice list later. Check paper, cable and that the
printer is the default; restart the print agent (P3+).

### Webhook backlog / payments stuck "pending"
1. Check the worker is running and the queue depth.
2. Check webhook signature failures (wrong secret after rotation?).
3. The pending-order job will catch up; trigger it manually if needed.

### Restore the database
1. Decide the restore point (just before the incident).
2. Restore to a **new** instance with point-in-time recovery.
3. Run integrity checks on it.
4. Point the app at it (maintenance mode on), verify, maintenance mode off.
5. Re-enter anything that happened after the restore point from paper/Razorpay records.

### Leaked Razorpay key or webhook secret
1. Regenerate the key / webhook secret in the Razorpay dashboard.
2. Update the secret manager; redeploy api and worker.
3. Review Razorpay dashboard activity and our refunds for anything unexpected.
4. Follow [SECURITY.md §19](SECURITY.md#19-incident-response).

### Compromised staff account
1. Deactivate the membership (revokes all sessions).
2. Revoke the devices they used if needed.
3. Review the audit log and exception report for their recent actions.
4. Reverse any fraudulent documents with proper credit notes/adjustments.

### Suspicious refunds
1. Remove `orders.refund` / `returns.refund_cash` from the role temporarily.
2. Review refunds in the audit log and Razorpay dashboard.
3. Contact Razorpay support if money left through the gateway fraudulently.

---

## 11. Scaling path

| When | Do |
|---|---|
| Reports slow down | Read replica for reports; materialised summaries refreshed nightly |
| Many shops (SaaS) | More API instances; connection pooling (PgBouncer); per-tenant rate limits |
| Heavy storefront traffic | Cache catalog pages at the CDN; ISR for product pages |
| Very large tenants | Partition `stock_movements` and `journal_lines` by date |

---

## 12. Go-live checklist

- [ ] Domains, DNS and TLS for store, app and API
- [ ] Production secrets in the secret manager; Razorpay **live** keys and webhook configured
- [ ] Supabase: Data API off, app connects as `retail_app` with `sslmode=verify-full`, backups/PITR on
- [ ] Policy pages published; Razorpay live activation confirmed
- [ ] Opening balances (cash, bank, parties) and opening stock imported and checked
- [ ] Staff accounts created with the right roles; 2FA on for privileged users
- [ ] Counter devices registered; scanners, receipt and label printers tested
- [ ] One live test sale + refund with a small amount, at the counter and online
- [ ] Backups running and one restore drill done
- [ ] Monitoring and alerts reach the owner's phone
- [ ] [Security go-live checklist](SECURITY.md#20-go-live-security-checklist) complete
- [ ] Paper fallback bill book at the counter, with instructions
