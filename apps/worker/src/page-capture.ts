import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const requestLimit = 2 * 1024 * 1024;
const pngLimit = 8 * 1024 * 1024;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const rejectionCodes = ['ARTICLE_NOT_VISIBLE', 'RESOURCE_BLOCKED', 'INVALID_REQUEST', 'INVALID_OUTPUT', 'INVALID_VIEWPORT', 'CAPTURE_INTERRUPTED', 'CAPTURE_FAILED'];

async function readBounded(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.nlink !== 1 || !file.size || file.size > maxBytes) throw new Error('CAPTURE_OUTPUT_INVALID');
    const content = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < content.length) {
      const chunk = await handle.read(content, offset, content.length - offset, offset);
      if (!chunk.bytesRead) throw new Error('CAPTURE_OUTPUT_INVALID');
      offset += chunk.bytesRead;
    }
    return content;
  } finally { await handle.close(); }
}

export async function pageCaptureState(): Promise<'DISABLED' | 'READY' | 'UNAVAILABLE'> {
  if (process.env.PAGE_CAPTURE_ENABLED !== 'true') return 'DISABLED';
  try {
    const root = await realpath(resolve(process.env.CAPTURE_JOBS_ROOT || '/capture-jobs'));
    const marker = JSON.parse((await readBounded(join(root, 'heartbeat.json'), 512)).toString('utf8')) as { updatedAt?: unknown };
    const age = typeof marker.updatedAt === 'string' ? Date.now() - Date.parse(marker.updatedAt) : NaN;
    return age >= -5000 && age <= 30_000 ? 'READY' : 'UNAVAILABLE';
  } catch { return 'UNAVAILABLE'; }
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function requestPageCapture(html: string): Promise<{ png: Buffer; sha256: string }> {
  if (await pageCaptureState() !== 'READY') throw new Error('CAPTURE_UNAVAILABLE');
  const root = await realpath(resolve(process.env.CAPTURE_JOBS_ROOT || '/capture-jobs'));
  const id = randomUUID();
  const stage = join(root, `${id}.stage`);
  const input = join(root, `${id}.request.json`);
  const result = join(root, `${id}.ready.json`);
  const rejection = join(root, `${id}.error.json`);
  const outcome = join(root, `${id}.png`);
  const json = Buffer.from(JSON.stringify({ version: 1, html, requireArticle: true }), 'utf8');
  if (json.length > requestLimit) throw new Error('CAPTURE_INPUT_LIMIT');
  try {
    await writeFile(stage, json, { flag: 'wx', mode: 0o600 });
    await rename(stage, input);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        const marker = JSON.parse((await readBounded(result, 512)).toString('utf8')) as Record<string, unknown>;
        if (marker.version !== 1 || marker.id !== id || marker.articleVerified !== true || marker.width !== 1080 || marker.height !== 1920 || typeof marker.sha256 !== 'string' || typeof marker.bytes !== 'number' || marker.bytes > pngLimit) throw new Error('CAPTURE_OUTPUT_INVALID');
        const png = await readBounded(outcome, pngLimit);
        const sha256 = createHash('sha256').update(png).digest('hex');
        if (png.length !== marker.bytes || !png.subarray(0, 8).equals(pngSignature) || png.length < 24 || png.readUInt32BE(16) !== 1080 || png.readUInt32BE(20) !== 1920 || sha256 !== marker.sha256) throw new Error('CAPTURE_OUTPUT_INVALID');
        return { png, sha256 };
      } catch (error) { if (!missing(error)) throw error; }
      try {
        const marker = JSON.parse((await readBounded(rejection, 512)).toString('utf8')) as { version?: unknown; id?: unknown; code?: unknown };
        const code = marker.version === 1 && marker.id === id && typeof marker.code === 'string' && rejectionCodes.includes(marker.code) ? marker.code : 'CAPTURE_RENDER_REJECTED';
        throw new Error(code);
      } catch (error) { if (!missing(error)) throw error; }
      await wait(250);
    }
    throw new Error('CAPTURE_TIMEOUT');
  } finally {
    await Promise.all([stage, input, result, rejection, outcome].map(path => rm(path, { force: true }).catch(() => undefined)));
  }
}

