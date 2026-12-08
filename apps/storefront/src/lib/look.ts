// Products have no photos yet, so each one is printed as packaging: a colour from a small,
// deliberate palette (picked by name, so it's stable) with a label in matching ink.
import type { Product } from './api';
import { catalog } from './store';

const PALETTE: [face: string, ink: string][] = [
  ['#c4552f', '#fff3e6'], // terracotta
  ['#27466b', '#f1ece0'], // indigo
  ['#58693a', '#f5f1e2'], // moss
  ['#d9a23b', '#2a1d0b'], // turmeric
  ['#6f3956', '#fbeff3'], // plum
  ['#2f5857', '#e9f2ee'], // teal
  ['#e6dbc5', '#2a251e'], // jute
  ['#23211d', '#efe7d6'], // charcoal
];

/** By position in the catalog, so neighbours on the shelf never share a colour (a name hash collides 1 in 8). */
export function look(p: Product) {
  let i = catalog.get()?.findIndex(x => x.id === p.id) ?? -1;
  if (i < 0) for (const ch of p.name) i = (Math.abs(i) * 31 + ch.charCodeAt(0)) >>> 0;
  const [face, ink] = PALETTE[i % PALETTE.length];
  return { face, ink };
}

const fmt0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const fmt2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
export const rupees = (paise: number) => (paise % 100 ? fmt2 : fmt0).format(paise / 100);

export const optionText = (o: Record<string, string>) => Object.values(o).join(' · ');

/** "S · M · L" for the label, or "" for single-variant products. */
export function optionsSummary(p: Product) {
  if (p.variants.length < 2) return '';
  return [...new Set(p.variants.map(v => Object.values(v.option_values)[0]).filter(Boolean))].join(' · ');
}

export function priceRange(p: Product) {
  const prices = p.variants.map(v => v.price_paise);
  const lo = Math.min(...prices), hi = Math.max(...prices);
  return lo === hi ? rupees(lo) : `from ${rupees(lo)}`;
}

export const soldOut = (p: Product) => p.variants.every(v => !v.in_stock);

/**
 * A description split into its sentences and its "Fabric: Cotton" style detail lines: a short label
 * (up to three words) before a colon, on any line but the first (which reads as the introduction).
 */
export function details(text: string) {
  const para: string[] = [], facts: [string, string][] = [];
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const m = /^([A-Za-z][\w&/-]*(?: [\w&/-]+){0,2}):\s+(.+)$/.exec(line);
    if (m && m[1].length <= 20 && (i > 0 || lines.length === 1)) facts.push([m[1], m[2]]);
    else para.push(line);
  });
  return { para, facts };
}

/** The other products in a product's look, in order (ones no longer in the store are skipped). */
export const piecesOf = (p: Product, all: Product[]) => p.look.map(id => all.find(x => x.id === id)).filter((x): x is Product => !!x);

/**
 * What hangs on the showroom rail: whole looks, and products that aren't just a piece of one. A pair
 * of jeans worn in three looks is bought from those looks (and the list view), not hung on its own.
 */
export function railProducts(all: Product[]) {
  const pieces = new Set(all.flatMap(p => p.look));
  return all.filter(p => p.look.length > 0 || !pieces.has(p.id));
}

/** The variant to start with: the same size as the one chosen elsewhere if there is one in stock. */
export function startVariant(p: Product, size?: string) {
  const same = size && p.variants.find(v => v.in_stock && Object.values(v.option_values)[0] === size);
  return same || (p.variants.find(v => v.in_stock) ?? p.variants[0]);
}

/** Decorative barcode bar widths derived from the SKU (purely visual). */
export function bars(sku: string) {
  const out: number[] = [];
  for (const ch of sku.padEnd(12, '0').slice(0, 12)) {
    const c = ch.charCodeAt(0);
    out.push(1 + (c % 3), 1 + ((c >> 2) % 2));
  }
  return out;
}

export const initials = (name: string) => name.split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() ?? '').join('');
