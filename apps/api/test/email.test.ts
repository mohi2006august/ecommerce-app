import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brevoEmailSender } from '../src/core/messaging.ts';
import { AppError } from '../src/core/http.ts';

/** Stands in for Brevo: records each request and answers as given. */
function fakeBrevo(status: number, body: object | string) {
  const asked: { url: string; init: RequestInit }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    asked.push({ url: String(url), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { asked, restore: () => { globalThis.fetch = real; } };
}

test('reset emails go to Brevo from the verified sender, with the key in a header', async () => {
  const f = fakeBrevo(201, { messageId: '<abc@smtp-relay.mailin.fr>' });
  try {
    await brevoEmailSender('BREVO-KEY', 'shop@example.com', 'Hanger Lane')('staff@example.com', 'Reset your password', 'Open this link');
    assert.equal(f.asked.length, 1);
    const { url, init } = f.asked[0];
    assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(init.method, 'POST');
    assert.equal((init.headers as Record<string, string>)['api-key'], 'BREVO-KEY');
    assert.deepEqual(JSON.parse(String(init.body)), {
      sender: { email: 'shop@example.com', name: 'Hanger Lane' },
      to: [{ email: 'staff@example.com' }],
      subject: 'Reset your password',
      textContent: 'Open this link',
    });
  } finally {
    f.restore();
  }
});

test('a refusal from Brevo becomes a friendly error that keeps the reason for the log but not the key', async () => {
  for (const [status, body] of [[401, { code: 'unauthorized', message: 'Key not found' }], [400, { code: 'invalid_parameter', message: 'sender is not valid' }], [500, 'oops']] as const) {
    const f = fakeBrevo(status, body);
    try {
      await assert.rejects(brevoEmailSender('SECRET-KEY', 'shop@example.com')('staff@example.com', 'Subject', 'Text'), (e: unknown) => {
        assert.ok(e instanceof AppError);
        assert.equal(e.status, 503);
        assert.equal(e.code, 'EMAIL_UNAVAILABLE');
        const provider = (e as unknown as { provider: { status: number; reason?: string } }).provider;
        assert.equal(provider.status, status);
        if (typeof body === 'object') assert.equal(provider.reason, body.code);
        assert.ok(!JSON.stringify(e).includes('SECRET-KEY') && !e.message.includes('SECRET-KEY'), 'the key never ends up in the error');
        return true;
      });
    } finally {
      f.restore();
    }
  }
});
