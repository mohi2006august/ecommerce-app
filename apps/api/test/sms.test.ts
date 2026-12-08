import { test } from 'node:test';
import assert from 'node:assert/strict';
import { twoFactorSender } from '../src/core/messaging.ts';
import { AppError } from '../src/core/http.ts';

/** Stands in for 2Factor: records the address asked for and answers as given. */
function fake2Factor(status: number, body: object | string) {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    asked.push(String(url));
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { asked, restore: () => { globalThis.fetch = real; } };
}

test('login codes go to 2Factor with our code, the number without +, and the shop’s template', async () => {
  const f = fake2Factor(200, { Status: 'Success', Details: 'session-123' });
  try {
    await twoFactorSender('KEY-abc', 'SHOP_LOGIN')('+919876543210', '482913');
    assert.deepEqual(f.asked, ['https://2factor.in/API/V1/KEY-abc/SMS/919876543210/482913/SHOP_LOGIN']);
    await twoFactorSender('KEY-abc')('+919876543210', '000111');
    assert.equal(f.asked[1], 'https://2factor.in/API/V1/KEY-abc/SMS/919876543210/000111', 'no template: 2Factor’s default');
  } finally {
    f.restore();
  }
});

test('a refusal from 2Factor becomes a friendly error that keeps the reason for the log but not the key', async () => {
  for (const [status, body] of [[200, { Status: 'Error', Details: 'Invalid API Key' }], [500, 'oops']] as const) {
    const f = fake2Factor(status, body);
    try {
      await assert.rejects(twoFactorSender('SECRET-KEY')('+919876543210', '123456'), (e: AppError & { provider?: object }) => {
        assert.equal(e.status, 503);
        assert.equal(e.code, 'SMS_UNAVAILABLE');
        assert.ok(!JSON.stringify({ ...e, message: e.message }).includes('SECRET-KEY'), 'the key never ends up in the error');
        if (status === 200) assert.deepEqual(e.provider, { status: 200, reason: 'Invalid API Key' });
        return true;
      });
    } finally {
      f.restore();
    }
  }
});
