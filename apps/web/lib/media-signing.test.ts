import { afterEach, expect, it, vi } from 'vitest';
import { createPublicMediaUrl, parseSingleRange, verifyPublicMediaSignature } from './media-signing';
const asset = { id:'a', workspaceId:'w', storageKey:'w/a.jpg', sha256:'012345' };
afterEach(() => vi.unstubAllEnvs());
it('expires and binds signatures to a specific asset and workspace', () => {
  vi.stubEnv('MEDIA_SIGNING_KEY', 'ab'.repeat(32)); const now = 1_700_000_000_000; const expiry = now / 1000 + 600;
  const url = new URL(createPublicMediaUrl(asset, 'https://media.example.com/', expiry, now));
  const signed = url.searchParams.get('signature')!;
  expect(verifyPublicMediaSignature(asset, expiry, signed, now)).toBe(true);
  expect(verifyPublicMediaSignature({ ...asset, workspaceId:'other' }, expiry, signed, now)).toBe(false);
  expect(verifyPublicMediaSignature(asset, expiry, signed, now + 601_000)).toBe(false);
  expect(() => createPublicMediaUrl(asset, 'https://127.0.0.1/', expiry, now)).toThrow();
});
it('validates single byte ranges', () => {
  expect(parseSingleRange('bytes=2-5', 10)).toEqual({start:2,end:5});
  expect(parseSingleRange('bytes=-3', 10)).toEqual({start:7,end:9});
  expect(parseSingleRange('bytes=20-', 10)).toBeNull();
  expect(parseSingleRange('bytes=0-1,3-4', 10)).toBeNull();
});
