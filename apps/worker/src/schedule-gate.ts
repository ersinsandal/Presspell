import { localDayBounds, quietHoursFor, quietUntil } from '@presspell/core';
import type { Prisma, Channel } from '@prisma/client';

type Tx = Prisma.TransactionClient;
type GateJob = { id: string; workspaceId: string; channel: Channel; articleVersionId: string };

/** Caller serializes changes with a workspace row lock. Ready/open handoffs reserve quota. */
export async function scheduleGate(tx: Tx, job: GateJob, now: Date, openHandoff = false): Promise<{ code: 'QUIET_HOURS' | 'DAILY_LIMIT'; until: Date } | null> {
  const [workspace, config, version] = await Promise.all([
    tx.workspace.findUniqueOrThrow({ where: { id: job.workspaceId } }),
    tx.channelConfig.findUniqueOrThrow({ where: { workspaceId_channel: { workspaceId: job.workspaceId, channel: job.channel } } }),
    tx.articleVersion.findUniqueOrThrow({ where: { id: job.articleVersionId } }),
  ]);
  const metadata = version.metadata && typeof version.metadata === 'object' && !Array.isArray(version.metadata) ? version.metadata : {};
  const end = quietUntil(now, workspace.timezone, quietHoursFor(workspace.settings, job.channel), metadata.breaking === true);
  if (end) return { code: 'QUIET_HOURS', until: end };
  if (config.maxDaily === null) return null;
  if (!Number.isInteger(config.maxDaily) || config.maxDaily < 1 || config.maxDaily > 1000) throw new Error('DAILY_LIMIT_INVALID');
  const day = localDayBounds(now, workspace.timezone);
  const reservedStates = openHandoff ? ['OPENED', 'PUBLISHING', 'UNKNOWN'] as const : ['READY', 'OPENED', 'PUBLISHING', 'UNKNOWN'] as const;
  const count = await tx.publishJob.count({ where: { workspaceId: job.workspaceId, channel: job.channel, id: { not: job.id }, OR: [
    { state: { in: [...reservedStates] } },
    { state: { in: ['PUBLISHED', 'MANUAL_CONFIRMED'] }, updatedAt: { gte: day.start, lt: day.end } },
  ] } });
  return count >= config.maxDaily ? { code: 'DAILY_LIMIT', until: day.end } : null;
}

/** A single inbox notice per recipient/channel/day, even when many jobs are deferred. */
export async function notifyDailyLimit(tx: Tx, job: GateJob, until: Date) {
  const recipients = await tx.membership.findMany({ where: { workspaceId: job.workspaceId, role: { in: ['OWNER', 'ADMIN', 'EDITOR'] }, user: { active: true } }, select: { userId: true } });
  await tx.notification.createMany({ data: recipients.map(({ userId }) => ({ workspaceId: job.workspaceId, userId, jobId: job.id, type: 'DAILY_LIMIT', dedupeKey: `${job.workspaceId}:${job.channel}:DAILY_LIMIT:${until.toISOString()}`, title: 'Günlük kanal sınırına ulaşıldı', safeBody: 'Bekleyen paylaşımlar günlük sınır dolduğu için ertelendi.' })), skipDuplicates: true });
}
