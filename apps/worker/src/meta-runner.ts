import { randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { decryptSecret } from '@presspell/auth';
import { MetaClient, PublishError } from '@presspell/publishing';
import { fetchArticle, parseSelectorProfile } from '@presspell/sources';

type Tx = Prisma.TransactionClient;
/** Kept separate from the worker loop until an end-to-end preparation/origin flow exists. */
async function eligible(tx: Tx, jobId: string) {
  const job = await tx.publishJob.findUnique({ where: { id: jobId }, include: { workspace: true, article: { include: { source: true } }, articleVersion: true } });
  if (!job || job.channel !== 'FACEBOOK' || job.state !== 'QUEUED' || job.modeSnapshot !== 'AUTO') throw new Error('JOB_NOT_ELIGIBLE');
  if (process.env.ALLOW_LIVE_PUBLISHING !== 'true' || process.env.DEMO_MODE === 'true' || job.workspace.masterPaused || !job.workspace.liveEnabled) throw new Error('LIVE_PUBLISH_DISABLED');
  if (job.article.currentVersionId !== job.articleVersionId || job.urlSnapshot !== job.article.canonicalUrl || job.captionSnapshot !== job.articleVersion.bodyText) throw new Error('SNAPSHOT_CHANGED');
  const policy = job.policySnapshot as Record<string, unknown>;
  if (policy.postType !== 'LINK' || policy.rightsConfirmed !== true || job.articleVersion.qualityReasons.some(reason => reason !== 'MISSING_MEDIA')) throw new Error('EDITORIAL_REVIEW_REQUIRED');
  const url = new URL(job.urlSnapshot);
  if (url.protocol !== 'https:' || !job.workspace.allowedArticleHosts.includes(url.hostname)) throw new Error('PUBLIC_ORIGIN_REQUIRED');
  const config = await tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId: job.workspaceId, channel: 'FACEBOOK' } } });
  if (!config?.enabled || config.mode !== 'AUTO' || !config.accountId || config.accountId !== job.accountKey) throw new Error('ACCOUNT_OR_CHANNEL_CHANGED');
  const account = await tx.socialAccount.findFirst({ where: { id: config.accountId, workspaceId: job.workspaceId, provider: 'META', accountType: 'FB_PAGE', health: 'CONNECTED' } });
  const required = ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'];
  if (!account?.encryptedTokenRef || !account.verifiedAt || required.some(scope => !account.scopes.includes(scope)) || (account.tokenExpiresAt && account.tokenExpiresAt <= new Date())) throw new Error('ACCOUNT_NOT_READY');
  const secret = await tx.secret.findFirst({ where: { id: account.encryptedTokenRef, workspaceId: job.workspaceId, kind: `META_PAGE:${account.externalId}` } });
  if (!secret) throw new Error('ACCOUNT_NOT_READY');
  return { job, account, token: decryptSecret(secret, `${job.workspaceId}:META_PAGE:${account.externalId}`) };
}

