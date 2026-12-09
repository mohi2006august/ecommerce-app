// The API as a Vercel function. scripts/vercel-build.mjs bundles this file; Vercel routes every
// /api, /store, /media, /webhooks and /health request here (the URL stays as the browser sent it).
// Vercel starts it on demand, so nothing runs between requests: the every-minute jobs are triggered
// through /api/v1/internal/run-jobs instead (docs/DEPLOYMENT.md, "Vercel").
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { assertRlsApplies } from './core/db.ts';
import { emailSender, smsSender } from './core/messaging.ts';
import { razorpayClient } from './modules/payments.ts';

// DATABASE_URL names ./supabase-ca.crt, which the build puts next to this file. Vercel doesn't start
// the function in this folder, so move here before the first connection reads it.
process.chdir(dirname(fileURLToPath(import.meta.url)));

const app = buildApp({
  razorpay: razorpayClient(config.razorpay.keyId, config.razorpay.keySecret),
  sendOtp: smsSender(), // 2Factor once TWOFACTOR_API_KEY is set; refused in production until then
  sendEmail: emailSender(),
});
let ready: Promise<void> | undefined;
// Side by side: the first database connection and loading the routes don't wait for each other.
const start = async () => { await Promise.all([assertRlsApplies(), app.ready()]); };

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    await (ready ??= start());
  } catch (e) {
    ready = undefined; // try again on the next request
    console.error('The API could not start', e);
    // The reason goes to the logs only; visitors get a plain code, never internal messages.
    const code = (e as { code?: unknown }).code;
    res.writeHead(503, { 'content-type': 'application/problem+json', 'retry-after': '5', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ title: 'The shop could not start', status: 503, code: typeof code === 'string' ? code.slice(0, 40) : 'STARTUP_FAILED' }));
    return;
  }
  app.server.emit('request', req, res);
}
