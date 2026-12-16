import { createHash, randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { hash } from '@presspell/sources';
import { isSensitiveNews } from './policy';
import type { RuleDecision } from '@presspell/core';
import type { Correction } from './correction-type';
import { notifyDailyLimit, scheduleGate } from './schedule-gate';

type Tx = Prisma.TransactionClient;

/** Creates at most one handoff generation. Existing jobs and confirmations remain immutable. */
export async function prepareXJob(tx: Tx, workspaceId: string, articleId: string, versionId: string, now: Date, ruleDecision?: RuleDecision, correction?: Correction): Promise<void> {
  const [article, version, config] = await Promise.all([
    tx.article.findFirst({ where: { id: articleId, workspaceId } }),
    tx.articleVersion.findFirst({ where: { id: versionId, articleId, workspaceId } }),
    tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: 'X' } } }),
  ]);
  if (!article || !version || article.currentVersionId !== version.id || !config || !config.enabled || config.mode !== 'ASSISTED') return;
  const reasons = version.qualityReasons.filter(reason => reason !== 'MISSING_MEDIA');
  if (!version.title.trim()) reasons.push('MISSING_TITLE');
  if (isSensitiveNews(version.title, version.category)) reasons.push('SENSITIVE_REVIEW');
  if (article.publishedAt && article.publishedAt > now) reasons.push('FUTURE_ARTICLE');
  const generation = correction?.generation ?? 1;
  const idempotencyKey = hash(JSON.stringify([workspaceId, articleId, 'X', 'handoff', generation]));
  await tx.publishJob.createMany({ data: [{
    workspaceId, articleId, articleVersionId: version.id, channel: 'X', accountKey: 'handoff', generation,
    modeSnapshot: 'ASSISTED', policySnapshot: JSON.parse(JSON.stringify({ origin: 'X_INTENT', contentHash: version.contentHash, qualityReasons: reasons, ...(ruleDecision ? { ruleDecision } : {}), ...(correction ? { correction } : {}) })) as Prisma.InputJsonObject,
    state: reasons.length ? 'REVIEW' : (correction || ruleDecision?.requireApproval) ? 'APPROVAL' : 'SCHEDULED', runAt: new Date(now.getTime() + Math.max(0, Math.min(ruleDecision?.delaySeconds ?? config.delaySeconds, 3600)) * 1000),
    idempotencyKey, captionSnapshot: version.title, urlSnapshot: article.canonicalUrl,
    ...(reasons.length ? { lastErrorCode: 'EDITORIAL_REVIEW', lastErrorSummary: 'Bu içerik paylaşılmadan önce editör incelemesi gerektiriyor.' } : {}),
  }], skipDuplicates: true });
}

