// Demo data for local development: a shop, products with opening stock, a counter, a supplier and a customer.
// Usage (database running and migrated): pnpm --filter @retail/api seed
// The logins below are TEST-ONLY values for your local database. Never reuse them anywhere real.
import { buildApp } from '../src/app.ts';
import { pool } from '../src/core/db.ts';
import { devEmailSender, devOtpSender } from '../src/core/messaging.ts';
import { razorpayClient } from '../src/modules/payments.ts';

export const DEMO = {
  shop: 'demo-store',
  owner: { email: 'owner@demo.test', password: 'demo-owner-password' },
  cashier: { email: 'cashier@demo.test', password: 'demo-cashier-password', pin: '1234' },
};

const app = buildApp({ razorpay: razorpayClient('rzp_test_dummy', 'dummy'), sendOtp: devOtpSender, sendEmail: devEmailSender });
await app.ready();
const cookieOf = (res: { headers: Record<string, unknown> }) => String([res.headers['set-cookie']].flat()[0]).split(';')[0];
const call = async (cookie: string, method: string, url: string, payload?: object) => {
  const res = await app.inject({ method: method as 'POST', url, payload, headers: { cookie, 'idempotency-key': `seed-${url}-${JSON.stringify(payload)}`.slice(0, 100) } });
  if (res.statusCode >= 400) throw new Error(`${method} ${url}: ${res.body}`);
  return res;
};

try {
  const signup = await app.inject({
    method: 'POST', url: '/api/v1/auth/signup',
    payload: { business_name: 'Demo Store', shop_slug: DEMO.shop, name: 'Demo Owner', ...DEMO.owner, state_code: '27' },
  });
  if (signup.statusCode === 409) {
    console.log('Already seeded. Logins are in scripts/seed.ts.');
    process.exit(0);
  }
  const owner = cookieOf(signup);
  const product = (name: string, rate: number, variants: object[]) => call(owner, 'POST', '/api/v1/products', { name, tax_rate_bps: rate, is_online: true, variants });
  const shirt = (await product('Cotton T-shirt', 500, [
    { sku: 'TS-S', price_paise: 59000, mrp_paise: 69900, option_values: { size: 'S' }, reorder_level: '3' },
    { sku: 'TS-M', price_paise: 59000, mrp_paise: 69900, option_values: { size: 'M' }, reorder_level: '3' },
  ])).json();
  const bag = (await product('Canvas bag', 1800, [{ sku: 'BAG-1', price_paise: 99900, barcode: '8901234567890' }])).json();
  for (const v of [...shirt.variants, ...bag.variants]) {
    await call(owner, 'POST', '/api/v1/stock/adjustments', { variant_id: v.id, qty: '25', reason: 'opening_stock', unit_cost_paise: 30000 });
  }
  await call(owner, 'POST', '/api/v1/counters', { name: 'Counter 1', code: 'C1' });
  await call(owner, 'POST', '/api/v1/parties', { type: 'supplier', name: 'Acme Traders', state_code: '27' });
  await call(owner, 'POST', '/api/v1/parties', { type: 'customer', name: 'Ravi Kumar', phone: '9876543210', credit_limit_paise: 500000 });

  const invite = (await call(owner, 'POST', '/api/v1/staff/invites', { name: 'Demo Cashier', email: DEMO.cashier.email, role: 'Cashier' })).json();
  const joined = await call('', 'POST', '/api/v1/staff/invites/accept', { token: invite.invite_url.split('#token=')[1], password: DEMO.cashier.password });
  await call(cookieOf(joined), 'POST', '/api/v1/me/pin', { pin: DEMO.cashier.pin });
  console.log(`Seeded shop "${DEMO.shop}": 3 products, a counter (C1), a supplier, a customer and a cashier. Logins are in scripts/seed.ts.`);
} finally {
  await app.close();
  await pool.end();
}
