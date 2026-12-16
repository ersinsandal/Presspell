import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import { prisma } from '@presspell/db';
import { isolatedIntegrationDatabase } from './integration-safety';
import { saveSpellSettings, rotateSpellWebhook, readSpellSettings } from '../../web/lib/spell-settings';
import { acceptSpellWebhook } from '../../web/lib/spell-webhook';
import { processSpellApprovals } from '../src/auto-approval';
import { saveMetaAppSettings, getMetaAppSettings, metaSharingAppId } from '../../web/lib/meta-app-settings';
import { saveGeminiProvider, providerSettings } from '../../web/lib/caption-provider-settings';
import { loadCaptionProviderConfig } from '../../../packages/db/src/caption-config';

const suite = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
suite('Spell durable authorization and signed ingress', () => {
  const workspaceId = randomUUID(), userId = randomUUID(), sourceId = randomUUID();
  const articleId = randomUUID(), versionId = randomUUID();
  let key = '';
  function request(eventId: string, url = 'https://example.com/news', secret = key) {
    const body = JSON.stringify({ eventId, sourceId, url });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = 'sha256=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
    return new Request('https://presspell.example/api/hooks/spell/' + workspaceId, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Presspell-Timestamp': timestamp, 'X-Presspell-Signature': signature } });
  }
  beforeAll(async () => {
    await prisma.workspace.create({ data: { id: workspaceId, slug: 'spell-' + workspaceId, displayName: 'Synthetic Spell', allowedArticleHosts: ['example.com'], masterPaused: true, liveEnabled: false } });
    await prisma.user.create({ data: { id: userId, email: userId + '@example.invalid', passwordHash: 'unused', displayName: 'Test owner' } });
    await prisma.membership.create({ data: { workspaceId, userId, role: 'OWNER' } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Synthetic news', siteBase: 'https://example.com', state: 'ACTIVE' } });
    const settings = await readSpellSettings(workspaceId);
    await saveSpellSettings(workspaceId, userId, { revision: settings.revision, enabled: true, sourceRights: [sourceId], rightsConfirmed: true });
    key = (await rotateSpellWebhook(workspaceId, userId)).secret;
    await prisma.channelConfig.create({ data: { workspaceId, channel: 'X', mode: 'ASSISTED', enabled: true, delaySeconds: 0 } });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: 'https://example.com/news', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Synthetic headline', bodyText: 'Synthetic body.', bodySanitizedHtml: '<p>Synthetic body.</p>', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
  });
  afterAll(async () => {
    await prisma.handoff.deleteMany({ where: { job: { workspaceId } } });
    await prisma.approval.deleteMany({ where: { job: { workspaceId } } });
    await prisma.auditEvent.deleteMany({ where: { workspaceId } });
    await prisma.outbox.deleteMany({ where: { workspaceId } });
    await prisma.notification.deleteMany({ where: { workspaceId } });
    await prisma.publishJob.deleteMany({ where: { workspaceId } });
    await prisma.articleVersion.deleteMany({ where: { workspaceId } });
    await prisma.article.deleteMany({ where: { workspaceId } });
    await prisma.channelConfig.deleteMany({ where: { workspaceId } });
    await prisma.secret.deleteMany({ where: { workspaceId } });
    await prisma.source.deleteMany({ where: { workspaceId } });
    await prisma.membership.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });
  it('persists one event for concurrent retries and rejects conflicting payloads', async () => {
    const receipts = await Promise.all([acceptSpellWebhook(request('article-event-1'), workspaceId), acceptSpellWebhook(request('article-event-1'), workspaceId)]);
    expect(new Set(receipts.map(r => r.queuedId)).size).toBe(1);
    expect(receipts.filter(r => r.duplicate)).toHaveLength(1);
    expect(await prisma.outbox.count({ where: { workspaceId } })).toBe(1);
    await expect(acceptSpellWebhook(request('article-event-1', 'https://example.com/other'), workspaceId)).rejects.toMatchObject({ code: 'EVENT_CONFLICT' });
    await expect(acceptSpellWebhook(request('article-event-2', 'https://elsewhere.example/news'), workspaceId)).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
  });
  it('rejects forged requests, rotated keys, and disabled source authority', async () => {
    await expect(acceptSpellWebhook(request('article-event-3', undefined, 'wrong'), workspaceId)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
    const oldKey = key;
    key = (await rotateSpellWebhook(workspaceId, userId)).secret;
    await expect(acceptSpellWebhook(request('article-event-3', undefined, oldKey), workspaceId)).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
    let settings = await readSpellSettings(workspaceId);
    await saveSpellSettings(workspaceId, userId, { revision: settings.revision, enabled: false, sourceRights: [sourceId], rightsConfirmed: true });
    await expect(acceptSpellWebhook(request('article-event-3'), workspaceId)).rejects.toMatchObject({ code: 'SPELL_DISABLED' });
    settings = await readSpellSettings(workspaceId);
    await saveSpellSettings(workspaceId, userId, { revision: settings.revision, enabled: true, sourceRights: [sourceId], rightsConfirmed: true });
  });
  it('stores workspace provider secrets encrypted and passes only public Meta identity to sharing', async () => {
    await saveMetaAppSettings(userId, workspaceId, { appId: '123456', appSecret: 'synthetic-meta-secret', version: 'v27.0' });
    expect(await metaSharingAppId(workspaceId)).toBe('123456');
    expect(JSON.stringify(await getMetaAppSettings(userId, workspaceId))).not.toContain('synthetic-meta-secret');
    await saveGeminiProvider(workspaceId, userId, { apiKey: 'synthetic-gemini-key-123456', model: 'gemini-2.5-flash-lite', freeTierConfirmed: true });
    expect(await loadCaptionProviderConfig(workspaceId)).toMatchObject({ provider: 'gemini_free', key: 'synthetic-gemini-key-123456' });
    expect(JSON.stringify(await providerSettings(workspaceId))).not.toContain('synthetic-gemini-key-123456');
    const rows = await prisma.secret.findMany({ where: { workspaceId } });
    expect(rows.every(row => !Buffer.from(row.cipherText).toString('utf8').includes('synthetic-'))).toBe(true);
  });
  it('approves owned new work once without publishing and rechecks revoked membership', async () => {
    const job = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'X', accountKey: 'handoff', modeSnapshot: 'ASSISTED', state: 'APPROVAL', runAt: new Date(), idempotencyKey: randomUUID(), captionSnapshot: 'Synthetic headline', urlSnapshot: 'https://example.com/news', policySnapshot: { qualityReasons: [] }, updatedAt: new Date(Date.now() - 10000) } });
    await processSpellApprovals('test');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).approvedBy).toBe(userId);
    await processSpellApprovals('test');
    expect(await prisma.approval.count({ where: { jobId: job.id } })).toBe(1);
    expect(await prisma.publishAttempt.count({ where: { jobId: job.id } })).toBe(0);
    await prisma.publishJob.update({ where: { id: job.id }, data: { state: 'APPROVAL', approvedAt: null, approvedBy: null, updatedAt: new Date(Date.now() - 10000) } });
    await prisma.membership.update({ where: { workspaceId_userId: { workspaceId, userId } }, data: { role: 'VIEWER' } });
    await expect(saveMetaAppSettings(userId, workspaceId, { appId: '123456', appSecret: 'synthetic-secret', version: 'v27.0' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(saveGeminiProvider(workspaceId, userId, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await processSpellApprovals('test');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).lastErrorCode).toBe('SPELL_AUTHORITY_CHANGED');
    expect(await prisma.approval.count({ where: { jobId: job.id } })).toBe(1);
  });
});
