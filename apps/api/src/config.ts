const env = process.env;
const production = env.NODE_ENV === 'production';

/** Required in production; local dev falls back to the embedded database and dummy keys. */
function need(name: string, devDefault: string): string {
  const v = env[name] ?? (production ? undefined : devDefault);
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

if (!/^[0-9a-f]{64}$/i.test(env.FIELD_ENCRYPTION_KEY ?? '0'.repeat(64))) throw new Error('FIELD_ENCRYPTION_KEY must be 64 hex characters');

export const config = {
  production,
  port: Number(env.PORT ?? 3000),
  logLevel: env.LOG_LEVEL ?? 'info',
  trustProxy: env.TRUST_PROXY === '1',
  databaseUrl: need('DATABASE_URL', 'postgres://retail_app:retail_app@localhost:5433/retail'),
  sessionSecret: need('SESSION_SECRET', 'dev-only-session-secret'),
  fieldEncryptionKey: need('FIELD_ENCRYPTION_KEY', '0'.repeat(64)), // 32 bytes as hex
  appBaseUrl: need('APP_BASE_URL', 'http://localhost:5173'),
  allowedOrigins: need('ALLOWED_ORIGINS', 'http://localhost:5173,http://localhost:3001').split(','),
  razorpay: {
    keyId: need('RAZORPAY_KEY_ID', 'rzp_test_dummy'),
    keySecret: need('RAZORPAY_KEY_SECRET', 'dummy'),
    webhookSecret: need('RAZORPAY_WEBHOOK_SECRET', 'dummy'),
  },
};
