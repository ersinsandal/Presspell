import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isolatedIntegrationDatabase } from './integration-safety';
import { randomUUID } from 'node:crypto';
const mocked = vi.hoisted(() => ({ fetchArticle: vi.fn() }));
vi.mock('@presspell/sources', async importOriginal => ({ ...(await importOriginal<typeof import('@presspell/sources')>()), ...mocked }));
import { prisma } from '@presspell/db';
import { encryptSecret } from '@presspell/auth';
import { recoverExpiredMetaJobs, runFacebookLinkJob } from '../src/meta-runner';

const integration = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
integration('Meta delivery safety on PostgreSQL (mock HTTP only)', () => {
  const workspaceId = randomUUID(); const sourceId = randomUUID(); const articleId = randomUUID(); const versionId = randomUUID(); const accountId = randomUUID(); const secretId = randomUUID();
  const contentHash = `synthetic:${workspaceId}`; const body = 'Sentetik haber metni.';
  const jobIds: string[] = [];
  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
    await prisma.workspace.create({ data: { id: workspaceId, slug: `meta-test-${workspaceId}`, displayName: 'Sentetik', allowedArticleHosts: ['example.com'], allowedMediaHosts: [], masterPaused: false, liveEnabled: true } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Sentetik', siteBase: 'https://example.com' } });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: 'https://example.com/news', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Sentetik', bodyText: body, bodySanitizedHtml: '<p>Sentetik haber metni.</p>', contentHash, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
    await prisma.secret.create({ data: { id: secretId, workspaceId, kind: 'META_PAGE:123', ...encryptSecret('fixture-token', `${workspaceId}:META_PAGE:123`) } });
    await prisma.socialAccount.create({ data: { id: accountId, workspaceId, provider: 'META', externalId: '123', accountType: 'FB_PAGE', name: 'Test account', scopes: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'], verifiedAt: new Date(), health: 'CONNECTED', encryptedTokenRef: secretId, apiVersion: 'v27.0' } });
    await prisma.channelConfig.create({ data: { workspaceId, channel: 'FACEBOOK', mode: 'AUTO', enabled: true, accountId } });
    mocked.fetchArticle.mockResolvedValue({ canonicalUrl: 'https://example.com/news', contentHash, qualityReasons: [] });
  });
  afterAll(async () => {
    delete process.env.ALLOW_LIVE_PUBLISHING; delete process.env.TOKEN_ENCRYPTION_KEY;
    await prisma.$transaction(async tx => {
      await tx.publishAttempt.deleteMany({ where: { job: { workspaceId } } });
      await tx.auditEvent.deleteMany({ where: { workspaceId } });
      await tx.notification.deleteMany({ where: { workspaceId } });
      await tx.publishJob.deleteMany({ where: { workspaceId } });
      await tx.channelConfig.deleteMany({ where: { workspaceId } });
      await tx.socialAccount.deleteMany({ where: { workspaceId } });
      await tx.secret.deleteMany({ where: { workspaceId } });
      await tx.articleVersion.deleteMany({ where: { workspaceId } });
      await tx.article.deleteMany({ where: { workspaceId } });
      await tx.source.deleteMany({ where: { workspaceId } });
      await tx.workspace.deleteMany({ where: { id: workspaceId } });
    });
    await prisma.$disconnect();
  });
  async function job(generation: number, state: 'QUEUED' | 'PUBLISHING' = 'QUEUED') {
    const id = randomUUID(); jobIds.push(id);
    await prisma.publishJob.create({ data: { id, workspaceId, articleId, articleVersionId: versionId, channel: 'FACEBOOK', accountKey: accountId, generation, modeSnapshot: 'AUTO', policySnapshot: { postType: 'LINK', rightsConfirmed: true }, state, runAt: new Date(0), idempotencyKey: randomUUID(), captionSnapshot: body, urlSnapshot: 'https://example.com/news', ...(state === 'PUBLISHING' ? { leaseOwner: 'dead-worker', leaseExpiresAt: new Date(0), attemptCount: 1 } : {}) } });
    return id;
  }
  it('blocks the default switch without contacting Meta', async () => {
    delete process.env.ALLOW_LIVE_PUBLISHING;
    const id = await job(1); const transport = vi.fn();
    await expect(runFacebookLinkJob(id, transport as typeof fetch)).rejects.toThrow('LIVE_PUBLISH_DISABLED');
    expect(transport).not.toHaveBeenCalled();
  });
  it('records a lost POST as UNKNOWN and refuses another attempt', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const id = jobIds[0]!; const transport = vi.fn().mockRejectedValue(new Error('synthetic response loss'));
    expect(await runFacebookLinkJob(id, transport as typeof fetch)).toBe('UNKNOWN');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id } })).state).toBe('UNKNOWN');
    await expect(runFacebookLinkJob(id, transport as typeof fetch)).rejects.toThrow('JOB_NOT_ELIGIBLE');
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('recovers a crashed in-flight attempt to UNKNOWN, never QUEUED', async () => {
    const id = await job(2, 'PUBLISHING');
    await prisma.publishAttempt.create({ data: { jobId: id, sequence: 1, phase: 'OUTBOUND_STARTED' } });
    expect(await recoverExpiredMetaJobs(new Date(), workspaceId)).toBe(1);
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id } })).state).toBe('UNKNOWN');
    expect((await prisma.publishAttempt.findFirstOrThrow({ where: { jobId: id } })).outcome).toBe('UNKNOWN');
  });
  it('persists a mocked successful response once', async () => {
    const id = await job(3); const transport = vi.fn().mockResolvedValue(new Response('{"id":"123_456"}', { status: 200 }));
    expect(await runFacebookLinkJob(id, transport as typeof fetch)).toBe('PUBLISHED');
    const saved = await prisma.publishJob.findUniqueOrThrow({ where: { id } });
    expect(saved.externalPostId).toBe('123_456'); expect(saved.state).toBe('PUBLISHED'); expect(transport).toHaveBeenCalledTimes(1);
  });
});
