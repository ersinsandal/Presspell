import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isolatedIntegrationDatabase } from './integration-safety';
import { randomUUID } from 'node:crypto';
const mocked = vi.hoisted(() => ({ safeFetch: vi.fn(), fetchArticle: vi.fn() }));
vi.mock('@presspell/sources', async importOriginal => ({ ...(await importOriginal<typeof import('@presspell/sources')>()), ...mocked }));
import { prisma } from '@presspell/db';
import { ArticleHttpError } from '@presspell/sources';
import { recordMissingArticle, scheduleArticleRechecks } from '../src/source-updates';

const integration = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
integration('RSS and manual ingestion on PostgreSQL', () => {
  const workspaceId = randomUUID(); const sourceId = randomUUID(); const feedId = randomUUID();
  const editorId = randomUUID();
  let worker: typeof import('../src/index');
  beforeAll(async () => {
    process.env.PRESSPELL_WORKER_NO_AUTOSTART = 'true';
    worker = await import('../src/index');
    await prisma.workspace.create({ data: { id: workspaceId, slug: `ingestion-test-${workspaceId}`, displayName: 'Sentetik', allowedArticleHosts: ['example.com'], allowedMediaHosts: [], masterPaused: true, liveEnabled: false } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Sentetik', siteBase: 'https://example.com', rssEnabled: true } });
    await prisma.feed.create({ data: { id: feedId, workspaceId, sourceId, url: 'https://example.com/rss', active: true, verifiedAt: new Date() } });
    await prisma.channelConfig.create({ data: { workspaceId, channel: 'X', mode: 'ASSISTED', enabled: true, delaySeconds: 1 } });
  });
  afterAll(async () => {
    await prisma.$transaction(async tx => {
      await tx.handoff.deleteMany({ where: { job: { workspaceId } } });
      await tx.auditEvent.deleteMany({ where: { workspaceId } });
      await tx.outbox.deleteMany({ where: { workspaceId } });
      await tx.notification.deleteMany({ where: { workspaceId } });
      await tx.publishJob.deleteMany({ where: { workspaceId } });
      await tx.feedEntry.deleteMany({ where: { workspaceId } });
      await tx.articleAlias.deleteMany({ where: { workspaceId } });
      await tx.articleVersion.deleteMany({ where: { workspaceId } });
      await tx.article.deleteMany({ where: { workspaceId } });
      await tx.feed.deleteMany({ where: { workspaceId } });
      await tx.channelConfig.deleteMany({ where: { workspaceId } });
      await tx.automationRule.deleteMany({ where: { workspaceId } });
      await tx.source.deleteMany({ where: { workspaceId } });
      await tx.membership.deleteMany({ where: { workspaceId } });
      await tx.user.deleteMany({ where: { id: editorId } });
      await tx.workspace.deleteMany({ where: { id: workspaceId } });
    });
    delete process.env.PRESSPELL_WORKER_NO_AUTOSTART;
    await prisma.$disconnect();
  });
  it('protects the initial baseline and merges concurrent RSS/manual discoveries', async () => {
    const stamp = new Date().toUTCString();
    const item = (guid: string, path: string) => `<item><guid>${guid}</guid><link>https://example.com/${path}</link><title>Sentetik</title><pubDate>${stamp}</pubDate></item>`;
    const response = (items: string) => ({ status: 200, url: 'https://example.com/rss', headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(`<rss><channel><title>Sentetik</title>${items}</channel></rss>`) });
    mocked.safeFetch.mockResolvedValueOnce(response(item('old', 'old')));
    await worker.pollFeeds(workspaceId);
    const baseline = await prisma.feedEntry.findFirstOrThrow({ where: { feedId } });
    expect(baseline.disposition).toBe('BASELINED');
    expect(await prisma.outbox.count({ where: { workspaceId } })).toBe(0);

    await prisma.feed.update({ where: { id: feedId }, data: { nextPollAt: new Date(0) } });
    await prisma.outbox.create({ data: { workspaceId, topic: 'article.fetch', entityId: sourceId, eventKey: `manual:${workspaceId}`, payload: { url: 'https://example.com/new', sourceId, action: 'PREVIEW' } } });
    mocked.safeFetch.mockResolvedValueOnce(response(item('old', 'old') + item('new', 'new')));
    mocked.fetchArticle.mockResolvedValue({ canonicalUrl: 'https://example.com/new', title: 'Sentetik başlık', spot: null, bodyText: 'Sentetik içerik', bodySanitizedHtml: '<p>Sentetik içerik</p>', category: null, author: null, credit: null, sourceName: 'Sentetik', leadImageUrl: null, imageCredit: null, publishedAt: new Date(), modifiedAt: null, contentHash: `content:${workspaceId}`, quality: 'REVIEW', qualityReasons: ['MISSING_MEDIA'], selector: 'article' });
    await worker.pollFeeds(workspaceId);
    expect(await prisma.outbox.count({ where: { workspaceId, topic: 'article.fetch' } })).toBe(2);
    await worker.processOutbox(workspaceId);
    expect(await prisma.article.count({ where: { workspaceId } })).toBe(1);
    expect(await prisma.articleVersion.count({ where: { workspaceId } })).toBe(1);
    expect(await prisma.publishJob.count({ where: { workspaceId, channel: 'X' } })).toBe(1);
    expect((await prisma.feedEntry.findMany({ where: { feedId, baselineFlag: false } }))[0]?.articleId).toBeTruthy();
    expect(await prisma.publishJob.count({ where: { workspaceId, state: 'PUBLISHED' } })).toBe(0);
  });
  it('applies persisted manual rules without bypassing pause, disabled channels or explicit rights', async () => {
    const ruleId = randomUUID();
    await prisma.automationRule.create({ data: { id: ruleId, workspaceId, name: 'Gündem onayı', priority: 10, enabled: true, predicate: { channels: ['X'], categories: ['gündem'], titleKeywords: ['ilçe'], manual: true }, action: { delaySeconds: 120, requireApproval: true } } });
    await prisma.channelConfig.create({ data: { workspaceId, channel: 'FACEBOOK', mode: 'OFF', enabled: false } });
    const url = `https://example.com/manual-${randomUUID()}`;
    mocked.fetchArticle.mockResolvedValueOnce({ canonicalUrl: url, title: 'İlçede yeni karar', spot: null, bodyText: 'Sentetik haber içeriği', bodySanitizedHtml: '<p>Sentetik haber içeriği</p>', category: 'GÜNDEM', author: null, credit: null, sourceName: 'Sentetik', leadImageUrl: null, imageCredit: null, publishedAt: new Date(), modifiedAt: null, contentHash: `content:${url}`, quality: 'READY', qualityReasons: [], selector: 'article' });
    await prisma.outbox.create({ data: { workspaceId, topic: 'article.fetch', entityId: sourceId, eventKey: `rules:${url}`, payload: { url, sourceId, action: 'APPLY_RULES', channels: ['X', 'FACEBOOK'], imageRightsConfirmed: false } } });
    await worker.processOutbox(workspaceId);
    const article = await prisma.article.findUniqueOrThrow({ where: { workspaceId_canonicalUrlHash: { workspaceId, canonicalUrlHash: (await import('@presspell/sources')).hash(url) } } });
    const job = await prisma.publishJob.findFirstOrThrow({ where: { articleId: article.id, channel: 'X' } });
    expect(job.state).toBe('APPROVAL');
    expect(job.runAt.getTime() - job.createdAt.getTime()).toBeGreaterThan(118000);
    const policy = job.policySnapshot as { ruleDecision: { delaySeconds: number; executionBlocked: string; matches: { ruleId: string }[] } };
    expect(policy.ruleDecision.delaySeconds).toBe(120); expect(policy.ruleDecision.executionBlocked).toBe('MASTER_PAUSED'); expect(policy.ruleDecision.matches.some(match => match.ruleId === ruleId)).toBe(true);
    expect(await prisma.publishJob.count({ where: { articleId: article.id, channel: 'FACEBOOK' } })).toBe(0);
    expect(await prisma.publishJob.count({ where: { articleId: article.id, state: 'PUBLISHED' } })).toBe(0);
  });
  it('refreshes changed RSS items and requires consecutive 404/410 before cancelling unsent work', async () => {
    const canonicalUrl = 'https://example.com/new';
    const article = await prisma.article.findFirstOrThrow({ where: { workspaceId, canonicalUrl } });
    await prisma.user.create({ data: { id: editorId, email: `${editorId}@example.invalid`, displayName: 'Sentetik editör', passwordHash: 'unused' } });
    await prisma.membership.create({ data: { workspaceId, userId: editorId, role: 'OWNER' } });
    const job = await prisma.publishJob.findFirstOrThrow({ where: { articleId: article.id, channel: 'X' } });
    await prisma.publishJob.update({ where: { id: job.id }, data: { approvedAt: new Date(), approvedBy: editorId } });
    const published = await prisma.publishJob.create({ data: { workspaceId, articleId: article.id, articleVersionId: article.currentVersionId!, channel: 'X', generation: 2, state: 'MANUAL_CONFIRMED', modeSnapshot: 'ASSISTED', policySnapshot: {}, runAt: new Date(), idempotencyKey: `synthetic-already-sent-${workspaceId}`, captionSnapshot: 'Önceki metin', urlSnapshot: canonicalUrl } });
    const stamp = new Date().toUTCString();
    mocked.safeFetch.mockResolvedValueOnce({ status: 200, url: 'https://example.com/rss', headers: { 'content-type': 'application/rss+xml' }, body: Buffer.from(`<rss><channel><title>Sentetik</title><item><guid>new</guid><link>${canonicalUrl}</link><title>Düzeltilen başlık</title><pubDate>${stamp}</pubDate></item></channel></rss>`) });
    mocked.fetchArticle.mockResolvedValueOnce({ canonicalUrl, title: 'Düzeltilen başlık', spot: null, bodyText: 'Düzeltilen sentetik metin', bodySanitizedHtml: '<p>Düzeltilen sentetik metin</p>', category: null, author: null, credit: null, sourceName: 'Sentetik', leadImageUrl: null, imageCredit: null, publishedAt: new Date(), modifiedAt: new Date(), contentHash: `updated:${workspaceId}`, quality: 'READY', qualityReasons: [], selector: 'article' });
    await prisma.feed.update({ where: { id: feedId }, data: { nextPollAt: new Date(0) } });
    await worker.pollFeeds(workspaceId);
    await worker.processOutbox(workspaceId);
    expect(await prisma.articleVersion.count({ where: { articleId: article.id } })).toBe(2);
    expect(await prisma.publishJob.count({ where: { articleId: article.id } })).toBe(2);
    expect(await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ state: 'REVIEW', approvedAt: null, lastErrorCode: 'ARTICLE_UPDATED' });
    expect(await prisma.notification.count({ where: { userId: editorId, jobId: published.id, type: 'SOURCE_CHANGED' } })).toBe(1);

    for (const payload of [
      { url: canonicalUrl, sourceId, origin: 'MANUAL', firstNotFoundAt: new Date(0).toISOString() },
      { url: canonicalUrl, sourceId, origin: 'VERIFY', expectedArticleId: randomUUID(), firstNotFoundAt: new Date(0).toISOString() },
    ]) {
      const event = await prisma.outbox.create({ data: { workspaceId, topic: 'article.fetch', entityId: sourceId, eventKey: `invalid-404:${randomUUID()}`, payload, leaseOwner: 'synthetic' } });
      await recordMissingArticle({ id: event.id, workspaceId, payload }, 'synthetic');
      expect((await prisma.article.findUniqueOrThrow({ where: { id: article.id } })).status).toBe('REVIEW');
      expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('REVIEW');
    }

    await prisma.article.update({ where: { id: article.id }, data: { lastVerifiedAt: new Date(Date.now() - 6 * 60_000) } });
    await scheduleArticleRechecks(workspaceId);
    await scheduleArticleRechecks(workspaceId);
    const recheck = await prisma.outbox.findFirstOrThrow({ where: { workspaceId, entityId: article.id, processedAt: null } });
    expect(await prisma.outbox.count({ where: { workspaceId, entityId: article.id, processedAt: null } })).toBe(1);
    for (const [index, status] of [404, 503, 410, 404].entries()) {
      await prisma.outbox.update({ where: { id: recheck.id }, data: { availableAt: new Date(0) } });
      mocked.fetchArticle.mockRejectedValueOnce(new ArticleHttpError(status));
      await worker.processOutbox(workspaceId);
      if (index < 3) expect((await prisma.article.findUniqueOrThrow({ where: { id: article.id } })).status).toBe('REVIEW');
    }
    expect((await prisma.article.findUniqueOrThrow({ where: { id: article.id } })).status).toBe('REMOVED');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('CANCELLED');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: published.id } })).state).toBe('MANUAL_CONFIRMED');
    expect(await prisma.notification.count({ where: { userId: editorId, jobId: published.id, type: 'SOURCE_REMOVED' } })).toBe(1);
  });
  it('uses the persisted selector profile and refuses a stale in-flight extraction', async () => {
    const profile = { title: 'h1.headline', body: '.news-body' };
    const source = await prisma.source.update({ where: { id: sourceId }, data: { selectorProfile: profile, revision: { increment: 1 } } });
    const url = `https://example.com/selectors-${randomUUID()}`;
    const result = { canonicalUrl: url, title: 'Seçilmiş başlık', spot: null, bodyText: 'Seçilmiş içerik', bodySanitizedHtml: '<p>Seçilmiş içerik</p>', category: null, author: null, credit: null, sourceName: 'Sentetik', leadImageUrl: null, imageCredit: null, publishedAt: new Date(), modifiedAt: null, contentHash: `content:${url}`, quality: 'REVIEW', qualityReasons: [], selector: '.news-body' };
    mocked.fetchArticle.mockResolvedValueOnce(result);
    await prisma.outbox.create({ data: { workspaceId, topic: 'article.fetch', entityId: sourceId, eventKey: `selectors:${url}`, payload: { sourceId, url, action: 'PREVIEW' } } });
    await worker.processOutbox(workspaceId);
    expect(mocked.fetchArticle).toHaveBeenCalledWith(url, ['example.com'], profile);
    const version = await prisma.articleVersion.findFirstOrThrow({ where: { workspaceId, contentHash: result.contentHash } });
    expect(version.metadata).toMatchObject({ selectorProfile: profile, sourceRevision: source.revision });

    const changedUrl = `https://example.com/stale-${randomUUID()}`;
    let started!: () => void; let release!: () => void;
    const began = new Promise<void>(resolve => { started = resolve; });
    const continueFetch = new Promise<void>(resolve => { release = resolve; });
    mocked.fetchArticle.mockImplementationOnce(async () => { started(); await continueFetch; return { ...result, canonicalUrl: changedUrl, contentHash: `content:${changedUrl}` }; });
    const event = await prisma.outbox.create({ data: { workspaceId, topic: 'article.fetch', entityId: sourceId, eventKey: `stale:${changedUrl}`, payload: { sourceId, url: changedUrl, action: 'PREVIEW' } } });
    const processing = worker.processOutbox(workspaceId);
    await began;
    try { await prisma.source.update({ where: { id: sourceId }, data: { selectorProfile: {}, revision: { increment: 1 } } }); } finally { release(); }
    await processing;
    expect(await prisma.article.count({ where: { workspaceId, canonicalUrl: changedUrl } })).toBe(0);
    expect((await prisma.outbox.findUniqueOrThrow({ where: { id: event.id } })).processedAt).toBeNull();
  });
});
