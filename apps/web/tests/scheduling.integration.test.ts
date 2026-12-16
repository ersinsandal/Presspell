import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { prisma } from '@presspell/db';
import { GET, PATCH } from '../app/api/v1/[...path]/route';

const enabled = process.env.PRESSPELL_INTEGRATION_DB === '1';
if (enabled) {
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/presspell_integration_20261208') throw new Error('Isolated integration database required');
}
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });
describe.skipIf(!enabled)('isolated channel scheduling API', () => {
  const workspaceId = randomUUID(); const userId = randomUUID(); const sourceId = randomUUID(); const articleId = randomUUID(); const versionId = randomUUID(); const jobId = randomUUID();
  const token = randomUUID(); const base = 'http://localhost:3000'; const path = ['workspaces', workspaceId, 'channels'];
  const request = (method: string, body?: unknown) => new NextRequest(`${base}/api/v1/${path.join('/')}`, { method, headers: { origin: base, cookie: `presspell_session=${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  beforeAll(async () => {
    process.env.APP_BASE_URL = base;
    await prisma.workspace.create({ data: { id: workspaceId, slug: `schedule-${workspaceId}`, displayName: 'Sentetik', allowedArticleHosts: ['example.com'], allowedMediaHosts: [], settings: { preserved: true } } });
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.invalid`, displayName: 'Sentetik', passwordHash: 'unused' } });
    await prisma.membership.create({ data: { workspaceId, userId, role: 'OWNER' } });
    await prisma.session.create({ data: { userId, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.channelConfig.create({ data: { workspaceId, channel: 'X', mode: 'ASSISTED', enabled: true } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Sentetik', siteBase: 'https://example.com' } });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: 'https://example.com/schedule', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Test', bodyText: 'Test', bodySanitizedHtml: '<p>Test</p>', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
    await prisma.publishJob.create({ data: { id: jobId, workspaceId, articleId, articleVersionId: versionId, channel: 'X', modeSnapshot: 'ASSISTED', policySnapshot: {}, state: 'SCHEDULED', runAt: new Date(Date.now() + 86_400_000), lastErrorCode: 'QUIET_HOURS', idempotencyKey: randomUUID(), captionSnapshot: 'Test', urlSnapshot: 'https://example.com/schedule' } });
  });
  afterAll(async () => {
    await prisma.$transaction(async tx => {
      await tx.notification.deleteMany({ where: { workspaceId } }); await tx.auditEvent.deleteMany({ where: { workspaceId } });
      await tx.publishJob.deleteMany({ where: { workspaceId } }); await tx.articleVersion.deleteMany({ where: { workspaceId } }); await tx.article.deleteMany({ where: { workspaceId } });
      await tx.source.deleteMany({ where: { workspaceId } }); await tx.channelConfig.deleteMany({ where: { workspaceId } });
      await tx.session.deleteMany({ where: { userId } }); await tx.membership.deleteMany({ where: { workspaceId } }); await tx.workspace.deleteMany({ where: { id: workspaceId } }); await tx.user.deleteMany({ where: { id: userId } });
    });
    await prisma.$disconnect();
  });
  it('persists settings, requeues deferred work, validates updates and preserves unrelated settings', async () => {
    const quietHours = { enabled: true, weekdays: [1, 2, 3], start: '23:00', end: '07:00', bypassBreaking: false };
    const response = await PATCH(request('PATCH', { revision: 1, channel: 'X', enabled: true, delaySeconds: 60, maxDaily: 3, quietHours }), context(path));
    expect(response.status).toBe(200);
    const loaded = (await (await GET(request('GET'), context(path))).json()).data;
    expect(loaded.quietHours.X).toEqual(quietHours); expect(loaded.channels[0].maxDaily).toBe(3); expect(loaded.timezone).toBe('Europe/Istanbul');
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).settings).toMatchObject({ preserved: true });
    const job = await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.lastErrorCode).toBeNull(); expect(job.runAt.getTime()).toBeLessThan(Date.now() + 5_000);
    const invalid = await PATCH(request('PATCH', { revision: 2, channel: 'X', enabled: true, delaySeconds: 60, maxDaily: 0, quietHours }), context(path));
    expect(invalid.status).toBe(400);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).settingsVersion).toBe(2);
  });
});
