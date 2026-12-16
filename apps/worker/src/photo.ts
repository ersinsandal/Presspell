import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { prisma, type Prisma } from '@presspell/db';
import { instagramCaption, facebookCaption, prepareCaptionSelection } from '@presspell/captions';
import { normalizeFeedPhoto } from '@presspell/media';
import { attributionUrl } from '@presspell/publishing';
import { allowedHost, hash, safeFetch } from '@presspell/sources';
import { isSensitiveNews, stablePolicyJson } from './policy';
import type { RuleDecision } from '@presspell/core';
import type { Correction } from './correction-type';
import { captionSettings, makeCaptionSelector } from '../../../packages/core/src/caption-provider';
import { loadCaptionProviderConfig } from '../../../packages/db/src/caption-config';
import { withinCaptionBudget } from '../../../packages/db/src/caption-budget';

type Channel = 'INSTAGRAM_FEED' | 'FACEBOOK';
type Tx = Prisma.TransactionClient;

/** Only prepares content and explicitly leaves every result in editorial REVIEW. */
export async function preparePhotoJob(tx: Tx, workspaceId: string, articleId: string, versionId: string, channel: Channel, now: Date, rightsConfirmed: boolean, ruleDecision?: RuleDecision, correction?: Correction): Promise<void> {
  const [article, version, config] = await Promise.all([
    tx.article.findFirst({ where: { id: articleId, workspaceId } }),
    tx.articleVersion.findFirst({ where: { id: versionId, articleId, workspaceId } }),
    tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel } } }),
  ]);
  if (!article || !version || article.currentVersionId !== version.id || !config?.enabled || !['AUTO', 'APPROVAL', 'MANUAL_ASSISTED', ...(channel === 'INSTAGRAM_FEED' ? ['ASSISTED'] : [])].includes(config.mode)) return;
  const options = config.textOptions && typeof config.textOptions === 'object' && !Array.isArray(config.textOptions) ? config.textOptions as Record<string, unknown> : {};
  if (channel === 'FACEBOOK' && options.postType && options.postType !== 'PHOTO') return;
  const configuredLimit = typeof options.maxCaptionCharacters === 'number' && Number.isInteger(options.maxCaptionCharacters) ? Math.max(1, Math.min(options.maxCaptionCharacters, 2200)) : 2200;
  const requiredCredit = [version.credit, version.imageCredit].filter((v): v is string => Boolean(v) && !version.bodyText.includes(v!)).join('\n');
  const caption = channel === 'INSTAGRAM_FEED' ? instagramCaption(version.bodyText, configuredLimit, requiredCredit) : null;
  const facebookLink = channel === 'FACEBOOK' && options.includeLink === true
    ? attributionUrl(article.canonicalUrl, 'FACEBOOK_PHOTO', process.env.TRAFFIC_UTM_ENABLED !== 'false') : '';
  const facebookSections = [options.includeHeadline === true && !version.bodyText.startsWith(version.title) ? version.title : '', facebookCaption(version.bodyText), requiredCredit, facebookLink].filter(Boolean);
  const captionText = caption?.text ?? facebookSections.join('\n\n');
  const reasons = [...version.qualityReasons];
  if (!rightsConfirmed) reasons.push('IMAGE_RIGHTS_NOT_CONFIRMED');
  if (!version.leadImageUrl && !reasons.includes('MISSING_MEDIA')) reasons.push('MISSING_MEDIA');
  if (isSensitiveNews(version.title, version.category)) reasons.push('SENSITIVE_REVIEW');
  if (article.publishedAt && article.publishedAt > now) reasons.push('FUTURE_ARTICLE');
  if (caption?.requiresReview) reasons.push(caption.reason ?? 'SHORTENED_REQUIRES_REVIEW');
  if (channel === 'INSTAGRAM_FEED' && (options.includeHeadline === true || options.includeLink === true)) reasons.push('OPTIONS_REQUIRE_REVIEW');
  const canRender = rightsConfirmed && Boolean(version.leadImageUrl);
  const jobId = randomUUID(); const accountKey = config.accountId ?? 'unbound';
  const policySnapshot = { contentHash: version.contentHash, rightsConfirmed, qualityReasons: reasons, optionsFingerprint: hash(stablePolicyJson(config.textOptions)), imageCredit: version.imageCredit, credit: version.credit, captionAlgorithm: caption?.algorithm ?? 'original-full-v1', shortened: caption?.shortened ?? false, retainedSentenceIds: caption?.retainedSentenceIds ?? [], reductionPercent: caption?.reductionPercent ?? 0, ...(caption ? { captionLimit: configuredLimit } : {}), ...(ruleDecision ? { ruleDecision: JSON.parse(JSON.stringify(ruleDecision)) as Prisma.InputJsonObject } : {}), ...(correction ? { correction } : {}) };
  const generation = correction?.generation ?? 1;
  const created = await tx.publishJob.createMany({ data: [{ id: jobId, workspaceId, articleId, articleVersionId: versionId, channel, accountKey, generation, modeSnapshot: config.mode,
    policySnapshot,
    state: canRender ? 'PREPARING' : 'REVIEW', runAt: new Date(now.getTime() + Math.max(0, Math.min(ruleDecision?.delaySeconds ?? config.delaySeconds, 3600)) * 1000),
    idempotencyKey: hash(JSON.stringify([workspaceId, articleId, channel, accountKey, generation])), captionSnapshot: captionText, urlSnapshot: article.canonicalUrl,
    ...(!canRender ? { lastErrorCode: reasons[0] ?? 'EDITORIAL_REVIEW', lastErrorSummary: 'Fotoğraf ve yayın hakları editör incelemesi gerektiriyor.' } : {}),
  }], skipDuplicates: true });
  if (created.count && canRender) await tx.outbox.create({ data: { workspaceId, topic: 'photo.render', entityId: jobId, eventKey: `photo:${jobId}:v1`, payload: { jobId } } });
  if (!created.count && canRender && !ruleDecision && !correction) {
    const existing = await tx.publishJob.findUnique({ where: { workspaceId_articleId_channel_accountKey_generation: { workspaceId, articleId, channel, accountKey, generation: 1 } }, include: { approvals: { take: 1 }, attempts: { take: 1 } } });
    const oldPolicy = existing?.policySnapshot as Record<string, unknown> | undefined;
    const priorPhotoWithoutRights = oldPolicy?.postType !== 'LINK' && oldPolicy?.rightsConfirmed === false;
    const priorLink = Boolean(channel === 'FACEBOOK' && oldPolicy?.postType === 'LINK' && oldPolicy.contentHash === version.contentHash && typeof oldPolicy.rightsConfirmed === 'boolean');
    if (existing && existing.state === 'REVIEW' && existing.articleVersionId === versionId && existing.modeSnapshot === config.mode && !existing.assetId && !existing.approvedAt && !existing.approvedBy && (priorPhotoWithoutRights || priorLink) && !existing.approvals.length && !existing.attempts.length) {
      const changed = await tx.publishJob.updateMany({ where: { id: existing.id, state: 'REVIEW', revision: existing.revision, assetId: null, approvedAt: null, approvedBy: null }, data: { state: 'PREPARING', policySnapshot, captionSnapshot: captionText, runAt: new Date(now.getTime() + Math.max(0, Math.min(config.delaySeconds, 3600)) * 1000), revision: { increment: 1 }, lastErrorCode: null, lastErrorSummary: null } });
      if (changed.count) {
        await tx.outbox.create({ data: { workspaceId, topic: 'photo.render', entityId: existing.id, eventKey: `photo:${existing.id}:v${existing.revision + 1}`, payload: { jobId: existing.id } } });
        await tx.auditEvent.create({ data: { workspaceId, actorType: 'WORKER', action: priorLink ? 'FACEBOOK_FORMAT_CHANGED_TO_PHOTO' : 'PHOTO_RIGHTS_CONFIRMED', entityType: 'PublishJob', entityId: existing.id, safeDetails: { channel, previousFormat: priorLink ? 'LINK' : 'PHOTO', nextFormat: 'PHOTO' }, correlationId: randomUUID() } });
      }
    }
  }
}

