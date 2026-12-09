import Fastify, { type FastifyBaseLogger } from 'fastify';
import { config } from './config.ts';
import { pool } from './core/db.ts';
import { AppError } from './core/http.ts';
import { authenticate } from './core/auth.ts';
import { identityRoutes } from './modules/identity.ts';
import { customerRoutes } from './modules/customers.ts';
import { adminRoutes } from './modules/admin.ts';
import { deviceRoutes } from './modules/devices.ts';
import { catalogRoutes } from './modules/catalog.ts';
import { inventoryRoutes } from './modules/inventory.ts';
import { partyRoutes } from './modules/parties.ts';
import { purchaseRoutes } from './modules/purchases.ts';
import { posRoutes } from './modules/pos.ts';
import { returnRoutes } from './modules/returns.ts';
import { orderRoutes } from './modules/orders.ts';
import { paymentRoutes, type Razorpay } from './modules/payments.ts';
import { accountingRoutes } from './modules/accounting.ts';
import { reportRoutes } from './modules/reports.ts';
import { mediaRoutes } from './modules/media.ts';
import { webRoutes } from './modules/web.ts';

export type Deps = {
  razorpay: Razorpay;
  sendOtp: (phone: string, code: string) => Promise<void>;
  sendEmail: (to: string, subject: string, text: string) => Promise<void>;
};
export type Ctx = Deps & { log: FastifyBaseLogger };

const UNIQUE: Record<string, string> = {
  users_email: 'This email is already registered',
  businesses_slug: 'This shop address is taken. Choose another shop_slug.',
  products_slug: 'A product with this slug already exists',
  variants_sku: 'This SKU already exists',
  barcodes_code: 'This barcode is already used by another product',
  categories_name: 'This category already exists',
  counters_code: 'This counter code is already used',
  cash_sessions_one_open: 'This counter already has an open shift',
  purchase_bills_supplier_no: 'This supplier bill number was already entered',
};

type Err = Error & {
  validation?: { instancePath: string; message?: string; params?: { missingProperty?: string } }[];
  statusCode?: number; code?: string; constraint?: string;
};

export function buildApp(deps: Deps) {
  const app = Fastify({ logger: { level: config.logLevel }, trustProxy: config.trustProxy });
  const ctx: Ctx = { ...deps, log: app.log };

  app.addHook('onRoute', r => {
    if (!r.config?.auth) throw new Error(`${r.method} ${r.url}: set config.auth to public, customer, staff or a permission`);
  });
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    const allowed = !!origin && config.allowedOrigins.includes(origin);
    // CORS for our own frontends (cookies included); everyone else gets no CORS headers.
    if (allowed) reply.header('access-control-allow-origin', origin).header('access-control-allow-credentials', 'true').header('vary', 'Origin');
    // CSRF: browsers always send Origin on cross-site POSTs; cookies are SameSite=Lax too.
    if (origin && !allowed && req.method !== 'GET' && req.method !== 'HEAD') throw new AppError(403, 'BAD_ORIGIN', 'Cross-site request blocked');
    await authenticate(req);
  });

  // Answers carry personal data (orders, accounts, the till): no browser or shared cache keeps them unless
  // a route says otherwise (photos are cached for good). And no answer is ever sniffed as another type.
  app.addHook('onSend', async (_req, reply) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
  });

  app.setErrorHandler<Err>((err, req, reply) => {
    const e = err instanceof AppError ? err
      : err.validation ? new AppError(400, 'VALIDATION_FAILED', err.message, {
        errors: err.validation.map(v => ({ field: v.instancePath || v.params?.missingProperty, message: v.message })),
      })
      : err.code === '23505' && err.constraint && UNIQUE[err.constraint] ? new AppError(409, 'ALREADY_EXISTS', UNIQUE[err.constraint])
      : err.statusCode && err.statusCode < 500 ? new AppError(err.statusCode, 'BAD_REQUEST', err.message)
      : new AppError(500, 'INTERNAL', 'Something went wrong');
    if (e.status >= 500) req.log.error({ err }, 'request failed');
    return reply.code(e.status).type('application/problem+json')
      .send({ type: 'about:blank', title: e.message, status: e.status, code: e.code, ...e.extra });
  });

  app.options('/*', { config: { auth: 'public' } }, (_req, reply) => reply
    .header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE')
    .header('access-control-allow-headers', 'content-type, idempotency-key, x-override-token')
    .header('access-control-max-age', '600').code(204).send());
  app.get('/health/live', { config: { auth: 'public' } }, async () => ({ ok: true }));
  app.get('/health/ready', { config: { auth: 'public' } }, async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });

  identityRoutes(app, ctx);
  customerRoutes(app, ctx);
  adminRoutes(app);
  deviceRoutes(app);
  catalogRoutes(app);
  inventoryRoutes(app);
  partyRoutes(app);
  purchaseRoutes(app);
  posRoutes(app, ctx);
  returnRoutes(app, ctx);
  orderRoutes(app, ctx);
  paymentRoutes(app, ctx);
  accountingRoutes(app, ctx);
  reportRoutes(app);
  mediaRoutes(app);
  webRoutes(app); // last: everything that isn't the API is a page of the store or the staff app
  return app;
}