/** Non-idempotent outbound attempts are recorded before transmission and never blindly repeated. */
export async function runFacebookLinkJob(jobId: string, transport?: typeof fetch): Promise<'PUBLISHED' | 'UNKNOWN' | 'FAILED' | 'RETRY'> {
  if (transport && process.env.NODE_ENV !== 'test') throw new Error('TEST_TRANSPORT_ONLY');
  if (!transport && process.env.NODE_ENV === 'test') throw new Error('TEST_TRANSPORT_REQUIRED');
  const initial = await prisma.$transaction(tx => eligible(tx, jobId));
  const current = await fetchArticle(initial.job.urlSnapshot, initial.job.workspace.allowedArticleHosts, parseSelectorProfile(initial.job.article.source.selectorProfile));
  if (current.canonicalUrl !== initial.job.urlSnapshot || current.contentHash !== initial.job.articleVersion.contentHash || current.qualityReasons.some(reason => reason !== 'MISSING_MEDIA')) throw new Error('SOURCE_CHANGED_OR_UNAVAILABLE');
  const owner = randomUUID();
  const claimed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${initial.job.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${jobId}::uuid AND "workspaceId" = ${initial.job.workspaceId}::uuid FOR UPDATE`;
    const data = await eligible(tx, jobId);
    if (data.job.revision !== initial.job.revision || data.account.id !== initial.account.id) throw new Error('SNAPSHOT_CHANGED');
    const sequence = data.job.attemptCount + 1;
    await tx.publishJob.update({ where: { id: jobId }, data: { state: 'PUBLISHING', revision: { increment: 1 }, attemptCount: sequence, leaseOwner: owner, leaseExpiresAt: new Date(Date.now() + 60_000) } });
    await tx.publishAttempt.create({ data: { jobId, sequence, phase: 'OUTBOUND_STARTED' } });
    await tx.auditEvent.create({ data: { workspaceId: data.job.workspaceId, actorType: 'WORKER', action: 'META_OUTBOUND_STARTED', entityType: 'PublishJob', entityId: jobId, correlationId: randomUUID() } });
    return { ...data, sequence };
  });
  try {
    // An emergency stop or channel/account change after claim blocks the call where still possible.
    const fresh = await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId }, include: { workspace: true, article: true } });
    const channel = await prisma.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId: claimed.job.workspaceId, channel: 'FACEBOOK' } } });
    const account = await prisma.socialAccount.findFirst({ where: { id: claimed.account.id, workspaceId: claimed.job.workspaceId, health: 'CONNECTED', encryptedTokenRef: claimed.account.encryptedTokenRef } });
    if (process.env.ALLOW_LIVE_PUBLISHING !== 'true' || process.env.DEMO_MODE === 'true' || fresh.workspace.masterPaused || !fresh.workspace.liveEnabled || fresh.article.currentVersionId !== fresh.articleVersionId || fresh.state !== 'PUBLISHING' || fresh.leaseOwner !== owner || !channel?.enabled || channel.mode !== 'AUTO' || channel.accountId !== claimed.account.id || !account) throw new PublishError('GATE_CHANGED', 'BLOCKED');
    const client = new MetaClient(claimed.token, claimed.account.apiVersion ?? 'v27.0', transport);
    const remoteId = await client.facebookLink(claimed.account.externalId, fresh.urlSnapshot, fresh.captionSnapshot, { liveEnabled: fresh.workspace.liveEnabled, masterPaused: fresh.workspace.masterPaused, channelEnabled: channel.enabled, mediaOriginVerified: true });
    await prisma.$transaction(async tx => {
      const changed = await tx.publishJob.updateMany({ where: { id: jobId, state: 'PUBLISHING', leaseOwner: owner }, data: { state: 'PUBLISHED', externalPostId: remoteId, leaseOwner: null, leaseExpiresAt: null, revision: { increment: 1 } } });
      if (!changed.count) throw new Error('POST_RESULT_REQUIRES_RECONCILIATION');
      await tx.publishAttempt.update({ where: { jobId_sequence: { jobId, sequence: claimed.sequence } }, data: { outcome: 'PUBLISHED', finishedAt: new Date() } });
    });
    return 'PUBLISHED';
  } catch (error) {
    const outcome = error instanceof PublishError ? error.disposition : 'UNKNOWN';
    const state = outcome === 'UNKNOWN' ? 'UNKNOWN' : outcome === 'RETRY' ? 'RETRY' : 'FAILED';
    await prisma.$transaction(async tx => {
      await tx.publishJob.updateMany({ where: { id: jobId, state: 'PUBLISHING', leaseOwner: owner }, data: { state, leaseOwner: null, leaseExpiresAt: null, revision: { increment: 1 }, lastErrorCode: error instanceof PublishError ? error.code : 'POST_OUTCOME_UNKNOWN', lastErrorSummary: state === 'UNKNOWN' ? 'Gönderim sonucu belirsiz; tekrar denemeden önce hesabı kontrol edin.' : 'Yayın isteği tamamlanamadı.' } });
      await tx.publishAttempt.updateMany({ where: { jobId, sequence: claimed.sequence }, data: { outcome: state, finishedAt: new Date() } });
    });
    return state;
  }
}

/** A crashed publisher may have transmitted its request: the only safe automatic state is UNKNOWN. */
export async function recoverExpiredMetaJobs(now = new Date(), workspaceId?: string): Promise<number> {
  const expired = await prisma.publishJob.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), state: 'PUBLISHING', leaseExpiresAt: { lt: now } }, select: { id: true, workspaceId: true, revision: true } });
  let count = 0;
  for (const job of expired) await prisma.$transaction(async tx => {
    const changed = await tx.publishJob.updateMany({ where: { id: job.id, state: 'PUBLISHING', revision: job.revision, leaseExpiresAt: { lt: now } }, data: { state: 'UNKNOWN', leaseOwner: null, leaseExpiresAt: null, revision: { increment: 1 }, lastErrorCode: 'WORKER_INTERRUPTED', lastErrorSummary: 'Gönderim sonucu belirsiz; tekrar denemeden önce hesabı kontrol edin.' } });
    if (!changed.count) return;
    await tx.publishAttempt.updateMany({ where: { jobId: job.id, outcome: null }, data: { outcome: 'UNKNOWN', finishedAt: now } });
    await tx.auditEvent.create({ data: { workspaceId: job.workspaceId, actorType: 'WORKER', action: 'META_OUTCOME_UNKNOWN', entityType: 'PublishJob', entityId: job.id, correlationId: randomUUID() } });
    count++;
  });
  return count;
}
