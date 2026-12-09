// Builds the whole shop for Vercel, in Vercel's Build Output format (.vercel/output):
//   static/              the storefront at /, the staff app at /staff/
//   functions/api.func/  the API bundled into one file (apps/api/src/vercel.ts)
//   config.json          routes: API paths go to the function, app pages to their index.html
// First applies new database migrations, when MIGRATION_DATABASE_URL is set (Vercel's build has it).
// Run by Vercel (vercel.json); also works locally: node scripts/vercel-build.mjs
import { execSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { PAGE_HEADERS } from '../apps/api/src/core/headers.ts';

const out = '.vercel/output';
const pnpm = 'npx --yes pnpm@11.9.0';
const run = (cmd, cwd = '.') => execSync(cmd, { stdio: 'inherit', cwd });

if (process.env.MIGRATION_DATABASE_URL) run('node scripts/migrate.ts', 'apps/api');
else console.warn('MIGRATION_DATABASE_URL is not set: skipping database migrations');

run(`${pnpm} --filter @retail/storefront build`);
run(`${pnpm} --filter @retail/admin build`);

rmSync(out, { recursive: true, force: true });
cpSync('apps/storefront/dist', `${out}/static`, { recursive: true });
cpSync('apps/admin/dist', `${out}/static/staff`, { recursive: true });

// The API: one ES module with its dependencies inside. pg is CommonJS, so give it a require().
const fn = `${out}/functions/api.func`;
mkdirSync(fn, { recursive: true });
await build({
  entryPoints: ['apps/api/src/vercel.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node24',
  outfile: `${fn}/index.mjs`, external: ['pg-native'], logLevel: 'warning',
  // Always production. (Setting NODE_ENV=production in Vercel's settings would make the install skip
  // the build tools, so it's fixed here instead.)
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
// DATABASE_URL points at ./supabase-ca.crt, relative to where the function runs.
if (existsSync('apps/api/supabase-ca.crt')) copyFileSync('apps/api/supabase-ca.crt', `${fn}/supabase-ca.crt`);
else console.warn('apps/api/supabase-ca.crt is missing: the database connection will fail its certificate check');
writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({
  runtime: 'nodejs24.x', // as in package.json's engines: passwords use node:crypto's argon2, new in Node 24
  handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false,
  regions: ['bom1'], // Mumbai, next to the Supabase database
  maxDuration: 30,
}, null, 2));

const page = PAGE_HEADERS; // apps/api/src/core/headers.ts: the same security headers the server sends
writeFileSync(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '/(staff/)?assets/(.*)', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true }, // file names carry a hash
    { src: '/(.*)', headers: page, continue: true },
    { src: '/(api|store|media|webhooks|health)(/.*)?', dest: '/api' }, // the function sees the URL as sent
    { src: '/staff', status: 308, headers: { location: '/staff/' } },
    { handle: 'filesystem' },
    { src: '/staff/.*', dest: '/staff/index.html' }, // pages of the staff app (/staff/accept-invite)
    { src: '/.*\\.[a-zA-Z0-9]+', status: 404 }, // a missing file, not a page
    { src: '/.*', dest: '/index.html' }, // pages of the store (/p/camel-coat, /about)
  ],
  // Vercel's free plan allows a daily cron: a backstop for the outside timer (docs/DEPLOYMENT.md).
  crons: [{ path: '/api/v1/internal/run-jobs', schedule: '30 3 * * *' }],
}, null, 2));
console.log(`Built ${out}`);
