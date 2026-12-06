# Glossary

Terms used across the docs.

## Retail & POS

| Term | Meaning |
|---|---|
| **POS** | Point of sale: the billing counter software |
| **SKU** | Stock keeping unit: one sellable item code, e.g. "T-shirt / Blue / M" |
| **Variant** | One option combination of a product (size, colour) with its own SKU and barcode |
| **EAN-13** | The 13-digit barcode on most retail products. Codes starting `20`–`29` are reserved for in-store use |
| **MRP** | Maximum retail price printed on packaged goods; selling price can't exceed it |
| **Tender** | A way of paying: cash, UPI, card, credit, store credit |
| **Split payment** | One bill paid with more than one tender |
| **Hold / park** | Set a bill aside and recall it later |
| **Void** | Cancel a posted bill within the same shift; the number stays used |
| **Shift / cash session** | One cashier's period at a counter, from opening float to closing count |
| **Float** | Cash put in the drawer at the start of a shift for giving change |
| **X-report / Z-report** | Mid-shift totals (X) and the final shift-close report (Z) |
| **Variance** | Counted cash minus expected cash at shift close |
| **Manager override** | A manager's PIN approving one action above a cashier's limit |
| **Udhaar** | Selling on credit to a known customer, paid later |
| **Store credit** | Balance a customer can spend later, usually from a return |

## Inventory

| Term | Meaning |
|---|---|
| **Stock ledger** | The list of every stock movement; current stock is its sum |
| **Movement** | One stock change: purchase in, sale out, return, adjustment, transfer |
| **On hand** | Units physically in the shop |
| **Reserved** | Units held for online orders not yet packed |
| **Available** | On hand − reserved; what can still be sold online |
| **Reorder level** | Stock level that triggers a low-stock alert |
| **Stocktake / stock count** | Physically counting stock and correcting the system |
| **WAC** | Weighted average cost: the average purchase cost of units in stock |
| **COGS** | Cost of goods sold: what the sold items cost the shop |

## Accounting

| Term | Meaning |
|---|---|
| **Double-entry** | Every transaction recorded as equal debits and credits |
| **Journal entry** | One balanced set of debit/credit lines for an event |
| **Chart of accounts** | The list of accounts money can be recorded in |
| **Control account** | An account whose balance is the total of many parties (receivable, payable) |
| **Clearing account** | A temporary holding account, e.g. Razorpay money not yet paid out to the bank |
| **Party** | A customer or supplier with a ledger |
| **Party ledger** | Statement of everything a party owes or is owed, with running balance |
| **Accounts receivable** | Money customers owe the shop |
| **Accounts payable** | Money the shop owes suppliers |
| **Trial balance** | All account balances listed; total debits must equal total credits |
| **P&L** | Profit and loss statement: income − expenses for a period |
| **Balance sheet** | What the business owns and owes at a point in time |
| **Period lock** | A date before which nothing can be posted or changed |
| **Ageing** | Dues grouped by how long they've been outstanding |
| **FY** | Financial year: April to March in India |

## GST

| Term | Meaning |
|---|---|
| **GSTIN** | 15-character GST registration number; first two digits are the state code |
| **HSN** | Harmonised System of Nomenclature: the classification code for goods on invoices |
| **CGST / SGST** | Central and state GST, charged half each on sales within the same state |
| **IGST** | Integrated GST, charged on sales to another state |
| **UTGST** | Used instead of SGST in union territories without a legislature |
| **Place of supply** | The state where a supply is taxed; decides CGST+SGST vs IGST |
| **Tax invoice** | The GST invoice a regular-scheme business issues |
| **Bill of supply** | The document issued by composition-scheme businesses or for exempt goods; no tax shown |
| **Composition scheme** | Simplified GST scheme for small businesses: pay a flat rate, can't collect tax or claim input credit |
| **Credit note** | Document reducing a past invoice (returns, price reductions) |
| **ITC** | Input tax credit: GST paid on purchases, deducted from GST collected on sales |
| **GSTR-1** | Monthly/quarterly return of outward supplies (sales) |
| **GSTR-3B** | Summary return with tax payable |
| **GSTR-2B** | Auto-generated statement of input credit available from suppliers' filings |
| **E-invoice / IRN** | Invoice registered on the government portal, required above a turnover threshold |
| **E-way bill** | Document required to move goods above a value limit |

## Payments & technical

| Term | Meaning |
|---|---|
| **UPI** | India's instant payment system (pay by QR or UPI ID) |
| **Dynamic QR** | A QR generated for one bill's exact amount that confirms automatically |
| **UTR** | Unique transaction reference for bank/UPI transfers |
| **Webhook** | A message Razorpay sends our server when something happens (payment captured, refund processed) |
| **Settlement** | Razorpay paying collected money into the shop's bank account, minus fees |
| **Idempotency key** | A unique ID sent with a request so retries never create duplicates |
| **PWA** | Progressive web app: a website that installs and runs like an app |
| **RLS** | Row-level security: database rules that limit which rows each business can see |
| **Tenant** | One business in a system that may host several |
| **PITR** | Point-in-time recovery: restoring the database to any moment within the retention window |
| **SSE** | Server-sent events: the server pushes live updates to the browser |
| **DPDP Act** | India's Digital Personal Data Protection Act, 2023 |
| **CERT-In** | India's national computer emergency response team; incident reporting authority |
