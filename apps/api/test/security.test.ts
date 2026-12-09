import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { pool } from '../src/core/db.ts';
import { totp } from '../src/core/crypto.ts';
import { as, cookieOf, hire, ip, setup, signupOwner } from './helpers.ts';

const { app, emails } = await setup();
after(async () => { await app.close(); await pool.end(); });

const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: ip(), payload: { email, password } });

test('TOTP codes match the RFC 6238 test vector', () => {
  // Secret "12345678901234567890" in base32; T = 59 s → 94287082 (8 digits) → 287082 (6 digits)
  assert.equal(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000), '287082');
});

test('two-factor login: after setup, the password alone no longer starts a session', async () => {
  const owner = await signupOwner(app);
  const api = as(app, owner.cookie);
  const { secret, otpauth_url } = (await api.post('/api/v1/me/totp/setup')).json();
  assert.match(otpauth_url, /^otpauth:\/\/totp\//);
  assert.equal((await api.post('/api/v1/me/totp/enable', { code: '000000' === totp(secret) ? '111111' : '000000' })).json().code, 'WRONG_CODE');
  assert.equal((await api.post('/api/v1/me/totp/enable', { code: totp(secret) })).statusCode, 204);
  assert.equal((await api.post('/api/v1/me/totp/setup')).json().code, 'TOTP_ALREADY_ON');

  const step1 = await login(owner.email, 'correct-horse-battery');
  assert.equal(step1.json().totp_required, true);
  assert.equal(step1.headers['set-cookie'], undefined, 'no session yet');
  const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/totp', remoteAddress: ip(), payload: { ticket: step1.json().ticket, code: '123456' === totp(secret) ? '654321' : '123456' } });
  assert.equal(wrong.statusCode, 401);
  const ok = await app.inject({ method: 'POST', url: '/api/v1/auth/totp', remoteAddress: ip(), payload: { ticket: step1.json().ticket, code: totp(secret) } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().user.totp_enabled, true);
  assert.match(cookieOf(ok), /^sid=/);
});

test('password reset: emailed link works once and signs out every session', async () => {
  const owner = await signupOwner(app);
  const forgot = (email: string) => app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', remoteAddress: ip(), payload: { email } });
  assert.equal((await forgot('nobody@example.com')).statusCode, 204);
  assert.equal(emails.length, 0, 'no email for unknown addresses, same answer');
  assert.equal((await forgot(owner.email)).statusCode, 204);
  const token = /#token=([\w-]+)/.exec(emails.at(-1)!.text)![1];

  const reset = (t: string) => app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', remoteAddress: ip(), payload: { token: t, password: 'a-brand-new-password' } });
  assert.equal((await reset(token)).statusCode, 204);
  assert.equal((await reset(token)).json().code, 'TOKEN_INVALID');
  assert.equal((await as(app, owner.cookie).get('/api/v1/me')).statusCode, 401, 'old session ended');
  assert.equal((await login(owner.email, 'correct-horse-battery')).statusCode, 401);
  assert.equal((await login(owner.email, 'a-brand-new-password')).statusCode, 200);
});

test('custom roles: owner-only permissions can’t be granted; staff can be moved to a new role', async () => {
  const owner = await signupOwner(app);
  const api = as(app, owner.cookie);
  assert.equal((await api.post('/api/v1/roles', { name: 'Boss', permissions: ['staff.manage'] })).statusCode, 400);
  const role = await api.post('/api/v1/roles', { name: 'Senior cashier', permissions: ['sales.create', 'sales.view', 'sales.discount', 'sales.void'], limits: { 'sales.discount': 10 } });
  assert.equal(role.statusCode, 201);

  const cashier = await hire(app, owner.cookie, 'Cashier');
  const { members } = (await api.get('/api/v1/staff')).json();
  const m = members.find((x: { role: string }) => x.role === 'Cashier');
  assert.equal((await api.patch(`/api/v1/staff/${m.id}`, { role_id: role.json().id })).statusCode, 204);
  assert.ok((await as(app, cashier.cookie).get('/api/v1/me')).json().permissions.includes('sales.void'));
  const ownerRow = members.find((x: { role: string }) => x.role === 'Owner');
  assert.equal((await api.patch(`/api/v1/staff/${ownerRow.id}`, { reset_pin: true })).json().code, 'CANNOT_CHANGE_OWNER');
  const roles = (await api.get('/api/v1/roles')).json().roles;
  const ownerRole = roles.find((r: { name: string }) => r.name === 'Owner');
  assert.equal((await api.patch(`/api/v1/roles/${ownerRole.id}`, { permissions: [] })).statusCode, 404);
});

test('settings changes are audit-logged with before and after', async () => {
  const owner = await signupOwner(app);
  const api = as(app, owner.cookie);
  const s = (await api.patch('/api/v1/business', { gst_scheme: 'composition', settings: { pos_allow_negative_stock: false } })).json();
  assert.equal(s.gst_scheme, 'composition');
  assert.equal(s.settings.pos_allow_negative_stock, false);
  const log = (await api.get('/api/v1/audit-logs?action=settings.changed')).json().logs[0];
  assert.equal(log.data.before.gst_scheme, 'regular');
  assert.equal(log.data.after.gst_scheme, 'composition');
  const cashier = as(app, (await hire(app, owner.cookie, 'Cashier')).cookie);
  assert.equal((await cashier.get('/api/v1/audit-logs')).statusCode, 403);
});

test('CORS: our frontends get credentials headers, others get none; health checks answer', async () => {
  const ours = await app.inject({ method: 'OPTIONS', url: '/api/v1/me', headers: { origin: 'http://localhost:5173' } });
  assert.equal(ours.statusCode, 204);
  assert.equal(ours.headers['access-control-allow-origin'], 'http://localhost:5173');
  assert.equal(ours.headers['access-control-allow-credentials'], 'true');
  const theirs = await app.inject({ method: 'GET', url: '/health/live', headers: { origin: 'https://evil.example' } });
  assert.equal(theirs.headers['access-control-allow-origin'], undefined);
  assert.equal((await app.inject({ url: '/health/ready' })).json().ok, true);
});
