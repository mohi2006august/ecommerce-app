# POS (billing counter)

The counter is where speed matters most. Design goals, in order:

1. **Never lose or duplicate a sale.**
2. **Fast:** scan-to-line p95 < 200 ms, bill complete p95 < 1 s.
3. **Keyboard-first:** a cashier can bill without touching the mouse.
4. **Hard to misuse:** limits, overrides and an audit trail for anything that moves money.

---

## 1. Hardware

| Device | Requirement | Notes |
|---|---|---|
| Billing PC / tablet | Windows 10+ with Chrome/Edge, or an Android tablet | Runs the POS as an installed PWA in full screen |
| Barcode scanner | USB or Bluetooth, **keyboard (HID) mode**, Enter suffix | No driver integration needed |
| Receipt printer | 58 mm or 80 mm thermal, ESC/POS | 80 mm recommended (room for GST lines) |
| Cash drawer | Connected to the receipt printer (RJ11) | Opened by a printer "kick" command |
| Label printer | 203 dpi thermal, 50×25 mm labels | Barcode labels for shelf and product |
| Customer display *(optional)* | Second screen or pole display | Shows items, total and UPI QR |
| Weighing scale *(P5)* | Label-printing scale | Price-embedded barcodes |

---

## 2. Screen layout

```
┌───────────────────────────────────────────────────────────────────────┐
│ [ Scan or search… (always focused) ]       Counter 1 · Priya · 14:32  │
├─────────────────────────────────────────────┬─────────────────────────┤
│ #  Item                 Qty   Price   Total │ Customer: (F3) Walk-in  │
│ 1  Cotton T-shirt / M   2     590     1,180 │                         │
│ 2  Socks pack           1     199       199 │ Subtotal        1,379   │
│                                             │ Discount           0    │
│                                             │ GST (incl.)      210.36 │
│                                             │ Round-off        +0.00  │
│                                             │ ─────────────────────── │
│                                             │ TOTAL         ₹1,379    │
│                                             │                         │
│                                             │ [F10 / End]  PAY        │
├─────────────────────────────────────────────┴─────────────────────────┤
│ F2 Search  F3 Customer  F4 Discount  F6 Hold  F7 Recall  F9 Return    │
└───────────────────────────────────────────────────────────────────────┘
```

## 3. Keyboard shortcuts

| Key | Action |
|---|---|
| (scan) | Add item, or +1 if the same item is the last line |
| `F1` | Help / shortcut list |
| `F2` | Product search |
| `F3` | Attach / create customer |
| `F4` | Discount (line if a line is selected, otherwise bill) |
| `F6` / `F7` | Hold bill / recall held bill |
| `F8` | Set quantity of the selected line |
| `F9` | Return / exchange mode |
| `F10` or `End` | Pay |
| `↑` `↓` | Select line |
| `+` / `−` | Change quantity of the selected line |
| `Delete` | Remove selected line (permission-checked after the bill is printed) |
| `Ctrl+P` | Reprint last bill |
| `Esc` | Close dialog / cancel current step |

---

## 4. Scanning

- The scan box keeps focus at all times. A burst of keystrokes ending in Enter is treated
  as a scan.
- Lookup: `GET /variants/lookup?barcode=`. Recent products are cached in memory on the
  device so repeat scans are instant.
- **Unknown barcode:** show "Not found". A user with `products.create` can create the
  product right there, pre-filled with the barcode. Otherwise the cashier searches by name.
- Scanning the same item again increments the quantity (configurable).
- Camera scanning on phones/tablets uses the browser `BarcodeDetector` API, with ZXing as
  the fallback.

---

## 5. Cart rules

