// Tiny external stores (no state library needed) + the bag, kept in localStorage per shop.
import { useSyncExternalStore } from 'react';
import { api, SHOP, type Customer, type Product, type Shop } from './api';

export type Store<T> = { get: () => T; set: (next: T | ((v: T) => T)) => void; subscribe: (fn: () => void) => () => void };

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = typeof next === 'function' ? (next as (v: T) => T)(value) : next;
      subs.forEach(s => s());
    },
    subscribe(fn) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
  };
}
export const useStore = <T,>(s: Store<T>) => useSyncExternalStore(s.subscribe, s.get, s.get);

export const shop = createStore<Shop | null>(null);
export const catalog = createStore<Product[] | null>(null);
export const me = createStore<Customer | null | undefined>(undefined); // undefined = not checked yet
/** railTo: a product the page asks the showpiece rail to bring under the spotlight (n makes repeats count). */
export const ui = createStore<{ bagOpen: boolean; bump: number; toast: string; railTo: { id: string; n: number } | null }>({ bagOpen: false, bump: 0, toast: '', railTo: null });
export const sendRailTo = (id: string) => ui.set(u => ({ ...u, railTo: { id, n: (u.railTo?.n ?? 0) + 1 } }));

export async function loadShop() {
  const [s, products] = await Promise.all([api<Shop>(''), api<{ products: Product[] }>('/products')]);
  shop.set(s);
  catalog.set(products.products);
}
export const refreshCatalog = async () => catalog.set((await api<{ products: Product[] }>('/products')).products);
// Whether this browser has signed in here before (a hint only: no token, nothing personal). Visitors who
// never have aren't asked about, so the server isn't asked "who's this?" on every visit just to say nobody.
const SIGNED_IN = `signed-in:${SHOP}`;
me.subscribe(() => {
  try {
    const v = me.get();
    if (v) localStorage.setItem(SIGNED_IN, '1');
    else if (v === null) localStorage.removeItem(SIGNED_IN);
  } catch { /* private mode */ }
});
export async function loadMe() {
  let hint = true;
  try { hint = localStorage.getItem(SIGNED_IN) === '1'; } catch { /* private mode: ask */ }
  if (!hint) { me.set(null); return; }
  try { me.set((await api<{ customer: Customer }>('/me')).customer); } catch { me.set(null); }
}

let toastTimer = 0;
export function toast(message: string) {
  ui.set(u => ({ ...u, toast: message }));
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ui.set(u => ({ ...u, toast: '' })), 2600);
}

// ── Bag ──
export type BagLine = { variantId: string; qty: number };
const KEY = `bag:${SHOP}`;
function read(): BagLine[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; }
}
export const bag = createStore<BagLine[]>(read());
bag.subscribe(() => {
  try { localStorage.setItem(KEY, JSON.stringify(bag.get())); } catch { /* private mode: the bag lasts this visit only */ }
});
export const bagActions = {
  add(variantId: string, qty: number) {
    bag.set(b => (b.some(l => l.variantId === variantId)
      ? b.map(l => (l.variantId === variantId ? { ...l, qty: Math.min(l.qty + qty, 100) } : l))
      : [...b, { variantId, qty }]));
  },
  setQty(variantId: string, qty: number) {
    bag.set(b => (qty <= 0 ? b.filter(l => l.variantId !== variantId) : b.map(l => (l.variantId === variantId ? { ...l, qty: Math.min(qty, 100) } : l))));
  },
  remove: (variantId: string) => bag.set(b => b.filter(l => l.variantId !== variantId)),
  clear: () => bag.set([]),
};

/** Bag lines joined with the live catalog (price, stock, product). */
export function bagView(lines: BagLine[], products: Product[] | null) {
  const out = [];
  for (const l of lines) {
    for (const p of products ?? []) {
      const v = p.variants.find(x => x.id === l.variantId);
      if (v) out.push({ ...l, product: p, variant: v, total: v.price_paise * l.qty });
    }
  }
  return out;
}
