// In-memory Razorpay for tests and for local development without real keys.
// The server uses it only outside production when RAZORPAY_KEY_ID is the dummy default.
// pay() / payQr() simulate a customer paying.
import { AppError } from '../core/http.ts';
import type { Razorpay, RzpPayment, RzpSettlement } from '../modules/payments.ts';

export function mockRazorpay() {
  const orders = new Map<string, { amount: number; payments: RzpPayment[] }>();
  const qrs = new Map<string, { amount: number; closed: boolean; payments: RzpPayment[] }>();
  const refunds: { id: string; paymentId: string; amount: number; notes: Record<string, string> }[] = [];
  const settlements: RzpSettlement[] = [];
  let n = 0;
  const api: Razorpay & { failRefunds: boolean } = {
    failRefunds: false,
    async createOrder(o) {
      const id = `order_mock_${++n}`;
      orders.set(id, { amount: o.amount, payments: [] });
      return { id };
    },
    async fetchPayment(id) {
      for (const o of [...orders.values(), ...qrs.values()]) for (const p of o.payments) if (p.id === id) return p;
      throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'no such payment');
    },
    async fetchOrderPayments(orderId) {
      return orders.get(orderId)?.payments ?? [];
    },
    async refund(paymentId, o) {
      if (api.failRefunds) throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'refund failed');
      const r = { id: `rfnd_mock_${++n}`, paymentId, amount: o.amount, notes: o.notes };
      refunds.push(r);
      return { id: r.id, status: 'pending' };
    },
    async createQr(o) {
      const id = `qr_mock_${++n}`;
      qrs.set(id, { amount: o.amount, closed: false, payments: [] });
      return { id, image_url: `https://rzp.example/${id}.png` };
    },
    async closeQr(id) {
      qrs.get(id)!.closed = true;
      return {};
    },
    async fetchQrPayments(id) {
      return qrs.get(id)?.payments ?? [];
    },
    async fetchSettlements() {
      return settlements;
    },
  };
  const pay = (orderId: string, amount?: number): RzpPayment => {
    const o = orders.get(orderId);
    if (!o) throw new AppError(404, 'NOT_FOUND', 'Unknown mock Razorpay order (the API restarted?)');
    const p = { id: `pay_mock_${++n}`, order_id: orderId, amount: amount ?? o.amount, currency: 'INR', status: 'captured' };
    o.payments.push(p);
    return p;
  };
  const payQr = (qrId: string, amount?: number): RzpPayment => {
    const q = qrs.get(qrId)!;
    const p = { id: `pay_mock_${++n}`, amount: amount ?? q.amount, currency: 'INR', status: 'captured' };
    q.payments.push(p);
    return p;
  };
  return Object.assign(api, { mock: true as const, orders, qrs, refunds, settlements, pay, payQr });
}
export type MockRazorpay = ReturnType<typeof mockRazorpay>;
