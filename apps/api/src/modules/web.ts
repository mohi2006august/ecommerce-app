// The shop's two web apps, served by the API itself when WEB_DIR is set (production): the storefront
// at / and the staff app at /staff/. One server and one address run everything, and because the pages
// and the API share an origin, cookies just work and no CORS is involved. Local dev leaves WEB_DIR
// empty: Vite serves the apps and proxies to the API.
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { PAGE_HEADERS } from '../core/headers.ts';
import { notFound } from '../core/http.ts';
import { firstShop } from './catalog.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const SQUEEZE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt']);
const NOT_PAGES = /^\/(api|store|media|webhooks|health)(\/|$)/; // API paths: a 404 here is JSON, never a page
const br = promisify(brotliCompress), gz = promisify(gzip);
const squeezed = new Map<string, Buffer>(); // the files never change while the server runs


export function webRoutes(app: FastifyInstance) {
  if (!config.webDir) return;
  const sites = [
    { prefix: '/staff/', dir: join(config.webDir, 'staff') },
    { prefix: '/', dir: join(config.webDir, 'store') },
  ];

  async function send(req: FastifyRequest, reply: FastifyReply, file: string, cache: string, shop = '') {
    const ext = extname(file);
    let body: Buffer = await readFile(file);
    if (shop) body = Buffer.from(body.toString('utf8').replace('<head>', `<head><meta name="shop" content="${shop}">`)); // slugs are [a-z0-9-]
    const accepts = String(req.headers['accept-encoding'] ?? '');
    const enc = SQUEEZE.has(ext) ? (accepts.includes('br') ? 'br' : accepts.includes('gzip') ? 'gzip' : '') : '';
    if (enc) {
      const key = `${enc}:${shop}:${file}`;
      let z = squeezed.get(key);
      if (!z) {
        z = enc === 'br' ? await br(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }) : await gz(body);
        squeezed.set(key, z);
      }
      body = z;
      reply.header('content-encoding', enc);
    }
    reply.header('vary', 'Accept-Encoding').header('cache-control', cache).header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'strict-origin-when-cross-origin');
    if (ext === '.html') {
      reply.headers(PAGE_HEADERS); // core/headers.ts: what pages may load, and who may frame them
      if (config.production) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }
    return reply.type(TYPES[ext] ?? 'application/octet-stream').send(body);
  }

  app.get('/staff', { config: { auth: 'public' } }, (_req, reply) => reply.redirect('/staff/'));
  app.get('/*', { config: { auth: 'public' } }, async (req, reply) => {
    let path: string;
    try { path = decodeURIComponent(req.url.split('?')[0]); } catch { throw notFound('Page'); }
    if (NOT_PAGES.test(path)) throw notFound('Page');
    const site = sites.find(s => path.startsWith(s.prefix))!;
    let rel = normalize(path.slice(site.prefix.length) || '.').replace(/^[/\\]+/, '');
    if (rel === '.') rel = '';
    const file = join(site.dir, rel);
    if (rel && !file.startsWith(site.dir + sep)) throw notFound('Page'); // ../ tricks
    if (rel && (await stat(file).catch(() => null))?.isFile()) {
      // Vite puts a hash in every file name under assets/, so those can be cached for good.
      const hashed = path.slice(site.prefix.length).startsWith('assets/');
      return send(req, reply, file, hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
    }
    if (extname(rel) && extname(rel) !== '.html') throw notFound('File'); // a missing file, not a page
    // Any other path is a page of the app (/p/camel-coat, /staff/accept-invite): it routes in the browser.
    return send(req, reply, join(site.dir, 'index.html'), 'no-cache', site.prefix === '/' ? await firstShop() : '');
  });
}
