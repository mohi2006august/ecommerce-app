// Runs the test suite against a fresh embedded Postgres. Usage: pnpm test [test files...]
import { spawnSync } from 'node:child_process';
import { startPostgres, stopPostgres } from './db.ts';
import { migrate } from './migrate.ts';

await startPostgres({ dir: '.data/pg-test', port: 5434, databases: ['retail_test'], fresh: true });
try {
  await migrate('postgres://retail_owner:retail_owner@localhost:5434/retail_test');
  const files = process.argv.slice(2);
  const r = spawnSync(process.execPath, ['--test', ...(files.length ? files : ['test/*.test.ts'])], {
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent', // LOG_LEVEL=error pnpm test shows server errors
      DATABASE_URL: 'postgres://retail_app:retail_app@localhost:5434/retail_test',
      UPLOADS_DIR: '.data/uploads-test',
      SESSION_SECRET: 'test-session-secret',
      RAZORPAY_KEY_ID: 'rzp_test_key',
      RAZORPAY_KEY_SECRET: 'test_key_secret',
      RAZORPAY_WEBHOOK_SECRET: 'test_webhook_secret',
    },
  });
  process.exitCode = r.status ?? 1;
} finally {
  await stopPostgres('.data/pg-test');
}
