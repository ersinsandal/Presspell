import { prisma } from './index';

const counters = ['CAPTION_CALL', 'CAPTION_LEASE', 'CAPTION_COOLDOWN'] as const;
const channel = 'INSTAGRAM_FEED';
const cooldownMs = 15 * 60_000;
const leaseMs = 25_000;

export async function reserveCaptionRequest(workspaceId: string, limit: number, expectedSettingsVersion?: number) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(251384249, 1)`;
    const now = new Date();
    const day = new Date(now); day.setUTCHours(0, 0, 0, 0);
    const scope = { channel };
    await tx.usageCounter.deleteMany({ where: { ...scope, OR: [
      { provider: counters[0], periodStart: { lt: new Date(day.getTime() - 30 * 86_400_000) } },
      { provider: counters[1], periodStart: { lt: new Date(now.getTime() - leaseMs) } },
      { provider: counters[2], periodStart: { lt: new Date(now.getTime() - cooldownMs) } },
    ] } });
    if (expectedSettingsVersion !== undefined && !await tx.workspace.findFirst({ where: { id: workspaceId, settingsVersion: expectedSettingsVersion }, select: { id: true } })) return null;
    if (await tx.usageCounter.findFirst({ where: { ...scope, provider: { in: [counters[1], counters[2]] } }, select: { id: true } })) return null;
    const usage = await tx.usageCounter.findMany({ where: { ...scope, provider: counters[0], periodStart: day }, select: { workspaceId: true, units: true } });
    const ceiling = Math.max(1, Math.min(10, limit));
    if (usage.reduce((count, row) => count + row.units, 0) >= 10 || (usage.find(row => row.workspaceId === workspaceId)?.units ?? 0) >= ceiling) return null;
    const key = { workspaceId, provider: counters[0], channel, periodStart: day };
    await tx.usageCounter.upsert({ where: { workspaceId_provider_channel_periodStart: key }, create: { ...key, units: 1 }, update: { units: { increment: 1 } } });
    return tx.usageCounter.create({ data: { workspaceId, provider: counters[1], channel, periodStart: now, units: 1 }, select: { id: true, workspaceId: true } });
  });
}

export async function finishCaptionRequest(lease: { id: string; workspaceId: string }, pause: boolean) {
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(251384249, 1)`;
    const removed = await tx.usageCounter.deleteMany({ where: { ...lease, provider: counters[1], channel } });
    if (removed.count && pause) await tx.usageCounter.create({ data: { workspaceId: lease.workspaceId, provider: counters[2], channel, periodStart: new Date(), units: 1 } });
  });
}

export async function withinCaptionBudget<T>(workspaceId: string, limit: number, expectedSettingsVersion: number | undefined, work: () => Promise<T>): Promise<{ status: 'SELECTED'; value: T } | { status: 'FALLBACK' | 'DEFERRED' }> {
  const lease = await reserveCaptionRequest(workspaceId, limit, expectedSettingsVersion).catch(() => null);
  if (!lease) return { status: 'DEFERRED' };
  let pause = false;
  try { return { status: 'SELECTED', value: await work() }; }
  catch { pause = true; return { status: 'FALLBACK' }; }
  finally { await finishCaptionRequest(lease, pause).catch(() => undefined); }
}
