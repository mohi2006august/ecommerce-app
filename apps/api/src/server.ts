import { buildApp } from './app.ts';
import { config } from './config.ts';
import { assertRlsApplies, pool, SYSTEM, tx } from './core/db.ts';
import { devEmailSender, smsSender } from './core/messaging.ts';
import { mockRazorpay } from './dev/mock-razorpay.ts';
import { integrityChecks } from './modules/admin.ts';
import { cleanupExpired, razorpayClient, sweepCounterQrs, sweepPendingOrders } from './modules/payments.ts';

await assertRlsApplies();
// No Razorpay keys in local dev → simulated payments, so checkout can be tried end to end.
// No real key yet (the default, or the .env.example placeholder): use the built-in mock outside production.
const mock = !config.production && /^rzp_test_(dummy|x+)$/.test(config.razorpay.keyId);
if (mock) console.warn('Razorpay mock mode: no keys set, payments are simulated and nothing is charged.');
const razorpay = mock ? mockRazorpay() : razorpayClient(config.razorpay.keyId, config.razorpay.keySecret);
const deps = { razorpay, sendOtp: smsSender(), sendEmail: devEmailSender };
const app = buildApp(deps);
await app.listen({ port: config.port, host: '0.0.0.0' });

// shortcut: jobs run inside every API instance; they're idempotent, so move them to a worker only when scaling out
const ctx = { ...deps, log: app.log };
const every = (ms: number, name: string, job: () => Promise<unknown>) =>
  setInterval(() => void job().catch(err => app.log.error({ err }, `${name} failed`)), ms);
every(60_000, 'order sweep', () => sweepPendingOrders(ctx));
every(60_000, 'counter QR sweep', () => sweepCounterQrs(ctx));
every(3_600_000, 'cleanup', cleanupExpired);
every(24 * 3_600_000, 'integrity checks', async () => {
  const problems = Object.entries(await tx(SYSTEM, integrityChecks)).filter(([, ids]) => ids.length);
  if (problems.length) app.log.error({ problems: Object.fromEntries(problems) }, 'integrity checks found problems');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close(); // finish in-flight requests
    await pool.end();
    process.exit(0);
  });
}
