# Online store

The shop's own website. It sells from the **same catalog and the same stock** as the
counter. The server is the only source of truth for prices, stock and payment status.

---

## 1. Pages

| Page | Notes |
|---|---|
| Home | Banner, featured categories and products (configurable) |
| Category / listing | Filters (size, colour, price, brand), sort, pagination |
| Search | Name, brand, SKU; typo-tolerant |
| Product | Images, variants, price, MRP, stock status, delivery check by pincode, share buttons |
| Cart | Server-side cart; prices re-checked at checkout |
| Checkout | Phone OTP, address, delivery option, payment |
| Order confirmation & tracking | Status timeline, invoice download when available |
| Account | Orders, addresses, return requests |
| Policy pages | About, Contact, Terms, Privacy, Refund & cancellation, Shipping. **Required for Razorpay activation** |

---

## 2. What appears online

A variant is visible online when:

- `products.is_online = true`, the product isn't archived, and it has at least one image and a price.
- Price shown = `online_price_paise` if set, otherwise `price_paise`. MRP shown if higher.

Stock display uses `available` (on hand − reserved):

| Available | Shown as |
|---|---|
| > 5 | In stock |
| 1–5 | Only *N* left |
| 0 (or ≤ safety buffer) | Out of stock. "Notify me" later |

The optional **safety buffer** hides the last *N* units online so the counter and the
website don't both sell the last piece.

---

## 3. Customers

- **Phone OTP login.** Guest checkout still verifies the phone with an OTP, which cuts fake
  orders and COD abuse.
- A verified phone links to (or creates) a **party** record, so the same customer has
  one ledger across counter and online.
- OTP endpoints are rate-limited per phone, IP and device (see
  [SECURITY.md §9](SECURITY.md#9-web-application-controls)).

---

## 4. Cart and checkout

1. **Cart** is stored server-side, keyed by a cookie. It doesn't reserve stock.
2. **Checkout:**
   - Phone OTP → address (pincode decides the state, which decides CGST+SGST vs IGST; see
     [GST.md §3](GST.md#3-which-gst-applies)).
   - Delivery option and fee from the pincode (§6).
   - Payment method: Razorpay, or COD if enabled (with an order value cap).
3. **Place order:** prices recalculated from the database, stock reserved for 15 minutes,
   Razorpay order created. See [PAYMENTS.md §3](PAYMENTS.md#3-online-checkout-flow).

---

## 5. Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending_payment: checkout
    pending_payment --> placed: payment captured / COD confirmed
    pending_payment --> expired: 15 min unpaid
    placed --> packed: items verified, invoice posted, stock out
    placed --> cancelled: by customer or shop (refund advance)
    packed --> shipped: courier / local delivery
    packed --> ready_for_pickup: pickup orders
    shipped --> delivered
    ready_for_pickup --> collected
    delivered --> return_requested
    return_requested --> returned: approved, credit note, refund
    expired --> [*]
    cancelled --> [*]
    collected --> [*]
    returned --> [*]
```

- **Invoice at packing,** not at payment. Payment before packing is a customer advance
  (see [ACCOUNTING.md §3.1](ACCOUNTING.md#31-sales)). That makes cancellations before
  packing a plain refund.
- Every transition is written to `order_events` with who did it.
- Customers can cancel themselves until `packed`. After that it's a return.

---

## 6. Fulfilment (back office)

1. **Order queue:** new orders with a sound/notification; filter by status and delivery type.
2. **Pick list:** printable, grouped by shelf/category.
3. **Pack:** scan each item to verify (catches wrong size/colour). On success the invoice is
   posted, the reservation becomes a `SALE_OUT` movement, and the invoice + delivery slip print.
4. **Ship / ready:** enter courier and tracking number, or mark ready for pickup. The customer is notified.
5. **Complete:** delivered / collected. COD cash is recorded against the delivery person's cash account.

### Delivery options

| Option | Phase | Notes |
|---|---|---|
| Store pickup | P2 | Free; customer shows order number/OTP at the counter |
| Local delivery | P2 | Serviceable pincodes with a fee per zone; own delivery staff |
| Courier | P5 | Courier aggregator integration for labels, pickup and tracking |

---

## 7. Cancellations and returns

- Policy is configurable: return window (e.g. 7 days), non-returnable categories,
  who pays return shipping.
- **Online return** *(P3)*: customer requests with a reason/photo → shop approves → item
  received and inspected → credit note → refund to the original payment
  ([PAYMENTS.md §9](PAYMENTS.md#9-refunds)) or store credit.

---

## 8. Notifications

| Event | Customer | Shop |
|---|---|---|
| Order placed | ✓ WhatsApp/email with order summary | ✓ In-app + sound |
| Payment failed / order expired | ✓ with retry link | — |
| Packed / shipped / ready for pickup | ✓ with tracking or pickup code | — |
| Delivered / collected | ✓ with invoice link | — |
| Cancelled / refunded | ✓ with refund amount and timeline | ✓ |
| Return requested | ✓ acknowledgement | ✓ |

Marketing messages need separate opt-in consent (see
[SECURITY.md §10](SECURITY.md#10-data-protection--privacy)).

---

## 9. Sharing products

- **Clean URL:** `/p/{slug}-{shortId}`. It keeps working after a rename (the short ID is the key).
- **Share previews:** Open Graph and Twitter-card tags (title, price, image) so links look
  good on WhatsApp, Instagram and Facebook.
- **Share buttons:** WhatsApp, copy link, native share sheet on phones.
- **QR codes:** printable QR for any product or category, for shelf tags and posters.
- **Catalog links:** share a whole category or a hand-picked collection.
- **Source tracking:** UTM parameters on shared links, so the owner can see which channel brings orders.

---

## 10. SEO and performance

- Server-rendered / statically regenerated product and category pages (Next.js).
- `sitemap.xml`, `robots.txt`, canonical URLs.
- Structured data: schema.org `Product` with `Offer` (price, availability).
- Images resized and served as WebP/AVIF from a CDN.
- Targets: LCP < 2.5 s on 4G, CLS < 0.1, Lighthouse performance ≥ 90 on mobile.

---

## 11. Branding and domain

- Logo, colours, banner and fonts set in back-office settings. No code changes needed.
- Custom domain (e.g. `shop.example.in`) with automatic HTTPS.
- Analytics: privacy-friendly, with consent where required.
