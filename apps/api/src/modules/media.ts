// Product photos: staff upload and remove them; anyone can view them (they're shown in the online store).
import type { FastifyInstance } from 'fastify';
import { audit, tx } from '../core/db.ts';
import { AppError, notFound, S } from '../core/http.ts';
import { staff } from '../core/auth.ts';
import { KEY, readStored, removeStored, saveFile, sniffImage, TYPE_OF_EXT } from '../core/storage.ts';

const MAX_BYTES = 6 * 1024 * 1024;
const MAX_SIDE = 6000; // bigger photos can crash a phone's browser when shown in 3D
const MAX_PER_PRODUCT = 8;

export function mediaRoutes(app: FastifyInstance) {
  // Photos are sent as the raw file (Content-Type image/jpeg, image/png or image/webp), not multipart.
  app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));

  app.post('/api/v1/products/:id/images', {
    config: { auth: 'products.edit' }, bodyLimit: MAX_BYTES, schema: { params: S.idParam },
  }, async (req, reply) => {
    const a = staff(req);
    const productId = (req.params as { id: string }).id;
    const data = req.body;
    const info = Buffer.isBuffer(data) ? sniffImage(data) : null;
    if (!Buffer.isBuffer(data) || !info) throw new AppError(415, 'UNSUPPORTED_IMAGE', 'Upload a JPEG, PNG or WebP photo');
    if (info.width < 16 || info.height < 16 || info.width > MAX_SIDE || info.height > MAX_SIDE) {
      throw new AppError(400, 'IMAGE_SIZE', `Photos must be between 16 and ${MAX_SIDE} pixels on each side`);
    }
    const key = await saveFile(data, info.type);
    try {
      const image = await tx(a.businessId, async c => {
        const { rows: [p] } = await c.query(
          'SELECT id, (SELECT count(*)::int FROM product_images WHERE product_id = $1) AS n FROM products WHERE id = $1', [productId]);
        if (!p) throw notFound('Product');
        if (p.n >= MAX_PER_PRODUCT) throw new AppError(409, 'TOO_MANY_IMAGES', `A product can have up to ${MAX_PER_PRODUCT} photos`);
        const { rows: [row] } = await c.query(
          `INSERT INTO product_images (business_id, product_id, file_key, content_type, bytes, width, height, position, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, coalesce((SELECT max(position) + 1 FROM product_images WHERE product_id = $2), 0), $8)
           RETURNING id`,
          [a.businessId, productId, key, info.type, data.length, info.width, info.height, a.userId]);
        await audit(c, { businessId: a.businessId, userId: a.userId, action: 'product.image_added', entityType: 'product', entityId: productId, data: { image_id: row.id } });
        return row;
      });
      return reply.code(201).send({ id: image.id, url: `/media/${key}`, width: info.width, height: info.height });
    } catch (e) {
      await removeStored(key);
      throw e;
    }
  });

  app.delete('/api/v1/products/:id/images/:imageId', {
    config: { auth: 'products.edit' },
    schema: { params: { type: 'object', properties: { id: S.uuid, imageId: S.uuid }, required: ['id', 'imageId'] } },
  }, async (req, reply) => {
    const a = staff(req);
    const { id, imageId } = req.params as { id: string; imageId: string };
    const key = await tx(a.businessId, async c => {
      const { rows: [row] } = await c.query('DELETE FROM product_images WHERE id = $1 AND product_id = $2 RETURNING file_key', [imageId, id]);
      if (!row) throw notFound('Photo');
      await audit(c, { businessId: a.businessId, userId: a.userId, action: 'product.image_removed', entityType: 'product', entityId: id, data: { image_id: imageId } });
      return row.file_key as string;
    });
    await removeStored(key);
    return reply.code(204).send();
  });

  // Names are random and never reused, so browsers and CDNs may keep them forever.
  app.get('/media/:key', { config: { auth: 'public' } }, async (req, reply) => {
    const key = (req.params as { key: string }).key;
    if (!KEY.test(key)) throw notFound('File');
    const data = await readStored(key).catch(() => null);
    if (!data) throw notFound('File');
    return reply
      .header('content-type', TYPE_OF_EXT[key.split('.')[1]])
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(data);
  });
}
