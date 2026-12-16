import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { MediaAsset } from '@prisma/client';
import { afterEach, describe, expect, it } from 'vitest';
import { verifiedStoryBytes } from './media-assets';

describe('story asset verification', () => {
  const originalRoot = process.env.MEDIA_ROOT;
  afterEach(() => { if (originalRoot === undefined) delete process.env.MEDIA_ROOT; else process.env.MEDIA_ROOT = originalRoot; });
  for (const [kind, mime, ext, fixture] of [['STORY_PNG', 'image/png', 'png', 'worker-synthetic.png'], ['STORY_MP4', 'video/mp4', 'mp4', 'test-story.mp4']] as const) {
    it(`verifies ${kind} bytes and detects tampering`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'presspell-story-verification-'));
      const workspaceId = randomUUID(), id = randomUUID();
      const folder = join(root, workspaceId, 'story'), file = join(folder, `${id}.${ext}`);
      const bytes = await readFile(resolve(__dirname, '../../../fixtures', fixture));
      await mkdir(folder, { recursive: true }); await writeFile(file, bytes); process.env.MEDIA_ROOT = root;
      const asset = { id, workspaceId, kind, mime, storageKey: `${workspaceId}/story/${id}.${ext}`, bytes: BigInt(bytes.length), sha256: createHash('sha256').update(bytes).digest('hex') } as MediaAsset;
      try {
        expect(await verifiedStoryBytes(asset)).toEqual(bytes);
        const altered = Buffer.from(bytes); altered[altered.length - 1] = (altered[altered.length - 1] ?? 0) ^ 1;
        await writeFile(file, altered); await expect(verifiedStoryBytes(asset)).rejects.toMatchObject({ code: 'MEDIA_INVALID' });
        await expect(verifiedStoryBytes({ ...asset, mime: 'image/jpeg' })).rejects.toMatchObject({ code: 'MEDIA_INVALID' });
        await expect(verifiedStoryBytes({ ...asset, storageKey: `${randomUUID()}/story/${id}.${ext}` })).rejects.toMatchObject({ code: 'MEDIA_INVALID' });
      } finally { await unlink(file); await rmdir(folder); await rmdir(join(root, workspaceId)); await rmdir(root); }
    });
  }
});
