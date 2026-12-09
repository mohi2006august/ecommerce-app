// Writes apps/api/.env.vercel: every setting the Vercel deployment needs, ready to paste into Vercel
// (Project → Settings → Environment Variables → paste). Git ignores that file; it holds secrets.
//   node scripts/make-vercel-env.mjs https://your-project.vercel.app
// Database addresses and Razorpay keys come from apps/api/.env (switched-off "# " lines count too).
// Secrets it makes are kept on later runs: FIELD_ENCRYPTION_KEY must never change once data exists.
// Prints names only, never values.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const site = (process.argv[2] ?? '').replace(/\/+$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/i.test(site)) {
  console.error('Give the site address, for example: node scripts/make-vercel-env.mjs https://my-shop.vercel.app');
  process.exit(1);
}
const read = (file, keepComments) => {
  const out = {};
  if (!existsSync(file)) return out;
  for (let line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (keepComments) line = line.replace(/^#\s*(?=[A-Z_]+=)/, '');
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
};
const local = read('apps/api/.env', true);
const before = Object.fromEntries(Object.entries(read('apps/api/.env.vercel', false)).filter(([, v]) => !v.startsWith('PASTE_'))); // placeholders aren't values
const secret = name => before[name] || randomBytes(32).toString('hex');
const real = v => v && !/^(rzp_test_(dummy|x+)|x+|dummy)$/.test(v);

const env = {
  DATABASE_URL: local.DATABASE_URL,
  MIGRATION_DATABASE_URL: local.MIGRATION_DATABASE_URL,
  SESSION_SECRET: secret('SESSION_SECRET'),
  FIELD_ENCRYPTION_KEY: secret('FIELD_ENCRYPTION_KEY'),
  CRON_SECRET: secret('CRON_SECRET'),
  RAZORPAY_WEBHOOK_SECRET: secret('RAZORPAY_WEBHOOK_SECRET'),
  RAZORPAY_KEY_ID: real(local.RAZORPAY_KEY_ID) ? local.RAZORPAY_KEY_ID : before.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: real(local.RAZORPAY_KEY_SECRET) ? local.RAZORPAY_KEY_SECRET : before.RAZORPAY_KEY_SECRET,
  STAFF_APP_URL: `${site}/staff`,
  ALLOWED_ORIGINS: site,
  FILE_STORAGE: 'database',
  TRUST_PROXY: '1',
};
const missing = Object.entries(env).filter(([, v]) => !v).map(([k]) => k);
for (const k of missing) env[k] = `PASTE_${k}_HERE`;
// Optional: SMS login codes through 2Factor and password-reset emails through Brevo, once the shop has
// them in apps/api/.env.
for (const k of ['TWOFACTOR_API_KEY', 'TWOFACTOR_TEMPLATE', 'BREVO_API_KEY', 'EMAIL_FROM', 'EMAIL_FROM_NAME']) if (local[k] || before[k]) env[k] = local[k] || before[k];
if (!env.BREVO_API_KEY || !env.EMAIL_FROM) console.log("No BREVO_API_KEY and EMAIL_FROM in apps/api/.env yet: staff can't reset a forgotten password by email on the live site.");
if (!env.TWOFACTOR_API_KEY) console.log("No TWOFACTOR_API_KEY in apps/api/.env yet: customers can't get login codes on the live site until it's added.");
writeFileSync('apps/api/.env.vercel', Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');

console.log(`Wrote apps/api/.env.vercel with ${Object.keys(env).length} settings for ${site}.`);
if (missing.length) console.log(`Still to fill in (open the file and replace PASTE_..._HERE): ${missing.join(', ')}`);
console.log('Next: open it, copy everything, and paste it into Vercel → Settings → Environment Variables.');
