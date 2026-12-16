import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { normalizeFeedPhoto, renderFallbackCard, renderFallbackVideo, renderPageCaptureCard } from '../src/index';

describe('fallback media', () => {
  it('preserves the isolated browser viewport in a reviewed 1080 by 1920 Story', async () => {
    const snapshot = await sharp({ create: { width: 780, height: 1688, channels: 3, background: '#2468ac' } }).png().toBuffer();
    const card = await renderPageCaptureCard(snapshot, 'Sentetik kaynak', true);
    expect(card).toMatchObject({ kind: 'PAGE_CAPTURE', requiresReview: true });
    expect(await sharp(card.png).metadata()).toMatchObject({ format: 'png', width: 1080, height: 1920 });
    const center = await sharp(card.png).extract({ left: 540, top: 600, width: 1, height: 1 }).raw().toBuffer();
    expect(center.subarray(0, 3)).toEqual(Buffer.from([0x24, 0x68, 0xac]));
    await expect(renderPageCaptureCard(snapshot, 'Sentetik kaynak', false)).rejects.toThrow('IMAGE_RIGHTS_NOT_CONFIRMED');
    await expect(renderPageCaptureCard(await sharp(snapshot).resize(100, 100).png().toBuffer(), 'Sentetik kaynak', true)).rejects.toThrow('INVALID_CAPTURE_IMAGE');
  });
  it('normalizes the real raster, letterboxes extreme ratios and strips metadata', async () => {
    const source = await sharp({ create: { width: 1200, height: 300, channels: 3, background: '#2468ac' } }).png().toBuffer();
    const instagram = await normalizeFeedPhoto(source, 'INSTAGRAM_FEED', true);
    const facebook = await normalizeFeedPhoto(source, 'FACEBOOK', true);
    expect(instagram.letterboxed).toBe(true); expect([instagram.width, instagram.height]).toEqual([1080, 1080]);
    expect(facebook.letterboxed).toBe(false); expect([facebook.width, facebook.height]).toEqual([1200, 300]);
    const metadata = await sharp(instagram.jpeg).metadata(); expect(metadata.format).toBe('jpeg'); expect(metadata.exif).toBeUndefined();
    const center = await sharp(instagram.jpeg).extract({ left: 540, top: 540, width: 1, height: 1 }).raw().toBuffer();
    const border = await sharp(instagram.jpeg).extract({ left: 540, top: 5, width: 1, height: 1 }).raw().toBuffer();
    expect(center[2]).toBeGreaterThan(center[0]); expect(border[0]).toBeGreaterThan(225);
    await expect(normalizeFeedPhoto(source, 'INSTAGRAM_FEED', false)).rejects.toThrow('IMAGE_RIGHTS_NOT_CONFIRMED');
  });
  it('rejects non-raster input even when named like a photo', async () => {
    await expect(renderFallbackCard({ image: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), title: 'Haber', sourceName: 'Kaynak', rightsConfirmed: true })).rejects.toThrow();
  });
  it('requires an explicit rights confirmation', async () => {
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#123456' } }).png().toBuffer();
    await expect(renderFallbackCard({ image, title: 'Haber', sourceName: 'Kaynak', rightsConfirmed: false as unknown as true })).rejects.toThrow('IMAGE_RIGHTS_NOT_CONFIRMED');
  });
  it('produces a real reviewed card and H.264 video from a synthetic raster', async () => {
    const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#2c7597' } }).jpeg().toBuffer();
    const card = await renderFallbackCard({ image, title: 'Alanya’da örnek haber başlığı', sourceName: 'Sentetik kaynak', rightsConfirmed: true });
    expect(card.requiresReview).toBe(true); expect(card.kind).toBe('FALLBACK_CARD');
    const pngMeta = await sharp(card.png).metadata();
    expect([pngMeta.format, pngMeta.width, pngMeta.height]).toEqual(['png', 1080, 1920]);
    const video = await renderFallbackVideo(card);
    expect(video.requiresReview).toBe(true); expect(video.mp4.length).toBeGreaterThan(1000);
    const dir = await mkdtemp(join(tmpdir(), 'presspell-media-test-'));
    try {
      const path = join(dir, 'synthetic.mp4'); await writeFile(path, video.mp4);
      const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', path], { encoding: 'utf8', windowsHide: true });
      if (!probe.error) {
        expect(probe.status).toBe(0);
        const result = JSON.parse(probe.stdout) as { streams: { codec_name: string; width: number; height: number }[]; format: { duration: string } };
        expect(result.streams[0]).toMatchObject({ codec_name: 'h264', width: 1080, height: 1920 });
        expect(Number(result.format.duration)).toBeCloseTo(8, 1);
      } else {
        // ffprobe is optional for this isolated test; FFmpeg still examines the actual file.
        const inspect = spawnSync('ffmpeg', ['-hide_banner', '-i', path], { encoding: 'utf8', windowsHide: true });
        expect(inspect.stderr).toMatch(/h264/i); expect(inspect.stderr).toMatch(/1080x1920/); expect(inspect.stderr).toMatch(/Duration: 00:00:08\.00/);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 180_000);
});
