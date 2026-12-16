import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isolatedIntegrationDatabase } from './integration-safety';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const mocked = vi.hoisted(() => ({ safeFetch: vi.fn(), fetchArticle: vi.fn() }));
vi.mock('@presspell/sources', async importOriginal => ({ ...(await importOriginal<typeof import('@presspell/sources')>()), ...mocked }));
import { prisma } from '@presspell/db';
import { encryptSecret } from '@presspell/auth';
import { normalizeFeedPhoto } from '@presspell/media';
import { processDuePhotoJobs, runPhotoPublishJob } from '../src/photo-publisher';
import { stablePolicyJson } from '../src/policy';

const integration = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
integration('photo delivery on PostgreSQL with mock transport only', () => {
  const workspaceId = randomUUID(); const sourceId = randomUUID(); const articleId = randomUUID(); const versionId = randomUUID(); const actorId = randomUUID();
  const accountIds = { INSTAGRAM_FEED: randomUUID(), FACEBOOK: randomUUID() }; const assetIds = { INSTAGRAM_FEED: randomUUID(), FACEBOOK: randomUUID() }; const jobs = { INSTAGRAM_FEED: randomUUID(), FACEBOOK: randomUUID() };
  const body = 'Sentetik haber içeriği.'; const contentHash = `content:${workspaceId}`; let image: Buffer;
  const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = 'aa'.repeat(32); process.env.MEDIA_SIGNING_KEY = 'bb'.repeat(32); process.env.PUBLIC_MEDIA_BASE_URL = 'https://media.example.com';
    image = (await normalizeFeedPhoto(await readFile(new URL('../../../fixtures/worker-synthetic.png', import.meta.url)), 'INSTAGRAM_FEED', true)).jpeg;
    mocked.safeFetch.mockImplementation(async (url: string) => ({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: image, url }));
    mocked.fetchArticle.mockResolvedValue({ canonicalUrl: 'https://example.com/news', contentHash, qualityReasons: [] });
    await prisma.workspace.create({ data: { id: workspaceId, slug: `photo-test-${workspaceId}`, displayName: 'Sentetik', allowedArticleHosts: ['example.com'], allowedMediaHosts: [], masterPaused: false, liveEnabled: true } });
    await prisma.user.create({ data: { id: actorId, email: `photo-${actorId}@example.test`, passwordHash: 'synthetic-not-a-login', displayName: 'Sentetik editör' } });
    await prisma.membership.create({ data: { workspaceId, userId: actorId, role: 'OWNER' } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Sentetik', siteBase: 'https://example.com' } });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: 'https://example.com/news', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Sentetik başlık', bodyText: body, bodySanitizedHtml: '<p>Sentetik haber içeriği.</p>', contentHash, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
    for (const [channel, externalId] of [['INSTAGRAM_FEED', '123'], ['FACEBOOK', '456']] as const) {
      const secretId = randomUUID();
      await prisma.secret.create({ data: { id: secretId, workspaceId, kind: `META_PAGE:${externalId}`, ...encryptSecret('synthetic-token', `${workspaceId}:META_PAGE:${externalId}`) } });
      await prisma.socialAccount.create({ data: { id: accountIds[channel], workspaceId, provider: 'META', externalId, accountType: channel === 'FACEBOOK' ? 'FB_PAGE' : 'IG_BUSINESS', name: 'Synthetic', scopes: channel === 'FACEBOOK' ? ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'] : ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement'], verifiedAt: new Date(), health: 'CONNECTED', encryptedTokenRef: secretId, apiVersion: 'v27.0' } });
      await prisma.channelConfig.create({ data: { workspaceId, channel, mode: 'AUTO', enabled: true, accountId: accountIds[channel], textOptions: {} } });
      await prisma.mediaAsset.create({ data: { id: assetIds[channel], workspaceId, articleVersionId: versionId, kind: 'FEED_JPEG', storageKey: `${workspaceId}/feed/${assetIds[channel]}.jpg`, sha256: digest(image), mime: 'image/jpeg', bytes: BigInt(image.length), width: 1080, height: 1080 } });
      await prisma.publishJob.create({ data: { id: jobs[channel], workspaceId, articleId, articleVersionId: versionId, channel, accountKey: accountIds[channel], modeSnapshot: 'AUTO', policySnapshot: { rightsConfirmed: true, contentHash, qualityReasons: [], optionsFingerprint: digest(stablePolicyJson({})) }, state: 'SCHEDULED', runAt: new Date(0), idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: 'https://example.com/news', assetId: assetIds[channel], approvedAt: new Date(), approvedBy: actorId } });
      await prisma.approval.create({ data: { jobId: jobs[channel], articleVersionId: versionId, captionHash: digest(body), assetFingerprint: digest(image), decision: 'APPROVE', actorId } });
    }
  });
  afterAll(async () => {
    delete process.env.ALLOW_LIVE_PUBLISHING; delete process.env.TOKEN_ENCRYPTION_KEY; delete process.env.MEDIA_SIGNING_KEY; delete process.env.PUBLIC_MEDIA_BASE_URL;
    await prisma.$transaction(async tx => {
      await tx.publishAttempt.deleteMany({ where: { job: { workspaceId } } }); await tx.approval.deleteMany({ where: { job: { workspaceId } } });
      await tx.auditEvent.deleteMany({ where: { workspaceId } }); await tx.notification.deleteMany({ where: { workspaceId } }); await tx.publishJob.deleteMany({ where: { workspaceId } }); await tx.mediaAsset.deleteMany({ where: { workspaceId } });
      await tx.channelConfig.deleteMany({ where: { workspaceId } }); await tx.socialAccount.deleteMany({ where: { workspaceId } }); await tx.secret.deleteMany({ where: { workspaceId } });
      await tx.articleVersion.deleteMany({ where: { workspaceId } }); await tx.article.deleteMany({ where: { workspaceId } }); await tx.source.deleteMany({ where: { workspaceId } });
      await tx.membership.deleteMany({ where: { workspaceId } }); await tx.workspace.deleteMany({ where: { id: workspaceId } }); await tx.user.deleteMany({ where: { id: actorId } });
    });
    await prisma.$disconnect();
  });
  it('does not even call the mock transport while live publishing is disabled', async () => {
    delete process.env.ALLOW_LIVE_PUBLISHING; const transport = vi.fn();
    await expect(runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch)).rejects.toThrow('LIVE_PUBLISH_DISABLED');
    expect(transport).not.toHaveBeenCalled();
  });
  it('enforces current quiet hours and daily quota before source fetch or transport', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const original = await prisma.publishJob.findUniqueOrThrow({ where: { id: jobs.FACEBOOK } });
    const historicalId = randomUUID();
    await prisma.publishJob.create({ data: { id: historicalId, workspaceId, articleId, articleVersionId: versionId, channel: 'FACEBOOK', accountKey: accountIds.FACEBOOK, generation: 99, modeSnapshot: 'AUTO', policySnapshot: original.policySnapshot!, state: 'PUBLISHED', runAt: new Date(), idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: original.urlSnapshot } });
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { maxDaily: 1 } });
    const transport = vi.fn(); mocked.fetchArticle.mockClear();
    await expect(runPhotoPublishJob(jobs.FACEBOOK, transport as typeof fetch)).rejects.toThrow('DAILY_LIMIT');
    expect(mocked.fetchArticle).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
    await prisma.publishJob.delete({ where: { id: historicalId } });
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { maxDaily: null } });
    const now = new Date(); const start = new Date(now.getTime() - 60_000); const end = new Date(now.getTime() + 120_000);
    const time = (value: Date) => `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
    await prisma.workspace.update({ where: { id: workspaceId }, data: { timezone: 'UTC', settings: { quietHours: { FACEBOOK: { enabled: true, weekdays: [start.getUTCDay()], start: time(start), end: time(end), bypassBreaking: false } } } } });
    await expect(runPhotoPublishJob(jobs.FACEBOOK, transport as typeof fetch)).rejects.toThrow('QUIET_HOURS');
    expect(mocked.fetchArticle).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
    await prisma.workspace.update({ where: { id: workspaceId }, data: { timezone: 'Europe/Istanbul', settings: {} } });
  });
  it('reserves the Instagram rolling limit for unknown remote outcomes', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const ids = Array.from({ length: 50 }, () => randomUUID());
    await prisma.publishJob.createMany({ data: ids.map((id, index) => ({ id, workspaceId, articleId, articleVersionId: versionId, channel: 'INSTAGRAM_FEED' as const, accountKey: accountIds.INSTAGRAM_FEED, generation: 100 + index, modeSnapshot: 'AUTO' as const, policySnapshot: {}, state: 'UNKNOWN' as const, runAt: new Date(), idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: 'https://example.com/news' })) });
    const transport = vi.fn();
    try {
      await expect(runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch)).rejects.toThrow('LOCAL_QUOTA_EXHAUSTED');
      expect(transport).not.toHaveBeenCalled();
    } finally {
      await prisma.notification.deleteMany({ where: { workspaceId, jobId: { in: ids } } });
      await prisma.publishJob.deleteMany({ where: { id: { in: ids } } });
    }
  });
  it('rejects changed content and altered public media before any outbound post', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true'; const transport = vi.fn();
    mocked.fetchArticle.mockResolvedValueOnce({ canonicalUrl: 'https://example.com/news', contentHash: 'changed', qualityReasons: [] });
    await expect(runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch)).rejects.toThrow('SOURCE_CHANGED_OR_UNAVAILABLE');
    mocked.safeFetch.mockResolvedValueOnce({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: Buffer.from('wrong'), url: 'https://media.example.com/asset' });
    await expect(runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch)).rejects.toThrow('PUBLIC_MEDIA_NOT_VERIFIED');
    expect(transport).not.toHaveBeenCalled();
  });
  it('persists the Instagram container before any publish call, then publishes with quota/status checks', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn().mockResolvedValueOnce(new Response('{"id":"111"}'));
    const outcomes = await Promise.allSettled([runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch), runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch)]);
    expect(outcomes.filter(result => result.status === 'fulfilled' && result.value === 'CONTAINER_CREATED')).toHaveLength(1);
    const waiting = await prisma.publishJob.findUniqueOrThrow({ where: { id: jobs.INSTAGRAM_FEED } });
    expect(waiting.externalContainerId).toBe('111'); expect(waiting.state).toBe('SCHEDULED'); expect(transport).toHaveBeenCalledTimes(1);
    await prisma.publishJob.update({ where: { id: jobs.INSTAGRAM_FEED }, data: { runAt: new Date(0) } });
    transport.mockResolvedValueOnce(new Response('{"data":[{"quota_usage":2,"config":{"quota_total":100}}]}')).mockResolvedValueOnce(new Response('{"status_code":"FINISHED"}')).mockResolvedValueOnce(new Response('{"id":"222"}'));
    expect(await runPhotoPublishJob(jobs.INSTAGRAM_FEED, transport as typeof fetch)).toBe('PUBLISHED');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: jobs.INSTAGRAM_FEED } })).externalPostId).toBe('222');
    expect(transport).toHaveBeenCalledTimes(4);
  });
  it('marks an ambiguous Facebook photo POST UNKNOWN and never repeats it', async () => {
    const transport = vi.fn().mockRejectedValue(new Error('synthetic response loss'));
    expect(await runPhotoPublishJob(jobs.FACEBOOK, transport as typeof fetch)).toBe('UNKNOWN');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: jobs.FACEBOOK } })).state).toBe('UNKNOWN');
    expect(await prisma.notification.count({ where: { workspaceId, userId: actorId, jobId: jobs.FACEBOOK, type: 'UNKNOWN' } })).toBe(1);
    await expect(runPhotoPublishJob(jobs.FACEBOOK, transport as typeof fetch)).rejects.toThrow('JOB_NOT_ELIGIBLE');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  async function extraJob(channel: 'INSTAGRAM_FEED' | 'FACEBOOK', generation: number, state: 'SCHEDULED' | 'PUBLISHING', runAt: Date) {
    const id = randomUUID();
    await prisma.publishJob.create({ data: { id, workspaceId, articleId, articleVersionId: versionId, channel, accountKey: accountIds[channel], generation, modeSnapshot: 'AUTO', policySnapshot: { rightsConfirmed: true, contentHash, qualityReasons: [], optionsFingerprint: digest(stablePolicyJson({})) }, state, runAt, idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: 'https://example.com/news', assetId: assetIds[channel], approvedAt: new Date(), approvedBy: actorId, ...(state === 'PUBLISHING' ? { leaseOwner: 'busy-fixture', leaseExpiresAt: new Date(Date.now() + 3_600_000) } : {}) } });
    await prisma.approval.create({ data: { jobId: id, articleVersionId: versionId, captionHash: digest(body), assetFingerprint: digest(image), decision: 'APPROVE', actorId } });
    return id;
  }
  it('defers a busy account and continues with an independent due account', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    await extraJob('INSTAGRAM_FEED', 2, 'PUBLISHING', new Date(0));
    const busy = await extraJob('INSTAGRAM_FEED', 3, 'SCHEDULED', new Date(1));
    const independent = await extraJob('FACEBOOK', 2, 'SCHEDULED', new Date(2));
    const transport = vi.fn().mockResolvedValue(new Response('{"id":"333","post_id":"456_333"}'));
    await processDuePhotoJobs(transport as typeof fetch, workspaceId);
    const deferred = await prisma.publishJob.findUniqueOrThrow({ where: { id: busy } });
    expect(deferred.state).toBe('SCHEDULED'); expect(deferred.runAt.getTime()).toBeGreaterThan(Date.now());
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: independent } })).state).toBe('PUBLISHED');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('preserves a newly approved revision when an earlier preflight fails', async () => {
    const id = await extraJob('INSTAGRAM_FEED', 4, 'SCHEDULED', new Date(0));
    mocked.fetchArticle.mockImplementationOnce(async () => {
      await prisma.publishJob.update({ where: { id }, data: { revision: { increment: 1 }, approvedBy: actorId } });
      throw new Error('SOURCE_CHANGED_OR_UNAVAILABLE');
    });
    const transport = vi.fn(); await processDuePhotoJobs(transport as typeof fetch, workspaceId);
    const job = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect(job.revision).toBe(2); expect(job.state).toBe('SCHEDULED'); expect(job.approvedBy).toBe(actorId); expect(job.approvedAt).not.toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });
});
