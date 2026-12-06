# Staff & permissions

Who can do what, how limits and manager overrides work, and what gets audit-logged.

---

## 1. Concepts

| Term | Meaning |
|---|---|
| **User** | A person with a login (phone/email + password) |
| **Membership** | A user's place in one business: role, PIN, locations, status |
| **Role** | A named set of permissions (templates + custom) |
| **Permission** | A string such as `sales.void`, checked on the server for every request |
| **Limit** | A number attached to some permissions (max discount %, max cash refund ₹) |
| **Location scope** | Which stores/counters a membership can work in (P5) |
| **Device** | A registered counter terminal; PIN login and overrides only work on one |

---

## 2. How people sign in

| Who | How |
|---|---|
| Owner, Manager, Accountant | Password + **TOTP two-factor** (required) |
| Cashier, Stock staff | Password on first login. On a **registered counter device**, they switch in with a 4–6 digit PIN |
| Manager override at the counter | Manager's PIN on the cashier's screen; creates a one-time, one-action token |

PINs only work on registered devices, are rate-limited, and lock after 5 wrong attempts
(see [SECURITY.md §5](SECURITY.md#5-authentication)).

---

## 3. Permission catalog

**L** = has a limit value. **★** = sensitive (always audit-logged).

| Permission | Allows | |
|---|---|---|
| **Sales** | | |
| `sales.create` | Make bills | |
| `sales.view` | View invoices | |
| `sales.discount` | Discounts up to the limit % | L ★ |
| `sales.price_override` | Change a line's price | ★ |
| `sales.void` | Void a bill within the shift | ★ |
| `sales.credit` | Sell on credit (udhaar) | ★ |
| `sales.reprint` | Reprint receipts | ★ |
| `returns.create` | Create returns / exchanges | ★ |
| `returns.refund_cash` | Refund cash up to the limit ₹ | L ★ |
| **Counter & cash** | | |
| `shift.open_close` | Open and close shifts | |
| `shift.view_variance` | See expected cash before counting | |
| `cash.in_out` | Petty cash / withdrawals | ★ |
| `drawer.open_no_sale` | Open the drawer without a sale | ★ |
| **Products & stock** | | |
| `products.view` | View products | |
| `products.create` / `products.edit` | Create / edit products | |
| `products.edit_price` | Change selling price / MRP | ★ |
| `products.archive` | Archive products | ★ |
| `products.import` | Bulk import | ★ |
| `barcodes.print` | Print labels | |
| `stock.view` | See quantities | |
| `stock.view_cost` | See cost prices and stock value | |
| `stock.adjust` | Adjust stock up to the limit ₹ | L ★ |
| `stock.count` / `stock.count_post` | Count / post stock counts | ★ (post) |
| `purchases.create` / `purchases.post` | Draft / post purchase bills | ★ (post) |
| **Parties & payments** | | |
| `parties.view` / `parties.edit` | View / edit customers & suppliers | |
| `parties.credit_limit` | Set credit limits | ★ |
| `payments.receive` | Record money received | |
| `payments.make` | Record money paid out | ★ |
| **Online orders** | | |
| `orders.view` / `orders.fulfil` | View / pack / ship orders | |
| `orders.cancel` | Cancel orders | ★ |
| `orders.refund` | Refund online payments | ★ |
| **Accounting & reports** | | |
| `accounting.view` | Books, journals | |
| `accounting.manage` | Accounts, transfers, settlements | ★ |
| `accounting.manual_journal` | Manual journal entries | ★ |
| `accounting.period_lock` | Lock periods | ★ |
| `expenses.create` | Record expenses | |
| `reports.sales` | Sales reports, dashboard | |
| `reports.profit` | Profit, P&L, balance sheet | |
| `reports.gst` | GST reports | |
| **Administration** | | |
| `staff.manage` | Invite, edit, deactivate staff | ★ |
| `roles.manage` | Create / edit roles | ★ |
| `devices.manage` | Register / revoke counter devices | ★ |
| `settings.manage` | Business settings, tax rates, invoice series | ★ |
| `audit.view` | Audit log and exception reports | |
| `data.export` | Export data | ★ |

---

## 4. Default roles

✓ = granted. A number = the default limit. — = not granted.

| Area | Owner | Manager | Cashier | Stock | Accountant |
|---|---|---|---|---|---|
| Make bills, view invoices | ✓ | ✓ | ✓ | — | view |
| Discount limit | any | 20 % | 5 % | — | — |
| Price override, void, reprint | ✓ | ✓ | — | — | — |
| Credit sales | ✓ | ✓ | — | — | — |
| Returns / exchanges | ✓ | ✓ | ✓ | — | — |
| Cash refund limit | any | ₹10,000 | ₹500 | — | — |
| Shifts, cash in/out | ✓ | ✓ | open/close only | — | — |
| No-sale drawer open | ✓ | ✓ | — | — | — |
| Products view / create / edit | ✓ | ✓ | view | ✓ | view |
| Change prices | ✓ | ✓ | — | — | — |
| Stock view / count | ✓ | ✓ | view | ✓ | view |
| Stock cost & value | ✓ | ✓ | — | — | ✓ |
| Stock adjust limit | any | ₹5,000 | — | ₹1,000 | — |
| Post stock counts | ✓ | ✓ | — | — | — |
| Purchases draft / post | ✓ | ✓ | — | draft | post |
| Parties view / edit | ✓ | ✓ | view + create | view | ✓ |
| Credit limits | ✓ | — | — | — | ✓ |
| Receive / make payments | ✓ | ✓ / — | receive | — | ✓ |
| Online orders view / fulfil | ✓ | ✓ | — | ✓ | view |
| Cancel / refund online | ✓ | ✓ / — | — | — | — |
| Accounting, expenses | ✓ | expenses | — | — | ✓ |
| Manual journals, period lock | ✓ | — | — | — | ✓ |
| Reports: sales / profit / GST | ✓ | sales | — | — | ✓ |
| Staff, roles, devices, settings | ✓ | devices | — | — | — |
| Audit log, data export | ✓ | audit | — | — | export |

Owner-only actions that can't be delegated: transfer ownership, close the business account,
change GSTIN or payout bank details, and grant `staff.manage` or `roles.manage`.

---

## 5. Limits and manager override

```
Cashier gives 12 % discount (limit 5 %)
   → API: 403 OVERRIDE_REQUIRED { permission: "sales.discount", requested: 12, limit: 5 }
   → POS asks: "Manager approval needed"
   → Manager enters PIN on the same device
   → POST /auth/override → token scoped to {action, invoice draft, value 12 %}, valid 60 s
   → POS retries with X-Override-Token → success
   → audit_logs row: user = cashier, override_user = manager, before/after values
```

The override is for **that one action only**. It doesn't log the manager in.

---

## 6. Location scoping *(P5)*

A membership can be limited to certain locations/counters. Everything they list, create or
report on is filtered to those locations on the server. Owner and Accountant default to
all locations.

## 7. Staff lifecycle

| State | What happens |
|---|---|
| Invited | Invite link/OTP sent; expires in 7 days |
| Active | Normal use |
| Deactivated | **All sessions revoked immediately**, PIN disabled, can't log in. History, sales and audit records are kept with their name |

Deactivate staff on their last day, before they leave the premises.

---

## 8. Audit log

Every ★ permission use, plus:

- Login success/failure, 2FA changes, password resets, PIN lockouts
- Role and permission changes, staff invited/deactivated, devices registered/revoked
- Settings changes (tax rates, invoice series, bank details, Razorpay keys rotated)
- Every override (both users)
- Data exports

Each entry: who, on behalf of whom (override), action, entity, before/after values, time,
IP and device. Entries are **append-only** and kept for the same period as financial
records.

## 9. Exception report *(P3)*

Per cashier, per shift: voids, discounts above 5 %, price overrides, refunds, no-sale
drawer opens, overrides used, cash variance. Patterns get flagged, e.g. a cashier with 3×
the average void rate.

---

## 10. Enforcement rules for developers

1. **Every endpoint declares its permission** (`@RequirePermission('sales.void')`).
   Endpoints without a declaration fail the build (lint/test check).
2. The UI hides what a user can't do, but **the server is the only enforcer**.
3. Limits are checked in the service layer with the actual computed values (e.g. the
   discount % the server calculates, not what the client says).
4. A permission matrix test calls every endpoint as every default role and checks the
   expected allow/deny.
