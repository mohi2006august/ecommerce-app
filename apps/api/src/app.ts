import Fastify, { type FastifyBaseLogger } from 'fastify';
import { config } from './config.ts';
import { AppError } from './core/http.ts';
import { authenticate } from './core/auth.ts';
import { identityRoutes } from './modules/identity.ts';
import { customerRoutes } from './modules/customers.ts';
import { catalogRoutes } from './modules/catalog.ts';
import { inventoryRoutes } from './modules/inventory.ts';
import { orderRoutes } from './modules/orders.ts';
import { paymentRoutes, type Razorpay } from './modules/payments.ts';

export type Deps = { razorpay: Razorpay; sendOtp: (phone: string, code: string) => Promise<void> };
export type Ctx = Deps & { log: FastifyBaseLogger };

const UNIQUE: Record<string, string> = {
  users_email: 'This email is already registered',
  businesses_slug: 'This shop address is taken. Choose another shop_slug.',
  products_slug: 'A product with this slug already exists',
  variants_sku: 'This SKU already exists',
  refunds_one_active: 'This payment has already been refunded',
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
  app.addHook('onRequest', async req => {
    // CSRF: browsers always send Origin on cross-site POSTs; cookies are SameSite=Lax too.
    const origin = req.headers.origin;
    if (origin && req.method !== 'GET' && req.method !== 'HEAD' && !config.allowedOrigins.includes(origin)) {
      throw new AppError(403, 'BAD_ORIGIN', 'Cross-site request blocked');
    }
    await authenticate(req);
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

  identityRoutes(app);
  customerRoutes(app, ctx);
  catalogRoutes(app);
  inventoryRoutes(app);
  orderRoutes(app, ctx);
  paymentRoutes(app, ctx);
  return app;
}
