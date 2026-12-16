import { createHash, randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { decryptSecret } from '@presspell/auth';
import { createPublicMediaUrl } from '@presspell/media/signing';
import { attributionUrl, facebookLinkCaption, isFacebookPublicationLink, MetaClient, PublishError } from '@presspell/publishing';
import { fetchArticle, hash, parseSelectorProfile, safeFetch } from '@presspell/sources';
import { stablePolicyJson } from './policy';
import { notifyDailyLimit, scheduleGate } from './schedule-gate';

type Tx = Prisma.TransactionClient;
type PublishTransport = typeof fetch;
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const scopeRequirements = { INSTAGRAM_FEED: ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement'], FACEBOOK: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'] } as const;
class ScheduleDeferred extends Error {
  constructor(readonly code: 'QUIET_HOURS' | 'DAILY_LIMIT', readonly until: Date) { super(code); }
}

/** Fetches all authority from the database; input from the article never supplies a token or API host. */
async function eligible(tx: Tx, id: string, states: readonly string[]) {
  const job = await tx.publishJob.findUnique({ where: { id }, include: { workspace: true, article: { include: { source: true } }, articleVersion: true, asset: true, approvals: { orderBy: { createdAt: 'desc' }, take: 1 } } });
  if (!job || !states.includes(job.state) || !['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel) || !['AUTO', 'APPROVAL'].includes(job.modeSnapshot)) throw new Error('JOB_NOT_ELIGIBLE');
  const channel = job.channel as 'INSTAGRAM_FEED' | 'FACEBOOK';
  if (process.env.ALLOW_LIVE_PUBLISHING !== 'true' || process.env.DEMO_MODE === 'true' || job.workspace.masterPaused || !job.workspace.liveEnabled) throw new Error('LIVE_PUBLISH_DISABLED');
  if (job.runAt > new Date()) throw new Error('JOB_NOT_DUE');
  if (Date.now() - job.createdAt.getTime() > 86_400_000) throw new Error('STALE_REVIEW');
  if (job.article.currentVersionId !== job.articleVersionId || job.article.status === 'REMOVED' || job.urlSnapshot !== job.article.canonicalUrl) throw new Error('SNAPSHOT_CHANGED');
  const policy = job.policySnapshot as Record<string, unknown>;
  const linkMode = channel === 'FACEBOOK' && policy.postType === 'LINK';
  const linkOnly = linkMode && policy.linkOnly === true;
  const reasons = Array.isArray(policy.qualityReasons) ? policy.qualityReasons : ['INVALID_POLICY'];
  if (policy.rightsConfirmed !== true || policy.contentHash !== job.articleVersion.contentHash || reasons.some(reason => !(channel === 'INSTAGRAM_FEED' && reason === 'SHORTENED_REQUIRES_REVIEW') && !(linkMode && reason === 'MISSING_MEDIA'))) throw new Error('EDITORIAL_REVIEW_REQUIRED');
  if (linkMode) {
    if (job.asset || typeof policy.utmEnabled !== 'boolean' || !isFacebookPublicationLink(job.urlSnapshot, policy.publicationLink) || policy.publicationLink !== attributionUrl(job.urlSnapshot, 'FACEBOOK_LINK', policy.utmEnabled)) throw new Error('LINK_INVALID');
    if (linkOnly ? job.captionSnapshot !== '' : (!job.articleVersion.bodyText.trim() || job.captionSnapshot.length > 60_000)) throw new Error('CAPTION_INVALID');
  } else if (!job.asset || job.asset.kind !== 'FEED_JPEG' || job.asset.mime !== 'image/jpeg' || job.asset.articleVersionId !== job.articleVersionId || job.asset.storageKey !== `${job.workspaceId}/feed/${job.asset.id}.jpg` || job.asset.bytes <= 0n || job.asset.bytes > 8n * 1024n * 1024n) throw new Error('MEDIA_INVALID');
  const approval = job.approvals[0];
  if (!job.approvedAt || !job.approvedBy || !approval || approval.decision !== 'APPROVE' || approval.actorId !== job.approvedBy || approval.articleVersionId !== job.articleVersionId || approval.captionHash !== digest(job.captionSnapshot) || approval.assetFingerprint !== (job.asset?.sha256 ?? null)) throw new Error('APPROVAL_REQUIRED');
  if (channel === 'INSTAGRAM_FEED' && (!job.captionSnapshot || job.captionSnapshot.length > 2200 || !job.asset?.width || !job.asset.height || job.asset.width / job.asset.height < 0.8 || job.asset.width / job.asset.height > 1.91)) throw new Error('MEDIA_OR_CAPTION_INVALID');
  if (channel === 'FACEBOOK' && !linkOnly && !job.captionSnapshot.includes(job.articleVersion.bodyText)) throw new Error('SOURCE_BODY_MISSING');
  const sourceUrl = new URL(job.urlSnapshot);
  if (sourceUrl.protocol !== 'https:' || !job.workspace.allowedArticleHosts.includes(sourceUrl.hostname)) throw new Error('SOURCE_ORIGIN_INVALID');
  const config = await tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId: job.workspaceId, channel } } });
  if (!config?.enabled || config.mode !== job.modeSnapshot || !config.accountId || config.accountId !== job.accountKey || policy.optionsFingerprint !== hash(stablePolicyJson(config.textOptions))) throw new Error('CHANNEL_CHANGED');
  const deferred = await scheduleGate(tx, job, new Date());
  if (deferred) throw new ScheduleDeferred(deferred.code, deferred.until);
  const options = config.textOptions && typeof config.textOptions === 'object' && !Array.isArray(config.textOptions) ? config.textOptions as Record<string, unknown> : {};
  if (channel === 'FACEBOOK' && (linkMode ? options.postType !== 'LINK' || (linkOnly ? job.captionSnapshot !== '' : job.captionSnapshot !== facebookLinkCaption(job.articleVersion, options.includeHeadline === true)) : options.postType === 'LINK')) throw new Error('CHANNEL_CHANGED');
  const types = channel === 'FACEBOOK' ? ['FB_PAGE'] : ['IG_BUSINESS', 'IG_CREATOR'];
  const account = await tx.socialAccount.findFirst({ where: { id: config.accountId, workspaceId: job.workspaceId, provider: 'META', health: 'CONNECTED' } });
  if (!account || !types.includes(account.accountType) || !account.encryptedTokenRef || !account.verifiedAt || scopeRequirements[channel].some(scope => !account.scopes.includes(scope)) || (account.tokenExpiresAt && account.tokenExpiresAt <= new Date())) throw new Error('ACCOUNT_NOT_READY');
  const secret = await tx.secret.findFirst({ where: { id: account.encryptedTokenRef, workspaceId: job.workspaceId, kind: `META_PAGE:${account.externalId}` } });
  if (!secret) throw new Error('ACCOUNT_NOT_READY');
  const token = decryptSecret(secret, `${job.workspaceId}:META_PAGE:${account.externalId}`);
  return { job, channel, config, account, token, policy, linkMode };
}

