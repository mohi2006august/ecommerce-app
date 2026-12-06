# Accounting

Double-entry bookkeeping that runs automatically underneath every sale, purchase, payment
and adjustment. Shop staff never type debits and credits. The accountant can still see and
adjust everything.

---

## 1. Principles

1. **Every financial event posts one balanced journal entry** in the same transaction as
   the document that caused it. An unbalanced entry can't commit (database constraint
   trigger, see [DATA_MODEL.md §3.9](DATA_MODEL.md#39-accounting)).
2. **Posted entries are immutable.** Corrections are reversal entries, credit notes or
   adjustments, never edits.
3. **Entry date = document date** (invoice date, bill date, payment date).
4. **Party sub-ledgers live on the journal lines.** Lines on receivable, payable and
   customer-advance accounts carry a `party_id`. The party ledger is just a filter.
5. **Reports are queries.** P&L, balance sheet and the books are computed from journal
   lines, never stored separately.

---

## 2. Default chart of accounts

Created with every new business. Accounts marked **S** are system accounts: they can't be
deleted, and manual journals can't touch them without special permission (see §7).

| Code | Account | Type | |
|---|---|---|---|
| **1000** | **Assets** | | |
| 1100 | Cash – Counter *(one per counter drawer)* | Asset / cash | S |
| 1110 | Petty cash | Asset / cash | |
| 1200 | Bank – *(one per bank account)* | Asset / bank | |
| 1250 | Razorpay clearing | Asset / clearing | S |
| 1260 | Card terminal clearing | Asset / clearing | S |
| 1300 | Accounts receivable (customers) | Asset / receivable | S |
| 1400 | Inventory | Asset / inventory | S |
| 1500–1502 | GST input – CGST / SGST / IGST | Asset / tax | S |
| 1700 | Fixed assets | Asset | |
| **2000** | **Liabilities** | | |
| 2100 | Accounts payable (suppliers) | Liability / payable | S |
| 2200–2202 | GST output – CGST / SGST / IGST | Liability / tax | S |
| 2210 | Cess payable | Liability / tax | S |
| 2300 | Customer advances & store credit | Liability | S |
| 2400 | Loans | Liability | |
| **3000** | **Equity** | | |
| 3100 | Owner's capital | Equity | |
| 3200 | Owner's drawings | Equity | |
| 3300 | Opening balance equity | Equity | S |
| 3900 | Retained earnings *(computed, not posted to)* | Equity | S |
| **4000** | **Income** | | |
| 4100 | Sales | Income | S |
| 4110 | Sales returns | Income (contra) | S |
| 4200 | Delivery charges collected | Income | |
| 4900 | Other income | Income | |
| 4950 | Rounding differences | Income | S |
| **5000** | **Expenses** | | |
| 5100 | Cost of goods sold | Expense | S |
| 5150 | Stock shrinkage & write-offs | Expense | S |
| 5200 | Rent | Expense | |
| 5210 | Salaries & wages | Expense | |
| 5220 | Electricity | Expense | |
| 5230 | Internet & phone | Expense | |
| 5300 | Payment gateway fees | Expense | S |
| 5400 | Delivery & courier | Expense | |
| 5500 | Repairs & maintenance | Expense | |
| 5600 | Marketing | Expense | |
| 5900 | Miscellaneous | Expense | |
| 5950 | Cash short / over | Expense | S |

---

## 3. Posting rules

`Dr` = debit, `Cr` = credit. GST lines use CGST + SGST for intra-state supplies and IGST for
inter-state ones (see [GST.md](GST.md)).

### 3.1 Sales

| Event | Debit | Credit |
|---|---|---|
| **POS sale**, paid in cash | Cash – Counter (total) | Sales (taxable value) · GST output · Rounding (±) |
| …paid by dynamic UPI QR | Razorpay clearing | *(same)* |
| …paid by static UPI QR (to the shop's own bank) | Bank | *(same)* |
| …paid by card terminal | Card terminal clearing | *(same)* |
| …on credit | Accounts receivable *(party)* | *(same)* |
| …split payment | One debit line per tender | *(same)* |
| …using store credit | Customer advances *(party)* | *(same)* |
| **Cost of every sale** (posted with it) | Cost of goods sold (Σ qty × WAC) | Inventory |
| **Online order paid** (before packing) | Razorpay clearing | Customer advances *(party)* |
| **Online order packed** → invoice posted | Customer advances *(party)* | Sales · GST output · Rounding; plus COGS / Inventory |
| **COD order delivered** | Cash (collected by staff) | Sales · GST output; plus COGS / Inventory |
| **Customer pays old dues** | Cash / Bank / Razorpay clearing | Accounts receivable *(party)* |
| **Void** (same shift) | Mirror of the original entry | Mirror of the original entry |

> **Why online orders go through *customer advances*:** GST on goods is due when the invoice
> is issued, which happens at dispatch/pickup. Taking the payment first as an advance
> means a cancellation before packing is a plain refund, with no invoice and no credit note.
> (No GST is charged on advances received for goods. Confirm with your CA.)

### 3.2 Returns

| Event | Debit | Credit |
|---|---|---|
| Sales return (credit note) | Sales returns · GST output (reversed) | Cash / Razorpay clearing / Customer advances (store credit) / Accounts receivable |
| …item restocked | Inventory (original unit cost) | Cost of goods sold |
| Online refund through Razorpay | Customer advances *or* via the credit note above | Razorpay clearing |

### 3.3 Purchases and suppliers

| Event | Debit | Credit |
|---|---|---|
| Purchase bill posted | Inventory (taxable value) · GST input | Accounts payable *(party)* |
| …if composition scheme (no input credit) | Inventory (taxable value **+ GST**) | Accounts payable *(party)* |
| Payment to supplier | Accounts payable *(party)* | Cash / Bank |
| Purchase return | Accounts payable *(party)* | Inventory · GST input |

### 3.4 Stock

| Event | Debit | Credit |
|---|---|---|
| Opening stock | Inventory | Opening balance equity |
| Adjustment / count – stock **down** | Stock shrinkage | Inventory |
| Adjustment / count – stock **up** | Inventory | Stock shrinkage |

### 3.5 Cash, bank, expenses and owner

| Event | Debit | Credit |
|---|---|---|
| Expense (no GST bill) | Expense account | Cash / Bank |
| Expense with GST bill | Expense account · GST input | Cash / Bank / Accounts payable |
| Cash deposited to bank | Bank | Cash |
| Owner puts money in | Cash / Bank | Owner's capital |
| Owner takes money out | Owner's drawings | Cash / Bank |
| Shift closed **short** | Cash short / over | Cash – Counter |
| Shift closed **over** | Cash – Counter | Cash short / over |
| Razorpay settlement received | Bank (net) · Payment gateway fees · GST input (on fees) | Razorpay clearing (gross) |
| Opening balances – customer owes us | Accounts receivable *(party)* | Opening balance equity |
| Opening balances – we owe supplier | Opening balance equity | Accounts payable *(party)* |
| Opening cash / bank | Cash / Bank | Opening balance equity |

### 3.6 Worked example

A POS bill: 2 × T-shirt at ₹590 incl. 5 % GST, paid half cash, half UPI dynamic QR. Weighted
average cost ₹320 each.

```
Taxable = 1,180 / 1.05 = 1,123.81     GST = 56.19 (CGST 28.10 + SGST 28.09)
Total   = 1,180.00                    Round-off = 0.00

Dr Cash – Counter 1          590.00
Dr Razorpay clearing         590.00
    Cr Sales                         1,123.81
    Cr GST output – CGST                28.10
    Cr GST output – SGST                28.09
Dr Cost of goods sold        640.00
    Cr Inventory                       640.00
                           ────────  ────────
                           1,820.00  1,820.00  ✓ balanced
```

---

## 4. Costing

Weighted average cost, defined in [INVENTORY.md §4](INVENTORY.md#4-weighted-average-cost-wac).
COGS is fixed on each invoice line (`unit_cost_paise`) at the moment of sale, so later
purchases never change past profit.

---

## 5. Reports

| Report | Definition |
|---|---|
| **Trial balance** | For each account, total debits and credits up to a date. Must balance |
| **Profit & loss** | Income − expenses for a period. Gross profit = Sales − Sales returns − COGS. Net profit = gross profit + other income − other expenses |
| **Balance sheet** | Assets = Liabilities + Equity, where Equity includes retained earnings (all prior profit) and current-period profit |
| **Day book** | Every journal entry on a date |
| **Cash book / bank book** | Lines on one cash or bank account, with running balance |
| **Party ledger** | Lines on receivable / payable / customer-advance accounts for one party, with running balance |
| **Ageing** | Open invoices by days overdue (0–30, 31–60, 61–90, 90+). Payments are matched to invoices through `payment_allocations` (oldest first by default) |
| **GST reports** | See [GST.md §8](GST.md#8-gst-reports) |

---

## 6. Periods and locking

- Financial year: April–March (configurable start month).
- **Period lock:** the accountant sets a lock date (e.g. after filing a return).
  Any posting dated on or before it is rejected with `PERIOD_LOCKED`.
- **Year end:** no closing entries are needed because retained earnings are computed. New
  invoice series start with the new financial year.

---

## 7. Manual journals

- Only `accounting.manual_journal`.
- By default they **can't touch system control accounts** (receivable, payable, inventory,
  GST, clearing), because that would break the link between the sub-ledgers and the journal. Use
  the proper document instead (payment, credit note, adjustment).
- They must balance, need a narration, and are audit-logged.

---

## 8. Invariants (enforced or checked nightly)

| Invariant | How |
|---|---|
| Every entry balances | Deferred constraint trigger |
| Each line is debit-only or credit-only, never negative | `CHECK` constraint |
| Receivable control = Σ customer balances; payable control = Σ supplier balances | Nightly check |
| Inventory account ≈ Σ (on_hand × avg_cost) | Nightly check, tolerance ±₹1 per 1,000 SKUs (rounding) |
| Razorpay clearing trends to zero after settlements | Weekly check; old balances flagged |
| No posting before the period lock | Service check + test |

---

## 9. Exports

- Every report exports to Excel/CSV (P4).
- Tally export (P5): many accountants in India work in Tally, so an export of vouchers and
  ledgers saves them from re-entering everything.
