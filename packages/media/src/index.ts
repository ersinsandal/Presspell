import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FallbackCardInput { image: Buffer; title: string; description?: string; sourceName: string; rightsConfirmed: true; }
export interface FallbackCard { png: Buffer; width: 1080; height: 1920; kind: 'FALLBACK_CARD'; requiresReview: true; }
export interface PageCaptureCard { png: Buffer; width: 1080; height: 1920; kind: 'PAGE_CAPTURE'; requiresReview: true; }
const escapeMarkup = (input: string) => input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const checkedText = (input: string, max: number) => {
  const value = input.trim();
  if (!value || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw new Error('INVALID_CARD_TEXT');
  return escapeMarkup(value);
};
function rasterSignature(image: Buffer): boolean {
  const jpeg = image.length > 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  const png = image.length > 8 && image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp = image.length > 12 && image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP';
  return jpeg || png || webp;
}

/** Real source photograph only; no generated image, crop, text, logo, or network access. */
export async function normalizeFeedPhoto(image: Buffer, channel: 'INSTAGRAM_FEED' | 'FACEBOOK', rightsConfirmed: boolean) {
  if (rightsConfirmed !== true) throw new Error('IMAGE_RIGHTS_NOT_CONFIRMED');
  if (!Buffer.isBuffer(image) || !image.length || image.length > 25 * 1024 * 1024 || !rasterSignature(image)) throw new Error('INVALID_RASTER_IMAGE');
  const source = sharp(image, { limitInputPixels: 40_000_000, animated: false, failOn: 'error' });
  const meta = await source.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format ?? '') || !meta.width || !meta.height || meta.width < 64 || meta.height < 64 || (meta.pages ?? 1) > 1) throw new Error('INVALID_RASTER_IMAGE');
  const swapped = [5, 6, 7, 8].includes(meta.orientation ?? 1);
  const sourceWidth = swapped ? meta.height : meta.width; const sourceHeight = swapped ? meta.width : meta.height;
  const ratio = sourceWidth / sourceHeight;
  const letterboxed = channel === 'INSTAGRAM_FEED' && (ratio < 0.8 || ratio > 1.91);
  const target = letterboxed ? { width: 1080, height: 1080, fit: 'contain' as const, background: '#f4f4f4' } : channel === 'INSTAGRAM_FEED' ? { width: 1080, height: Math.ceil(1080 / ratio), fit: 'contain' as const, background: '#f4f4f4' } : { width: 1440, height: 1440, fit: 'inside' as const, withoutEnlargement: true };
  for (const quality of [88, 80, 70, 60]) {
    const result = await source.clone().rotate().resize(target).flatten({ background: '#f4f4f4' }).toColourspace('srgb').jpeg({ quality, progressive: false, mozjpeg: false }).toBuffer({ resolveWithObject: true });
    if (result.data.length <= 8 * 1024 * 1024) {
      const out = await sharp(result.data).metadata();
      if (out.format !== 'jpeg' || !out.width || !out.height || out.orientation || out.exif) throw new Error('INVALID_NORMALIZED_IMAGE');
      if (channel === 'INSTAGRAM_FEED' && (out.width / out.height < 0.8 || out.width / out.height > 1.91)) throw new Error('UNSUPPORTED_FEED_RATIO');
      return { jpeg: result.data, width: out.width, height: out.height, letterboxed, sourceWidth, sourceHeight, quality };
    }
  }
  throw new Error('NORMALIZED_IMAGE_TOO_LARGE');
}

