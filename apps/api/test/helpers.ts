import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import { AppError, hmac } from '../src/core/http.ts';
import type { Razorpay, RzpPayment, RzpSettlement } from '../src/modules/payments.ts';

/** In-memory Razorpay. `pay()` / `payQr()` simulate a customer paying. */
export function fakeRazorpay() {
  const orders = new Map<string, { amount: number; payments: RzpPayment[] }>();
  const qrs = new Map<string, { amount: number; closed: boolean; payments: RzpPayment[] }>();
  const refunds: { id: string; paymentId: string; amount: number; notes: Record<string, string> }[] = [];
  const settlements: RzpSettlement[] = [];
  let n = 0;
  const api: Razorpay & { failRefunds: boolean } = {
    failRefunds: false,
    async createOrder(o) {
      const id = `order_${++n}`;
      orders.set(id, { amount: o.amount, payments: [] });
      return { id };
    },
    async fetchPayment(id) {
      for (const o of [...orders.values(), ...qrs.values()]) for (const p of o.payments) if (p.id === id) return p;
      throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'no such payment');
    },
    async createQr(o) {
      const id = `qr_${++n}`;
      qrs.set(id, { amount: o.amount, closed: false, payments: [] });
      return { id, image_url: `https://rzp.example/${id}.png` };
    },
    async closeQr(id) {
      qrs.get(id)!.closed = true;
      return {};
    },
    async fetchSettlements() {
      return settlements;
    },
    async fetchOrderPayments(orderId) {
      return orders.get(orderId)?.payments ?? [];
    },
    async refund(paymentId, o) {
      if (api.failRefunds) throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'refund failed');
      const r = { id: `rfnd_${++n}`, paymentId, amount: o.amount, notes: o.notes };
      refunds.push(r);
      return { id: r.id, status: 'pending' };
    },
  };
  const pay = (orderId: string, amount?: number): RzpPayment => {
    const o = orders.get(orderId)!;
    const p = { id: `pay_${++n}`, order_id: orderId, amount: amount ?? o.amount, currency: 'INR', status: 'captured' };
    o.payments.push(p);
    return p;
  };
  const payQr = (qrId: string, amount?: number): RzpPayment => {
    const q = qrs.get(qrId)!;
    const p = { id: `pay_${++n}`, amount: amount ?? q.amount, currency: 'INR', status: 'captured' };
    q.payments.push(p);
    return p;
  };
  return Object.assign(api, { orders, qrs, refunds, settlements, pay, payQr });
}

export async function setup() {
  const razorpay = fakeRazorpay();
  const otps: { phone: string; code: string }[] = [];
  const emails: { to: string; subject: string; text: string }[] = [];
  const deps = {
    razorpay,
    sendOtp: async (phone: string, code: string) => { otps.push({ phone, code }); },
    sendEmail: async (to: string, subject: string, text: string) => { emails.push({ to, subject, text }); },
  };
  const app = buildApp(deps);
  await app.ready();
  return { app, razorpay, otps, emails, ctx: { ...deps, log: app.log } };
}

export const uid = () => randomUUID().slice(0, 8);
export const ip = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`; // fresh IP per call: rate limits are per IP
export const phone = () => `9${String(randomInt(1_000_000_000)).padStart(9, '0')}`;

export function cookieOf(res: LightMyRequestResponse) {
  const header = res.headers['set-cookie'];
  return String(Array.isArray(header) ? header[0] : header).split(';')[0];
}

export async function signupOwner(app: FastifyInstance, overrides: Record<string, string> = {}) {
  const id = uid();
  const payload = {
    business_name: `Shop ${id}`, shop_slug: `shop-${id}`, name: 'Owner', email: `owner-${id}@example.com`,
    password: 'correct-horse-battery', ...overrides,
  };
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/signup', remoteAddress: ip(), payload });
  return { res, cookie: cookieOf(res), slug: payload.shop_slug, email: payload.email, businessId: res.json().business?.id as string };
}

/** Owner invites an employee; the employee accepts. Returns the employee's session cookie. */
export async function hire(app: FastifyInstance, ownerCookie: string, role: string) {
  const id = uid();
  const inv = await app.inject({
    method: 'POST', url: '/api/v1/staff/invites', headers: { cookie: ownerCookie },
    payload: { name: `${role} ${id}`, email: `${role.toLowerCase()}-${id}@example.com`, role },
  });
  const token = inv.json().invite_url.split('#token=')[1];
  const res = await app.inject({
    method: 'POST', url: '/api/v1/staff/invites/accept', remoteAddress: ip(), payload: { token, password: 'employee-password-1' },
  });
  return { res, token, cookie: cookieOf(res) };
}

export async function customerLogin(app: FastifyInstance, otps: { phone: string; code: string }[], slug: string) {
  const p = phone();
  await app.inject({ method: 'POST', url: `/store/v1/${slug}/auth/otp/request`, remoteAddress: ip(), payload: { phone: p } });
  const code = otps.findLast(o => o.phone === `+91${p}`)!.code;
  const res = await app.inject({ method: 'POST', url: `/store/v1/${slug}/auth/otp/verify`, remoteAddress: ip(), payload: { phone: p, code, name: 'Asha' } });
  return { res, phone: p, cookie: cookieOf(res) };
}

export const yesterdayIST = () => new Date(Date.now() + 5.5 * 3600_000 - 86_400_000).toISOString().slice(0, 10);

/** Journal totals per account code (debit − credit) for one business. */
export async function ledger(businessId: string) {
  const { tx } = await import('../src/core/db.ts');
  const { rows } = await tx(businessId, c => c.query(
    `SELECT a.code, sum(l.debit_paise - l.credit_paise)::bigint AS net FROM journal_lines l JOIN accounts a ON a.id = l.account_id GROUP BY a.code`));
  return Object.fromEntries(rows.map(r => [r.code, r.net])) as Record<string, number>;
}
export const balanced = async (businessId: string) => Object.values(await ledger(businessId)).reduce((s, v) => s + v, 0) === 0;

/** Small JSON API client bound to one session (and optionally a registered device). */
export function as(app: FastifyInstance, cookie: string) {
  const call = (method: string, url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method: method as 'GET', url, payload, headers: { cookie, ...headers } });
  return {
    get: (url: string, h?: Record<string, string>) => call('GET', url, undefined, h),
    post: (url: string, body: object = {}, h?: Record<string, string>) => call('POST', url, body, h),
    put: (url: string, body: object, h?: Record<string, string>) => call('PUT', url, body, h),
    patch: (url: string, body: object, h?: Record<string, string>) => call('PATCH', url, body, h),
    del: (url: string) => call('DELETE', url),
    /** POST with a fresh Idempotency-Key. */
    once: (url: string, body: object, h: Record<string, string> = {}) => call('POST', url, body, { 'idempotency-key': `k-${randomUUID()}`, ...h }),
  };
}

/** Sends a correctly signed Razorpay webhook. */
export function webhook(app: FastifyInstance, event: object, eventId = uid(), secret = config.razorpay.webhookSecret) {
  const raw = JSON.stringify(event);
  return app.inject({
    method: 'POST', url: '/webhooks/razorpay', payload: raw,
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac(secret, raw), 'x-razorpay-event-id': eventId },
  });
}
