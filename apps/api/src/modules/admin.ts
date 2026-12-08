// Business settings, roles, staff role changes, audit log, notifications, integrity checks.
import type { FastifyInstance } from 'fastify';
import { audit, tx, type Db } from '../core/db.ts';
import { AppError, notFound, S } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { PERMISSIONS } from '../core/permissions.ts';

const OWNER_ONLY = new Set(['staff.manage', 'roles.manage']); // docs/STAFF_AND_PERMISSIONS.md §4
const grantable = PERMISSIONS.filter(p => !OWNER_ONLY.has(p));
const limits = { type: 'object', additionalProperties: { type: 'number', minimum: 0 }, propertyNames: { enum: ['sales.discount', 'returns.refund_cash', 'stock.adjust'] } };

/** Nightly / on-demand checks from docs/DATA_MODEL.md §4. Each list should be empty. */
export async function integrityChecks(c: Db) {
  const checks: Record<string, string> = {
    stock_differs_from_movements: `SELECT s.variant_id FROM stock_levels s LEFT JOIN (
      SELECT variant_id, location_id, sum(qty) AS q FROM stock_movements GROUP BY 1, 2) m USING (variant_id, location_id)
      WHERE s.on_hand <> coalesce(m.q, 0)`,
    unbalanced_journal_entries: `SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING sum(debit_paise) <> sum(credit_paise)`,
    invoice_total_differs_from_lines: `SELECT i.id FROM sales_invoices i JOIN sales_invoice_lines l ON l.invoice_id = i.id
      GROUP BY i.id HAVING i.total_paise - i.round_off_paise <> sum(l.total_paise)`,
    stuck_reservations: `SELECT id FROM orders WHERE status = 'pending_payment' AND expires_at < now() - interval '10 minutes'`,
  };
  const out: Record<string, string[]> = {};
  for (const [name, sql] of Object.entries(checks)) out[name] = (await c.query(sql)).rows.map(r => Object.values(r)[0] as string);
  return out;
}

