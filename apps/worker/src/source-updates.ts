import { prisma, Prisma } from '@presspell/db';
import { hash, normalizeUrl, type FeedItem } from '@presspell/sources';

const pending = ['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY', 'RETRY', 'PAUSED', 'OPENED'] as const;
type ArticleRef = { id: string; workspaceId: string };

export function observationHash(item: FeedItem) {
  return hash(JSON.stringify([item.title, item.publishedAt?.toISOString(), item.updatedAt?.toISOString(), item.categories, item.imageUrl, item.description]));
}

export async function flagUpdatedArticle(tx: Prisma.TransactionClient, article: ArticleRef, versionId: string) {
  await tx.publishJob.updateMany({
    where: { articleId: article.id, workspaceId: article.workspaceId, state: { in: [...pending] } },
    data: { state: 'REVIEW', revision: { increment: 1 }, approvedAt: null, approvedBy: null, lastErrorCode: 'ARTICLE_UPDATED', lastErrorSummary: 'Haber değişti; yeniden inceleme gerekli.' },
  });
  await notifyPublishedJobs(tx, article, 'SOURCE_CHANGED', versionId);
}

async function notifyPublishedJobs(tx: Prisma.TransactionClient, article: ArticleRef, kind: 'SOURCE_CHANGED' | 'SOURCE_REMOVED', revision: string) {
  const [published, editors] = await Promise.all([
    tx.publishJob.findMany({ where: { articleId: article.id, workspaceId: article.workspaceId, state: { in: ['PUBLISHED', 'MANUAL_CONFIRMED'] } }, select: { id: true } }),
    tx.membership.findMany({ where: { workspaceId: article.workspaceId, role: { in: ['OWNER', 'ADMIN', 'EDITOR'] }, user: { active: true } }, select: { userId: true } }),
  ]);
  if (!published.length || !editors.length) return;
  const content = kind === 'SOURCE_REMOVED'
    ? { title: 'Yayımlanan haber kaynaktan kaldırıldı', safeBody: 'Sosyal platformdaki gönderiyi ve düzeltme gerekip gerekmediğini inceleyin.' }
    : { title: 'Yayımlanan haberin kaynağı değişti', safeBody: 'Kaynak sürümünü ve mevcut gönderiyi kontrol edin.' };
  await tx.notification.createMany({ data: published.flatMap(job => editors.map(editor => ({
    workspaceId: article.workspaceId, userId: editor.userId, jobId: job.id, type: kind, dedupeKey: `${article.workspaceId}:${job.id}:${kind}:${revision}`, ...content,
  }))), skipDuplicates: true });
}

export async function scheduleArticleRechecks(workspaceId?: string, now = new Date()) {
  const stale = new Date(now.getTime() - 5 * 60_000);
  const scope = workspaceId ? Prisma.sql`AND article."workspaceId" = ${workspaceId}::uuid` : Prisma.empty;
  const states = Prisma.join(pending.map(state => Prisma.sql`${state}::"JobState"`));
  const candidates = await prisma.$queryRaw<(ArticleRef & { sourceId: string; canonicalUrl: string; lastVerifiedAt: Date | null })[]>`
    SELECT article.id, article."workspaceId", article."sourceId", article."canonicalUrl", article."lastVerifiedAt"
    FROM "Article" AS article JOIN "Source" AS source ON source.id = article."sourceId" AND source."workspaceId" = article."workspaceId"
    WHERE source.state = 'ACTIVE' AND article.status NOT IN ('REMOVED', 'ARCHIVED') ${scope}
      AND (article."lastVerifiedAt" IS NULL OR article."lastVerifiedAt" < ${stale})
      AND EXISTS (SELECT 1 FROM "PublishJob" AS job WHERE job."articleId" = article.id AND job."workspaceId" = article."workspaceId" AND job.state IN (${states}))
      AND NOT EXISTS (SELECT 1 FROM "Outbox" AS item WHERE item."workspaceId" = article."workspaceId" AND item."entityId" = article.id::text AND item.topic = 'article.fetch' AND item."processedAt" IS NULL)
    ORDER BY article."lastVerifiedAt" ASC NULLS FIRST, article.id ASC LIMIT 10`;
  if (!candidates.length) return;
  await prisma.outbox.createMany({ data: candidates.map(article => ({
    workspaceId: article.workspaceId, topic: 'article.fetch', entityId: article.id,
    eventKey: `article-recheck:${article.id}:${article.lastVerifiedAt?.toISOString() ?? 'unverified'}`,
    payload: { url: article.canonicalUrl, sourceId: article.sourceId, origin: 'VERIFY', action: 'PREVIEW', expectedArticleId: article.id },
  })), skipDuplicates: true });
}

export async function recordMissingArticle(input: {
  id: string; workspaceId: string; payload: Record<string, unknown>;
}, leaseOwner: string, now = new Date()) {
  const { id, workspaceId, payload } = input;
  const first = typeof payload.firstNotFoundAt === 'string' ? new Date(payload.firstNotFoundAt) : null;
  if (!first || !Number.isFinite(first.getTime())) {
    await prisma.outbox.updateMany({ where: { id, leaseOwner, processedAt: null }, data: {
      payload: { ...payload as Prisma.InputJsonObject, firstNotFoundAt: now.toISOString() },
      attempts: { increment: 1 }, availableAt: new Date(now.getTime() + 30_000), leaseOwner: null, leaseExpiresAt: null,
    } });
    return;
  }

  await prisma.$transaction(async tx => {
    const lease = await tx.outbox.updateMany({ where: { id, leaseOwner, processedAt: null }, data: { processedAt: now, leaseOwner: null, leaseExpiresAt: null } });
    if (!lease.count || payload.origin !== 'VERIFY' || typeof payload.expectedArticleId !== 'string' || typeof payload.url !== 'string' || typeof payload.sourceId !== 'string') return;
    const url = normalizeUrl(payload.url);
    const article = await tx.article.findFirst({ where: { workspaceId, sourceId: payload.sourceId, canonicalUrlHash: hash(url), canonicalUrl: url }, select: { id: true, workspaceId: true } });
    if (!article || article.id !== payload.expectedArticleId) return;
    const changed = await tx.article.updateMany({ where: { id: article.id, workspaceId, status: { not: 'REMOVED' }, OR: [{ lastVerifiedAt: null }, { lastVerifiedAt: { lte: first } }] }, data: { status: 'REMOVED' } });
    if (!changed.count) return;
    await tx.publishJob.updateMany({ where: { workspaceId, articleId: article.id, state: { in: [...pending] } }, data: {
      state: 'CANCELLED', revision: { increment: 1 }, approvedBy: null, approvedAt: null,
      lastErrorCode: 'SOURCE_REMOVED', lastErrorSummary: 'Kaynak art arda iki kontrolde 404 veya 410 döndürdü.',
    } });
    await notifyPublishedJobs(tx, article, 'SOURCE_REMOVED', now.toISOString());
  });
}
