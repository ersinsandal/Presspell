import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export interface MediaSignature { id: string; workspaceId: string; storageKey: string; sha256: string; }
function key() { const value = process.env.MEDIA_SIGNING_KEY || ''; if (!/^[a-f\d]{64}$/i.test(value)) throw new Error('MEDIA_SIGNING_KEY_INVALID'); return Buffer.from(value, 'hex'); }
function signature(asset: MediaSignature, expires: number): string { return createHmac('sha256', key()).update(JSON.stringify([asset.workspaceId, asset.id, asset.storageKey, asset.sha256, expires, 'GET_HEAD'])).digest('hex'); }
export function createPublicMediaUrl(asset: MediaSignature, base: string, expires: number, now = Date.now()): string {
  const origin = new URL(base); const host = origin.hostname.toLowerCase().replace(/\.$/, '');
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/' || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || isIP(host.replace(/^\[|\]$/g, ''))) throw new Error('PUBLIC_MEDIA_ORIGIN_INVALID');
  if (!Number.isSafeInteger(expires) || expires * 1000 <= now || expires * 1000 > now + 2 * 60 * 60 * 1000) throw new Error('MEDIA_EXPIRY_INVALID');
  const url = new URL(`/media/public/${encodeURIComponent(asset.id)}`, origin);
  url.searchParams.set('expires', String(expires)); url.searchParams.set('signature', signature(asset, expires));
  return url.toString();
}
export function verifyPublicMediaSignature(asset: MediaSignature, expires: number, supplied: string, now = Date.now()): boolean {
  if (!Number.isSafeInteger(expires) || expires * 1000 <= now || expires * 1000 > now + 2 * 60 * 60 * 1000 || !/^[a-f\d]{64}$/i.test(supplied)) return false;
  try { return timingSafeEqual(Buffer.from(signature(asset, expires), 'hex'), Buffer.from(supplied, 'hex')); } catch { return false; }
}
export function parseSingleRange(header: string | null, size: number): {start:number;end:number} | null {
  if (!header || !Number.isSafeInteger(size) || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  let start: number; let end: number;
  if (!match[1]) { const suffix = Number(match[2]); if (!Number.isSafeInteger(suffix) || suffix <= 0) return null; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1; }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return { start, end: Math.min(size - 1, end) };
}