/** No fetching: the caller must supply a separately authorized, decoded raster source. */
export async function renderFallbackCard(input: FallbackCardInput): Promise<FallbackCard> {
  if (input.rightsConfirmed !== true) throw new Error('IMAGE_RIGHTS_NOT_CONFIRMED');
  if (!Buffer.isBuffer(input.image) || input.image.length === 0 || input.image.length > 20 * 1024 * 1024) throw new Error('INVALID_IMAGE_SIZE');
  if (!rasterSignature(input.image)) throw new Error('INVALID_RASTER_IMAGE');
  const title = checkedText(input.title, 300);
  const source = checkedText(input.sourceName, 100);
  const original = sharp(input.image, { limitInputPixels: 40_000_000, animated: false, failOn: 'error' });
  const meta = await original.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format ?? '') || !meta.width || !meta.height || meta.width < 64 || meta.height < 64 || (meta.pages ?? 1) > 1) throw new Error('INVALID_RASTER_IMAGE');
  const photo = await original.rotate().resize({ width: 936, height: 690, fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
  const headline = await sharp({ text: { text: `<span foreground="#17241e">${title}</span>`, font: `serif bold ${input.title.length > 165 ? 57 : 70}`, width: 936, dpi: 72, rgba: true } }).png().toBuffer({ resolveWithObject: true });
  const sourceText = await sharp({ text: { text: `<span foreground="#366452">${source}</span>`, font: 'sans bold 31', width: 936, dpi: 72, rgba: true } }).png().toBuffer({ resolveWithObject: true });
  const description = input.description?.trim() ? await sharp({ text: { text: `<span foreground="#39483d">${checkedText(input.description, 600)}</span>`, font: 'sans 38', width: 936, dpi: 72, rgba: true } }).png().toBuffer({ resolveWithObject: true }) : null;
  const titleTop = 219 + sourceText.info.height;
  const descriptionTop = titleTop + headline.info.height + 36;
  const photoTop = descriptionTop + (description?.info.height ?? 0) + 48;
  if (photoTop + photo.info.height > 1620) throw new Error('STORY_TEXT_REQUIRES_REVIEW');
  const png = await sharp({ create: { width: 1080, height: 1920, channels: 4, background: '#faf8f2' } }).composite([
    { input: sourceText.data, left: 72, top: 180 },
    { input: headline.data, left: 72, top: titleTop },
    ...(description ? [{ input: description.data, left: 72, top: descriptionTop }] : []),
    { input: photo.data, left: Math.round((1080 - photo.info.width) / 2), top: photoTop },
  ]).png().toBuffer();
  return { png, width: 1080, height: 1920, kind: 'FALLBACK_CARD', requiresReview: true };
}

export async function renderPageCaptureCard(snapshot: Buffer, sourceName: string, rightsConfirmed: boolean, layout: 'publisher' | 'story' = 'publisher'): Promise<PageCaptureCard> {
  if (!rightsConfirmed) throw new Error('IMAGE_RIGHTS_NOT_CONFIRMED');
  if (!Buffer.isBuffer(snapshot) || snapshot.length > 8 * 1024 * 1024 || !rasterSignature(snapshot)) throw new Error('INVALID_CAPTURE_IMAGE');
  const raster = sharp(snapshot, { limitInputPixels: 1080 * 1920, failOn: 'error' });
  const metadata = await raster.metadata();
  if (metadata.format !== 'png' || !((metadata.width === 1080 && metadata.height === 1920) || (layout === 'publisher' && metadata.width === 780 && metadata.height === 1688)) || (metadata.pages ?? 1) !== 1) throw new Error('INVALID_CAPTURE_IMAGE');
  if (layout === 'story') {
    const png = await raster.resize({ width: 1080, height: 1920, fit: 'fill' }).flatten({ background: '#ffffff' }).png().toBuffer();
    return { png, width: 1080, height: 1920, kind: 'PAGE_CAPTURE', requiresReview: true };
  }
  const screen = await raster.resize({ width: 630, height: 1364, fit: 'inside' }).flatten({ background: '#ffffff' }).png().toBuffer();
  const source = checkedText(sourceName, 100);
  const credit = await sharp({ text: { text: `<span foreground="#152337">${source}</span>`, font: 'sans bold 32', width: 800, dpi: 72, rgba: true } }).png().toBuffer({ resolveWithObject: true });
  if (credit.info.height > 100) throw new Error('SOURCE_NAME_TOO_LONG');
  const png = await sharp({ create: { width: 1080, height: 1920, channels: 4, background: '#e9edf4' } }).composite([
    { input: screen, left: 225, top: 100 },
    { input: credit.data, left: 225, top: 1490 },
  ]).png().toBuffer();
  return { png, width: 1080, height: 1920, kind: 'PAGE_CAPTURE', requiresReview: true };
}

function runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; let settled = false; let timedOut = false;
    child.stderr.on('data', (data: Buffer) => { stderr = (stderr + data.toString()).slice(-4000); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); if (!settled) { settled = true; reject(new Error('FFMPEG_UNAVAILABLE')); } });
    child.on('close', code => { clearTimeout(timer); if (!settled) { settled = true; if (timedOut) reject(new Error('FFMPEG_TIMEOUT')); else if (code === 0) resolve(); else reject(new Error(`FFMPEG_FAILED: ${stderr.slice(-500)}`)); } });
  });
}

/** Encodes the locally generated PNG. No source URL or external protocol reaches FFmpeg. */
export async function renderFallbackVideo(card: FallbackCard | PageCaptureCard, durationSeconds = 8): Promise<{ mp4: Buffer; requiresReview: true; durationSeconds: number }> {
  if (!['FALLBACK_CARD', 'PAGE_CAPTURE'].includes(card.kind) || !card.requiresReview || !Buffer.isBuffer(card.png) || card.png.length > 20 * 1024 * 1024 || !Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 15) throw new Error('INVALID_VIDEO_INPUT');
  if (!card.png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new Error('INVALID_CARD_IMAGE');
  const metadata = await sharp(card.png, { limitInputPixels: 2_073_600 }).metadata();
  if (metadata.format !== 'png' || metadata.width !== 1080 || metadata.height !== 1920) throw new Error('INVALID_CARD_IMAGE');
  const dir = await mkdtemp(join(tmpdir(), 'presspell-media-'));
  const inputPath = join(dir, 'card.png'); const outputPath = join(dir, 'card.mp4');
  try {
    await writeFile(inputPath, card.png, { flag: 'wx' });
    const animation = card.kind === 'PAGE_CAPTURE' ? ['-vf', 'fade=in:st=0:d=0.35'] : [];
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-loop', '1', '-framerate', '30', '-i', inputPath, '-t', String(durationSeconds), ...animation, '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath], 120_000);
    const file = await stat(outputPath); if (!file.size || file.size > 100 * 1024 * 1024) throw new Error('INVALID_VIDEO_SIZE');
    return { mp4: await readFile(outputPath), requiresReview: true, durationSeconds };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

