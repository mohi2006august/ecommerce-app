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

## 3. CI/CD pipeline

> **Built so far:** `.github/workflows/ci.yml` runs the type check and all tests on every push to
> `main` and every pull request. The `Dockerfile` at the repo root builds the API image (run
> `node scripts/migrate.ts` before starting a new version). The deploy steps below come later.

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
