import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { pool } from '../src/core/db.ts';
import { fakeRazorpay, ip, setup, signupOwner } from './helpers.ts';

const { app } = await setup();
// A second copy of the server, the way Vercel runs many: the two share nothing but the database. This
// one can't send email, like the live site today.
const twin = buildApp({ razorpay: fakeRazorpay(), sendOtp: async () => {}, sendEmail: async () => { throw new Error('no email service'); } });
await twin.ready();
after(async () => { await app.close(); await twin.close(); await pool.end(); });

const wrongLogin = (server: FastifyInstance, email: string) =>
  server.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: ip(), payload: { email, password: 'not-the-password-123' } });
const forgot = (email: string) =>
  twin.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', remoteAddress: ip(), payload: { email } });

test('password guessing is limited across every copy of the server, not per copy', async () => {
  const owner = await signupOwner(app);
  const codes: number[] = [];
  for (let i = 0; i < 11; i++) codes.push((await wrongLogin(i % 2 ? twin : app, owner.email)).statusCode);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
  assert.equal(codes[10], 429, 'the 11th wrong password in 15 minutes is refused, whichever copy answers');
});

test('forgot password answers the same for a real and an unknown email, even when email fails', async () => {
  const owner = await signupOwner(app);
  const real = await forgot(owner.email), unknown = await forgot(`nobody-${Date.now()}@example.com`);
  assert.equal(real.statusCode, 204);
  assert.equal(unknown.statusCode, 204);
  assert.equal(real.body, unknown.body);
});

test('API answers are never cached and never sniffed', async () => {
  const owner = await signupOwner(app);
  const me = await app.inject({ url: '/api/v1/me', headers: { cookie: owner.cookie } });
  assert.equal(me.statusCode, 200);
  assert.equal(me.headers['cache-control'], 'no-store');
  assert.equal(me.headers['x-content-type-options'], 'nosniff');
});
