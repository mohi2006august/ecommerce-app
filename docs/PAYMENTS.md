# Payments

How money comes in and goes out: counter tenders, Razorpay for the online store, refunds,
and reconciling Razorpay payouts with the books.

> Razorpay API details below reflect its public docs at the time of writing. Check the
> current Razorpay documentation when implementing, especially webhook event names and
> QR code parameters.

---

## 1. Payment methods

| Channel | Method | Confirmed by | Account debited |
|---|---|---|---|
| POS | Cash | Cashier | Cash – Counter |
| POS | UPI, dynamic QR (Razorpay) | Razorpay webhook | Razorpay clearing |
| POS | UPI, static QR (shop's own bank UPI) | Cashier taps "Received" (+ optional UTR) | Bank |
| POS | Card on external terminal | Cashier records approval code | Card terminal clearing |
| POS | Credit (udhaar) | System (credit-limit check) | Accounts receivable |
| POS / online | Store credit | System | Customer advances |
| Online | Razorpay (UPI, cards, netbanking, wallets) | Razorpay webhook | Razorpay clearing |
| Online | Cash on delivery | Delivery staff marks collected | Cash |

Posting rules for each are in [ACCOUNTING.md §3](ACCOUNTING.md#3-posting-rules).

---

## 2. Razorpay account setup

- **Start KYC early.** Activation needs business documents and a live website with policy
  pages (terms, privacy, refund/cancellation, shipping, contact). Begin during Phase 1 so
  it's ready for Phase 2.
- **Separate test and live keys.** Test keys in local/staging, live keys only in
  production (see [SECURITY.md §14](SECURITY.md#14-secrets-management)).
- **Automatic capture:** enable automatic capture of authorized payments in the dashboard,
  so a successful payment becomes `captured` without an extra API call.
- **Webhook:** one endpoint per environment, its own webhook secret (different from the API
  key secret), subscribed to the events in §5.
- **2FA** on the Razorpay dashboard for every user. Only the owner has refund rights there.

---

## 3. Online checkout flow

```mermaid
sequenceDiagram
    participant C as Customer
    participant S as Storefront
    participant API
    participant R as Razorpay
    C->>S: Place order
    S->>API: POST /store/v1/checkout (Idempotency-Key)
    API->>API: Re-price cart from DB, validate delivery
    API->>API: Create order (pending_payment) + reserve stock (15 min)
    API->>R: Create Razorpay order (amount in paise, receipt = our order no.)
    API-->>S: razorpay_order_id, key_id, amount
    S->>R: Open Razorpay Checkout
    R-->>S: payment_id + signature (handler)
    S->>API: POST /store/v1/checkout/confirm (UX only)
    R-->>API: Webhook payment.captured / order.paid
    API->>API: Verify signature, dedupe, fetch payment from Razorpay
    API->>API: Amount matches? → order placed, payment recorded as advance
    API-->>C: Order confirmation (WhatsApp / email)
```

Server-side Razorpay order:

```json
{
  "amount": 118000,
  "currency": "INR",
  "receipt": "WEB-2627-000045",
  "notes": { "order_id": "<our uuid>", "business_id": "<uuid>" }
}
```

Rules:

1. **The amount always comes from our database**, never from the browser.
2. Only the public `key_id` goes to the browser. The key secret never leaves the server.
3. One Razorpay order per checkout attempt. A retry on the same order reuses it.

---

## 4. Client-side callback (UX only)

After payment, Razorpay Checkout gives the browser `razorpay_payment_id`,
`razorpay_order_id` and `razorpay_signature`. The server checks:

```
expected = HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, key_secret)
valid    = timing_safe_equal(expected, razorpay_signature)
```

If valid, show "Payment received, confirming…" and wait for the order to become `placed`.
**This callback never marks an order paid on its own.** The browser can be closed,
offline or tampered with. The webhook decides.

---

## 5. Webhooks

**Endpoint:** `POST /webhooks/razorpay`

**Subscribed events:** `payment.captured`, `payment.failed`, `order.paid`,
`refund.processed`, `refund.failed`, `qr_code.credited`, `qr_code.closed`.

### Handler (keep it fast)

```
1. Read the RAW request body (before any JSON parsing).
2. expected = HMAC_SHA256(raw_body, webhook_secret)
   If !timing_safe_equal(expected, header['X-Razorpay-Signature']) → 400, log, alert on spikes.
3. INSERT INTO gateway_events (provider, event_id, …)
   event_id from header 'x-razorpay-event-id'.
   Unique violation → already seen → return 200.
4. Enqueue a job with the event id. Return 200 immediately.
```

### Job (does the real work)

```
1. Fetch the payment (or refund / QR) from the Razorpay API. Don't trust the webhook
   payload alone for amounts and status.
2. Find our order via notes.order_id / razorpay_order_id.
3. Check: status = captured, currency = INR, amount = order total.
   Mismatch → mark order 'payment_review', alert the owner, DO NOT fulfil.
4. Apply the state transition (idempotent, see §6) in one DB transaction:
   payment row + journal entry + order status + reservation becomes "paid" (no expiry).
5. Mark gateway_events.processed_at. On error, record it and let the job retry.
```

Webhooks can arrive **late, twice or out of order** (`order.paid` before
`payment.captured`). Every handler is safe to run more than once, and transitions only
move forward.

---

## 6. Order payment states

```
pending_payment ──payment captured──► paid ──partial/full refund──► partially_refunded / refunded
       │
       ├──payment failed──► (stays pending_payment; customer can retry)
       └──15 min, nothing captured──► expired (reservation released)
```

`payment.failed` doesn't cancel the order. The customer can retry until the reservation
expires.

---

## 7. Missed webhooks and reconciliation

Webhooks can be missed (outage, misconfiguration). Safety nets:

| Job | Frequency | What it does |
|---|---|---|
| Pending-order check | Every 5 min | For orders `pending_payment` older than 5 min, fetch the Razorpay order's payments. If captured, process as if the webhook arrived |
| Before expiry | When releasing a reservation | Same check, so we never expire a paid order |
| Daily payments sweep | Daily | List yesterday's captured payments from Razorpay; any not matched to an order → alert |

Captured payments with no matching order (e.g. paid after expiry) are **auto-refunded**,
or attached to the customer as store credit if the owner prefers. Either way it's logged
and alerted.

---

## 8. Counter UPI (dynamic QR)

*(P3; P1 uses the shop's static UPI QR with manual confirmation.)*

1. Cashier chooses UPI → `POST /api/v1/pos/upi-qr` with the amount.
2. The server creates a **single-use, fixed-amount** Razorpay UPI QR code with a short
   expiry, tagged with the counter and cart.
3. The QR shows on the POS screen / customer display.
4. Customer pays → `qr_code.credited` webhook → server records the payment and pushes an
   SSE event → POS shows "Paid ✓" and completes the bill.
   - **Without the webhook** (missed, or the account can't send `qr_code.credited` until Razorpay
     turns on QR Codes): while the counter checks the QR's status, the server asks Razorpay for its
     payments, at most every 3 s. A sweep also checks open QRs from the last 30 minutes every
     minute. Recording is idempotent, so the webhook, the check and the sweep can all run.
5. Cashier can cancel → the server closes the QR.
6. **Paid after cancel/expiry** (race): the payment is recorded and flagged. The cashier
   either attaches it to a new bill or it's refunded. It's never silently lost.

---

## 9. Refunds

| When | How |
|---|---|
| Online order cancelled **before packing** | Refund the advance (no invoice exists yet) |
| Online return **after delivery** | Credit note → refund to the original Razorpay payment |
| POS return paid by dynamic UPI | Refund through Razorpay, or cash if the customer prefers |
| POS return paid in cash | Cash out of the drawer (limit per role) |

Razorpay refund flow:

1. `POST /payments/{payment_id}/refund` with the amount in paise (partial refunds allowed),
   our refund ID in notes, and an idempotency guard (one refund row per request).
2. `refunds.status = pending`, journal entry posted.
3. `refund.processed` webhook → `succeeded`. `refund.failed` → alert. The owner retries or
   refunds another way.

Permission: `orders.refund` (online), `returns.refund_cash` (counter, with limit).

---

## 10. Settlements and reconciliation *(P4)*

Razorpay pays out captured payments to the bank in batches (typically a couple of working
days later), minus fees and GST on fees.

1. **Daily job:** fetch new settlements and their line items from the Razorpay
   settlements / reconciliation API.
2. **Match** each item to our payment or refund by Razorpay ID.
3. **Post** one entry per settlement:

```
Dr Bank                     (net amount)
Dr Payment gateway fees     (fees)
Dr GST input                (GST on fees)
    Cr Razorpay clearing    (gross)
```

4. **Unmatched items** are flagged for review.
5. **Bank match:** the settlement UTR is matched against the bank statement (manual in P4;
   bank statement import later).

When everything is settled, the Razorpay clearing account trends to zero. A balance that
stays old means something wasn't settled or wasn't matched.

---

## 11. Failure scenarios

| Scenario | Outcome |
|---|---|
| Webhook never arrives | Pending-order check (§7) catches it within minutes |
| Same webhook delivered twice | `UNIQUE(provider, event_id)` → second one ignored |
| Customer pays twice for one order | Second payment matched to an already-paid order → auto-refund + alert |
| Amount mismatch | Order goes to `payment_review`; not fulfilled until a human decides |
| POS loses network after the customer paid by QR | Payment recorded via webhook; when the POS reconnects it receives the event and completes the bill (same idempotency key) |
| Refund fails | Alert; refund stays `failed` and visible on the order |
| Razorpay is down | Storefront offers pay-at-pickup / COD if enabled; counter falls back to cash, static UPI or card |
| Payment captured after reservation expired | Re-reserve if stock is available and proceed; otherwise auto-refund and apologise |

---

## 12. Testing

- Use Razorpay **test mode** keys and the test cards / UPI IDs from Razorpay's docs.
- Expose local webhooks with a tunnel (e.g. `cloudflared`, `ngrok`) pointing at a
  **dev-only** webhook secret.
- Keep recorded webhook payloads as fixtures and run the handler against them in
  integration tests, including duplicates and out-of-order delivery.
- Never use live keys outside production.

## 13. Security

Key handling, webhook verification and payment-fraud controls are in
[SECURITY.md §7](SECURITY.md#7-payment-security).
