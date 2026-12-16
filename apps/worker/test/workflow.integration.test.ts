import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isolatedIntegrationDatabase } from './integration-safety';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocked = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('@presspell/sources', async importOriginal => ({ ...(await importOriginal<typeof import('@presspell/sources')>()), safeFetch: mocked.safeFetch }));
import { prisma } from '@presspell/db';
import { makeReadyStoryJobs, makeReadyXJobs, prepareXJob } from '../src/jobs';
import { prepareStoryJob, processStoryOutbox } from '../src/story';
import { preparePhotoJob, processPhotoOutbox } from '../src/photo';
import { prepareFacebookLinkJob } from '../src/link';
import { approveJob, jobSnapshotHash, openHandoff, confirmHandoff } from '../../web/lib/job-actions';

const integration = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
integration('PostgreSQL handoff workflow (synthetic data)', () => {
  const workspaceId = randomUUID(); const sourceId = randomUUID(); const articleId = randomUUID(); const versionId = randomUUID(); const userId = randomUUID();
  let mediaRoot = '';
  async function processRenderFor(jobId: string) {
    const event = await prisma.outbox.findFirstOrThrow({ where: { workspaceId, entityId: jobId, topic: 'photo.render', processedAt: null } });
    const pending = await prisma.outbox.count({ where: { workspaceId, topic: 'photo.render', processedAt: null } });
    for (let i = 0; i < pending; i++) {
      if ((await prisma.outbox.findUniqueOrThrow({ where: { id: event.id } })).processedAt) break;
      await processPhotoOutbox(`test-${workspaceId}`, workspaceId);
    }
    expect((await prisma.outbox.findUniqueOrThrow({ where: { id: event.id } })).processedAt).not.toBeNull();
  }
  beforeAll(async () => {
    mediaRoot = await mkdtemp(join(tmpdir(), 'presspell-worker-test-'));
    process.env.MEDIA_ROOT = mediaRoot;
    await prisma.workspace.create({ data: { id: workspaceId, slug: `worker-test-${workspaceId}`, displayName: 'Sentetik kaynak', allowedArticleHosts: ['example.com'], allowedMediaHosts: ['example.com'], masterPaused: true, liveEnabled: false } });
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.invalid`, displayName: 'Sentetik editör', passwordHash: 'unused' } });
    await prisma.membership.create({ data: { workspaceId, userId, role: 'OWNER' } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Sentetik kaynak', siteBase: 'https://example.com' } });
    await prisma.channelConfig.createMany({ data: [
      { workspaceId, channel: 'X', mode: 'ASSISTED', enabled: true, delaySeconds: 1 },
      { workspaceId, channel: 'INSTAGRAM_STORY', mode: 'ASSISTED_LINK', enabled: true, delaySeconds: 1 },
      { workspaceId, channel: 'INSTAGRAM_FEED', mode: 'AUTO', enabled: true, delaySeconds: 1 },
      { workspaceId, channel: 'FACEBOOK', mode: 'AUTO', enabled: true, delaySeconds: 1, textOptions: { postType: 'PHOTO', includeLink: true } },
    ] });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: 'https://example.com/synthetic', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Sentetik başlık', bodyText: 'Sentetik haber içeriği.', bodySanitizedHtml: '<p>Sentetik haber içeriği.</p>', leadImageUrl: 'https://example.com/synthetic.png', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
  });
  afterAll(async () => {
    await prisma.$transaction(async tx => {
      await tx.handoff.deleteMany({ where: { job: { workspaceId } } });
      await tx.approval.deleteMany({ where: { job: { workspaceId } } });
      await tx.auditEvent.deleteMany({ where: { workspaceId } });
      await tx.outbox.deleteMany({ where: { workspaceId } });
      await tx.notification.deleteMany({ where: { workspaceId } });
      await tx.publishJob.deleteMany({ where: { workspaceId } });
      await tx.mediaAsset.deleteMany({ where: { workspaceId } });
      await tx.articleVersion.deleteMany({ where: { workspaceId } });
      await tx.article.deleteMany({ where: { workspaceId } });
      await tx.channelConfig.deleteMany({ where: { workspaceId } });
      await tx.source.deleteMany({ where: { workspaceId } });
      await tx.membership.deleteMany({ where: { workspaceId } });
      await tx.workspace.deleteMany({ where: { id: workspaceId } });
      await tx.user.deleteMany({ where: { id: userId } });
    });
    if (mediaRoot) await rm(mediaRoot, { recursive: true, force: true });
    await prisma.$disconnect();
  });
  it('deduplicates X, waits for the delay, and honors emergency pause', async () => {
    const now = new Date();
    await prisma.$transaction(tx => prepareXJob(tx, workspaceId, articleId, versionId, now));
    await prisma.$transaction(tx => prepareXJob(tx, workspaceId, articleId, versionId, now));
    expect(await prisma.publishJob.count({ where: { workspaceId, channel: 'X' } })).toBe(1);
    expect(await makeReadyXJobs(new Date(now.getTime() + 2000), workspaceId)).toBe(0);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: false } });
    expect(await makeReadyXJobs(now, workspaceId)).toBe(0);
    expect(await makeReadyXJobs(new Date(now.getTime() + 2000), workspaceId)).toBe(1);
    const job = await prisma.publishJob.findFirstOrThrow({ where: { workspaceId, channel: 'X' }, include: { handoff: true } });
    expect(job.state).toBe('READY'); expect(job.handoff?.status).toBe('READY');
    expect(job.captionSnapshot).toBe('Sentetik başlık'); expect(job.urlSnapshot).toBe('https://example.com/synthetic');
  });
  it('persists quiet-hour and daily quota deferrals and rechecks changed settings', async () => {
    const id = randomUUID(); const revisionId = randomUUID();
    const now = new Date('2026-12-07T21:00:00Z');
    await prisma.article.create({ data: { id, workspaceId, sourceId, canonicalUrl: 'https://example.com/quota', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: revisionId, workspaceId, articleId: id, revision: 1, title: 'İkinci haber', bodyText: 'İçerik.', bodySanitizedHtml: '<p>İçerik.</p>', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id }, data: { currentVersionId: revisionId } });
    await prisma.$transaction(tx => prepareXJob(tx, workspaceId, id, revisionId, new Date(now.getTime() - 2000)));
    const job = await prisma.publishJob.findFirstOrThrow({ where: { workspaceId, articleId: id, channel: 'X' } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { quietHours: { X: { enabled: true, weekdays: [1], start: '23:00', end: '07:00', bypassBreaking: false } } } } });
    expect(await makeReadyXJobs(now, workspaceId)).toBe(0);
    let current = await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(current.lastErrorCode).toBe('QUIET_HOURS'); expect(current.runAt.toISOString()).toBe('2026-12-08T04:00:00.000Z');
    await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: {} } });
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'X' } }, data: { maxDaily: 1 } });
    await prisma.publishJob.update({ where: { id: job.id }, data: { runAt: now } });
    expect(await makeReadyXJobs(now, workspaceId)).toBe(0);
    current = await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(current.lastErrorCode).toBe('DAILY_LIMIT'); expect(current.runAt.toISOString()).toBe('2026-12-08T21:00:00.000Z');
    await prisma.publishJob.update({ where: { id: job.id }, data: { runAt: now } });
    expect(await makeReadyXJobs(now, workspaceId)).toBe(0);
    expect(await prisma.notification.count({ where: { workspaceId, userId, type: 'DAILY_LIMIT' } })).toBe(1);
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'X' } }, data: { maxDaily: 2 } });
    await prisma.publishJob.update({ where: { id: job.id }, data: { runAt: now } });
    expect(await makeReadyXJobs(now, workspaceId)).toBe(1);
    current = await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(current.state).toBe('READY'); expect(current.lastErrorCode).toBeNull();
  });
  it('renders an explicitly authorized static Story and schedules the approved PNG', async () => {
    await expect(prisma.$transaction(tx => prepareStoryJob(tx, workspaceId, articleId, versionId, new Date(), false))).rejects.toThrow('IMAGE_RIGHTS_NOT_CONFIRMED');
    const body = await readFile(new URL('../../../fixtures/worker-synthetic.png', import.meta.url));
    mocked.safeFetch.mockResolvedValue({ status: 200, headers: { 'content-type': 'image/png' }, body, url: 'https://example.com/synthetic.png' });
    await prisma.$transaction(tx => prepareStoryJob(tx, workspaceId, articleId, versionId, new Date(), true));
    await processStoryOutbox(`test-${workspaceId}`, workspaceId);
    const job = await prisma.publishJob.findFirstOrThrow({ where: { workspaceId, channel: 'INSTAGRAM_STORY' }, include: { asset: true } });
    expect(job.state).toBe('APPROVAL'); expect(job.asset?.mime).toBe('image/png');
    expect(job.asset).toMatchObject({ kind: 'STORY_PNG', width: 1080, height: 1920, durationMs: null });
    expect((job.policySnapshot as { fallback: boolean }).fallback).toBe(true);
    const png = await readFile(join(mediaRoot, ...job.asset!.storageKey.split('/')));
    expect(png.length).toBe(Number(job.asset!.bytes));
    expect(createHash('sha256').update(png).digest('hex')).toBe(job.asset!.sha256);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(await prisma.mediaAsset.count({ where: { workspaceId, kind: 'STORY_MP4' } })).toBe(0);
    expect(mocked.safeFetch).toHaveBeenCalledTimes(1);
    const now = new Date();
    await prisma.approval.create({ data: { jobId: job.id, articleVersionId: versionId, captionHash: createHash('sha256').update(job.captionSnapshot).digest('hex'), assetFingerprint: job.asset!.sha256, decision: 'APPROVE', actorId: randomUUID() } });
    await prisma.publishJob.update({ where: { id: job.id }, data: { state: 'SCHEDULED', approvedAt: now, approvedBy: randomUUID(), runAt: new Date(now.getTime() + 60_000), revision: { increment: 1 } } });
    expect(await makeReadyStoryJobs(now, workspaceId)).toBe(0);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: true } });
    expect(await makeReadyStoryJobs(new Date(now.getTime() + 61_000), workspaceId)).toBe(0);
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: false } });
    expect(await makeReadyStoryJobs(new Date(now.getTime() + 61_000), workspaceId)).toBe(1);
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('READY');
  }, 180_000);
  it('prepares two distinct real JPEG assets while preserving channel captions and requiring review', async () => {
    const body = await readFile(new URL('../../../fixtures/worker-synthetic.png', import.meta.url));
    mocked.safeFetch.mockReset().mockResolvedValue({ status: 200, headers: { 'content-type': 'image/png' }, body, url: 'https://example.com/synthetic.png' });
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, articleId, versionId, 'INSTAGRAM_FEED', new Date(), true));
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, articleId, versionId, 'FACEBOOK', new Date(), true));
    await processPhotoOutbox(`test-${workspaceId}`, workspaceId);
    await processPhotoOutbox(`test-${workspaceId}`, workspaceId);
    const jobs = await prisma.publishJob.findMany({ where: { workspaceId, channel: { in: ['INSTAGRAM_FEED', 'FACEBOOK'] } }, include: { asset: true } });
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job.state).toBe('REVIEW'); expect(job.asset?.kind).toBe('FEED_JPEG'); expect(job.asset?.mime).toBe('image/jpeg');
      const image = await readFile(join(mediaRoot, ...job.asset!.storageKey.split('/')));
      expect(image.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(createHash('sha256').update(image).digest('hex')).toBe(job.asset!.sha256);
      expect(job.captionSnapshot).toContain('Sentetik haber içeriği.');
      if (job.channel === 'INSTAGRAM_FEED') expect(job.captionSnapshot).toBe('Sentetik haber içeriği.');
      if (job.channel === 'FACEBOOK') expect(job.captionSnapshot).toContain('https://example.com/synthetic');
    }
  }, 60_000);
  it('does not render or publish a photograph without rights confirmation', async () => {
    const id = randomUUID(); const revisionId = randomUUID();
    await prisma.article.create({ data: { id, workspaceId, sourceId, canonicalUrl: 'https://example.com/unconfirmed', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: revisionId, workspaceId, articleId: id, revision: 1, title: 'Sentetik ikinci', bodyText: 'İlk cümle. '.repeat(300), bodySanitizedHtml: '<p>İlk cümle.</p>', leadImageUrl: 'https://example.com/synthetic.png', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id }, data: { currentVersionId: revisionId } });
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, id, revisionId, 'INSTAGRAM_FEED', new Date(), false));
    const job = await prisma.publishJob.findFirstOrThrow({ where: { articleId: id, channel: 'INSTAGRAM_FEED' } });
    expect(job.state).toBe('REVIEW'); expect(job.assetId).toBeNull();
    expect((job.policySnapshot as { qualityReasons: string[] }).qualityReasons).toContain('IMAGE_RIGHTS_NOT_CONFIRMED');
    expect((job.policySnapshot as { shortened: boolean }).shortened).toBe(true); expect(job.captionSnapshot.length).toBeLessThanOrEqual(2200);
    expect(await prisma.outbox.count({ where: { entityId: job.id, topic: 'photo.render' } })).toBe(0);
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, id, revisionId, 'INSTAGRAM_FEED', new Date(), true));
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('PREPARING');
    expect(await prisma.publishJob.count({ where: { articleId: id, channel: 'INSTAGRAM_FEED' } })).toBe(1);
    expect(await prisma.outbox.count({ where: { entityId: job.id, topic: 'photo.render' } })).toBe(1);
  });
  it('explicitly switches PHOTO to LINK and back, reusing the verified photo without a duplicate asset', async () => {
    const original = await prisma.publishJob.findFirstOrThrow({ where: { workspaceId, articleId, channel: 'FACEBOOK' } });
    expect(original.state).toBe('REVIEW'); expect(original.assetId).not.toBeNull();
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { textOptions: { postType: 'LINK', includeHeadline: true } } });
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, articleId, versionId, new Date(), true));
    const link = await prisma.publishJob.findUniqueOrThrow({ where: { id: original.id } });
    expect(link.state).toBe('REVIEW'); expect(link.assetId).toBeNull(); expect((link.policySnapshot as { postType: string }).postType).toBe('LINK');
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { textOptions: { postType: 'PHOTO', includeLink: true } } });
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, articleId, versionId, 'FACEBOOK', new Date(), true));
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: original.id } })).state).toBe('PREPARING');
    await processRenderFor(original.id);
    const restored = await prisma.publishJob.findUniqueOrThrow({ where: { id: original.id } });
    expect(restored.state).toBe('REVIEW'); expect(restored.assetId).toBe(original.assetId);
    expect(await prisma.mediaAsset.count({ where: { workspaceId, id: original.assetId! } })).toBe(1);
    expect(await prisma.auditEvent.count({ where: { workspaceId, entityId: original.id, action: { in: ['FACEBOOK_FORMAT_CHANGED_TO_LINK', 'FACEBOOK_FORMAT_CHANGED_TO_PHOTO'] } } })).toBe(2);
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, articleId, versionId, 'FACEBOOK', new Date(), true));
    expect(await prisma.outbox.count({ where: { entityId: original.id, topic: 'photo.render' } })).toBe(2);
  }, 60_000);
  it('approves and opens a JPEG feed handoff without an automatic publication attempt', async () => {
    const id = randomUUID(), revisionId = randomUUID();
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: false, settings: {} } });
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'INSTAGRAM_FEED' } }, data: { enabled: true, mode: 'ASSISTED', accountId: null, textOptions: {}, delaySeconds: 0 } });
    await prisma.article.create({ data: { id, workspaceId, sourceId, canonicalUrl: 'https://example.com/assisted-feed', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: revisionId, workspaceId, articleId: id, revision: 1, title: 'Haber', bodyText: 'Kaynak haber açıklaması.', bodySanitizedHtml: '<p>Kaynak haber açıklaması.</p>', leadImageUrl: 'https://example.com/synthetic.png', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id }, data: { currentVersionId: revisionId } });
    const body = await readFile(new URL('../../../fixtures/worker-synthetic.png', import.meta.url));
    mocked.safeFetch.mockReset().mockResolvedValue({ status: 200, headers: { 'content-type': 'image/png' }, body, url: 'https://example.com/synthetic.png' });
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, id, revisionId, 'INSTAGRAM_FEED', new Date(Date.now() - 60_000), true));
    const pending = await prisma.publishJob.findFirstOrThrow({ where: { articleId: id } });
    await processRenderFor(pending.id);
    const job = await prisma.publishJob.findUniqueOrThrow({ where: { id: pending.id }, include: { article: true, articleVersion: true, asset: true } });
    expect(job.state).toBe('REVIEW'); expect(job.asset?.kind).toBe('FEED_JPEG');
    await approveJob(workspaceId, userId, job.id, { revision: job.revision, snapshotHash: jobSnapshotHash(job), decision: 'APPROVE' });
    expect(await makeReadyStoryJobs(new Date(), workspaceId)).toBe(1);
    const handoff = await openHandoff(workspaceId, userId, job.id);
    expect(handoff.caption).toBe('Kaynak haber açıklaması.'); expect(handoff.media?.mime).toBe('image/jpeg');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('OPENED');
    expect(await prisma.publishAttempt.count({ where: { jobId: job.id } })).toBe(0);
    await confirmHandoff(workspaceId, userId, job.id, randomUUID(), false);
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).state).toBe('READY');
  }, 60_000);
  it('never reuses or removes a cached JPEG whose bytes no longer match', async () => {
    const original = await prisma.publishJob.findFirstOrThrow({ where: { workspaceId, articleId, channel: 'FACEBOOK' }, include: { asset: true } });
    const asset = original.asset!; const path = join(mediaRoot, ...asset.storageKey.split('/'));
    const changedBytes = Buffer.alloc(Number(asset.bytes), 0xaa); await writeFile(path, changedBytes);
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { textOptions: { postType: 'LINK' } } });
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, articleId, versionId, new Date(), true));
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { textOptions: { postType: 'PHOTO' } } });
    await prisma.$transaction(tx => preparePhotoJob(tx, workspaceId, articleId, versionId, 'FACEBOOK', new Date(), true));
    await processRenderFor(original.id);
    const job = await prisma.publishJob.findUniqueOrThrow({ where: { id: original.id } });
    expect(job.state).toBe('REVIEW'); expect(job.assetId).toBeNull(); expect(job.lastErrorCode).toBe('CACHED_MEDIA_INVALID');
    expect(await readFile(path)).toEqual(changedBytes);
  }, 60_000);
});
