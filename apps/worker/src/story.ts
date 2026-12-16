import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { prisma, type Prisma } from '@presspell/db';
import { allowedHost, buildCaptureSnapshot, hash, parseSelectorProfile, safeFetch, storyDescription } from '@presspell/sources';
import { renderFallbackCard, renderPageCaptureCard } from '@presspell/media';
import { isSensitiveNews } from './policy';
import type { RuleDecision } from '@presspell/core';
import type { Correction } from './correction-type';
import { renderStudioCard } from '../../../packages/media/src/studio';
import { validateStudioSettings } from '../../../packages/media/src/studio-settings';
import { pageCaptureState, requestPageCapture } from './page-capture';

type Tx = Prisma.TransactionClient;

/** Enqueue a rights-confirmed Story draft; rendering stays in the worker. */
export async function prepareStoryJob(tx: Tx, workspaceId: string, articleId: string, versionId: string, now: Date, rightsConfirmed: boolean, ruleDecision?: RuleDecision, correction?: Correction): Promise<void> {
  if (!rightsConfirmed) throw new Error('IMAGE_RIGHTS_NOT_CONFIRMED');
  const [article, version, config] = await Promise.all([
    tx.article.findFirst({ where: { id: articleId, workspaceId } }),
    tx.articleVersion.findFirst({ where: { id: versionId, articleId, workspaceId } }),
    tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: 'INSTAGRAM_STORY' } } }),
  ]);
  if (!article || !version || article.currentVersionId !== version.id || !config || !config.enabled || config.mode !== 'ASSISTED_LINK') return;
  const requestedTemplateId = ruleDecision?.templateId ?? config.templateId;
  const template = requestedTemplateId ? await tx.template.findFirst({ where: { id: requestedTemplateId, workspaceId, kind: 'STORY', archivedAt: null } }) : null;
  const templateVersion = template?.activeVersionId ? await tx.templateVersion.findFirst({ where: { id: template.activeVersionId, workspaceId, templateId: template.id } }) : null;
  const reasons = [...version.qualityReasons];
  if (!storyDescription(version)) reasons.push('MISSING_STORY_DESCRIPTION');
  if (requestedTemplateId && !templateVersion) reasons.push('TEMPLATE_UNAVAILABLE');
  if (templateVersion) { try { validateStudioSettings(templateVersion.settings); } catch { reasons.push('TEMPLATE_INVALID'); } }
  if (!version.leadImageUrl && !reasons.includes('MISSING_MEDIA')) reasons.push('MISSING_MEDIA');
  if (isSensitiveNews(version.title, version.category)) reasons.push('SENSITIVE_REVIEW');
  if (article.publishedAt && article.publishedAt > now) reasons.push('FUTURE_ARTICLE');
  const jobId = randomUUID();
  const generation = correction?.generation ?? 1;
  const created = await tx.publishJob.createMany({ data: [{ id: jobId, workspaceId, articleId, articleVersionId: versionId, channel: 'INSTAGRAM_STORY', accountKey: 'handoff', generation,
    modeSnapshot: 'ASSISTED_LINK', policySnapshot: JSON.parse(JSON.stringify({ fallback: true, rightsConfirmed: true, contentHash: version.contentHash, qualityReasons: reasons, ...(templateVersion ? { templateVersionId: templateVersion.id } : {}), ...(ruleDecision ? { ruleDecision } : {}), ...(correction ? { correction } : {}) })) as Prisma.InputJsonObject,
    state: reasons.length ? 'REVIEW' : 'PREPARING', runAt: new Date(now.getTime() + Math.max(0, Math.min(ruleDecision?.delaySeconds ?? config.delaySeconds, 3600)) * 1000),
    idempotencyKey: hash(JSON.stringify([workspaceId, articleId, 'INSTAGRAM_STORY', 'handoff', generation])), captionSnapshot: version.title, urlSnapshot: article.canonicalUrl,
    ...(reasons.length ? { lastErrorCode: 'EDITORIAL_REVIEW', lastErrorSummary: 'Hikâye için haber ve görsel incelemesi gerekli.' } : {}),
  }], skipDuplicates: true });
  if (created.count && !reasons.length) await tx.outbox.create({ data: { workspaceId, topic: 'story.render', entityId: jobId, eventKey: `story:${jobId}:fallback-v1`, payload: { jobId } } });
}

