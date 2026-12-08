import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, setup, signupOwner } from './helpers.ts';

const { app } = await setup();

test('shop the look: pieces are listed in order, online ones only, own shop only', async () => {
  const owner = await signupOwner(app);
  const o = as(app, owner.cookie);
  const add = async (name: string, sku: string, online = true) =>
    (await o.post('/api/v1/products', { name, tax_rate_bps: 500, is_online: online, variants: [{ sku, price_paise: 99900 }] })).json().id as string;
  const coat = await add('Camel coat', 'COAT-1'), jeans = await add('Wide jeans', 'JEAN-1'), top = await add('Ribbed top', 'TOP-1');
  const hidden = await add('Sample belt', 'BELT-1', false);

  assert.equal((await o.put(`/api/v1/products/${coat}/look`, { items: [top, jeans, hidden] })).statusCode, 204);
  const staffList = (await o.get('/api/v1/products')).json().products;
  assert.deepEqual(staffList.find((p: { id: string }) => p.id === coat).look, [top, jeans, hidden]);
  const shop = (await app.inject({ method: 'GET', url: `/store/v1/${owner.slug}/products` })).json().products;
  assert.deepEqual(shop.find((p: { id: string }) => p.id === coat).look, [top, jeans], 'pieces hidden from the store are left out');

  // Replacing the list; a product can't contain itself; another shop's product is not found.
  assert.equal((await o.put(`/api/v1/products/${coat}/look`, { items: [jeans] })).statusCode, 204);
  assert.deepEqual((await o.get('/api/v1/products')).json().products.find((p: { id: string }) => p.id === coat).look, [jeans]);
  assert.equal((await o.put(`/api/v1/products/${coat}/look`, { items: [coat] })).statusCode, 400);
  const other = await signupOwner(app);
  const theirs = (await as(app, other.cookie).post('/api/v1/products', { name: 'Their scarf', tax_rate_bps: 500, variants: [{ sku: 'SC-1', price_paise: 50000 }] })).json().id;
  assert.equal((await o.put(`/api/v1/products/${coat}/look`, { items: [theirs] })).statusCode, 404);
  assert.equal((await as(app, other.cookie).put(`/api/v1/products/${coat}/look`, { items: [] })).statusCode, 404);
});

test('the online store shows the shop information the owner sets', async () => {
  const owner = await signupOwner(app);
  const info = { tagline: 'Everyday clothes', hours: 'Mon–Sat 10–9', returns: 'Exchange within 7 days with the bill' };
  assert.equal((await as(app, owner.cookie).patch('/api/v1/business', { settings: { store: info } })).statusCode, 200);
  const shop = (await app.inject({ method: 'GET', url: `/store/v1/${owner.slug}` })).json();
  assert.deepEqual(shop.info, info);
  assert.equal(shop.settings, undefined, 'other settings stay private');
});
