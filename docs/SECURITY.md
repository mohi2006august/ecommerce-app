# Security

This system handles money, customer personal data and a business's financial records. This
document covers how to report a vulnerability, what we protect, and the controls the system
is built with.

---

## 1. Reporting a vulnerability

**Don't open a public issue.** Email **security@&lt;your-domain&gt;** (replace before going
live) with:

- what you found and where (URL, endpoint, screen)
- steps to reproduce
- what an attacker could do with it

What you can expect:

| Step | Target |
|---|---|
| Acknowledgement | Within 3 business days |
| Initial assessment | Within 7 days |
| Fix for critical / high issues | Within 7 / 30 days of confirmation |
| Credit | Named in release notes if you want |

Please don't access other people's data, run denial-of-service tests, or test against
production payments. Testing in good faith within these rules won't lead to legal action.

## 2. Supported versions

Only the current production release gets security fixes.

---

## 3. What we protect

| Asset | Why it matters |
|---|---|
| **Money flows** | Payments, refunds, payouts. Fraud here is direct loss |
| **Financial records** | Invoices, journals, GST data. Must be complete, untampered and retained for years |
| **Customer personal data** | Names, phone numbers, addresses, order history. Covered by India's DPDP Act |
| **Staff credentials** | Passwords, PINs, 2FA secrets, sessions |
| **Secrets** | Razorpay key secret and webhook secret, database credentials, messaging API keys |
| **Business data** | Prices, costs, margins, supplier terms. Competitively sensitive |
| **Availability** | If the counter can't bill, the shop loses sales |

We **never** handle card numbers. Card entry happens inside Razorpay's checkout or on the
bank's card terminal.

---

## 4. Threat model

| Actor | Example threats | Main mitigations |
|---|---|---|
| **External attacker** | Credential stuffing, SQL injection, XSS, stolen session, account takeover of the owner | Rate limits, 2FA for privileged roles, parameterised queries, CSP, HttpOnly cookies |
| **Malicious customer** | Price tampering at checkout, fake orders, COD abuse, OTP flooding, coupon abuse, stock hoarding via reservations | Server-side pricing, OTP verification + rate limits, reservation caps, COD limits |
| **Payment fraud** | Forged "payment success", replayed webhooks, amount mismatch, refund abuse | Webhook signature checks, fetch-to-confirm, idempotency, amount match, refund permissions |
| **Dishonest staff** | Voids after the customer leaves, fake refunds, unrecorded discounts, stock theft hidden as adjustments, data export | Role limits, manager override, append-only audit log, exception reports, shift variance |
| **Other tenant** *(if SaaS)* | Reading another shop's data via IDOR | Row-level security + tenant from session + isolation tests |
| **Stolen / shared counter device** | Someone uses an unlocked POS | Device registration, auto-lock, PIN, remote revoke |
| **Compromised dependency / CI** | Malicious npm package, leaked secrets in CI | Lockfiles, dependency review, secret scanning, least-privilege CI tokens |
| **Infrastructure incident** | Database loss, region outage, ransomware | Encrypted backups with point-in-time recovery, restore drills |

Any feature touching **money, auth, permissions or personal data** gets a short threat
review in its PR description: what could go wrong and what stops it.

---

## 5. Authentication

| Control | Rule |
|---|---|
| Password storage | **Argon2id** (memory-hard), unique salt per user |
| Password policy | Minimum 10 characters; checked against a breached-password list; no forced periodic rotation |
| 2FA | **TOTP required** for Owner, Manager and Accountant; recovery codes shown once, stored hashed |
| Counter PINs | 4–6 digits, hashed, **only valid on a registered device**, locked after 5 wrong attempts (manager unlock) |
| Sessions | Random token in an HttpOnly, Secure, SameSite=Lax cookie, stored only as a SHA-256 hash, checked on every request ([D-014](DECISIONS.md)). Staff (`sid`, path `/api`) and customer (`cid`, path `/store`) sessions are separate |
| Session limits | Back office: 12 h absolute, 30 min idle. POS: tied to the device and shift |
| Logout / deactivation | Revokes the session row; deactivated staff are rejected on their very next request (membership is checked every time) |
| Password reset | Single-use, 15-minute token; all sessions revoked after reset; the account owner is notified |
| Customer login | Phone OTP: 6 digits, 5-minute expiry, max 5 attempts, rate-limited per phone/IP/device |
| Brute force | Progressive delays and temporary lockouts on login, PIN, OTP and override endpoints |