export async function processStoryOutbox(workerId: string, workspaceId?: string): Promise<void> {
  const events = await prisma.outbox.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), topic: 'story.render', processedAt: null, availableAt: { lte: new Date() }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, take: 1 });
  for (const event of events) {
    const claim = await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, data: { leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + 180_000) } });
    if (!claim.count) continue;
    let filePath: string | undefined;
    try {
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload.jobId !== 'string') throw new Error('INVALID_RENDER_EVENT');
      const job = await prisma.publishJob.findFirst({ where: { id: payload.jobId, workspaceId: event.workspaceId }, include: { workspace: true, article: true, articleVersion: true } });
      if (!job || job.state !== 'PREPARING' || job.channel !== 'INSTAGRAM_STORY' || job.article.currentVersionId !== job.articleVersionId) throw new Error('RENDER_STALE');
      const policy = job.policySnapshot as Record<string, unknown>;
      if (policy.rightsConfirmed !== true || policy.fallback !== true || !job.articleVersion.leadImageUrl) throw new Error('IMAGE_RIGHTS_OR_MEDIA_MISSING');
      const templateVersion = typeof policy.templateVersionId === 'string' ? await prisma.templateVersion.findFirst({ where: { id: policy.templateVersionId, workspaceId: event.workspaceId } }) : null;
      if (policy.templateVersionId && !templateVersion) throw new Error('TEMPLATE_UNAVAILABLE');
      const version = job.articleVersion;
      const sourceName = version.sourceName || job.workspace.displayName;
      const description = storyDescription(version);
      if (!description) throw new Error('MISSING_STORY_DESCRIPTION');
      let capture: { png: Buffer; sourceSha256: string } | undefined;
      let captureUnavailable = false;
      if (!templateVersion && await pageCaptureState() === 'READY') {
        try {
          const metadata = version.metadata && typeof version.metadata === 'object' && !Array.isArray(version.metadata) ? version.metadata : {};
          const snapshot = await buildCaptureSnapshot({
            url: job.article.canonicalUrl, allowedArticleHosts: job.workspace.allowedArticleHosts, allowedMediaHosts: job.workspace.allowedMediaHosts,
            expected: { canonicalUrl: job.article.canonicalUrl, contentHash: version.contentHash, title: version.title, leadImageUrl: version.leadImageUrl! },
            selectorProfile: parseSelectorProfile(metadata.selectorProfile ?? {}),
          });
          const page = await requestPageCapture(snapshot.html);
          const card = await renderPageCaptureCard(page.png, sourceName, true, 'story');
          capture = { png: card.png, sourceSha256: page.sha256 };
        } catch (cause) {
          if (cause instanceof Error && cause.message === 'CAPTURE_SOURCE_CHANGED') throw cause;
          captureUnavailable = true;
        }
      }
      let png = capture?.png;
      if (!png) {
        const hosts = [...new Set([...job.workspace.allowedArticleHosts, ...job.workspace.allowedMediaHosts])];
        const imageUrl = new URL(version.leadImageUrl!);
        if (!allowedHost(imageUrl.hostname, hosts)) throw new Error('MEDIA_HOST_NOT_ALLOWED');
        const image = await safeFetch(imageUrl.toString(), { allowedHosts: hosts, maxBytes: 20 * 1024 * 1024 });
        if (image.status !== 200 || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(String(image.headers['content-type'] ?? ''))) throw new Error('INVALID_IMAGE_RESPONSE');
        const content = { image: image.body, title: version.title, description, sourceName, rightsConfirmed: true as const };
        const card = templateVersion ? await renderStudioCard({ ...content, settings: templateVersion.settings }) : await renderFallbackCard(content);
        png = card.png;
      }
      const imageBytes = png;
      const assetId = randomUUID();
      const storageKey = `${job.workspaceId}/story/${assetId}.png`;
      const root = resolve(process.env.MEDIA_ROOT || './data/media');
      filePath = resolve(root, ...storageKey.split('/'));
      if (!filePath.startsWith(root + sep)) throw new Error('INVALID_MEDIA_PATH');
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, imageBytes, { flag: 'wx', mode: 0o600 });
      await prisma.$transaction(async tx => {
        await tx.mediaAsset.create({ data: { id: assetId, workspaceId: event.workspaceId, articleVersionId: job.articleVersionId, ...(templateVersion ? { templateVersionId: templateVersion.id } : {}), kind: 'STORY_PNG', storageKey, sha256: createHash('sha256').update(imageBytes).digest('hex'), mime: 'image/png', bytes: BigInt(imageBytes.length), width: 1080, height: 1920 } });
        const changed = await tx.publishJob.updateMany({ where: { id: job.id, workspaceId: event.workspaceId, state: 'PREPARING', revision: job.revision, article: { currentVersionId: job.articleVersionId }, workspace: { channels: { some: { channel: 'INSTAGRAM_STORY', enabled: true, mode: 'ASSISTED_LINK' } } } }, data: { state: 'APPROVAL', assetId, revision: { increment: 1 }, lastErrorCode: null, lastErrorSummary: null, policySnapshot: { ...policy, fallback: !capture, ...(capture ? { capturePngId: assetId, sourcePageCaptureHash: capture.sourceSha256 } : {}), ...(captureUnavailable ? { captureFallback: true } : {}) } as Prisma.InputJsonValue } });
        if (!changed.count) throw new Error('RENDER_STALE');
        await tx.auditEvent.create({ data: { workspaceId: event.workspaceId, actorType: 'WORKER', action: capture ? 'STORY_PAGE_RENDERED' : 'STORY_FALLBACK_RENDERED', entityType: 'PublishJob', entityId: job.id, safeDetails: { fallback: !capture, requiresApproval: true, mime: 'image/png' }, correlationId: randomUUID() } });
        const completed = await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId, processedAt: null }, data: { processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
        if (!completed.count) throw new Error('RENDER_LEASE_LOST');
      });
      filePath = undefined;
    } catch (error) {
      if (filePath) await rm(filePath, { force: true }).catch(() => undefined);
      const code = error instanceof Error ? (error.message.split(':')[0] ?? 'RENDER_FAILED').slice(0, 80) : 'RENDER_FAILED';
      await prisma.$transaction(async tx => {
        const completed = await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId, processedAt: null }, data: { processedAt: new Date(), attempts: { increment: 1 }, leaseOwner: null, leaseExpiresAt: null } });
        if (!completed.count) return;
        await tx.publishJob.updateMany({ where: { id: event.entityId, workspaceId: event.workspaceId, state: 'PREPARING' }, data: { state: 'REVIEW', revision: { increment: 1 }, lastErrorCode: code, lastErrorSummary: code === 'CAPTURE_SOURCE_CHANGED' ? 'Kaynak metni değişti. Güncel haber sürümünü yeniden inceleyin.' : 'Hikâye hazırlanamadı; görseli ve kaynak ayarlarını inceleyin.' } });
      });
      console.error(JSON.stringify({ event: 'story_render_failed', id: event.id, code }));
    }
  }
}
