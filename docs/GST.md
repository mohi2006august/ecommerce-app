# GST

How the system calculates, shows and reports GST.

> **Not tax advice.** GST rules, rates and thresholds change. Everything here must be
> confirmed with the business's chartered accountant (CA) before go-live. That's why rates
> and thresholds are **data in tables/settings, never hard-coded**.

---

## 1. Business settings

| Setting | Use |
|---|---|
| GSTIN | Printed on every invoice. Its first two digits are the state code |
| State | The shop's state; decides intra- vs inter-state supply |
| Scheme | `regular` (tax invoices, input credit) or `composition` (bill of supply, no tax collected) |
| Financial year | April–March; invoice series restart each year |

## 2. Product tax data

| Field | Notes |
|---|---|
| HSN code | Per product. Required on invoices; digits required depend on turnover (confirm with CA) |
| Tax rate | Linked to a `tax_rates` row with `effective_from` / `effective_to` |
| Cess | Only for the few goods that attract it |
| Price includes tax | Default **yes** (retail MRP-style pricing) |

**Rates change.** For example, the September 2025 rationalisation moved most goods into
fewer slabs. When a rate changes, add a new `tax_rates` row with an effective date and
re-point products. Past invoices keep the rate they were issued with (it's snapshotted on
each line).

---

## 3. Which GST applies

| Supply | Place of supply | Tax |
|---|---|---|
| Counter sale | Shop's state | CGST + SGST (half each) |
| Online, store pickup | Shop's state | CGST + SGST |
| Online, delivered within the shop's state | Delivery state = shop's state | CGST + SGST |
| Online, delivered to another state | Delivery state | **IGST** (full rate) |
| B2B sale to a GSTIN holder | Where the goods are delivered | Same rules as above |

**Union territories without a legislature** (Andaman & Nicobar Islands, Lakshadweep,
Dadra & Nagar Haveli and Daman & Diu, Ladakh, Chandigarh) use **UTGST** in place of SGST.
The system treats UTGST as the SGST column with a different label.

---

## 4. Calculating tax

Done per line on the server, in integer paise.

1. `gross = unit_price × qty − line_discount`
2. A **bill discount** is spread across lines in proportion to their gross, so each line's
   taxable value reflects it. Discounts given on the invoice reduce the taxable value.
3. **Price includes tax** (default):
   `taxable = round(gross / (1 + rate))`, `tax = gross − taxable`.
   **Price excludes tax:** `taxable = gross`, `tax = round(gross × rate)`.
4. Intra-state: `cgst = round(tax / 2)`, `sgst = tax − cgst` (so the halves always add up).
   Inter-state: `igst = tax`.
5. Invoice total = Σ line totals, then **rounded to the nearest rupee**; the difference is
   shown as "Round-off" and posted to *Rounding differences*.

Rounding is half-up to the paisa. Property-based tests check that taxable + tax = gross for
every line, and that CGST + SGST = tax.

### Worked example (price includes tax)

| Item | Qty | Price | Gross | Rate | Taxable | CGST | SGST | Total |
|---|---|---|---|---|---|---|---|---|
| T-shirt | 2 | 590.00 | 1,180.00 | 5 % | 1,123.81 | 28.10 | 28.09 | 1,180.00 |
| Bag | 1 | 999.00 | 999.00 | 18 % | 846.61 | 76.20 | 76.19 | 999.00 |
| | | | | | **1,970.42** | **104.30** | **104.28** | **2,179.00** |

Round-off: 0.00. Payable ₹2,179.

Discounts given **after** the sale (e.g. a later price adjustment) aren't edits; they're
credit notes.

---

## 5. Invoice requirements

A **tax invoice** (regular scheme) shows, in summary:

- Supplier name, address and GSTIN
- Invoice number: consecutive, unique within the financial year, **at most 16 characters**,
  using letters, digits, `-` and `/` (our format: `C1/2627/000123`)
- Invoice date
- Recipient name, address and GSTIN if registered. For unregistered buyers, name and
  address are needed when the value is ₹50,000 or more (confirm current rule)
- Place of supply with state name, for inter-state supplies
- For each line: description, HSN, quantity, unit, value, discount, taxable value, tax rate,
  and CGST / SGST / IGST / cess amounts
- Totals and round-off
- Signature or digital signature of the supplier (the printed name of the authorised
  person is common for retail receipts; confirm format with CA)

**Composition scheme:** the document is a **bill of supply**. It shows no tax and carries
the declaration "composition taxable person, not eligible to collect tax on supplies".
The system switches templates and posting rules from the business setting.

**Exempt / nil-rated items** on a regular-scheme bill: shown with a 0 % rate. Mixed bills are
allowed as a combined invoice-cum-bill of supply.

---

## 6. Credit notes and returns

- Returns and post-sale reductions are **credit notes** that reference the original
  invoice number and date.
- They reverse taxable value and tax in the period they're issued.
- There's a statutory deadline for issuing credit notes against a financial year's invoices
  (currently linked to 30 November of the following year or the annual return, whichever is
  earlier; confirm). The system warns when a return is close to or past it.
- Credit notes have their own number series.

## 7. Purchases and input tax credit

- Purchase bills record the supplier's GSTIN, invoice number, date, taxable value and tax
  split, so GST input can be claimed.
- Input credit is only valid when it shows up in the supplier-filed data (GSTR-2B).
  **GSTR-2B reconciliation** (importing the GST portal file and matching bills) is a P5 feature.
- Composition scheme: no input credit; GST paid becomes part of inventory cost.

---

## 8. GST reports

| Report | Contents | Phase |
|---|---|---|
| Sales register | Every invoice and credit note with tax split | P4 |
| Purchase register | Every purchase bill with tax split | P4 |
| GSTR-1 summary | B2B (invoice-wise), B2C large and small, credit/debit notes, HSN summary, document summary | P4 |
| GSTR-3B summary | Outward taxable supplies, input credit, net tax payable | P4 |
| HSN summary | Quantity, taxable value and tax per HSN | P4 |
| GST portal export | Files in the format the GST offline tool / portal accepts | P5 |

The system **prepares** the numbers; filing is done by the business or its CA on the GST portal.

---

## 9. E-invoicing and e-way bills

| Requirement | When it applies | Our plan |
|---|---|---|
| **E-invoice (IRN)** | B2B invoices, once aggregate turnover crosses the government threshold (₹5 crore since August 2023; confirm current value) | Out of v1. Schema keeps `irn`, `ack_no`, `ack_date`, `signed_qr` columns ready |
| **E-way bill** | Moving goods above the consignment value limit (commonly ₹50,000), e.g. courier shipments or transfers | P5, with courier integration |

---

## 10. Checklist to confirm with the CA

- [ ] GST scheme (regular / composition) and the state registration details
- [ ] HSN codes and rates for the product categories you sell
- [ ] Invoice format and numbering
- [ ] Treatment of discounts, freebies and delivery charges
- [ ] Credit-note deadlines and return policy alignment
- [ ] Whether e-invoicing applies now or soon
- [ ] Which GST reports they want exported, and in what format
