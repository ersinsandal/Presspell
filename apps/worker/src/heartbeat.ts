import { execFile } from 'node:child_process';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { prisma } from '@presspell/db';
import { pageCaptureState } from './page-capture';

const run = promisify(execFile);

export function monitorWorker(workerId: string) {
  const directory = resolve(process.env.MEDIA_ROOT || './data/media');
  const heartbeat = resolve(directory, 'worker-health.json');
  const staging = resolve(directory, `worker-health-${workerId}.tmp`);
  const startedAt = new Date().toISOString();
  const ffmpeg = run('ffmpeg', ['-version'], { timeout: 4000, maxBuffer: 128 * 1024, windowsHide: true }).then(() => true, () => false);
  let lastCycleAt: string | null = null;
  let running: Promise<void> | undefined;
  async function update() {
    await prisma.$queryRaw`SELECT 1`;
    await mkdir(directory, { recursive: true });
    const info = { updatedAt: new Date().toISOString(), startedAt, lastCycleAt, ffmpegAvailable: await ffmpeg, pageCapture: await pageCaptureState() };
    await writeFile(staging, JSON.stringify(info), { mode: 0o600 });
    await rename(staging, heartbeat);
  }
  function tick() {
    if (running) return;
    running = update().catch(() => {
      console.error(JSON.stringify({ event: 'worker_heartbeat_failed' }));
    }).finally(() => { running = undefined; });
  }
  tick();
  const timer = setInterval(tick, 30_000);
  timer.unref();
  return {
    completedCycle() { lastCycleAt = new Date().toISOString(); },
    async stop() { clearInterval(timer); await running; },
  };
}
