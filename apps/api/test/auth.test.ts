import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { config } from '../src/config.ts';
import { pool, tx } from '../src/core/db.ts';
import { cookieOf, customerLogin, hire, ip, phone, setup, signupOwner } from './helpers.ts';

const { app, otps } = await setup();
after(async () => { await app.close(); await pool.end(); });

test('owner signs up, gets a staff session with every permission, and can log back in', async () => {
  const owner = await signupOwner(app);
  assert.equal(owner.res.statusCode, 201);
  const me = (await app.inject({ url: '/api/v1/me', headers: { cookie: owner.cookie } })).json();
  assert.equal(me.role, 'Owner');
  assert.ok(me.permissions.includes('staff.manage'));

  const login = (password: string) => app.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: ip(), payload: { email: owner.email, password } });
  assert.equal((await login('wrong-password')).statusCode, 401);
  const ok = await login('correct-horse-battery');
  assert.equal(ok.statusCode, 200);
  assert.match(cookieOf(ok), /^sid=/);

  const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: cookieOf(ok) } });
  assert.equal(logout.statusCode, 204);
  assert.equal((await app.inject({ url: '/api/v1/me', headers: { cookie: cookieOf(ok) } })).statusCode, 401);
});

test('signup rejects a taken email, a taken shop address and bad input', async () => {
  const a = await signupOwner(app);
  const dupEmail = await signupOwner(app, { email: a.email });
  assert.equal(dupEmail.res.statusCode, 409);
  const dupSlug = await signupOwner(app, { shop_slug: a.slug });
  assert.equal(dupSlug.res.statusCode, 409);
  const weak = await signupOwner(app, { password: 'short' });
  assert.equal(weak.res.statusCode, 400);
  assert.equal(weak.res.json().code, 'VALIDATION_FAILED');
});

test('employee signs up from an invite and gets only their role’s permissions', async () => {
  const owner = await signupOwner(app);
  const cashier = await hire(app, owner.cookie, 'Cashier');
  assert.equal(cashier.res.statusCode, 201);
  const me = cashier.res.json();
  assert.equal(me.role, 'Cashier');
  assert.ok(!me.permissions.includes('staff.manage'));

  const reuse = await app.inject({ method: 'POST', url: '/api/v1/staff/invites/accept', remoteAddress: ip(), payload: { token: cashier.token, password: 'employee-password-1' } });
  assert.equal(reuse.statusCode, 400, 'an invite works once');

  const escalate = await app.inject({ method: 'POST', url: '/api/v1/staff/invites', headers: { cookie: cashier.cookie }, payload: { name: 'X', email: 'x@example.com', role: 'Manager' } });
  assert.equal(escalate.statusCode, 403);
  assert.equal(escalate.json().code, 'PERMISSION_DENIED');

  const asOwner = await app.inject({ method: 'POST', url: '/api/v1/staff/invites', headers: { cookie: owner.cookie }, payload: { name: 'X', email: 'x@example.com', role: 'Owner' } });
  assert.equal(asOwner.statusCode, 400, 'ownership is not handed out by invite');
});

test('deactivating an employee cuts them off immediately', async () => {
  const owner = await signupOwner(app);
  const stock = await hire(app, owner.cookie, 'Stock');
  const { members } = (await app.inject({ url: '/api/v1/staff', headers: { cookie: owner.cookie } })).json();
  const member = members.find((m: { role: string }) => m.role === 'Stock');
  const res = await app.inject({ method: 'POST', url: `/api/v1/staff/${member.id}/deactivate`, headers: { cookie: owner.cookie } });
  assert.equal(res.statusCode, 204);
  assert.equal((await app.inject({ url: '/api/v1/me', headers: { cookie: stock.cookie } })).statusCode, 401);

  const ownerRow = members.find((m: { role: string }) => m.role === 'Owner');
  const self = await app.inject({ method: 'POST', url: `/api/v1/staff/${ownerRow.id}/deactivate`, headers: { cookie: owner.cookie } });
  assert.equal(self.statusCode, 409);
});

