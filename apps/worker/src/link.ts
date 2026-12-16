import { randomUUID } from 'node:crypto';
import type { Prisma } from '@presspell/db';
import type { RuleDecision } from '@presspell/core';
import type { Correction } from './correction-type';
import { attributionUrl } from '@presspell/publishing';
import { hash } from '@presspell/sources';
import { isSensitiveNews, stablePolicyJson } from './policy';

type Tx = Prisma.TransactionClient;

/** Explicit link-card preparation only; no remote call or automatic approval occurs here. */
export async function prepareFacebookLinkJob(tx: Tx, workspaceId: string, articleId: string, versionId: string, now: Date, rightsConfirmed: boolean, ruleDecision?: RuleDecision, correction?: Correction): Promise<void> {
  const [article, version, config, workspace] = await Promise.all([
    tx.article.findFirst({ where: { id: articleId, workspaceId } }),
    tx.articleVersion.findFirst({ where: { id: versionId, articleId, workspaceId } }),
    tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } } }),
    tx.workspace.findUnique({ where: { id: workspaceId } }),
  ]);
  if (!article || !version || !workspace || article.currentVersionId !== version.id || !config?.enabled || !['AUTO', 'APPROVAL'].includes(config.mode)) return;
  const options = config.textOptions && typeof config.textOptions === 'object' && !Array.isArray(config.textOptions) ? config.textOptions as Record<string, unknown> : {};
  if (options.postType !== 'LINK') return;
  const settings = workspace.settings && typeof workspace.settings === 'object' && !Array.isArray(workspace.settings) ? workspace.settings as Record<string, unknown> : {};
  const tracking = settings.tracking && typeof settings.tracking === 'object' && !Array.isArray(settings.tracking) ? settings.tracking as Record<string, unknown> : {};
  const utmEnabled = process.env.TRAFFIC_UTM_ENABLED !== 'false' && tracking.utmEnabled !== false;
  const publicationLink = attributionUrl(article.canonicalUrl, 'FACEBOOK_LINK', utmEnabled);
  const message = '';
  const reasons = [...version.qualityReasons];
  if (!rightsConfirmed) reasons.push('CONTENT_RIGHTS_NOT_CONFIRMED');
  if (isSensitiveNews(version.title, version.category)) reasons.push('SENSITIVE_REVIEW');
  if (article.publishedAt && article.publishedAt > now) reasons.push('FUTURE_ARTICLE');
  const accountKey = config.accountId ?? 'unbound'; const jobId = randomUUID();
  const reviewCode = reasons[0] ?? 'EDITORIAL_APPROVAL_REQUIRED';
  const reviewSummary = reviewCode === 'CONTENT_RIGHTS_NOT_CONFIRMED' ? 'Haberin paylaşım hakkını doğrulayın.' : 'Facebook bağlantısı editör incelemesi gerektiriyor.';
  const policySnapshot = { postType: 'LINK', linkOnly: true, contentHash: version.contentHash, rightsConfirmed, qualityReasons: reasons, optionsFingerprint: hash(stablePolicyJson(config.textOptions)), publicationLink, utmEnabled, credit: version.credit, ...(ruleDecision ? { ruleDecision: JSON.parse(JSON.stringify(ruleDecision)) as Prisma.InputJsonObject } : {}), ...(correction ? { correction } : {}) };
  const generation = correction?.generation ?? 1;
  const created = await tx.publishJob.createMany({ data: [{ id: jobId, workspaceId, articleId, articleVersionId: versionId, channel: 'FACEBOOK', accountKey, generation, modeSnapshot: config.mode, policySnapshot,
    state: 'REVIEW', runAt: new Date(now.getTime() + Math.max(0, Math.min(ruleDecision?.delaySeconds ?? config.delaySeconds, 3600)) * 1000),
    idempotencyKey: hash(JSON.stringify([workspaceId, articleId, 'FACEBOOK', accountKey, generation])), captionSnapshot: message, urlSnapshot: article.canonicalUrl,
    lastErrorCode: reviewCode, lastErrorSummary: reviewSummary,
  }], skipDuplicates: true });
  if (!created.count && rightsConfirmed && !ruleDecision && !correction) {
    const existing = await tx.publishJob.findUnique({ where: { workspaceId_articleId_channel_accountKey_generation: { workspaceId, articleId, channel: 'FACEBOOK', accountKey, generation: 1 } }, include: { approvals: { take: 1 }, attempts: { take: 1 } } });
    const previous = existing?.policySnapshot as Record<string, unknown> | undefined;
    const priorLinkWithoutRights = previous?.postType === 'LINK' && previous.rightsConfirmed === false && !existing?.assetId;
    const priorPhoto = Boolean(previous && typeof previous === 'object' && !Array.isArray(previous) && (previous.postType === undefined || previous.postType === 'PHOTO') && previous.contentHash === version.contentHash && typeof previous.rightsConfirmed === 'boolean');
    if (existing && existing.state === 'REVIEW' && existing.articleVersionId === versionId && existing.modeSnapshot === config.mode && !existing.approvedAt && !existing.approvedBy && (priorLinkWithoutRights || priorPhoto) && !existing.approvals.length && !existing.attempts.length) {
      const changed = await tx.publishJob.updateMany({ where: { id: existing.id, state: 'REVIEW', revision: existing.revision, approvedAt: null, approvedBy: null }, data: { assetId: null, policySnapshot, captionSnapshot: message, runAt: new Date(now.getTime() + Math.max(0, Math.min(config.delaySeconds, 3600)) * 1000), revision: { increment: 1 }, lastErrorCode: reviewCode, lastErrorSummary: reviewSummary } });
      if (changed.count) await tx.auditEvent.create({ data: { workspaceId, actorType: 'WORKER', action: priorPhoto ? 'FACEBOOK_FORMAT_CHANGED_TO_LINK' : 'FACEBOOK_LINK_RIGHTS_CONFIRMED', entityType: 'PublishJob', entityId: existing.id, safeDetails: { previousFormat: priorPhoto ? 'PHOTO' : 'LINK', nextFormat: 'LINK' }, correlationId: randomUUID() } });
    }
  }
}
