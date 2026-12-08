// Uploaded files (product photos). On disk by default (one server with a lasting disk, like Fly's
// volume), or in the database with FILE_STORAGE=database for hosts whose disk doesn't last (Vercel
// functions, Render's free plan). shortcut: object storage (Supabase Storage or S3) would slot in here.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '../config.ts';
import { SYSTEM, tx } from './db.ts';

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';
const EXT: Record<ImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const TYPE_OF_EXT: Record<string, ImageType> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
/** Keys are random names we made; anything else (../, other extensions) never reaches the disk. */
export const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

const dir = () => resolve(config.uploadsDir);
const inDb = () => config.fileStorage === 'database';

export async function saveFile(data: Buffer, type: ImageType) {
  const key = `${randomUUID()}.${EXT[type]}`;
  if (inDb()) {
    await tx(SYSTEM, c => c.query('INSERT INTO stored_files (key, data) VALUES ($1, $2)', [key, data]));
    return key;
  }
  await mkdir(dir(), { recursive: true });
  await writeFile(join(dir(), key), data, { flag: 'wx' });
  return key;
}
export async function readStored(key: string): Promise<Buffer> {
  if (!inDb()) return readFile(join(dir(), key));
  const { rows: [f] } = await tx(SYSTEM, c => c.query('SELECT data FROM stored_files WHERE key = $1', [key]));
  if (!f) throw new Error('not found');
  return f.data as Buffer;
}
export async function removeStored(key: string) {
  if (inDb()) await tx(SYSTEM, c => c.query('DELETE FROM stored_files WHERE key = $1', [key])).catch(() => {});
  else await unlink(join(dir(), key)).catch(() => {});
}

/**
 * What the bytes really are, from their header (the Content-Type header is not trusted), and the
 * pixel size. Only JPEG, PNG and WebP: no SVG (it can carry scripts) and no formats browsers can't show.
 */
export function sniffImage(b: Buffer): { type: ImageType; width: number; height: number } | null {
  if (b.length < 32) return null;
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString('ascii', 12, 16) === 'IHDR') {
    return { type: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // Walk the JPEG segments to the frame header, which holds the size.
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; } // markers without a length
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return { type: 'image/webp', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21);
      return { type: 'image/webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
    }
    if (chunk === 'VP8 ') return { type: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  return null;
}
