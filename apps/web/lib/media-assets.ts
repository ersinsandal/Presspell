import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { MediaAsset } from '@prisma/client';
export class MediaAssetError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
/** Only app-created Story assets and feed JPEGs can be served. */
export async function verifiedAssetBytes(asset: MediaAsset): Promise<Buffer> {
  const story = asset.kind === 'STORY_MP4' && asset.mime === 'video/mp4' && asset.storageKey === `${asset.workspaceId}/story/${asset.id}.mp4`;
  const feed = asset.kind === 'FEED_JPEG' && asset.mime === 'image/jpeg' && asset.storageKey === `${asset.workspaceId}/feed/${asset.id}.jpg`;
  const still = asset.kind === 'STORY_PNG' && asset.mime === 'image/png' && asset.storageKey === `${asset.workspaceId}/story/${asset.id}.png`;
  if ((!story && !feed && !still) || asset.bytes <= 0n || asset.bytes > 50n * 1024n * 1024n) throw new MediaAssetError(422, 'MEDIA_INVALID', 'Medya doğrulanamadı.');
  try {
    const root = await realpath(resolve(/*turbopackIgnore: true*/ process.env.MEDIA_ROOT || './data/media'));
    const file = await realpath(resolve(/*turbopackIgnore: true*/ root, ...asset.storageKey.split('/')));
    if (!file.startsWith(root + sep)) throw new MediaAssetError(403, 'MEDIA_INVALID', 'Medya doğrulanamadı.');
    const info = await stat(file);
    if (!info.isFile() || BigInt(info.size) !== asset.bytes) throw new MediaAssetError(422, 'MEDIA_INVALID', 'Medya doğrulanamadı.');
    const bytes = await readFile(file);
    if ((story && bytes.subarray(4, 8).toString('ascii') !== 'ftyp') || (feed && !(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff))) throw new MediaAssetError(422, 'MEDIA_INVALID', 'Medya doğrulanamadı.');
    if (still && !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new MediaAssetError(422, 'MEDIA_INVALID', 'PNG doğrulanamadı.');
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new MediaAssetError(422, 'MEDIA_INVALID', 'Medya doğrulanamadı.');
    return bytes;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') throw new MediaAssetError(404, 'MEDIA_MISSING', 'Medya dosyası bulunamadı.');
    throw cause;
  }
}

export async function verifiedStoryBytes(asset: MediaAsset): Promise<Buffer> {
  if (asset.kind !== 'STORY_PNG' && asset.kind !== 'STORY_MP4') throw new MediaAssetError(422, 'MEDIA_INVALID', 'Hikâye medyası doğrulanamadı.');
  return verifiedAssetBytes(asset);
}