export async function processPhotoOutbox(workerId: string, workspaceId?: string): Promise<void> {
  const events = await prisma.outbox.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), topic: 'photo.render', processedAt: null, availableAt: { lte: new Date() }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, take: 1 });
  for (const event of events) {
    const claim = await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, data: { leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + 60_000) } });
    if (!claim.count) continue;
    let filePath: string | undefined;
    try {
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload.jobId !== 'string') throw new Error('INVALID_RENDER_EVENT');
      const job = await prisma.publishJob.findFirst({ where: { id: payload.jobId, workspaceId: event.workspaceId }, include: { workspace: true, article: true, articleVersion: true } });
      if (!job || job.state !== 'PREPARING' || !['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel) || job.article.currentVersionId !== job.articleVersionId) throw new Error('RENDER_STALE');
      const channel = job.channel as Channel; const policy = job.policySnapshot as Record<string, unknown>;
      if (policy.rightsConfirmed !== true || !job.articleVersion.leadImageUrl) throw new Error('IMAGE_RIGHTS_OR_MEDIA_MISSING');
      const hosts = [...new Set([...job.workspace.allowedArticleHosts, ...job.workspace.allowedMediaHosts])];
      const imageUrl = new URL(job.articleVersion.leadImageUrl);
      if (!allowedHost(imageUrl.hostname, hosts)) throw new Error('MEDIA_HOST_NOT_ALLOWED');
      const image = await safeFetch(imageUrl.toString(), { allowedHosts: hosts, maxBytes: 25 * 1024 * 1024, timeoutMs: 20_000 });
      if (image.status !== 200 || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(String(image.headers['content-type'] ?? ''))) throw new Error('INVALID_IMAGE_RESPONSE');
      const photo = await normalizeFeedPhoto(image.body, channel, true);
      const sourceImageHash = createHash('sha256').update(image.body).digest('hex');
      const fingerprint = hash(JSON.stringify([event.workspaceId, job.articleId, job.articleVersion.contentHash, sourceImageHash, channel, 'feed-jpeg-v1']));
      const cached = await prisma.mediaAsset.findUnique({ where: { workspaceId_renderFingerprint: { workspaceId: event.workspaceId, renderFingerprint: fingerprint } } });
      const imageHash = createHash('sha256').update(photo.jpeg).digest('hex');
      let assetId: string;
      let storageKey: string;
      if (cached) {
        if (cached.kind !== 'FEED_JPEG' || cached.mime !== 'image/jpeg' || cached.articleVersionId !== job.articleVersionId || cached.storageKey !== `${job.workspaceId}/feed/${cached.id}.jpg` || cached.sha256 !== imageHash || cached.bytes !== BigInt(photo.jpeg.length) || cached.width !== photo.width || cached.height !== photo.height) throw new Error('CACHED_MEDIA_INVALID');
        const root = await realpath(resolve(process.env.MEDIA_ROOT || './data/media'));
        const cachedPath = await realpath(resolve(root, ...cached.storageKey.split('/')));
        if (!cachedPath.startsWith(root + sep)) throw new Error('INVALID_MEDIA_PATH');
        const info = await stat(cachedPath);
        if (!info.isFile() || BigInt(info.size) !== cached.bytes || createHash('sha256').update(await readFile(cachedPath)).digest('hex') !== cached.sha256) throw new Error('CACHED_MEDIA_INVALID');
        assetId = cached.id; storageKey = cached.storageKey;
      } else {
        assetId = randomUUID(); storageKey = `${job.workspaceId}/feed/${assetId}.jpg`;
        const root = resolve(process.env.MEDIA_ROOT || './data/media'); filePath = resolve(root, ...storageKey.split('/'));
        if (!filePath.startsWith(root + sep)) throw new Error('INVALID_MEDIA_PATH');
        await mkdir(dirname(filePath), { recursive: true }); await writeFile(filePath, photo.jpeg, { flag: 'wx', mode: 0o600 });
      }
      const ai = channel === 'INSTAGRAM_FEED' && policy.shortened === true && typeof policy.captionLimit === 'number' && job.article.publishedAt && job.article.publishedAt <= new Date() && job.article.status === 'READY' && job.articleVersion.qualityStatus === 'READY' && !isSensitiveNews(job.articleVersion.title, job.articleVersion.category)
        ? await selectPublicCaption(job, policy.captionLimit) : null;
      const selected = ai?.result;
      const captionPolicy = selected ? { captionAlgorithm: selected.algorithm, retainedSentenceIds: selected.retainedSentenceIds, reductionPercent: selected.reductionPercent, qualityReasons: Array.isArray(policy.qualityReasons) ? policy.qualityReasons.map(reason => reason === 'NO_SAFE_SELECTION' ? 'SHORTENED_REQUIRES_REVIEW' : reason) : ['SHORTENED_REQUIRES_REVIEW'] } : {};
      await prisma.$transaction(async tx => {
        if (!cached) await tx.mediaAsset.create({ data: { id: assetId, workspaceId: event.workspaceId, articleVersionId: job.articleVersionId, kind: 'FEED_JPEG', storageKey, sha256: imageHash, mime: 'image/jpeg', bytes: BigInt(photo.jpeg.length), width: photo.width, height: photo.height, renderFingerprint: fingerprint } });
        const changed = await tx.publishJob.updateMany({ where: { id: job.id, workspaceId: event.workspaceId, state: 'PREPARING', revision: job.revision, article: { currentVersionId: job.articleVersionId }, workspace: { channels: { some: { channel, enabled: true, mode: job.modeSnapshot, accountId: job.accountKey === 'unbound' ? null : job.accountKey } } } }, data: { state: 'REVIEW', assetId, revision: { increment: 1 }, ...(selected ? { captionSnapshot: selected.text } : {}), policySnapshot: { ...policy, ...captionPolicy, sourceImageHash, sourceWidth: photo.sourceWidth, sourceHeight: photo.sourceHeight, letterboxed: photo.letterboxed, jpegQuality: photo.quality } as Prisma.InputJsonValue, lastErrorCode: 'EDITORIAL_APPROVAL_REQUIRED', lastErrorSummary: 'Fotoğraf ve metin hazır; yayın için editör incelemesi gerekli.' } });
        if (!changed.count) throw new Error('RENDER_STALE');
        await tx.auditEvent.create({ data: { workspaceId: event.workspaceId, actorType: 'WORKER', action: 'FEED_PHOTO_PREPARED', entityType: 'PublishJob', entityId: job.id, safeDetails: { channel, letterboxed: photo.letterboxed, requiresReview: true, ...(ai ? { captionSelector: ai.audit } : {}) }, correlationId: randomUUID() } });
        await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId }, data: { processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
      });
      filePath = undefined;
    } catch (error) {
      if (filePath) await rm(filePath, { force: true }).catch(() => undefined);
      const code = (error instanceof Error ? error.message.split(':', 1)[0] || 'RENDER_FAILED' : 'RENDER_FAILED').slice(0, 80);
      await prisma.$transaction(async tx => {
        await tx.publishJob.updateMany({ where: { id: event.entityId, workspaceId: event.workspaceId, state: 'PREPARING' }, data: { state: 'REVIEW', revision: { increment: 1 }, lastErrorCode: code, lastErrorSummary: 'Fotoğraf hazırlanamadı; görseli ve kaynak ayarlarını inceleyin.' } });
        await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId }, data: { processedAt: new Date(), attempts: { increment: 1 }, leaseOwner: null, leaseExpiresAt: null } });
      });
      console.error(JSON.stringify({ event: 'photo_render_failed', id: event.id, code }));
    }
  }
}