test('customer signs up with a phone OTP; five wrong codes burn the code', async () => {
  const owner = await signupOwner(app);
  const p = phone();
  const request = () => app.inject({ method: 'POST', url: `/store/v1/${owner.slug}/auth/otp/request`, remoteAddress: ip(), payload: { phone: `+91${p}` } });
  const verify = (code: string) => app.inject({ method: 'POST', url: `/store/v1/${owner.slug}/auth/otp/verify`, remoteAddress: ip(), payload: { phone: p, code } });

  assert.equal((await request()).statusCode, 204);
  const code = otps.findLast(o => o.phone === `+91${p}`)!.code;
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await verify(wrong)).statusCode, 400);
  assert.equal((await verify(code)).statusCode, 400, 'locked after 5 attempts');

  await request();
  const ok = await verify(otps.findLast(o => o.phone === `+91${p}`)!.code);
  assert.equal(ok.statusCode, 200);
  const me = await app.inject({ url: `/store/v1/${owner.slug}/me`, headers: { cookie: cookieOf(ok) } });
  assert.equal(me.json().customer.phone, `+91${p}`);

  const other = await signupOwner(app);
  const wrongShop = await app.inject({ url: `/store/v1/${other.slug}/me`, headers: { cookie: cookieOf(ok) } });
  assert.equal(wrongShop.statusCode, 401, 'a customer session only works in its own shop');
});

test('a staff cookie never works on customer routes and vice versa', async () => {
  const owner = await signupOwner(app);
  const cust = await customerLogin(app, otps, owner.slug);
  assert.equal((await app.inject({ url: `/store/v1/${owner.slug}/me`, headers: { cookie: owner.cookie } })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/v1/me', headers: { cookie: cust.cookie } })).statusCode, 401);
});

test('cross-site POSTs are blocked', async () => {
  const res = await app.inject({
    method: 'POST', url: '/api/v1/auth/login', headers: { origin: 'https://evil.example' },
    payload: { email: 'a@example.com', password: 'whatever-123' },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().code, 'BAD_ORIGIN');
});

test('each business only sees its own rows (row-level security)', async () => {
  const a = await signupOwner(app);
  const b = await signupOwner(app);
  const created = await app.inject({
    method: 'POST', url: '/api/v1/products', headers: { cookie: a.cookie },
    payload: { name: 'Secret product', tax_rate_bps: 500, variants: [{ sku: 'SECRET-1', price_paise: 1000 }] },
  });
  assert.equal(created.statusCode, 201);
  const variantId = created.json().variants[0].id;

  const listB = (await app.inject({ url: '/api/v1/products', headers: { cookie: b.cookie } })).json();
  assert.equal(listB.products.length, 0);
  const steal = await app.inject({
    method: 'POST', url: '/api/v1/stock/adjustments', headers: { cookie: b.cookie, 'idempotency-key': `k-${variantId}` },
    payload: { variant_id: variantId, qty: '5', reason: 'opening_stock', unit_cost_paise: 100 },
  });
  assert.equal(steal.statusCode, 404);

  // Even a query with no WHERE clause can't see another business's rows.
  const { rows: [{ n }] } = await tx(b.businessId, c => c.query('SELECT count(*)::int AS n FROM products'));
  assert.equal(n, 0);
});

test('on a live server, only the first owner can create a shop; SIGNUP_OPEN lets anyone', async () => {
  await signupOwner(app); // the server already runs a shop
  const open = async () => (await app.inject({ method: 'GET', url: '/api/v1/auth/signup' })).json().open;
  assert.equal(await open(), true, 'local dev and tests are always open');
  const was = { production: config.production, signupOpen: config.signupOpen };
  try {
    Object.assign(config, { production: true, signupOpen: false });
    assert.equal(await open(), false);
    const late = await signupOwner(app);
    assert.equal(late.res.statusCode, 403);
    assert.equal(late.res.json().code, 'SIGNUP_CLOSED');
    Object.assign(config, { signupOpen: true });
    assert.equal(await open(), true);
  } finally {
    Object.assign(config, was);
  }
});