| Rule | Detail |
|---|---|
| Price | Comes from the variant. Overriding needs `sales.price_override` |
| Discounts | Line and bill discounts, as % or ₹. Max % per role (`sales.discount` limit). Above it → manager override |
| Bill discount | Spread across lines in proportion to their value before tax, so GST is calculated on the discounted value |
| Tax | Calculated per line. See [GST.md §4](GST.md#4-calculating-tax) |
| Round-off | Bill total rounded to the nearest rupee and shown as a separate line |
| Customer | Optional for cash bills. **Required** for credit sales and B2B (GSTIN) invoices |
| Server authority | The client shows totals for speed, but the server re-prices and recalculates everything when the bill is posted |

---

## 6. Tenders

| Tender | How it works | Confirmed by |
|---|---|---|
| **Cash** | Enter amount received; quick buttons (exact, ₹500, ₹2000); change shown large | Cashier |
| **UPI – dynamic QR** *(P3)* | A Razorpay QR for the exact amount is shown on screen / customer display | Razorpay webhook → screen turns green automatically |
| **UPI – static QR** *(P1)* | The shop's own UPI QR; cashier checks the customer's phone and taps "Received" (optionally enters UTR) | Cashier (logged) |
| **Card** | External card terminal. Record "card" + approval code. **Never** type or store card numbers | Cashier |
| **Credit (udhaar)** *(P3)* | Amount goes to the customer's ledger; credit-limit check | System |
| **Store credit** *(P3)* | Uses the customer's advance balance (from earlier returns) | System |
| **Split** | Any combination; total of tenders must equal the bill total | — |

Details of the UPI QR flow are in [PAYMENTS.md §8](PAYMENTS.md#8-counter-upi-dynamic-qr).

---

## 7. Completing a bill (never lose, never duplicate)

1. An `Idempotency-Key` is generated when the cart is **created**.
2. **Pay** sends one request, `POST /pos/invoices`, with lines and tenders.
3. The server, in **one transaction**: allocates the invoice number, writes the invoice,
   stock movements and payments, and posts the journal.
4. On a timeout or network error the POS keeps the cart, shows "Retrying…", and resends
   **with the same key**. The server returns the original result if it already succeeded.
5. Only after success: print the receipt, open the drawer, clear the cart.

---

## 8. Receipts

- Content follows the GST invoice rules in [GST.md §5](GST.md#5-invoice-requirements):
  shop name, GSTIN, address, invoice number and date, items with HSN, taxable value, tax
  split, total, round-off, payment method, cashier.
- A **QR code** with the invoice ID, so returns can be done by scanning the receipt.
- Footer: return/exchange policy, thank-you message (configurable).
- **Reprints** are marked `DUPLICATE` and logged.
- **E-receipt** *(P3)*: WhatsApp/SMS with a link to the invoice PDF (signed, expiring URL).

### Printing

| Phase | Approach |
|---|---|
| P1 | Browser print with a receipt CSS layout (`@page { size: 80mm auto }`). The cashier presses Enter in the dialog once; Chrome kiosk printing can remove the dialog |
| P3 | Small local print agent (e.g. QZ Tray) for silent printing, cash-drawer kick and raw label printing |

If the printer fails, billing continues. Bills can be reprinted later.

---

## 9. Invoice numbering

- One series per counter per financial year, e.g. `C1/2627/000123` (≤ 16 characters, as
  GST requires).
- Numbers are allocated inside the posting transaction with a row lock, so there are
  **no gaps and no duplicates**.
- Voided invoices keep their number (status `void`); numbers are never reused.
- Per-counter series is also what makes offline billing possible later (assumption A3).

---

## 10. Voids, returns and exchanges

| Situation | What happens | Permission |
|---|---|---|
| Mistake noticed **before** paying | Just edit the cart | — |
| Mistake **after** posting, same shift | **Void**: invoice kept with status `void`, stock and journal reversed with mirror entries, reason required | `sales.void` |
| After the shift is closed | **Return** via credit note. No voids | `returns.create` |

### Return flow *(P3)*

1. `F9` → scan the receipt QR (or search by invoice number / customer phone).
2. Pick lines and quantities. The system won't allow more than was sold minus
   anything already returned.
3. Tick **restock** for resellable items.
4. Choose refund: cash (limit per role), original method (Razorpay refund for online), or
   store credit.
5. A credit note is posted and printed.

**Exchange** = return lines + new lines on one screen, posted as one transaction. The
customer pays or gets back only the difference.

---

## 11. Barcodes and labels

### Generating internal barcodes

Items without a manufacturer barcode get an internal **EAN-13** from the
"restricted circulation" range, which is reserved for in-store use and never clashes with
real products:

```
20 + 10-digit sequence (per business) + check digit
e.g. 2000000012345 → '20' '0000001234' '5'
```

Check digit: from the left, multiply the 12 digits alternately by 1 and 3, add them up,
then `check = (10 − sum mod 10) mod 10`.

Prefix `20` is for normal items. Prefixes `21`–`29` are kept free for weighing-scale
barcodes later (price or weight embedded).

Code 128 can be used instead for alphanumeric SKUs, but EAN-13 scans more reliably on
cheap scanners.

### Labels

- Template (50×25 mm): shop name, product name (truncated), variant, **MRP**, selling
  price, barcode, SKU.
- Packaged goods sold at retail need an MRP declaration under Legal Metrology rules, so
  keep MRP on the label for those items.
- Print from: product screen (any quantity), a purchase bill (quantities received), or a
  selection of products.
- Rendering: `bwip-js` generates the barcode, then a PDF sized to the label, printed
  through the label printer's driver. Direct TSPL/ZPL through the print agent comes in P3.

---

## 12. Shifts (cash sessions) *(P3)*

1. **Open:** cashier enters the opening float (counted).
2. **During:** cash in/out entries with reasons (petty cash, owner withdrawal, change
   from bank). An **X-report** shows the running totals without closing.
3. **Close:** count cash by denomination. The system shows:

```
expected cash = opening float + cash sales − cash refunds + cash in − cash out
variance      = counted − expected
```

4. A **Z-report** is printed with totals by tender, voids, discounts, refunds and variance.
   The variance posts to *Cash short/over* (see [ACCOUNTING.md §3](ACCOUNTING.md#3-posting-rules)).

---

## 13. Counter fraud controls

Common counter fraud: voiding after the customer leaves, fake refunds, unrecorded
discounts, opening the drawer without a sale, under-ringing. The controls:

- Permissions and limits per role, with manager override and dual audit (see
  [STAFF_AND_PERMISSIONS.md](STAFF_AND_PERMISSIONS.md)).
- No voids after shift close; returns must reference a real invoice.
- "No sale" drawer opens need `drawer.open_no_sale` and are logged.
- Exception report per cashier per shift: voids, discounts, refunds, overrides, variance.
- Owner alerts for unusual patterns (e.g. several voids in an hour).

---

## 14. Offline billing (later, see assumption A3)

The current design is ready for it: per-counter invoice series, idempotency keys and
server-side re-pricing. Adding it means a local database on the device (IndexedDB), a
sync queue, and a rule that offline sales may push stock negative (already allowed at the POS).
