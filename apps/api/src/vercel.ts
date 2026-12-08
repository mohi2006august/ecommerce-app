// The API as a Vercel function. scripts/vercel-build.mjs bundles this file; Vercel routes every
// /api, /store, /media, /webhooks and /health request here (the URL stays as the browser sent it).
// Vercel starts it on demand, so nothing runs between requests: the every-minute jobs are triggered
// through /api/v1/internal/run-jobs instead (docs/DEPLOYMENT.md, "Vercel").
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { assertRlsApplies } from './core/db.ts';
import { devEmailSender, smsSender } from './core/messaging.ts';
import { razorpayClient } from './modules/payments.ts';

const app = buildApp({
  razorpay: razorpayClient(config.razorpay.keyId, config.razorpay.keySecret),
  sendOtp: smsSender(), // 2Factor once TWOFACTOR_API_KEY is set; refused in production until then
  sendEmail: devEmailSender,
});
const ready = (async () => {
  await assertRlsApplies();
  await app.ready();
})();

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await ready;
  app.server.emit('request', req, res);
}
