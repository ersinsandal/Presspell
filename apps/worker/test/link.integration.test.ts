import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { isolatedIntegrationDatabase } from './integration-safety';

const mocked = vi.hoisted(() => ({ safeFetch: vi.fn(), fetchArticle: vi.fn() }));
vi.mock('@presspell/sources', async importOriginal => ({ ...(await importOriginal<typeof import('@presspell/sources')>()), ...mocked }));
import { prisma } from '@presspell/db';
import { encryptSecret } from '@presspell/auth';
import { prepareFacebookLinkJob } from '../src/link';
import { preparePhotoJob } from '../src/photo';
import { runPhotoPublishJob } from '../src/photo-publisher';

const integration = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
integration('Facebook link-card workflow (isolated PostgreSQL, mock HTTP)', () => {
  const workspaceId = randomUUID(), sourceId = randomUUID(), accountId = randomUUID(), actorId = randomUUID();
  const articleId = randomUUID(), versionId = randomUUID(), secretId = randomUUID();
  const body = 'Bu metin sentetik bir haber içeriğidir.'; const canonical = 'https://example.com/haber?id=4';
  const contentHash = `link-content-${workspaceId}`; const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  let jobId = ''; let workspaceCreated = false;
  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32); process.env.ALLOW_LIVE_PUBLISHING = 'true';
    delete process.env.DEMO_MODE; delete process.env.PUBLIC_MEDIA_BASE_URL;
    await prisma.workspace.create({ data: { id: workspaceId, slug: `link-test-${workspaceId}`, displayName: 'Sentetik', allowedArticleHosts: ['example.com'], allowedMediaHosts: [], settings: { tracking: { utmEnabled: true } }, masterPaused: false, liveEnabled: true } });
    workspaceCreated = true;
    await prisma.user.create({ data: { id: actorId, email: `link-${actorId}@example.test`, passwordHash: 'synthetic-not-a-login', displayName: 'Sentetik editör' } });
    await prisma.membership.create({ data: { workspaceId, userId: actorId, role: 'OWNER' } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Sentetik', siteBase: 'https://example.com', selectorProfile: { body: 'article .article-body' } } });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: canonical, canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Sentetik başlık', bodyText: body, bodySanitizedHtml: '<p>Sentetik</p>', credit: 'Sentetik ajans', contentHash, qualityStatus: 'REVIEW', qualityReasons: ['MISSING_MEDIA'] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
    await prisma.secret.create({ data: { id: secretId, workspaceId, kind: 'META_PAGE:456', ...encryptSecret('fixture-token', `${workspaceId}:META_PAGE:456`) } });
    await prisma.socialAccount.create({ data: { id: accountId, workspaceId, provider: 'META', externalId: '456', accountType: 'FB_PAGE', name: 'Synthetic', scopes: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'], verifiedAt: new Date(), health: 'CONNECTED', encryptedTokenRef: secretId, apiVersion: 'v27.0' } });
    await prisma.channelConfig.create({ data: { workspaceId, channel: 'FACEBOOK', mode: 'AUTO', enabled: true, accountId, delaySeconds: 0, textOptions: { postType: 'LINK', includeHeadline: true } } });
    mocked.fetchArticle.mockResolvedValue({ canonicalUrl: canonical, contentHash, qualityReasons: ['MISSING_MEDIA'] });
  });
  afterAll(async () => {
    delete process.env.ALLOW_LIVE_PUBLISHING; delete process.env.TOKEN_ENCRYPTION_KEY;
    if (!workspaceCreated) { await prisma.$disconnect(); return; }
    await prisma.$transaction(async tx => {
      await tx.notification.deleteMany({ where: { workspaceId } });
      await tx.outbox.deleteMany({ where: { workspaceId } });
      await tx.publishAttempt.deleteMany({ where: { job: { workspaceId } } }); await tx.approval.deleteMany({ where: { job: { workspaceId } } });
      await tx.auditEvent.deleteMany({ where: { workspaceId } }); await tx.publishJob.deleteMany({ where: { workspaceId } }); await tx.mediaAsset.deleteMany({ where: { workspaceId } }); await tx.channelConfig.deleteMany({ where: { workspaceId } });
      await tx.socialAccount.deleteMany({ where: { workspaceId } }); await tx.secret.deleteMany({ where: { workspaceId } }); await tx.articleVersion.deleteMany({ where: { workspaceId } });
      await tx.article.deleteMany({ where: { workspaceId } }); await tx.source.deleteMany({ where: { workspaceId } }); await tx.membership.deleteMany({ where: { workspaceId } });
      await tx.workspace.deleteMany({ where: { id: workspaceId } }); await tx.user.deleteMany({ where: { id: actorId } });
    });
    await prisma.$disconnect();
  });
  async function approve(id: string) {
    const job = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    await prisma.approval.create({ data: { jobId: id, articleVersionId: job.articleVersionId, captionHash: digest(job.captionSnapshot), assetFingerprint: null, decision: 'APPROVE', actorId } });
    await prisma.publishJob.update({ where: { id }, data: { state: 'SCHEDULED', runAt: new Date(0), approvedBy: actorId, approvedAt: new Date(), revision: { increment: 1 } } });
  }
  it('requires rights and prepares only the link without an asset', async () => {
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, articleId, versionId, new Date(), false));
    const before = await prisma.publishJob.findFirstOrThrow({ where: { articleId, channel: 'FACEBOOK' } }); jobId = before.id;
    expect(before.state).toBe('REVIEW'); expect(before.assetId).toBeNull();
    expect((before.policySnapshot as { qualityReasons: string[] }).qualityReasons).toContain('CONTENT_RIGHTS_NOT_CONFIRMED');
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, articleId, versionId, new Date(), true));
    const updated = await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(updated.captionSnapshot).toBe('');
    expect((updated.policySnapshot as { linkOnly: boolean }).linkOnly).toBe(true);
    expect((updated.policySnapshot as { rightsConfirmed: boolean }).rightsConfirmed).toBe(true);
    expect(await prisma.publishJob.count({ where: { articleId, channel: 'FACEBOOK' } })).toBe(1);
  });
  it('posts only the configured link once, with no message or media request', async () => {
    await approve(jobId); mocked.safeFetch.mockClear(); const transport = vi.fn().mockResolvedValue(new Response('{"id":"456_789"}'));
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: true } });
    await expect(runPhotoPublishJob(jobId, transport as typeof fetch)).rejects.toThrow('LIVE_PUBLISH_DISABLED');
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: false } });
    const original = await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } });
    await prisma.publishJob.update({ where: { id: jobId }, data: { policySnapshot: { ...(original.policySnapshot as Record<string, string | boolean | string[]>), publicationLink: 'https://evil.example/payload' } } });
    await expect(runPhotoPublishJob(jobId, transport as typeof fetch)).rejects.toThrow('LINK_INVALID');
    await prisma.publishJob.update({ where: { id: jobId }, data: { policySnapshot: original.policySnapshot! } });
    expect(transport).not.toHaveBeenCalled();
    expect(await runPhotoPublishJob(jobId, transport as typeof fetch)).toBe('PUBLISHED');
    expect(mocked.safeFetch).not.toHaveBeenCalled(); expect(transport).toHaveBeenCalledTimes(1);
    expect(mocked.fetchArticle).toHaveBeenCalledWith(canonical, ['example.com'], { body: 'article .article-body' });
    const [url, request] = transport.mock.calls[0]; expect(String(url)).toBe('https://graph.facebook.com/v27.0/456/feed');
    expect(request.body.has('source')).toBe(false); expect(request.body.has('url')).toBe(false); expect(request.body.has('message')).toBe(false);
    const link = new URL(request.body.get('link')); expect(link.searchParams.get('id')).toBe('4'); expect(link.searchParams.get('utm_content')).toBe('link');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } })).externalPostId).toBe('456_789');
  });
  it('keeps an ambiguous link POST UNKNOWN and does not retry it', async () => {
    const article2 = randomUUID(), version2 = randomUUID();
    await prisma.article.create({ data: { id: article2, workspaceId, sourceId, canonicalUrl: canonical.replace('4', '5'), canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: version2, workspaceId, articleId: article2, revision: 1, title: 'İkinci sentetik', bodyText: body, bodySanitizedHtml: '<p>Sentetik</p>', contentHash: `${contentHash}-2`, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: article2 }, data: { currentVersionId: version2 } });
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, article2, version2, new Date(), true));
    const next = await prisma.publishJob.findFirstOrThrow({ where: { articleId: article2, channel: 'FACEBOOK' } }); await approve(next.id);
    mocked.fetchArticle.mockResolvedValueOnce({ canonicalUrl: canonical.replace('4', '5'), contentHash: `${contentHash}-2`, qualityReasons: [] });
    const transport = vi.fn().mockRejectedValue(new Error('synthetic timeout'));
    expect(await runPhotoPublishJob(next.id, transport as typeof fetch)).toBe('UNKNOWN');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: next.id } })).state).toBe('UNKNOWN');
    await expect(runPhotoPublishJob(next.id, transport as typeof fetch)).rejects.toThrow('JOB_NOT_ELIGIBLE');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('converts only an unattempted PHOTO review to LINK and preserves the original asset', async () => {
    const article3 = randomUUID(), version3 = randomUUID(), assetId = randomUUID(), job3 = randomUUID();
    await prisma.article.create({ data: { id: article3, workspaceId, sourceId, canonicalUrl: 'https://example.com/photo-to-link', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: version3, workspaceId, articleId: article3, revision: 1, title: 'Üçüncü sentetik', bodyText: body, bodySanitizedHtml: '<p>Sentetik</p>', contentHash: `${contentHash}-3`, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: article3 }, data: { currentVersionId: version3 } });
    await prisma.mediaAsset.create({ data: { id: assetId, workspaceId, articleVersionId: version3, kind: 'FEED_JPEG', storageKey: `${workspaceId}/feed/${assetId}.jpg`, sha256: 'a'.repeat(64), mime: 'image/jpeg', bytes: 100n, width: 1080, height: 1080 } });
    await prisma.publishJob.create({ data: { id: job3, workspaceId, articleId: article3, articleVersionId: version3, channel: 'FACEBOOK', accountKey: accountId, modeSnapshot: 'AUTO', policySnapshot: { contentHash: `${contentHash}-3`, rightsConfirmed: true }, state: 'REVIEW', runAt: new Date(), idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: 'https://example.com/photo-to-link', assetId } });
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, article3, version3, new Date(), true));
    const converted = await prisma.publishJob.findUniqueOrThrow({ where: { id: job3 } });
    expect(converted.state).toBe('REVIEW'); expect(converted.assetId).toBeNull();
    expect((converted.policySnapshot as { postType: string }).postType).toBe('LINK');
    expect(await prisma.mediaAsset.count({ where: { id: assetId, workspaceId } })).toBe(1);
    expect(await prisma.auditEvent.count({ where: { workspaceId, entityId: job3, action: 'FACEBOOK_FORMAT_CHANGED_TO_LINK' } })).toBe(1);
  });
  it('never converts a PHOTO job with an earlier publication attempt', async () => {
    const article4 = randomUUID(), version4 = randomUUID(), job4 = randomUUID();
    await prisma.article.create({ data: { id: article4, workspaceId, sourceId, canonicalUrl: 'https://example.com/already-attempted', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: version4, workspaceId, articleId: article4, revision: 1, title: 'Dördüncü sentetik', bodyText: body, bodySanitizedHtml: '<p>Sentetik</p>', contentHash: `${contentHash}-4`, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: article4 }, data: { currentVersionId: version4 } });
    await prisma.publishJob.create({ data: { id: job4, workspaceId, articleId: article4, articleVersionId: version4, channel: 'FACEBOOK', accountKey: accountId, modeSnapshot: 'AUTO', policySnapshot: { contentHash: `${contentHash}-4`, rightsConfirmed: true }, state: 'REVIEW', runAt: new Date(), idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: 'https://example.com/already-attempted' } });
    await prisma.publishAttempt.create({ data: { jobId: job4, sequence: 1, phase: 'FACEBOOK_PHOTO_POST', outcome: 'UNKNOWN' } });
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, article4, version4, new Date(), true));
    const unchanged = await prisma.publishJob.findUniqueOrThrow({ where: { id: job4 } });
    expect((unchanged.policySnapshot as { postType?: string }).postType).toBeUndefined(); expect(unchanged.revision).toBe(1);
  });
  it('never converts a LINK job with an earlier publication attempt', async () => {
    const article5 = randomUUID(), version5 = randomUUID();
    await prisma.article.create({ data: { id: article5, workspaceId, sourceId, canonicalUrl: 'https://example.com/link-attempted', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: version5, workspaceId, articleId: article5, revision: 1, title: 'Beşinci sentetik', bodyText: body, bodySanitizedHtml: '<p>Sentetik</p>', leadImageUrl: 'https://example.com/image.jpg', contentHash: `${contentHash}-5`, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: article5 }, data: { currentVersionId: version5 } });
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, article5, version5, new Date(), true));
    const prior = await prisma.publishJob.findFirstOrThrow({ where: { articleId: article5, channel: 'FACEBOOK' } });
    await prisma.publishAttempt.create({ data: { jobId: prior.id, sequence: 1, phase: 'FACEBOOK_LINK_POST', outcome: 'UNKNOWN' } });
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { textOptions: { postType: 'PHOTO' } } });
    try {
      await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, article5, version5, 'FACEBOOK', new Date(), true));
      const unchanged = await prisma.publishJob.findUniqueOrThrow({ where: { id: prior.id } });
      expect((unchanged.policySnapshot as { postType: string }).postType).toBe('LINK'); expect(unchanged.state).toBe('REVIEW'); expect(unchanged.revision).toBe(prior.revision);
      expect(await prisma.outbox.count({ where: { workspaceId, entityId: prior.id, topic: 'photo.render' } })).toBe(0);
    } finally {
      await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { textOptions: { postType: 'LINK', includeHeadline: true } } });
    }
  });
});
