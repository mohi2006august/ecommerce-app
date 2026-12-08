// Thin client for the storefront API (/store/v1/{shop}). The session is an HttpOnly cookie.
// Which shop this is: written into the page by our server (Fly), set at build time (VITE_SHOP), or
// asked from the API once at start-up (a plain static page, as on Vercel).
const told = document.querySelector<HTMLMetaElement>('meta[name="shop"]')?.content || import.meta.env.VITE_SHOP;
export const SHOP: string = told
  || (await fetch('/store/v1').then(r => r.json()).then((j: { slug?: string }) => j.slug ?? '', () => ''))
  || 'demo-store';
const base = `/store/v1/${SHOP}`;

export type Variant = {
  id: string; sku: string; option_values: Record<string, string>;
  price_paise: number; mrp_paise: number | null; in_stock: boolean; only_left: number | null;
};
export type Photo = { id: string; url: string; width: number; height: number };
/** look: the other products worn in this product's photo, each sold on its own. */
export type Product = { id: string; name: string; slug: string; description: string; category: string | null; images: Photo[]; variants: Variant[]; look: string[] };
export type StoreInfo = { tagline?: string; about?: string; phone?: string; hours?: string; pickup?: string; returns?: string };
export type Shop = { name: string; slug: string; address: string | null; info: StoreInfo };
export type Customer = { id: string; name: string; phone: string };
export type OrderSummary = { id: string; number: string; status: string; total_paise: number; created_at: string; expires_at: string | null };
export type OrderDetail = OrderSummary & {
  invoice_number: string | null; placed_at: string | null; cancel_reason: string | null;
  lines: { variant_id: string; name: string; sku: string; option_values: Record<string, string>; qty: string; unit_price_paise: number; total_paise: number }[];
  payments: OrderPayment[];
};
/** A payment for an order, and any refund of it (status pending → processed, or failed and retried by the shop). */
export type OrderPayment = {
  method: string; amount_paise: number; received_at: string; reference: string | null;
  refunds: { amount_paise: number; status: 'pending' | 'processed' | 'failed'; requested_at: string; updated_at: string }[];
};
export type Checkout = {
  order_id: string; number: string; amount_paise: number; currency: 'INR'; expires_at: string;
  razorpay_order_id: string; razorpay_key_id: string; payment_mode: 'mock' | 'razorpay';
};

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api<T>(path: string, o: { method?: string; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.idempotencyKey) headers['idempotency-key'] = o.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(base + path, {
      method: o.method ?? (o.body !== undefined ? 'POST' : 'GET'), headers, credentials: 'same-origin',
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'You seem to be offline. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.code ?? 'ERROR', data.title ?? 'Something went wrong');
  return data as T;
}
