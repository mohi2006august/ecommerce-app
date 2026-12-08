// Client for the staff API (/api/v1). The session is an HttpOnly cookie on path /api.
export type Me = {
  user: { id: string; name: string; email: string };
  business: { id: string; name: string; slug: string };
  role: string; permissions: string[];
};
export type Counter = { id: string; name: string; code: string; is_active: boolean; device_registered: boolean; open_session_id: string | null };
export type Lookup = {
  id: string; sku: string; option_values: Record<string, string>; price_paise: number; mrp_paise: number | null;
  name: string; tax_rate_bps: number; unit: string; on_hand: string;
};
export type StaffVariant = {
  id: string; sku: string; option_values: Record<string, string>; price_paise: number; mrp_paise: number | null;
  barcodes: string[]; on_hand: string; reserved: string; reorder_level: string; avg_cost_paise: string | null;
};
export type Photo = { id: string; url: string; width: number; height: number };
export type StaffProduct = {
  id: string; name: string; slug: string; unit: string; hsn_code: string | null; tax_rate_bps: number; is_online: boolean;
  category_id: string | null; images: Photo[]; variants: StaffVariant[];
  description: string; look: string[]; // look: the other products in this product's photo
};
export const can = (me: Me, ...perms: string[]) => perms.some(p => me.permissions.includes(p));
export type Invoice = {
  id: string; number: string; invoice_date: string; created_at: string; subtotal_paise: number; discount_paise: number;
  taxable_paise: number; cgst_paise: number; sgst_paise: number; igst_paise: number; round_off_paise: number; total_paise: number;
  lines: { id: string; description: string; hsn_code: string | null; qty: string; unit_price_paise: number; tax_rate_bps: number; total_paise: number }[];
  payments: { method: string; amount_paise: number }[];
  shop?: { name: string; gstin: string | null; address: string | null };
};

export class ApiError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export async function api<T>(path: string, o: { method?: string; body?: unknown; idempotencyKey?: string; overrideToken?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.idempotencyKey) headers['idempotency-key'] = o.idempotencyKey;
  if (o.overrideToken) headers['x-override-token'] = o.overrideToken; // a manager's one-time approval
  let res: Response;
  try {
    res = await fetch('/api/v1' + path, {
      method: o.method ?? (o.body !== undefined ? 'POST' : 'GET'), headers, credentials: 'same-origin',
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Can’t reach the server. Check the connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { title, code, ...extra } = data;
    throw new ApiError(res.status, code ?? 'ERROR', title ?? 'Something went wrong', extra);
  }
  return data as T;
}

/** A value several components share, without a state library. */
export function createStoreLite<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => { value = v; subs.forEach(s => s()); },
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}

/** A query string from the set values only. */
export const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return p.length ? `?${p.join('&')}` : '';
};

/** Sends a photo as the raw file body (the API checks the bytes, not the name). */
export async function uploadPhoto(productId: string, file: Blob): Promise<Photo> {
  let res: Response;
  try {
    res = await fetch(`/api/v1/products/${productId}/images`, { method: 'POST', headers: { 'content-type': file.type }, body: file, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Can’t reach the server. Check the connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.code ?? 'ERROR', data.title ?? 'Upload failed');
  return data as Photo;
}

/** Shrinks a phone photo to at most 1600 px on its long side (a few hundred KB) before uploading. */
export async function shrinkPhoto(file: File, max = 1600): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    // A PNG or WebP may be a cut-out with a transparent background: keep it (JPEG has no transparency).
    const type = file.type === 'image/png' || file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const blob = await new Promise<Blob | null>(r => c.toBlob(r, type, 0.86));
    if (!blob) throw new Error('Couldn’t read this photo. Try a JPEG or PNG.');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// randomUUID needs a secure page; a tablet on the LAN over plain http doesn't have one.
export const newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const fmt0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const fmt2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
export const rupees = (paise: number) => (paise % 100 ? fmt2 : fmt0).format(paise / 100);
export const optionText = (o: Record<string, string>) => Object.values(o).join(' · ');