export function adminRoutes(app: FastifyInstance) {
  app.get('/api/v1/business', { config: { auth: 'staff' } }, async req => {
    const a = staff(req);
    return (await tx(a.businessId, c => c.query(
      'SELECT id, name, slug, gstin, state_code, gst_scheme, address, settings, locked_until FROM businesses WHERE id = $1', [a.businessId]))).rows[0];
  });

  app.patch('/api/v1/business', {
    config: { auth: 'settings.manage' },
    schema: {
      body: {
        ...S.obj({
          name: S.str(2, 100), gstin: S.str(15, 15, '^[0-9A-Z]{15}$'), state_code: S.str(2, 2, '^\\d{2}$'),
          gst_scheme: { enum: ['regular', 'composition'] }, address: S.str(0, 500),
          settings: S.obj({
            pos_allow_negative_stock: { type: 'boolean' },
            // What the online store tells shoppers about the shop. Public.
            store: S.obj({
              tagline: S.str(0, 120), about: S.str(0, 1500), phone: S.str(0, 20), hours: S.str(0, 300),
              pickup: S.str(0, 600), returns: S.str(0, 1000),
            }),
          }),
        }), minProperties: 1,
      },
    },
  }, async req => {
    const a = staff(req);
    const b = req.body as Record<string, any>;
    return tx(a.businessId, async c => {
      const { rows: [before] } = await c.query('SELECT name, gstin, state_code, gst_scheme, address, settings FROM businesses WHERE id = $1 FOR UPDATE', [a.businessId]);
      const { rows: [after] } = await c.query(
        `UPDATE businesses SET name = coalesce($2, name), gstin = coalesce($3, gstin), state_code = coalesce($4, state_code),
           gst_scheme = coalesce($5, gst_scheme), address = coalesce($6, address), settings = settings || coalesce($7, '{}'::jsonb)
         WHERE id = $1 RETURNING id, name, slug, gstin, state_code, gst_scheme, address, settings, locked_until`,
        [a.businessId, b.name ?? null, b.gstin ?? null, b.state_code ?? null, b.gst_scheme ?? null, b.address ?? null, b.settings ?? null]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'settings.changed', entityType: 'business', entityId: a.businessId, data: { before, after } });
      return after;
    });
  });

  app.get('/api/v1/roles', { config: { auth: 'staff.manage' } }, async req => {
    const a = staff(req);
    return { roles: (await tx(a.businessId, c => c.query('SELECT id, name, permissions, limits FROM roles ORDER BY name'))).rows, permissions: PERMISSIONS };
  });

  app.post('/api/v1/roles', {
    config: { auth: 'roles.manage' },
    schema: { body: S.obj({ name: S.str(1, 50), permissions: { type: 'array', uniqueItems: true, items: { enum: grantable } }, limits }, ['name', 'permissions']) },
  }, async (req, reply) => {
    const a = staff(req);
    const b = req.body as { name: string; permissions: string[]; limits?: Record<string, number> };
    if (b.name.toLowerCase() === 'owner') throw new AppError(400, 'VALIDATION_FAILED', 'That name is reserved');
    const role = await tx(a.businessId, async c => {
      const { rows: [r] } = await c.query(
        'INSERT INTO roles (business_id, name, permissions, limits) VALUES ($1, $2, $3, $4) RETURNING id, name, permissions, limits',
        [a.businessId, b.name, b.permissions, b.limits ?? {}]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'role.created', entityType: 'role', entityId: r.id, data: b });
      return r;
    });
    return reply.code(201).send(role);
  });

  app.patch('/api/v1/roles/:id', {
    config: { auth: 'roles.manage' },
    schema: { params: S.idParam, body: { ...S.obj({ permissions: { type: 'array', uniqueItems: true, items: { enum: grantable } }, limits }), minProperties: 1 } },
  }, async req => {
    const a = staff(req);
    const b = req.body as { permissions?: string[]; limits?: Record<string, number> };
    return tx(a.businessId, async c => {
      const { rows: [r] } = await c.query(
        `UPDATE roles SET permissions = coalesce($2, permissions), limits = coalesce($3, limits)
         WHERE id = $1 AND name <> 'Owner' RETURNING id, name, permissions, limits`,
        [(req.params as { id: string }).id, b.permissions ?? null, b.limits ?? null]);
      if (!r) throw notFound('Role (the Owner role cannot be changed)');
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'role.changed', entityType: 'role', entityId: r.id, data: b });
      return r;
    });
  });

  app.patch('/api/v1/staff/:id', {
    config: { auth: 'staff.manage' },
    schema: { params: S.idParam, body: { ...S.obj({ role_id: S.uuid, reset_pin: { type: 'boolean' } }), minProperties: 1 } },
  }, async (req, reply) => {
    const a = staff(req);
    const id = (req.params as { id: string }).id;
    const b = req.body as { role_id?: string; reset_pin?: boolean };
    await tx(a.businessId, async c => {
      const { rows: [m] } = await c.query(
        'SELECT r.name FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = $1 FOR UPDATE OF m', [id]);
      if (!m) throw notFound('Staff member');
      if (m.name === 'Owner') throw new AppError(409, 'CANNOT_CHANGE_OWNER', 'The owner’s access can’t be changed here');
      if (b.role_id) {
        const { rows: [role] } = await c.query('SELECT name FROM roles WHERE id = $1', [b.role_id]);
        if (!role || role.name === 'Owner') throw new AppError(400, 'VALIDATION_FAILED', 'Pick a role other than Owner');
        await c.query('UPDATE memberships SET role_id = $2 WHERE id = $1', [id, b.role_id]);
      }
      if (b.reset_pin) await c.query('UPDATE memberships SET pin_hash = NULL, pin_failures = 0 WHERE id = $1', [id]);
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'staff.changed', entityType: 'membership', entityId: id, data: b });
    });
    return reply.code(204).send();
  });

  app.get('/api/v1/audit-logs', {
    config: { auth: 'audit.view' },
    schema: { querystring: S.obj({ user_id: S.uuid, action: S.str(1, 60), from: { type: 'string', format: 'date' }, to: { type: 'string', format: 'date' } }) },
  }, async req => {
    const a = staff(req);
    const q = req.query as { user_id?: string; action?: string; from?: string; to?: string };
    const { rows } = await tx(a.businessId, c => c.query(
      `SELECT l.id, l.created_at, l.action, l.entity_type, l.entity_id, l.data, l.ip, u.name AS user_name
       FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id
       WHERE ($1::uuid IS NULL OR l.user_id = $1) AND ($2::text IS NULL OR l.action = $2)
         AND ($3::date IS NULL OR l.created_at >= $3::date) AND ($4::date IS NULL OR l.created_at < $4::date + 1)
       ORDER BY l.created_at DESC LIMIT 200`, [q.user_id ?? null, q.action ?? null, q.from ?? null, q.to ?? null]));
    return { logs: rows };
  });

  app.get('/api/v1/notifications', { config: { auth: 'staff' } }, async req => {
    const a = staff(req);
    return { notifications: (await tx(a.businessId, c => c.query(
      'SELECT id, type, title, data, read_at, created_at FROM notifications ORDER BY read_at IS NOT NULL, created_at DESC LIMIT 100'))).rows };
  });

  app.post('/api/v1/notifications/:id/read', { config: { auth: 'staff' }, schema: { params: S.idParam } }, async (req, reply) => {
    const a = staff(req);
    await tx(a.businessId, c => c.query('UPDATE notifications SET read_at = now() WHERE id = $1 AND read_at IS NULL', [(req.params as { id: string }).id]));
    return reply.code(204).send();
  });

  app.get('/api/v1/admin/integrity', { config: { auth: 'settings.manage' } }, async req => {
    const a = staff(req);
    return tx(a.businessId, integrityChecks);
  });
}
