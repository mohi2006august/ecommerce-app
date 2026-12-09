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
  staffAppUrl: need('STAFF_APP_URL', 'http://localhost:3001'), // invite and password-reset links open the staff app
  allowedOrigins: need('ALLOWED_ORIGINS', 'http://localhost:5173,http://localhost:3001').split(','),
  uploadsDir: env.UPLOADS_DIR ?? '.data/uploads', // product photos (core/storage.ts)
  fileStorage: env.FILE_STORAGE === 'database' ? 'database' : 'disk', // 'database' where the disk doesn't last
  cronSecret: env.CRON_SECRET ?? '', // lets a timer service run the background jobs (hosts without a long-running server)
  sms: { twoFactorKey: env.TWOFACTOR_API_KEY ?? '', template: env.TWOFACTOR_TEMPLATE ?? '' }, // login codes (core/messaging.ts)
  // password-reset emails through Brevo (core/messaging.ts); EMAIL_FROM must be a sender verified in Brevo
  email: { brevoKey: env.BREVO_API_KEY ?? '', from: env.EMAIL_FROM ?? '', fromName: env.EMAIL_FROM_NAME ?? '' },
  webDir: env.WEB_DIR ?? '', // built storefront (store/) and staff app (staff/) to serve; empty in local dev (Vite serves them)
  signupOpen: env.SIGNUP_OPEN === '1', // production: anyone may create a shop; otherwise only the first owner can
  razorpay: {
    keyId: need('RAZORPAY_KEY_ID', 'rzp_test_dummy'),
    keySecret: need('RAZORPAY_KEY_SECRET', 'dummy'),
    webhookSecret: need('RAZORPAY_WEBHOOK_SECRET', 'dummy'),
  },
};
