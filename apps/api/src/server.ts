import { buildApp } from './app.ts';
import { config } from './config.ts';
import { assertRlsApplies, pool } from './core/db.ts';
import { devOtpSender } from './modules/customers.ts';
import { cleanupExpired, razorpayClient, sweepPendingOrders } from './modules/payments.ts';

await assertRlsApplies();
const deps = { razorpay: razorpayClient(config.razorpay.keyId, config.razorpay.keySecret), sendOtp: devOtpSender };
const app = buildApp(deps);
await app.listen({ port: config.port, host: '0.0.0.0' });

// shortcut: jobs run inside every API instance; they're idempotent, so move them to a worker only when scaling out
const ctx = { ...deps, log: app.log };
setInterval(() => void sweepPendingOrders(ctx).catch(err => app.log.error({ err }, 'order sweep failed')), 60_000);
setInterval(() => void cleanupExpired().catch(err => app.log.error({ err }, 'cleanup failed')), 3_600_000);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close(); // finish in-flight requests
    await pool.end();
    process.exit(0);
  });
}