/** Scheduling never opens a composer or confirms a publication. */
export async function makeReadyXJobs(now = new Date(), workspaceId?: string): Promise<number> {
  const candidates = await prisma.publishJob.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), channel: 'X', modeSnapshot: 'ASSISTED', state: 'SCHEDULED', runAt: { lte: now } }, select: { id: true, workspaceId: true, articleId: true, articleVersionId: true, revision: true, channel: true }, take: 50, orderBy: { runAt: 'asc' } });
  let count = 0;
  for (const job of candidates) {
    const changed = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${job.workspaceId}::uuid FOR UPDATE`;
      const gate = await scheduleGate(tx, job, now);
      if (gate) {
        const deferred = await tx.publishJob.updateMany({ where: { id: job.id, revision: job.revision, state: 'SCHEDULED', runAt: { lte: now }, article: { currentVersionId: job.articleVersionId }, workspace: { masterPaused: false, channels: { some: { channel: 'X', enabled: true, mode: 'ASSISTED' } } } }, data: { runAt: gate.until, revision: { increment: 1 }, lastErrorCode: gate.code, lastErrorSummary: gate.code === 'QUIET_HOURS' ? 'Sessiz saatlerin bitmesi bekleniyor.' : 'Günlük kanal sınırına ulaşıldı.' } });
        if (deferred.count && gate.code === 'DAILY_LIMIT') await notifyDailyLimit(tx, job, gate.until);
        return false;
      }
      const result = await tx.publishJob.updateMany({ where: {
        id: job.id, workspaceId: job.workspaceId, revision: job.revision, state: 'SCHEDULED', runAt: { lte: now },
        article: { currentVersionId: job.articleVersionId },
        workspace: { masterPaused: false, channels: { some: { channel: 'X', enabled: true, mode: 'ASSISTED' } } },
      }, data: { state: 'READY', revision: { increment: 1 }, lastErrorCode: null, lastErrorSummary: null } });
      if (!result.count) return false;
      await tx.handoff.upsert({ where: { jobId: job.id }, update: {}, create: { jobId: job.id, instructionsVersion: 'x-intent-v1', status: 'READY' } });
      await tx.auditEvent.create({ data: { workspaceId: job.workspaceId, actorType: 'WORKER', action: 'HANDOFF_READY', entityType: 'PublishJob', entityId: job.id, safeDetails: { channel: 'X' }, correlationId: randomUUID() } });
      return true;
    });
    if (changed) count++;
  }
  return count;
}

/** Approved Stories remain scheduled until their delay has elapsed. */
export async function makeReadyStoryJobs(now = new Date(), workspaceId?: string): Promise<number> {
  const candidates = await prisma.publishJob.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), OR: [{ channel: 'INSTAGRAM_STORY', modeSnapshot: 'ASSISTED_LINK' }, { channel: 'INSTAGRAM_FEED', modeSnapshot: 'ASSISTED' }], state: 'SCHEDULED', approvedAt: { not: null }, assetId: { not: null }, runAt: { lte: now } }, include: { asset: true, approvals: { orderBy: { createdAt: 'desc' }, take: 1 } }, take: 50, orderBy: { runAt: 'asc' } });
  let count = 0;
  for (const job of candidates) {
    const approval = job.approvals[0];
    const policy = job.policySnapshot as Record<string, unknown>;
    const captionHash = createHash('sha256').update(job.captionSnapshot).digest('hex');
    const media = job.asset;
    const supportedMedia = media && (job.channel === 'INSTAGRAM_FEED' ? media.kind === 'FEED_JPEG' && media.mime === 'image/jpeg' : (media.kind === 'STORY_PNG' && media.mime === 'image/png') || (media.kind === 'STORY_MP4' && media.mime === 'video/mp4'));
    if (!supportedMedia || media.articleVersionId !== job.articleVersionId || policy.rightsConfirmed !== true || !approval || approval.decision !== 'APPROVE' || approval.articleVersionId !== job.articleVersionId || approval.assetFingerprint !== media.sha256 || approval.captionHash !== captionHash) continue;
    const changed = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${job.workspaceId}::uuid FOR UPDATE`;
      const gate = await scheduleGate(tx, job, now);
      if (gate) {
        const deferred = await tx.publishJob.updateMany({ where: { id: job.id, revision: job.revision, state: 'SCHEDULED', runAt: { lte: now }, approvedAt: job.approvedAt, assetId: job.assetId, article: { currentVersionId: job.articleVersionId }, workspace: { masterPaused: false, channels: { some: { channel: job.channel, enabled: true, mode: job.modeSnapshot } } } }, data: { runAt: gate.until, revision: { increment: 1 }, lastErrorCode: gate.code, lastErrorSummary: gate.code === 'QUIET_HOURS' ? 'Sessiz saatlerin bitmesi bekleniyor.' : 'Günlük kanal sınırına ulaşıldı.' } });
        if (deferred.count && gate.code === 'DAILY_LIMIT') await notifyDailyLimit(tx, job, gate.until);
        return false;
      }
      const result = await tx.publishJob.updateMany({ where: { id: job.id, workspaceId: job.workspaceId, revision: job.revision, state: 'SCHEDULED', runAt: { lte: now }, approvedAt: job.approvedAt, assetId: job.assetId, article: { currentVersionId: job.articleVersionId }, workspace: { masterPaused: false, channels: { some: { channel: job.channel, enabled: true, mode: job.modeSnapshot } } } }, data: { state: 'READY', revision: { increment: 1 }, lastErrorCode: null, lastErrorSummary: null } });
      if (!result.count) return false;
      await tx.handoff.upsert({ where: { jobId: job.id }, update: {}, create: { jobId: job.id, instructionsVersion: 'story-link-v1', status: 'READY' } });
      await tx.auditEvent.create({ data: { workspaceId: job.workspaceId, actorType: 'WORKER', action: 'HANDOFF_READY', entityType: 'PublishJob', entityId: job.id, safeDetails: { channel: job.channel }, correlationId: randomUUID() } });
      return true;
    });
    if (changed) count++;
  }
  return count;
}