## 6. Authorization & tenant isolation

- **Deny by default.** Every endpoint declares a permission; undeclared endpoints fail CI.
  See [STAFF_AND_PERMISSIONS.md §10](STAFF_AND_PERMISSIONS.md#10-enforcement-rules-for-developers).
- **Checks happen on the server**, in the service layer, using server-computed values.
- **Tenant comes from the session**, never from the request.
- **Postgres row-level security** on every business table: each transaction sets
  `app.business_id`, and RLS policies filter on it. Even a missing `WHERE` clause can't
  leak another business's rows.
- **IDOR protection:** every lookup by ID also checks ownership (RLS + service check); IDs
  are UUIDs.
- **Isolation tests:** automated tests create two businesses and try to read/write each
  other's data through every endpoint.

## 7. Payment security

| Control | Detail |
|---|---|
| PCI scope | Card data never touches our servers (Razorpay Checkout / bank terminals). This keeps us in the smallest PCI DSS scope; confirm the self-assessment type with Razorpay |
| No card storage | We never store card numbers (RBI rules also prohibit merchants from storing card data) |
| Server-side amounts | Order amounts are computed from our database; client totals are ignored |
| Webhook authenticity | HMAC-SHA256 of the **raw body** with the webhook secret, timing-safe comparison; failures logged and alerted on spikes |
| Fetch to confirm | Payment status and amount are re-fetched from the Razorpay API before marking anything paid |
| Idempotency | `UNIQUE(provider, event_id)` for webhooks; `Idempotency-Key` for every money/stock POST |
| Amount match | Paid amount must equal the order total in INR, otherwise the order goes to manual review |
| Refunds | Permission-gated, limited, audit-logged; refund rights on the Razorpay dashboard limited to the owner |
| Keys | Key secret and webhook secret are separate, server-only, per environment, rotated yearly and immediately on suspicion |

Full flow: [PAYMENTS.md](PAYMENTS.md).

## 8. Application security (OWASP Top 10)

| Risk | Our controls |
|---|---|
| Broken access control | §6: deny-by-default permissions, RLS, ownership checks, permission-matrix tests |
| Cryptographic failures | TLS everywhere, encryption at rest, Argon2id, encrypted TOTP secrets, no home-made crypto |
| Injection | ORM / parameterised queries only; raw SQL reviewed and parameterised; schema validation (zod) on every input |
| Insecure design | Threat review for money/auth features; immutable ledgers; idempotency; server-side pricing |
| Security misconfiguration | Hardened defaults, security headers (§9), no debug output in production, infrastructure as code reviewed in PRs |
| Vulnerable components | Lockfiles, automated dependency updates, `pnpm audit` in CI, minimal dependencies |
| Identification & auth failures | §5: 2FA, rate limits, rotation, lockouts |
| Software & data integrity | Signed webhooks, CI with protected branches and required reviews, pinned GitHub Actions, no `curl \| sh` in builds |
| Logging & monitoring failures | §16: audit log, security alerts, centralised logs |
| SSRF | No user-supplied URLs fetched server-side; outbound calls only to an allowlist (Razorpay, messaging provider, storage) |

## 9. Web application controls

| Control | Rule |
|---|---|
| CSRF | SameSite cookies **plus** a CSRF token (or `Origin` check) on state-changing requests |
| XSS | Framework auto-escaping; product descriptions sanitised server-side (allowlist HTML); strict **Content-Security-Policy** with nonces; no `dangerouslySetInnerHTML` on user content |
| Security headers | HSTS (with preload once stable), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `frame-ancestors 'none'` (except where embedding is needed), `Permissions-Policy` limiting camera to the POS origin |
| CORS | Explicit allowlist of our own origins; no wildcard with credentials |
| File uploads | Product photos only: JPEG/PNG/WebP recognised from the bytes (the Content-Type header isn't trusted), 6 MB and 6000 px limits, 8 per product, staff with `products.edit` only. Stored under random names; served with `nosniff` and a `sandbox` CSP. No SVG. The staff app re-encodes photos before upload, which also strips EXIF data such as phone GPS location. *Gap:* the bulk `photos` script uploads files as they are; re-encode server-side when moving to object storage + CDN |
| Rate limiting | Per IP and per account on auth, PIN, OTP, override, checkout, search; stricter for anonymous storefront traffic |
| Bot / abuse protection | OTP limits per phone number (stops SMS-pumping fraud), challenge on suspicious checkout traffic, max open reservations per customer |
| Error handling | Generic messages to clients; details only in server logs with a request ID |
| Signed links | Invoice PDFs and e-receipts use signed, expiring URLs |

## 10. Data protection & privacy

### Data inventory

| Data | Classification | Protection |
|---|---|---|
| Staff passwords, PINs, recovery codes | Secret | Hashed (Argon2id) |
| TOTP secrets, provider API keys stored in DB | Secret | Field-level encryption (keys in the secret manager) |
| Customer name, phone, address, GSTIN | Personal | Encrypted at rest (disk/DB); access by permission; masked in logs |
| Orders, invoices, payments | Financial + personal | Encrypted at rest; immutable; retained per tax law |
| Product, price, cost data | Business confidential | Cost visible only with `stock.view_cost` |

### Principles

- **Collect the minimum:** phone + name for customers; address only for delivery.
- **India data residency:** primary database, backups and logs stored in Indian regions.
- **DPDP Act 2023 (and its Rules):**
  - Clear notice at sign-up/checkout of what we collect and why
  - Separate, opt-in **consent for marketing** messages, easy to withdraw
  - Access and correction requests honoured. Deletion requests honoured except where tax
    or accounting law requires keeping records; those are kept, restricted, and deleted
    when the retention period ends
  - Personal-data breaches reported to the Data Protection Board and affected people as
    the law requires (see §19)
  - Confirm current obligations with legal counsel; the Rules phase in over time
- **Retention:** financial records ≥ 8 years (see [REQUIREMENTS.md §5](REQUIREMENTS.md#5-non-functional-requirements));
  abandoned carts 30 days; OTP records 30 days; security logs 1 year.

## 11. Financial integrity controls

| Control | How |
|---|---|
| Immutable posted documents | No UPDATE/DELETE paths for posted invoices, journals, movements; corrections are reversals/credit notes |
| Balanced journals | Deferred database constraint trigger rejects unbalanced entries |
| Gap-free numbering | Invoice numbers allocated with row locks inside the posting transaction |
| Period locks | Postings before the lock date are rejected |
| Append-only audit log | The app's database role has INSERT only on `audit_logs` |
| Nightly integrity checks | Stock vs movements, ledger vs sub-ledgers, invoice totals (see [DATA_MODEL.md §4](DATA_MODEL.md#4-integrity-checks-nightly-job)) |
| Segregation of duties | Cashiers can't approve their own overrides; manual journals can't touch control accounts |

## 12. Insider and counter fraud

See [POS.md §13](POS.md#13-counter-fraud-controls) and
[STAFF_AND_PERMISSIONS.md](STAFF_AND_PERMISSIONS.md). In short: limits, manager overrides
with dual audit, no voids after shift close, returns only against real invoices,
no-sale drawer opens logged, exception reports per cashier, shift cash variance, and alerts
on unusual patterns.

## 13. Device security (counters)

- Counters run the POS as an installed PWA in **kiosk / full-screen mode** under a
  standard (non-admin) OS account.
- **Device registration** by a manager; devices can be revoked remotely.
- **Auto-lock** after 5 minutes idle → PIN to resume.
- OS and browser auto-updates on; disk encryption on where supported.
- No personal email, browsing or software installs on billing PCs.
- Camera permission granted only to the POS origin (for camera scanning).

## 14. Secrets management

- Secrets live in the hosting provider's **secret manager** and are injected as environment
  variables at runtime. They're never in the repo, images, logs or client bundles.
- `.env` files are git-ignored; `.env.example` holds placeholder names only.
- **Secret scanning** (e.g. gitleaks) runs in a pre-commit hook and in CI.
- Separate secrets per environment; staging never holds live Razorpay keys.
- Rotation: yearly, on staff/contractor offboarding who had access, and immediately on
  suspected exposure. Runbook in [DEPLOYMENT.md §10](DEPLOYMENT.md#10-runbooks).

## 15. Infrastructure security

- Database and Redis on **private networks only**; no public IPs. On Supabase, the database is
  reachable from the internet, so the protections are a strong `retail_app` password,
  `sslmode=verify-full`, the Data API turned off, and migration 002 revoking the `anon` and
  `authenticated` roles.
- TLS 1.2+ for all traffic, including internal connections to managed services.
- CDN / WAF in front of the storefront and API (bot filtering, basic DDoS protection).
- **MFA required** on the cloud console, GitHub, domain registrar, Razorpay and messaging
  provider accounts.
- Least-privilege IAM: the app's runtime role can only reach what it needs; humans use
  separate, audited admin access.
- Minimal container images, run as non-root, rebuilt regularly for OS patches.

## 16. Logging & monitoring

- Structured JSON logs with a request ID on every line.
- **Never logged:** passwords, PINs, OTPs, tokens, secrets, full card data (we never have
  it). Phone numbers masked (`98•••••210`).
- Centralised log storage in India, kept **at least 180 days** (CERT-In expects logs to be
  kept for 180 days; confirm applicability).
- Security alerts to the owner/developer:
  - spikes in failed logins, PIN lockouts or OTP requests
  - webhook signature failures
  - role/permission changes, new admin devices
  - unusual refunds, voids or stock adjustments
  - integrity-check failures

## 17. Backups & disaster recovery

| Item | Target |
|---|---|
| Point-in-time recovery | Enabled on the managed database |
| Recovery point objective (RPO) | ≤ 15 minutes |
| Recovery time objective (RTO) | ≤ 4 hours |
| Daily encrypted backups | Kept 35 days; monthly kept 1 year; copy in a second Indian region / separate account |
| Restore drill | Quarterly: restore to a scratch environment, run integrity checks, record the time taken |

## 18. Secure development lifecycle

- `main` is protected: PRs only, at least one review, CI green, no force pushes.
- CI runs: lint, typecheck, tests (including authz and tenant-isolation suites), SAST
  (e.g. Semgrep/CodeQL), dependency audit, secret scan.
- Automated dependency update PRs, reviewed weekly; GitHub Actions pinned to commit SHAs.
- **PR checklist** for money/auth changes: permission declared, server-side validation,
  idempotency, audit log, tests for abuse cases. See
  [DEVELOPMENT.md §8](DEVELOPMENT.md#8-code-review-checklist).
- Pre-release: run the go-live checklist (§20) for major releases.

## 19. Incident response

| Severity | Examples | Response |
|---|---|---|
| **SEV1** | Data breach, payment fraud in progress, production down at the counter | Immediately; all hands |
| **SEV2** | Leaked secret, partial outage, integrity-check failure | Same day |
| **SEV3** | Vulnerability with no evidence of exploitation | Within the fix targets in §1 |

Steps: **detect → contain → eradicate → recover → review.**

1. **Contain:** revoke sessions/keys, deactivate accounts, block IPs, disable the affected
   feature (feature flag).
2. **Preserve evidence:** snapshot logs and the database before cleaning up.
3. **Notify** as required:
   - **CERT-In:** reportable cyber incidents within **6 hours** of noticing them (confirm applicability)
   - **Data Protection Board and affected individuals** for personal-data breaches (DPDP Act)
   - **Razorpay** for anything payment-related
   - Affected customers and staff, in plain language
4. **Post-incident review** within 5 days: timeline, root cause, fixes, and what stops it
   happening again. No blame.

Common runbooks (leaked Razorpay key, compromised staff account, suspicious refunds) are in
[DEPLOYMENT.md §10](DEPLOYMENT.md#10-runbooks).

## 20. Go-live security checklist

- [ ] TLS, HSTS and security headers verified (e.g. with an online header scanner)
- [ ] 2FA enabled for every owner/manager/accountant account
- [ ] MFA on cloud, GitHub, registrar, Razorpay, messaging accounts
- [ ] Live Razorpay keys and webhook secret only in production's secret manager
- [ ] Webhook signature verification tested with a forged request (must be rejected)
- [ ] Tenant-isolation and permission-matrix test suites green
- [ ] Rate limits active on login, PIN, OTP, override, checkout
- [ ] Backups running; one restore drill completed
- [ ] Security alerts reach a real person's phone
- [ ] Counter devices registered, auto-lock on, non-admin OS accounts
- [ ] `security@` mailbox live and monitored
- [ ] Privacy policy and consent text reviewed
