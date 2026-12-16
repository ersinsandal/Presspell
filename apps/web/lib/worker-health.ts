import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function readWorkerHealth() {
  try {
    const path = resolve(/*turbopackIgnore: true*/ process.env.MEDIA_ROOT || './data/media', 'worker-health.json');
    const raw = await readFile(path, 'utf8');
    if (raw.length > 1000) throw new Error('HEARTBEAT_INVALID');
    const parsed: { updatedAt?: unknown; lastCycleAt?: unknown; startedAt?: unknown; ffmpegAvailable?: unknown; pageCapture?: unknown } = JSON.parse(raw);
    const age = typeof parsed.updatedAt === 'string' ? Date.now() - Date.parse(parsed.updatedAt) : NaN;
    if (!Number.isFinite(age) || age < -5000) throw new Error('HEARTBEAT_INVALID');
    const lastCycleAt = typeof parsed.lastCycleAt === 'string' && Number.isFinite(Date.parse(parsed.lastCycleAt)) ? parsed.lastCycleAt : null;
    const cycleReference = lastCycleAt || (typeof parsed.startedAt === 'string' ? parsed.startedAt : parsed.updatedAt as string);
    const cycleAge = Date.now() - Date.parse(cycleReference);
    return {
      status: age < 90_000 && cycleAge >= -5000 && cycleAge < 240_000 ? 'ONLINE' : 'STALE',
      checkedAt: parsed.updatedAt as string,
      lastCycleAt,
      ffmpegAvailable: typeof parsed.ffmpegAvailable === 'boolean' ? parsed.ffmpegAvailable : null,
      pageCapture: parsed.pageCapture === 'READY' || parsed.pageCapture === 'UNAVAILABLE' ? parsed.pageCapture : 'DISABLED',
    };
  } catch {
    return { status: 'UNAVAILABLE', checkedAt: null, lastCycleAt: null, ffmpegAvailable: null, pageCapture: 'DISABLED' };
  }
}
