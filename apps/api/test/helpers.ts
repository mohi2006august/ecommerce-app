import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import { AppError, hmac } from '../src/core/http.ts';
import type { Razorpay, RzpPayment } from '../src/modules/payments.ts';

/** In-memory Razorpay. `pay()` simulates a customer completing checkout. */
export function fakeRazorpay() {
  const orders = new Map<string, { amount: number; payments: RzpPayment[] }>();
  const refunds: { id: string; paymentId: string; amount: number; notes: Record<string, string> }[] = [];
  let n = 0;
  const api: Razorpay & { failRefunds: boolean } = {
    failRefunds: false,
    async createOrder(o) {
      const id = `order_${++n}`;
      orders.set(id, { amount: o.amount, payments: [] });
      return { id };
    },
    async fetchPayment(id) {
      for (const o of orders.values()) for (const p of o.payments) if (p.id === id) return p;
      throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'no such payment');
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
  return Object.assign(api, { orders, refunds, pay });
}

export async function setup() {
  const razorpay = fakeRazorpay();
  const otps: { phone: string; code: string }[] = [];
  const deps = { razorpay, sendOtp: async (phone: string, code: string) => { otps.push({ phone, code }); } };
  const app = buildApp(deps);
  await app.ready();
  return { app, razorpay, otps, ctx: { ...deps, log: app.log } };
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

/** Sends a correctly signed Razorpay webhook. */
export function webhook(app: FastifyInstance, event: object, eventId = uid(), secret = config.razorpay.webhookSecret) {
  const raw = JSON.stringify(event);
  return app.inject({
    method: 'POST', url: '/webhooks/razorpay', payload: raw,
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac(secret, raw), 'x-razorpay-event-id': eventId },
  });
}