/** Isolated, resumable phases. A transmitted call with no durable response becomes UNKNOWN. */
export async function runPhotoPublishJob(id: string, transport?: PublishTransport): Promise<'CONTAINER_CREATED' | 'PUBLISHED' | 'RETRY' | 'FAILED' | 'PAUSED' | 'UNKNOWN'> {
  if (transport && process.env.NODE_ENV !== 'test') throw new Error('TEST_TRANSPORT_ONLY');
  if (!transport && process.env.NODE_ENV === 'test') throw new Error('TEST_TRANSPORT_REQUIRED');
  const initial = await prisma.$transaction(tx => eligible(tx, id, ['SCHEDULED', 'RETRY']));
  const current = await fetchArticle(initial.job.urlSnapshot, initial.job.workspace.allowedArticleHosts, parseSelectorProfile(initial.job.article.source.selectorProfile));
  if (current.canonicalUrl !== initial.job.urlSnapshot || current.contentHash !== initial.job.articleVersion.contentHash || current.qualityReasons.some(reason => !(initial.linkMode && reason === 'MISSING_MEDIA'))) throw new Error('SOURCE_CHANGED_OR_UNAVAILABLE');
  let mediaUrl: string | null = null;
  if (!initial.linkMode) {
    const asset = initial.job.asset!;
    mediaUrl = createPublicMediaUrl(asset, process.env.PUBLIC_MEDIA_BASE_URL || '', Math.floor(Date.now() / 1000) + 7100);
    const response = await safeFetch(mediaUrl, { allowedHosts: [new URL(mediaUrl).hostname], maxBytes: 8 * 1024 * 1024 });
    if (response.status !== 200 || !/^image\/jpeg(?:;|$)/i.test(String(response.headers['content-type'] ?? '')) || BigInt(response.body.length) !== asset.bytes || digest(response.body) !== asset.sha256 || response.body[0] !== 0xff || response.body[1] !== 0xd8 || response.body[2] !== 0xff) throw new Error('PUBLIC_MEDIA_NOT_VERIFIED');
  }
  const owner = randomUUID();
  const claimed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${initial.job.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${id}::uuid AND "workspaceId" = ${initial.job.workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "SocialAccount" WHERE id = ${initial.account.id}::uuid AND "workspaceId" = ${initial.job.workspaceId}::uuid FOR UPDATE`;
    const data = await eligible(tx, id, ['SCHEDULED', 'RETRY']);
    if (data.job.revision !== initial.job.revision || data.job.assetId !== initial.job.assetId || data.account.id !== initial.account.id) throw new Error('SNAPSHOT_CHANGED');
    const lastDay = new Date(Date.now() - 24 * 60 * 60_000);
    const inFlight = await tx.publishJob.count({ where: { workspaceId: data.job.workspaceId, accountKey: data.account.id, state: 'PUBLISHING' } });
    if (inFlight) throw new Error('ACCOUNT_BUSY');
    const count = data.channel === 'INSTAGRAM_FEED' ? await tx.publishJob.count({ where: { workspaceId: data.job.workspaceId, accountKey: data.account.id, channel: data.channel, OR: [{ state: 'PUBLISHED', updatedAt: { gte: lastDay } }, { state: 'UNKNOWN' }] } }) : 0;
    if (count >= 50) throw new Error('LOCAL_QUOTA_EXHAUSTED');
    const sequence = data.job.attemptCount + 1;
    const phase = data.linkMode ? 'FACEBOOK_LINK_POST' : data.channel === 'FACEBOOK' ? 'FACEBOOK_PHOTO_POST' : data.job.externalContainerId ? 'IG_MEDIA_PUBLISH' : 'IG_CONTAINER_CREATE';
    await tx.publishJob.update({ where: { id }, data: { state: 'PUBLISHING', revision: { increment: 1 }, attemptCount: sequence, leaseOwner: owner, leaseExpiresAt: new Date(Date.now() + 120_000) } });
    await tx.publishAttempt.create({ data: { jobId: id, sequence, phase } });
    await tx.auditEvent.create({ data: { workspaceId: data.job.workspaceId, actorType: 'WORKER', action: 'META_OUTBOUND_STARTED', entityType: 'PublishJob', entityId: id, safeDetails: { phase }, correlationId: randomUUID() } });
    return { ...data, phase, sequence };
  });
  try {
    const snapshot = async () => {
      let fresh;
      try { fresh = await prisma.$transaction(tx => eligible(tx, id, ['PUBLISHING'])); }
      catch { throw new PublishError('GATE_CHANGED', 'BLOCKED'); }
      if (fresh.job.leaseOwner !== owner || fresh.account.id !== claimed.account.id || fresh.job.assetId !== claimed.job.assetId || fresh.token !== claimed.token) throw new PublishError('GATE_CHANGED', 'BLOCKED');
      return fresh;
    };
    const toGate = (data: Awaited<ReturnType<typeof snapshot>>) => ({
      liveEnabled: data.job.workspace.liveEnabled, masterPaused: data.job.workspace.masterPaused,
      channelEnabled: data.config.enabled, mediaOriginVerified: true,
    });
    const fresh = await snapshot();
    const gate = toGate(fresh);
    const client = new MetaClient(fresh.token, fresh.account.apiVersion ?? 'v27.0', transport);
    if (claimed.phase === 'IG_CONTAINER_CREATE') {
      if (!mediaUrl) throw new PublishError('MEDIA_INVALID', 'BLOCKED');
      const containerId = await client.instagramCreateImage(fresh.account.externalId, mediaUrl, fresh.job.captionSnapshot, gate);
      await prisma.$transaction(async tx => {
        const changed = await tx.publishJob.updateMany({ where: { id, state: 'PUBLISHING', leaseOwner: owner }, data: { state: 'SCHEDULED', externalContainerId: containerId, runAt: new Date(Date.now() + 30_000), leaseOwner: null, leaseExpiresAt: null, revision: { increment: 1 } } });
        if (!changed.count) throw new Error('CONTAINER_RESULT_UNKNOWN');
        await tx.publishAttempt.update({ where: { jobId_sequence: { jobId: id, sequence: claimed.sequence } }, data: { outcome: 'CONTAINER_CREATED', finishedAt: new Date() } });
      });
      return 'CONTAINER_CREATED';
    }
    const published = claimed.phase === 'IG_MEDIA_PUBLISH'
      ? { photoId: null, postId: await client.instagramPublish(fresh.account.externalId, fresh.job.externalContainerId!, gate, async () => toGate(await snapshot())) }
      : claimed.phase === 'FACEBOOK_LINK_POST'
        ? { photoId: null, postId: await client.facebookLink(fresh.account.externalId, String(fresh.policy.publicationLink), fresh.job.captionSnapshot, gate) }
        : await client.facebookPhoto(fresh.account.externalId, mediaUrl!, fresh.job.captionSnapshot, gate);
    await prisma.$transaction(async tx => {
      const changed = await tx.publishJob.updateMany({ where: { id, state: 'PUBLISHING', leaseOwner: owner }, data: { state: 'PUBLISHED', ...(published.photoId ? { externalContainerId: published.photoId } : {}), externalPostId: published.postId, leaseOwner: null, leaseExpiresAt: null, revision: { increment: 1 }, lastErrorCode: null, lastErrorSummary: null } });
      if (!changed.count) throw new Error('POST_RESULT_UNKNOWN');
      await tx.publishAttempt.update({ where: { jobId_sequence: { jobId: id, sequence: claimed.sequence } }, data: { outcome: 'PUBLISHED', finishedAt: new Date() } });
    });
    return 'PUBLISHED';
  } catch (error) {
    const isPending = error instanceof PublishError && ['CONTAINER_NOT_READY', 'QUOTA_UNAVAILABLE', 'QUOTA_EXHAUSTED'].includes(error.code);
    const disposition = error instanceof PublishError ? error.disposition : 'UNKNOWN';
    const state = disposition === 'UNKNOWN' ? 'UNKNOWN' : error instanceof PublishError && error.code === 'GATE_CHANGED' ? 'PAUSED' : (isPending || disposition === 'RETRY') && claimed.sequence < 10 ? 'RETRY' : 'FAILED';
    const retryAfter = error instanceof PublishError ? error.retryAfter : undefined;
    const requestedDelay = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : retryAfter ? Math.max(0, Date.parse(retryAfter) - Date.now()) : 0;
    await prisma.$transaction(async tx => {
      await tx.publishJob.updateMany({ where: { id, state: 'PUBLISHING', leaseOwner: owner }, data: { state, ...(state === 'RETRY' ? { runAt: new Date(Date.now() + Math.max(60_000, Number.isFinite(requestedDelay) ? requestedDelay : 0)) } : {}), leaseOwner: null, leaseExpiresAt: null, revision: { increment: 1 }, lastErrorCode: error instanceof PublishError ? error.code : 'POST_OUTCOME_UNKNOWN', lastErrorSummary: state === 'UNKNOWN' ? 'Gönderim sonucu belirsiz; tekrar denemeden önce hesabı kontrol edin.' : 'Yayın tamamlanamadı; hesap ve iş durumunu inceleyin.' } });
      await tx.publishAttempt.updateMany({ where: { jobId: id, sequence: claimed.sequence }, data: { outcome: state, finishedAt: new Date() } });
    });
    return state;
  }
}

export async function processDuePhotoJobs(transport?: PublishTransport, workspaceId?: string): Promise<void> {
  if (transport && process.env.NODE_ENV !== 'test') throw new Error('TEST_TRANSPORT_ONLY');
  if (process.env.ALLOW_LIVE_PUBLISHING !== 'true' || process.env.DEMO_MODE === 'true') return;
  const jobs = await prisma.publishJob.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), channel: { in: ['INSTAGRAM_FEED', 'FACEBOOK'] }, modeSnapshot: { in: ['AUTO', 'APPROVAL'] }, state: { in: ['SCHEDULED', 'RETRY'] }, runAt: { lte: new Date() }, workspace: { masterPaused: false, liveEnabled: true } }, orderBy: [{ runAt: 'asc' }, { id: 'asc' }], take: 20, select: { id: true, revision: true } });
  for (const job of jobs) {
    try { await runPhotoPublishJob(job.id, transport); return; }
    catch (error) {
      const code = error instanceof Error ? (error.message.split(':')[0] ?? 'PREFLIGHT_FAILED').slice(0, 80) : 'PREFLIGHT_FAILED';
      if (['LIVE_PUBLISH_DISABLED', 'JOB_NOT_DUE', 'JOB_NOT_ELIGIBLE'].includes(code)) continue;
      const current: Prisma.PublishJobWhereInput = { id: job.id, revision: job.revision, state: { in: ['SCHEDULED', 'RETRY'] } };
      if (error instanceof ScheduleDeferred) {
        await prisma.$transaction(async tx => {
          const candidate = await tx.publishJob.findFirst({ where: current });
          if (!candidate) return;
          await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${candidate.workspaceId}::uuid FOR UPDATE`;
          const fresh = await scheduleGate(tx, candidate, new Date());
          if (fresh) {
            const deferred = await tx.publishJob.updateMany({ where: current, data: { runAt: fresh.until, revision: { increment: 1 }, lastErrorCode: fresh.code, lastErrorSummary: fresh.code === 'QUIET_HOURS' ? 'Sessiz saatlerin bitmesi bekleniyor.' : 'Günlük kanal sınırına ulaşıldı.' } });
            if (deferred.count && fresh.code === 'DAILY_LIMIT') await notifyDailyLimit(tx, candidate, fresh.until);
          }
        });
        continue;
      }
      if (code === 'ACCOUNT_BUSY') {
        await prisma.publishJob.updateMany({ where: current, data: { runAt: new Date(Date.now() + 15_000), revision: { increment: 1 } } });
        continue;
      }
      if (code === 'LOCAL_QUOTA_EXHAUSTED') {
        await prisma.publishJob.updateMany({ where: current, data: { state: 'RETRY', runAt: new Date(Date.now() + 3_600_000), revision: { increment: 1 }, lastErrorCode: code, lastErrorSummary: 'Yayın sınırına ulaşıldı; daha sonra tekrar kontrol edilecek.' } });
        continue;
      }
      await prisma.publishJob.updateMany({ where: current, data: { state: 'REVIEW', revision: { increment: 1 }, approvedBy: null, approvedAt: null, lastErrorCode: code, lastErrorSummary: 'Yayın öncesi kontroller tamamlanamadı; editör incelemesi gerekli.' } });
    }
  }
}
