import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.ts';
import { as, hire, setup, signupOwner } from './helpers.ts';

const { app } = await setup();

/** The header of a PNG (enough for the server to read type and size). */
function png(width: number, height: number) {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
  return b;
}
const upload = (cookie: string, productId: string, body: Buffer, type = 'image/png') =>
  app.inject({ method: 'POST', url: `/api/v1/products/${productId}/images`, payload: body, headers: { cookie, 'content-type': type } });

test('product photos: upload, show in the online catalog, serve safely, remove', async () => {
  const owner = await signupOwner(app);
  const o = as(app, owner.cookie);
  const product = (await o.post('/api/v1/products', { name: 'Tea tin', tax_rate_bps: 500, is_online: true, variants: [{ sku: 'TEA-1', price_paise: 25000 }] })).json();

  const up = await upload(owner.cookie, product.id, png(800, 1000));
  assert.equal(up.statusCode, 201, up.body);
  const { id, url, width, height } = up.json();
  assert.deepEqual([width, height], [800, 1000]);
  assert.match(url, /^\/media\/[0-9a-f-]{36}\.png$/);

  const file = await app.inject({ method: 'GET', url });
  assert.equal(file.statusCode, 200);
  assert.equal(file.headers['content-type'], 'image/png');
  assert.equal(file.headers['x-content-type-options'], 'nosniff');

  const shop = (await app.inject({ method: 'GET', url: `/store/v1/${owner.slug}/products` })).json();
  assert.deepEqual(shop.products[0].images.map((i: { url: string }) => i.url), [url]);

  assert.equal((await o.del(`/api/v1/products/${product.id}/images/${id}`)).statusCode, 204);
  assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404);
});

test('uploads are checked: real image bytes only, staff with products.edit only, own shop only', async () => {
  const owner = await signupOwner(app);
  const product = (await as(app, owner.cookie).post('/api/v1/products', { name: 'Mug', tax_rate_bps: 1200, variants: [{ sku: 'MUG-1', price_paise: 30000 }] })).json();

  // An HTML page labelled as a PNG, an SVG, and an absurdly large image are all refused.
  assert.equal((await upload(owner.cookie, product.id, Buffer.from('<html><script>alert(1)</script></html>'.padEnd(64)))).statusCode, 415);
  assert.equal((await upload(owner.cookie, product.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'.padEnd(64)), 'image/svg+xml')).statusCode, 415);
  assert.equal((await upload(owner.cookie, product.id, png(40000, 40000))).statusCode, 400);

  const cashier = await hire(app, owner.cookie, 'Cashier');
  assert.equal((await upload(cashier.cookie, product.id, png(100, 100))).statusCode, 403);

  const other = await signupOwner(app);
  assert.equal((await upload(other.cookie, product.id, png(100, 100))).statusCode, 404);

  // Only names the server made can be read back.
  for (const bad of ['..%2F..%2Fpackage.json', 'x.svg', '00000000-0000-0000-0000-000000000000.png']) {
    assert.equal((await app.inject({ method: 'GET', url: `/media/${bad}` })).statusCode, 404);
  }
});

test('photos can live in the database instead of on disk (FILE_STORAGE=database)', async () => {
  const owner = await signupOwner(app);
  const product = (await as(app, owner.cookie).post('/api/v1/products', { name: 'Scarf', tax_rate_bps: 500, variants: [{ sku: 'SCF-1', price_paise: 59900 }] })).json();
  const was = config.fileStorage;
  try {
    Object.assign(config, { fileStorage: 'database' });
    const up = await upload(owner.cookie, product.id, png(64, 80));
    assert.equal(up.statusCode, 201, up.body);
    const file = await app.inject({ method: 'GET', url: up.json().url });
    assert.equal(file.statusCode, 200);
    assert.ok(file.rawPayload.equals(png(64, 80)));
    assert.equal((await as(app, owner.cookie).del(`/api/v1/products/${product.id}/images/${up.json().id}`)).statusCode, 204);
    assert.equal((await app.inject({ method: 'GET', url: up.json().url })).statusCode, 404);
  } finally {
    Object.assign(config, { fileStorage: was });
  }
});