async function selectPublicCaption(job: Prisma.PublishJobGetPayload<{ include: { workspace: true; articleVersion: true } }>, limit: number) {
  const config = await loadCaptionProviderConfig(job.workspaceId);
  const preferences = captionSettings(job.workspace.settings);
  if (config.provider === 'disabled' || !preferences.enabled || !Number.isInteger(limit) || limit < 1 || limit > 2200) return null;
  const selector = makeCaptionSelector(config);
  const article = job.articleVersion;
  const requiredCredit = [article.credit, article.imageCredit].filter((value): value is string => !!value && !article.bodyText.includes(value)).join('\n');
  const candidate = prepareCaptionSelection(article.bodyText, limit, requiredCredit);
  if (!selector || !candidate) return null;
  const attempt = await withinCaptionBudget(job.workspaceId, preferences.maxDaily, job.workspace.settingsVersion, async () => {
    const selection = await selector.select(candidate.input);
    const result = candidate.reconstruct(selection.sentenceIds, `${config.provider}-sentence-selection-v1`);
    if (!result) throw new Error('AI_SELECTION_INVALID');
    const tokens = { ...(selection.inputTokens !== undefined ? { inputTokens: selection.inputTokens } : {}), ...(selection.outputTokens !== undefined ? { outputTokens: selection.outputTokens } : {}) };
    return { result, tokens };
  });
  const output = attempt.status === 'SELECTED' ? attempt.value : null;
  return { result: output?.result, audit: { provider: config.provider, model: config.model, status: attempt.status, ...output?.tokens } };
}
