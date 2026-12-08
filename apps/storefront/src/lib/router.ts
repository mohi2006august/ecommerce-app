// History-based routing in ~20 lines: the app has five routes, a router library isn't needed.
import { useSyncExternalStore } from 'react';

const subs = new Set<() => void>();
const notify = () => subs.forEach(s => s());
window.addEventListener('popstate', notify);

// Each in-app entry records its depth, so "back" never leaves the site when a link was opened directly.
const depth = () => (history.state as { i?: number } | null)?.i ?? 0;

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (to === location.pathname) return;
  if (opts.replace) history.replaceState({ i: depth() }, '', to);
  else history.pushState({ i: depth() + 1 }, '', to);
  notify();
}
export const back = (fallback = '/') => (depth() > 0 ? history.back() : navigate(fallback, { replace: true }));

export const usePath = () => useSyncExternalStore(
  fn => { subs.add(fn); return () => { subs.delete(fn); }; },
  () => location.pathname,
);

// Where a product was lifted from, so it can fly out of (and back into) that exact spot on the shelf.
let origin: DOMRect | null = null;
export const setOrigin = (r: DOMRect | null) => { origin = r; };
export const takeOrigin = () => { const r = origin; origin = null; return r; };
