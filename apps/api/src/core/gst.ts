// GST per line in integer paise. Rules: docs/GST.md §3–4.
import { AppError } from './http.ts';

export type GstInput = { unitPricePaise: number; qty: string; discountPaise?: number; rateBps: number };

export const qtyMilli = (qty: string) => Math.round(Number(qty) * 1000);

/**
 * inclusive (default): prices include GST, as with MRP retail pricing.
 * noTax: composition scheme, where a bill of supply carries no tax.
 * roundToRupee: counter bills round the total to the nearest rupee and show the difference.
 */
export function computeGst(lines: GstInput[], o: {
  billDiscountPaise?: number; inclusive?: boolean; interState?: boolean; noTax?: boolean; roundToRupee?: boolean;
} = {}) {
  const lineDisc = lines.map(l => l.discountPaise ?? 0);
  const gross = lines.map(l => Math.round(l.unitPricePaise * qtyMilli(l.qty) / 1000));
  const net = gross.map((g, i) => g - lineDisc[i]);
  if (net.some(n => n < 0)) throw new AppError(400, 'VALIDATION_FAILED', 'A line discount is bigger than the line');
  const sumNet = net.reduce((s, n) => s + n, 0);
  const bill = o.billDiscountPaise ?? 0;
  if (bill < 0 || bill > sumNet) throw new AppError(400, 'VALIDATION_FAILED', 'The bill discount is bigger than the bill');

  // The bill discount is spread in proportion to line value, so GST is charged on discounted prices.
  let left = bill;
  const share = net.map((n, i) => {
    if (i === net.length - 1) return left;
    const s = sumNet ? Math.round(bill * n / sumNet) : 0;
    left -= s;
    return s;
  });

  const out = lines.map((l, i) => {
    const value = net[i] - share[i];
    const rate = o.noTax ? 0 : l.rateBps;
    const taxable = o.inclusive === false ? value : Math.round(value * 10000 / (10000 + rate));
    const tax = o.inclusive === false ? Math.round(value * rate / 10000) : value - taxable;
    const cgst = o.interState ? 0 : Math.round(tax / 2);
    return {
      grossPaise: gross[i], discountPaise: lineDisc[i] + share[i], taxablePaise: taxable, rateBps: rate,
      cgstPaise: cgst, sgstPaise: o.interState ? 0 : tax - cgst, igstPaise: o.interState ? tax : 0, totalPaise: taxable + tax,
    };
  });
  const sum = (k: 'grossPaise' | 'discountPaise' | 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise' | 'totalPaise') =>
    out.reduce((s, l) => s + l[k], 0);
  const total = sum('totalPaise');
  const payable = o.roundToRupee ? Math.round(total / 100) * 100 : total;
  return {
    lines: out,
    subtotalPaise: sum('grossPaise'), discountPaise: sum('discountPaise'), taxablePaise: sum('taxablePaise'),
    cgstPaise: sum('cgstPaise'), sgstPaise: sum('sgstPaise'), igstPaise: sum('igstPaise'),
    roundOffPaise: payable - total, totalPaise: payable,
  };
}

/** Indian financial year label for a date, e.g. 2026-12-07 → "2627". */
export function fyOf(d = new Date()) {
  const ist = new Date(d.getTime() + 5.5 * 3600_000);
  const y = ist.getUTCFullYear() % 100, start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${String(start).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
}
