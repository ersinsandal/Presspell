import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prisma } from '@presspell/db';
const sources = vi.hoisted(() => ({ safeFetch: vi.fn(), fetchArticle: vi.fn() }));
vi.mock('@presspell/sources', async importOriginal => ({ ...await importOriginal<typeof import('@presspell/sources')>(), ...sources }));
import { GET, POST, PATCH, DELETE } from '../app/api/v1/[...path]/route';
import { studioGet, studioPost } from '../lib/studio-api';
import { processStudioPreviews } from '../../worker/src/studio';
import { prepareFacebookLinkJob } from '../../worker/src/link';
import { processCorrections } from '../../worker/src/corrections';
import { STUDIO_PRESETS } from '../../../packages/media/src/studio-settings';

const enabled = process.env.PRESSPELL_INTEGRATION_DB === '1';
if (enabled) {
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/presspell_integration_20261208') throw new Error('Tests require the isolated local presspell_integration_20261208 database.');
}
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });
const base = 'http://localhost:3000';
let cookie = ''; let workspaceId = ''; let jobId = ''; let userId = ''; let articleId = ''; let versionId = '';
function request(path: string[], method = 'GET', body?: unknown, key?: string) {
  return new NextRequest(`${base}/api/v1/${path.join('/')}`, { method, headers: { origin: base, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(key ? { 'idempotency-key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
describe.skipIf(!enabled)('real PostgreSQL API and handoff', () => {
  beforeAll(async () => {
    process.env.APP_BASE_URL = base; process.env.BOOTSTRAP_TOKEN = 'test-bootstrap-token-12345678901234567890';
    const setup = await POST(request(['setup'], 'POST', { bootstrapToken: process.env.BOOTSTRAP_TOKEN, email: 'integration@example.invalid', password: 'temporary test password 123', displayName: 'Test' }), context(['setup']));
    expect([201, 409]).toContain(setup.status);
    const login = await POST(request(['auth', 'login'], 'POST', { email: 'integration@example.invalid', password: 'temporary test password 123' }), context(['auth', 'login']));
    expect(login.status).toBe(200);
    const token = /presspell_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '')?.[1]; expect(token).toBeTruthy(); cookie = `presspell_session=${token}`;
    const me = await GET(request(['me']), context(['me']));
    const identity = await me.json(); workspaceId = identity.data.workspaces[0].id; userId = identity.data.user.id;
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } });
    const unique = randomUUID();
    const article = await prisma.article.create({ data: { workspaceId, sourceId: source.id, canonicalUrl: `https://www.mansetalanya.com/synthetic-${unique}`, canonicalUrlHash: `integration-${unique}`, discoveryMode: 'MANUAL' } });
    articleId = article.id;
    const version = await prisma.articleVersion.create({ data: { workspaceId, articleId: article.id, revision: 1, title: 'Test haber başlığı', bodyText: 'Test metni', bodySanitizedHtml: '<p>Test metni</p>', contentHash: 'integration-content', qualityStatus: 'READY', qualityReasons: [] } });
    versionId = version.id;
    await prisma.article.update({ where: { id: article.id }, data: { currentVersionId: version.id } });
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: true } });
    const job = await prisma.publishJob.create({ data: { workspaceId, articleId: article.id, articleVersionId: version.id, channel: 'X', accountKey: 'handoff', modeSnapshot: 'ASSISTED', policySnapshot: {}, state: 'READY', runAt: new Date(Date.now() - 1000), idempotencyKey: `integration-x-${unique}`, captionSnapshot: version.title, urlSnapshot: article.canonicalUrl } }); jobId = job.id;
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'X' } }, data: { enabled: true, mode: 'ASSISTED' } });
  });
  afterAll(async () => { await prisma.$disconnect(); });
  it('restricts Telegram credentials to administrators and redacts the bot token', async () => {
    const oldKey = process.env.TOKEN_ENCRYPTION_KEY;
    process.env.TOKEN_ENCRYPTION_KEY = '31'.repeat(32);
    const path = ['workspaces', workspaceId, 'connections', 'telegram'];
    const token = '12345678:' + 'x'.repeat(35);
    try {
      const response = await POST(request(path, 'POST', { token, chatId: '@test_channel', enabled: true }), context(path));
      expect(response.status).toBe(200);
      const settings = await GET(request(path), context(path));
      expect(settings.status).toBe(200);
      const data = await settings.json();
      expect(data.data).toMatchObject({ configured: true, chatId: '@test_channel', enabled: true });
      expect(JSON.stringify(data)).not.toContain(token);
      const importPath = ['workspaces', workspaceId, 'articles', 'import'];
      const importUrl = `https://www.mansetalanya.com/telegram-${randomUUID()}`;
      const queued = await POST(request(importPath, 'POST', { urls: [importUrl], action: 'PREPARE', channels: ['TELEGRAM'] }, randomUUID()), context(importPath));
      expect(queued.status).toBe(202);
      const event = await prisma.outbox.findFirstOrThrow({ where: { workspaceId, topic: 'article.fetch', payload: { path: ['url'], equals: importUrl } } });
      expect(event.payload).toMatchObject({ action: 'PREPARE', channels: ['TELEGRAM'] });
      await prisma.outbox.delete({ where: { id: event.id } });
      const saved = await prisma.secret.findFirstOrThrow({ where: { workspaceId, kind: 'TELEGRAM_CHANNEL' } });
      expect(Buffer.from(saved.cipherText).includes(Buffer.from(token))).toBe(false);
      const foreign = ['workspaces', randomUUID(), 'connections', 'telegram'];
      expect((await GET(request(foreign), context(foreign))).status).toBe(404);
      await prisma.membership.update({ where: { workspaceId_userId: { workspaceId, userId } }, data: { role: 'VIEWER' } });
      expect((await GET(request(path), context(path))).status).toBe(403);
      expect((await POST(request(path, 'POST', { token, chatId: '@test_channel', enabled: true }), context(path))).status).toBe(403);
    } finally {
      await prisma.membership.update({ where: { workspaceId_userId: { workspaceId, userId } }, data: { role: 'OWNER' } });
      await prisma.secret.deleteMany({ where: { workspaceId, kind: 'TELEGRAM_CHANNEL' } });
      if (oldKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY; else process.env.TOKEN_ENCRYPTION_KEY = oldKey;
    }
  });
  it('pages notification history by immutable timestamp and id even when read state changes', async () => {
    const ids: string[] = Array.from({ length: 35 }, () => randomUUID()); const stamp = new Date('2090-01-01T00:00:00.000Z');
    await prisma.notification.createMany({ data: ids.map(id => ({ id, workspaceId, userId, type: 'TEST', title: 'Sentetik bildirim', safeBody: 'Test', dedupeKey: `page-${id}`, createdAt: stamp })) });
    const path = ['workspaces', workspaceId, 'notifications'];
    try {
      const first = await GET(new NextRequest(`${base}/api/v1/${path.join('/')}?limit=20`, { headers: { cookie } }), context(path)); expect(first.status).toBe(200); const page1 = (await first.json()).data;
      expect(page1.items).toHaveLength(20); expect(page1.nextCursor).toBeTruthy();
      const readPath = [...path, page1.items[0].id, 'read']; expect((await POST(request(readPath, 'POST', {}), context(readPath))).status).toBe(200);
      const second = await GET(new NextRequest(`${base}/api/v1/${path.join('/')}?limit=20&cursor=${page1.nextCursor}`, { headers: { cookie } }), context(path)); expect(second.status).toBe(200); const page2 = (await second.json()).data;
      const combined = [...page1.items, ...page2.items].filter((item: { id: string }) => ids.includes(item.id)).map((item: { id: string }) => item.id);
      expect(new Set(combined).size).toBe(35); expect(combined).toHaveLength(35);
      const bad = await GET(new NextRequest(`${base}/api/v1/${path.join('/')}?cursor=${randomUUID()}`, { headers: { cookie } }), context(path)); expect(bad.status).toBe(400);
    } finally { await prisma.notification.deleteMany({ where: { workspaceId, userId, id: { in: ids } } }); }
  });
  it('audits both CSV exports and counts in-flight and opened jobs as pending', async () => {
    for (const [name, action] of [['analytics/export', 'ANALYTICS_CSV_EXPORTED'], ['audit/export', 'AUDIT_CSV_EXPORTED']] as const) {
      const path = ['workspaces', workspaceId, ...name.split('/')]; const before = await prisma.auditEvent.count({ where: { workspaceId, actorId: userId, action } });
      const response = await GET(request(path), context(path)); expect(response.status).toBe(200); expect(response.headers.get('content-type')).toContain('text/csv');
      expect(await prisma.auditEvent.count({ where: { workspaceId, actorId: userId, action } })).toBe(before + 1);
    }
    const key = randomUUID();
    await prisma.publishJob.createMany({ data: (['PUBLISHING', 'OPENED'] as const).map(state => ({ workspaceId, articleId, articleVersionId: versionId, channel: state === 'OPENED' ? 'X' as const : 'FACEBOOK' as const, accountKey: `pending-${state}-${key}`, modeSnapshot: state === 'OPENED' ? 'ASSISTED' as const : 'AUTO' as const, policySnapshot: {}, state, runAt: new Date(), idempotencyKey: `pending-${state}-${key}`, captionSnapshot: 'test', urlSnapshot: 'https://www.mansetalanya.com/test' })) });
    const path = ['workspaces', workspaceId, 'dashboard']; const data = (await (await GET(request(path), context(path))).json()).data;
    const expected = await prisma.publishJob.count({ where: { workspaceId, state: { in: ['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'PUBLISHING', 'READY', 'OPENED', 'RETRY', 'PAUSED'] } } });
    expect(data.pending).toBe(expected);
  });
  it('delivers durable notifications to the right recipient and marks them read without changing jobs', async () => {
    const root = ['workspaces', workspaceId, 'notifications'];
    const decision = await prisma.notification.findFirstOrThrow({ where: { workspaceId, userId, jobId, type: 'X_READY' } });
    const incoming = await GET(request(root), context(root));
    expect(incoming.status).toBe(200);
    expect((await incoming.json()).data.items).toContainEqual(expect.objectContaining({ id: decision.id, readAt: null }));
    const inboxPath = ['workspaces', workspaceId, 'inbox'];
    const inbox = await GET(request(inboxPath), context(inboxPath));
    expect((await inbox.json()).meta.unreadNotifications).toBeGreaterThanOrEqual(1);
    const mark = [...root, decision.id, 'read'];
    expect((await POST(request(mark, 'POST'), context(mark))).status).toBe(200);
    expect((await POST(request(mark, 'POST'), context(mark))).status).toBe(200);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: decision.id } })).readAt).toBeInstanceOf(Date);
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } })).state).toBe('READY');

    const other = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid`, displayName: 'Test alıcısı', passwordHash: 'unused-in-this-test' } });
    try {
      const privateItem = await prisma.notification.create({ data: { userId: other.id, workspaceId, jobId, type: 'TEST', title: 'Diğer alıcı', safeBody: 'Özel', dedupeKey: randomUUID() } });
      const privatePath = [...root, privateItem.id, 'read'];
      expect((await POST(request(privatePath, 'POST'), context(privatePath))).status).toBe(404);
      const all = [...root, 'read-all'];
      expect((await POST(request(all, 'POST'), context(all))).status).toBe(200);
      expect((await prisma.notification.findUniqueOrThrow({ where: { id: privateItem.id } })).readAt).toBeNull();
    } finally {
      await prisma.notification.deleteMany({ where: { userId: other.id } });
      await prisma.user.delete({ where: { id: other.id } });
    }
  });
  it('alerts once when an enabled feed crosses the repeated failure threshold', async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } });
    const feed = await prisma.feed.create({ data: { workspaceId, sourceId: source.id, url: 'https://www.mansetalanya.com/synthetic-notifications.xml', active: true, failures: 2 } });
    try {
      const now = new Date();
      await prisma.feed.update({ where: { id: feed.id }, data: { failures: 3, lastPollAt: now } });
      await prisma.feed.update({ where: { id: feed.id }, data: { failures: 4, lastPollAt: new Date(now.getTime() + 1000) } });
      const scope = { workspaceId, userId, type: 'SOURCE_STALE', dedupeKey: { startsWith: `${workspaceId}:${feed.id}:` } };
      expect(await prisma.notification.count({ where: scope })).toBe(1);
      await prisma.feed.update({ where: { id: feed.id }, data: { failures: 0 } });
      await prisma.feed.update({ where: { id: feed.id }, data: { failures: 3, lastPollAt: new Date(now.getTime() + 2000) } });
      expect(await prisma.notification.count({ where: scope })).toBe(2);
    } finally {
      await prisma.notification.deleteMany({ where: { workspaceId, dedupeKey: { startsWith: `${workspaceId}:${feed.id}:` } } });
      await prisma.feed.delete({ where: { id: feed.id } });
    }
  });
  it('tests a news extraction on the allowed source without saving or publishing it', async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } });
    const path = ['workspaces', workspaceId, 'sources', source.id, 'test'];
    const url = 'https://www.mansetalanya.com/synthetic-source-test';
    const count = await prisma.article.count({ where: { workspaceId } });
    sources.fetchArticle.mockResolvedValueOnce({ canonicalUrl: url, title: 'Sentetik örnek', bodyText: 'Örnek gövde', bodySanitizedHtml: '<p>Örnek gövde</p>', category: 'Gündem', leadImageUrl: 'https://www.mansetalanya.com/synthetic.jpg', credit: 'Kaynak', imageCredit: null, selector: 'article', quality: 'READY', qualityReasons: [] });
    const blocked = await POST(request(path, 'POST', { url: 'https://example.invalid/a' }), context(path));
    expect(blocked.status).toBe(422);
    expect(sources.fetchArticle).not.toHaveBeenCalled();
    const response = await POST(request(path, 'POST', { url }), context(path));
    expect(response.status).toBe(200);
    const preview = (await response.json()).data;
    expect(preview).toMatchObject({ title: 'Sentetik örnek', canonicalUrl: url, characters: 'Örnek gövde'.length, selector: 'article', quality: 'READY' });
    expect(preview).not.toHaveProperty('bodySanitizedHtml');
    expect(await prisma.article.count({ where: { workspaceId } })).toBe(count);
  });
  it('validates selector previews before versioned source changes and keeps preview read-only', async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } }); const url = 'https://www.mansetalanya.com/synthetic-selectors';
    const testPath = ['workspaces', workspaceId, 'sources', source.id, 'test']; const savePath = ['workspaces', workspaceId, 'sources', source.id, 'selectors'];
    const html = `<html><head><script type="application/ld+json">{"@type":"NewsArticle","headline":"Sentetik başlık","image":"https://www.mansetalanya.com/a.jpg"}</script></head><body><h1 class="headline">Sentetik başlık</h1><div class="news"><p>${'Sentetik doğrulanmış haber gövdesi. '.repeat(7)}</p></div></body></html>`;
    const core = await import('@presspell/sources'); const profile = { title: 'h1.headline', body: '.news' };
    const extracted = core.extractArticle(html, url, ['www.mansetalanya.com'], profile);
    sources.fetchArticle.mockClear();
    const rejected = await POST(request(testPath, 'POST', { url, selectorProfile: { body: 'article:has(script)' } }), context(testPath));
    expect(rejected.status).toBe(422); expect(sources.fetchArticle).not.toHaveBeenCalled();
    sources.fetchArticle.mockResolvedValueOnce(extracted);
    const preview = await POST(request(testPath, 'POST', { url, selectorProfile: profile }), context(testPath)); expect(preview.status).toBe(200);
    expect((await preview.json()).data.selectorChecks).toHaveLength(2); expect((await prisma.source.findUniqueOrThrow({ where: { id: source.id } })).revision).toBe(source.revision);
    const missing = core.extractArticle(html, url, ['www.mansetalanya.com'], { body: '.absent' }); sources.fetchArticle.mockResolvedValueOnce(missing);
    const failed = await PATCH(request(savePath, 'PATCH', { revision: source.revision, url, selectorProfile: { body: '.absent' } }), context(savePath)); expect(failed.status).toBe(422);
    sources.fetchArticle.mockResolvedValueOnce(extracted);
    const saved = await PATCH(request(savePath, 'PATCH', { revision: source.revision, url, selectorProfile: profile }), context(savePath)); expect(saved.status).toBe(200);
    expect((await prisma.source.findUniqueOrThrow({ where: { id: source.id } })).selectorProfile).toEqual(profile);
    const stale = await PATCH(request(savePath, 'PATCH', { revision: source.revision, url, selectorProfile: profile }), context(savePath)); expect(stale.status).toBe(409);
    expect(await prisma.auditEvent.count({ where: { workspaceId, entityId: source.id, action: 'SOURCE_SELECTORS_UPDATED' } })).toBeGreaterThan(0);
    await prisma.source.update({ where: { id: source.id }, data: { selectorProfile: {}, revision: { increment: 1 } } });
  });
  it('lists the current source revision after the publication reverts its text', async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } });
    const key = randomUUID();
    const article = await prisma.article.create({ data: { sourceId: source.id, workspaceId, canonicalUrl: `https://www.mansetalanya.com/source-revert-${key}`, canonicalUrlHash: key, discoveryMode: 'RSS' } });
    try {
      const fields = { articleId: article.id, workspaceId, bodyText: 'Sentetik kaynak metni', bodySanitizedHtml: '<p>Sentetik kaynak metni</p>', qualityStatus: 'READY', qualityReasons: [] };
      const current = await prisma.articleVersion.create({ data: { ...fields, title: 'Yeniden etkin olan metin', revision: 1, contentHash: `${key}-first` } });
      await prisma.articleVersion.create({ data: { ...fields, title: 'Daha yeni ancak geçersiz metin', revision: 2, contentHash: `${key}-second` } });
      await prisma.article.update({ where: { id: article.id }, data: { currentVersionId: current.id } });
      const path = ['workspaces', workspaceId, 'articles'];
      const response = await GET(request(path), context(path));
      expect(response.status).toBe(200);
      expect((await response.json()).data.find((item: { id: string }) => item.id === article.id).versions[0]).toMatchObject({ id: current.id, title: current.title });
    } finally {
      await prisma.articleVersion.deleteMany({ where: { articleId: article.id } });
      await prisma.article.delete({ where: { id: article.id } });
    }
  });
  it('brings forward a verified RSS poll without overriding an error backoff', async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } });
    const path = ['workspaces', workspaceId, 'sources', source.id, 'poll'];
    const nextPollAt = new Date(Date.now() + 5 * 60_000);
    const sample = { workspaceId, sourceId: source.id, active: true, verifiedAt: new Date(), lastPollAt: new Date(Date.now() - 90_000), nextPollAt };
    const feed = await prisma.feed.create({ data: { ...sample, url: 'https://www.mansetalanya.com/synthetic-poll-ok.xml' } });
    const waiting = await prisma.feed.create({ data: { ...sample, url: 'https://www.mansetalanya.com/synthetic-poll-error.xml', failures: 1 } });
    try {
      await prisma.source.update({ where: { id: source.id }, data: { rssEnabled: true } });
      const response = await POST(request(path, 'POST', {}), context(path));
      expect(response.status).toBe(202);
      expect((await response.json()).data.feeds).toBe(1);
      expect((await prisma.feed.findUniqueOrThrow({ where: { id: feed.id } })).nextPollAt!.getTime()).toBeLessThan(nextPollAt.getTime());
      expect((await prisma.feed.findUniqueOrThrow({ where: { id: waiting.id } })).nextPollAt).toEqual(nextPollAt);
      expect((await POST(request(path, 'POST', {}), context(path))).status).toBe(409);
    } finally {
      await prisma.feed.deleteMany({ where: { id: { in: [feed.id, waiting.id] } } });
      await prisma.source.update({ where: { id: source.id }, data: { rssEnabled: source.rssEnabled } });
    }
  });
  it('serves only redacted diagnostics to an authenticated workspace administrator', async () => {
    const path = ['workspaces', workspaceId, 'settings', 'diagnostics'];
    const response = await GET(request(path), context(path));
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toMatchObject({ database: 'ONLINE', pageCaptureEnabled: false });
    expect(data).not.toHaveProperty('databaseUrl');
    expect(data).not.toHaveProperty('mediaRoot');
    expect((await GET(new NextRequest(`${base}/api/v1/${path.join('/')}`), context(path))).status).toBe(401);
  });
  it('enforces pause, opens only a current job, and records explicit idempotent confirmation', async () => {
    const path = ['workspaces', workspaceId, 'jobs', jobId, 'handoff', 'open'];
    expect((await POST(request(path, 'POST', {}), context(path))).status).toBe(409);
    const resumePath = ['workspaces', workspaceId, 'automation', 'resume'];
    expect((await POST(request(resumePath, 'POST', { confirmed: true }), context(resumePath))).status).toBe(200);
    const opened = await POST(request(path, 'POST', {}), context(path)); expect(opened.status).toBe(200);
    const body = await opened.json(); expect(body.data.caption).toBe('Test haber başlığı'); expect(new URL(body.data.intentUrl).host).toBe('x.com');
    expect(new URL(body.data.intentUrl).searchParams.get('url')).toBe(body.data.url);
    expect(new URL(body.data.url).searchParams.get('utm_source')).toBe(process.env.TRAFFIC_UTM_ENABLED === 'false' ? null : 'x');
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } })).state).toBe('OPENED');
    const confirmPath = ['workspaces', workspaceId, 'jobs', jobId, 'handoff', 'confirm'];
    const key = `test-confirmation-${jobId}`;
    const [first, again] = await Promise.all([
      POST(request(confirmPath, 'POST', { published: true }, key), context(confirmPath)),
      POST(request(confirmPath, 'POST', { published: true }, key), context(confirmPath)),
    ]); expect(first.status).toBe(200); expect(again.status).toBe(200); expect(await again.json()).toEqual(await first.json());
    const conflict = await POST(request(confirmPath, 'POST', { published: false }, key), context(confirmPath)); expect(conflict.status).toBe(409);
    expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: jobId } })).state).toBe('MANUAL_CONFIRMED');
    expect(await prisma.auditEvent.count({ where: { entityId: jobId, action: 'HANDOFF_CONFIRMED', actorId: userId } })).toBe(1);
  });
  it('serves a real story video and requires a matching approval before opening', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'presspell-api-test-')); const assetId = randomUUID();
    const workspaceDir = join(temp, workspaceId); const storyDir = join(workspaceDir, 'story'); const filename = join(storyDir, `${assetId}.mp4`);
    await mkdir(storyDir, { recursive: true });
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=black:s=32x32:d=1', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', filename], { timeout: 30000, windowsHide: true });
      const bytes = await readFile(filename); expect(bytes.subarray(4, 8).toString()).toBe('ftyp');
      const sha256 = createHash('sha256').update(bytes).digest('hex'); process.env.MEDIA_ROOT = temp;
      const asset = await prisma.mediaAsset.create({ data: { id: assetId, workspaceId, articleVersionId: versionId, kind: 'STORY_MP4', storageKey: `${workspaceId}/story/${assetId}.mp4`, sha256, mime: 'video/mp4', bytes: BigInt(bytes.length) } });
      const story = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'INSTAGRAM_STORY', accountKey: 'handoff', modeSnapshot: 'ASSISTED_LINK', policySnapshot: { fallback: true, rightsConfirmed: true }, state: 'APPROVAL', runAt: new Date(Date.now() - 1000), idempotencyKey: `integration-story-${assetId}`, captionSnapshot: 'Test haber başlığı', urlSnapshot: 'https://www.mansetalanya.com/synthetic-test', assetId: asset.id } });
      await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'INSTAGRAM_STORY' } }, data: { enabled: true, mode: 'ASSISTED_LINK' } });
      const detailPath = ['workspaces', workspaceId, 'jobs', story.id];
      const detail = await (await GET(request(detailPath), context(detailPath))).json(); expect(detail.data.media.sha256).toBe(sha256);
      const assetPath = ['workspaces', workspaceId, 'assets', asset.id]; const download = await GET(request(assetPath), context(assetPath));
      expect(download.status).toBe(200); expect(download.headers.get('cache-control')).toBe('no-store'); expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
      const approvePath = ['workspaces', workspaceId, 'jobs', story.id, 'approve'];
      expect((await POST(request(approvePath, 'POST', { revision: story.revision, snapshotHash: '0'.repeat(64), decision: 'APPROVE' }), context(approvePath))).status).toBe(409);
      expect((await POST(request(approvePath, 'POST', { revision: story.revision, snapshotHash: detail.data.snapshotHash, decision: 'APPROVE' }), context(approvePath))).status).toBe(200);
      const openPath = ['workspaces', workspaceId, 'jobs', story.id, 'handoff', 'open'];
      await writeFile(filename, Buffer.from('tampered'));
      expect((await POST(request(openPath, 'POST', {}), context(openPath))).status).toBe(422);
      await writeFile(filename, bytes);
      const opened = await POST(request(openPath, 'POST', {}), context(openPath)); expect(opened.status).toBe(200); expect((await opened.json()).data.media.sha256).toBe(sha256);
    } finally {
      await unlink(filename); await rmdir(storyDir); await rmdir(workspaceDir); await rmdir(temp);
    }
  });
  it('serves a verified PNG story, binds approval and keeps opening separate from publication', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'presspell-png-api-')); const assetId = randomUUID();
    const workspaceDir = join(temp, workspaceId); const storyDir = join(workspaceDir, 'story'); const filename = join(storyDir, `${assetId}.png`);
    const previousRoot = process.env.MEDIA_ROOT;
    const bytes = await readFile(join(__dirname, '../../../fixtures/worker-synthetic.png'));
    await mkdir(storyDir, { recursive: true }); await writeFile(filename, bytes); process.env.MEDIA_ROOT = temp;
    try {
      await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: false } });
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const asset = await prisma.mediaAsset.create({ data: { id: assetId, workspaceId, articleVersionId: versionId, kind: 'STORY_PNG', storageKey: `${workspaceId}/story/${assetId}.png`, sha256, mime: 'image/png', bytes: BigInt(bytes.length) } });
      const story = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'INSTAGRAM_STORY', accountKey: 'handoff', generation: 2, modeSnapshot: 'ASSISTED_LINK', policySnapshot: { fallback: true, rightsConfirmed: true }, state: 'APPROVAL', runAt: new Date(Date.now() - 1000), idempotencyKey: `integration-story-png-${assetId}`, captionSnapshot: 'Test haber başlığı', urlSnapshot: 'https://www.mansetalanya.com/synthetic-test', assetId: asset.id } });
      await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'INSTAGRAM_STORY' } }, data: { enabled: true, mode: 'ASSISTED_LINK' } });
      const detailPath = ['workspaces', workspaceId, 'jobs', story.id]; const detail = await (await GET(request(detailPath), context(detailPath))).json();
      expect(detail.data.media).toMatchObject({ mime: 'image/png', sha256, size: bytes.length });
      const assetPath = ['workspaces', workspaceId, 'assets', asset.id]; const download = await GET(request(assetPath), context(assetPath));
      expect(download.status).toBe(200); expect(download.headers.get('content-type')).toBe('image/png'); expect(download.headers.get('cache-control')).toBe('no-store');
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
      const otherWorkspacePath = ['workspaces', randomUUID(), 'assets', asset.id];
      expect((await GET(request(otherWorkspacePath), context(otherWorkspacePath))).status).toBe(404);
      const preview = await prisma.outbox.create({ data: { workspaceId, topic: 'studio.preview', entityId: asset.id, eventKey: `synthetic-png-preview:${asset.id}`, processedAt: new Date(), payload: { status: 'DONE', userId, assetId: asset.id } } });
      const studioStatus = await studioGet(new NextRequest(`${base}/api/v1/workspaces/${workspaceId}/studio?previewId=${preview.id}`, { headers: { cookie } }), workspaceId);
      expect(studioStatus.status).toBe(200); expect((await studioStatus.json()).data.media).toMatchObject({ mime: 'image/png', sha256 });
      const approve = ['workspaces', workspaceId, 'jobs', story.id, 'approve'];
      expect((await POST(request(approve, 'POST', { revision: story.revision, snapshotHash: '0'.repeat(64), decision: 'APPROVE' }), context(approve))).status).toBe(409);
      const source = await prisma.article.findUniqueOrThrow({ where: { id: articleId } }); const otherId = randomUUID();
      const other = await prisma.article.create({ data: { workspaceId, sourceId: source.sourceId, canonicalUrl: `https://www.mansetalanya.com/other-${otherId}`, canonicalUrlHash: `other-${otherId}`, discoveryMode: 'MANUAL' } });
      const otherVersion = await prisma.articleVersion.create({ data: { workspaceId, articleId: other.id, revision: 1, title: 'Başka haber', bodyText: 'Diğer', bodySanitizedHtml: '<p>Diğer</p>', contentHash: `other-${otherId}`, qualityStatus: 'READY', qualityReasons: [] } });
      try {
        await prisma.mediaAsset.update({ where: { id: asset.id }, data: { articleVersionId: otherVersion.id } });
        expect((await POST(request(approve, 'POST', { revision: story.revision, snapshotHash: detail.data.snapshotHash, decision: 'APPROVE' }), context(approve))).status).toBe(422);
      } finally {
        await prisma.mediaAsset.update({ where: { id: asset.id }, data: { articleVersionId: versionId } });
        await prisma.articleVersion.delete({ where: { id: otherVersion.id } }); await prisma.article.delete({ where: { id: other.id } });
      }
      const altered = Buffer.from(bytes); altered[altered.length - 1] = (altered[altered.length - 1] ?? 0) ^ 1;
      await writeFile(filename, altered);
      expect((await POST(request(approve, 'POST', { revision: story.revision, snapshotHash: detail.data.snapshotHash, decision: 'APPROVE' }), context(approve))).status).toBe(422);
      await writeFile(filename, bytes);
      expect((await POST(request(approve, 'POST', { revision: story.revision, snapshotHash: detail.data.snapshotHash, decision: 'APPROVE' }), context(approve))).status).toBe(200);
      const open = ['workspaces', workspaceId, 'jobs', story.id, 'handoff', 'open'];
      await writeFile(filename, altered); expect((await POST(request(open, 'POST', {}), context(open))).status).toBe(422);
      await writeFile(filename, bytes);
      const opened = await POST(request(open, 'POST', {}), context(open)); expect(opened.status).toBe(200);
      const data = (await opened.json()).data;
      expect(data).toMatchObject({ canonicalUrl: story.urlSnapshot, media: { mime: 'image/png', sha256, size: bytes.length } });
      expect(new URL(data.url).searchParams.get('utm_source')).toBe(process.env.TRAFFIC_UTM_ENABLED === 'false' ? null : 'instagram');
      expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: story.id } })).state).toBe('OPENED');
      expect(await prisma.approval.count({ where: { jobId: story.id, assetFingerprint: sha256 } })).toBe(1);
    } finally {
      if (previousRoot === undefined) delete process.env.MEDIA_ROOT; else process.env.MEDIA_ROOT = previousRoot;
      await unlink(filename); await rmdir(storyDir); await rmdir(workspaceDir); await rmdir(temp);
    }
  });
  it('serves only a verified feed JPEG in the owning workspace', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'presspell-feed-api-')); const assetId = randomUUID();
    const workspaceDir = join(temp, workspaceId); const feedDir = join(workspaceDir, 'feed'); const filename = join(feedDir, `${assetId}.jpg`);
    await mkdir(feedDir, { recursive: true });
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=red:s=64x64:d=1', '-frames:v', '1', '-c:v', 'mjpeg', filename], { timeout: 30000, windowsHide: true });
      const bytes = await readFile(filename); process.env.MEDIA_ROOT = temp;
      const asset = await prisma.mediaAsset.create({ data: { id: assetId, workspaceId, articleVersionId: versionId, kind: 'FEED_JPEG', storageKey: `${workspaceId}/feed/${assetId}.jpg`, sha256: createHash('sha256').update(bytes).digest('hex'), mime: 'image/jpeg', bytes: BigInt(bytes.length) } });
      const path = ['workspaces', workspaceId, 'assets', asset.id]; const response = await GET(request(path), context(path));
      expect(response.status).toBe(200); expect(response.headers.get('content-type')).toBe('image/jpeg'); expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    } finally { await unlink(filename); await rmdir(feedDir); await rmdir(workspaceDir); await rmdir(temp); }
  });
  it('binds photo approval to the source, permissions, selected account and verified JPEG', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'presspell-photo-approval-')); const assetId = randomUUID();
    const workspaceDir = join(temp, workspaceId); const feedDir = join(workspaceDir, 'feed'); const filename = join(feedDir, `${assetId}.jpg`);
    await mkdir(feedDir, { recursive: true });
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=red:s=64x64:d=1', '-frames:v', '1', '-c:v', 'mjpeg', filename], { timeout: 30000, windowsHide: true });
      const bytes = await readFile(filename); process.env.MEDIA_ROOT = temp; const externalId = `${Date.now()}${Math.floor(Math.random() * 100000)}`;
      const secret = await prisma.secret.create({ data: { workspaceId, kind: `META_PAGE:${externalId}`, cipherText: Buffer.from('fixture'), nonce: Buffer.alloc(12), authTag: Buffer.alloc(16), keyVersion: 1 } });
      const account = await prisma.socialAccount.create({ data: { workspaceId, externalId, accountType: 'FB_PAGE', name: 'Synthetic page', health: 'CONNECTED', verifiedAt: new Date(), encryptedTokenRef: secret.id, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] } });
      await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'FACEBOOK' } }, data: { enabled: true, mode: 'APPROVAL', accountId: account.id, textOptions: {} } });
      const asset = await prisma.mediaAsset.create({ data: { id: assetId, workspaceId, articleVersionId: versionId, kind: 'FEED_JPEG', storageKey: `${workspaceId}/feed/${assetId}.jpg`, sha256: createHash('sha256').update(bytes).digest('hex'), mime: 'image/jpeg', bytes: BigInt(bytes.length), width: 64, height: 64 } });
      const version = await prisma.articleVersion.findUniqueOrThrow({ where: { id: versionId } }); const article = await prisma.article.findUniqueOrThrow({ where: { id: articleId } });
      const job = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'FACEBOOK', accountKey: account.id, modeSnapshot: 'APPROVAL', policySnapshot: { rightsConfirmed: true, contentHash: version.contentHash, qualityReasons: [], optionsFingerprint: createHash('sha256').update('{}').digest('hex') }, state: 'REVIEW', runAt: new Date(Date.now() - 1000), idempotencyKey: `photo-approval-${assetId}`, captionSnapshot: version.bodyText, urlSnapshot: article.canonicalUrl, assetId: asset.id } });
      const detailPath = ['workspaces', workspaceId, 'jobs', job.id]; const detail = await (await GET(request(detailPath), context(detailPath))).json();
      const approve = ['workspaces', workspaceId, 'jobs', job.id, 'approve'];
      const result = await POST(request(approve, 'POST', { revision: job.revision, snapshotHash: detail.data.snapshotHash, decision: 'APPROVE' }), context(approve));
      expect(result.status).toBe(200);
      const scheduled = (await result.json()).data;
      expect(scheduled.state).toBe('SCHEDULED');
      expect(await prisma.approval.count({ where: { jobId: job.id, decision: 'APPROVE' } })).toBe(1);
      expect((await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } })).externalPostId).toBeNull();

      const activation = ['workspaces', workspaceId, 'automation', 'activate'];
      const payload = { jobId: job.id, revision: scheduled.revision, confirmed: true };
      try {
        vi.stubEnv('ALLOW_LIVE_PUBLISHING', 'false');
        expect((await POST(request(activation, 'POST', payload), context(activation))).status).toBe(409);
        vi.stubEnv('ALLOW_LIVE_PUBLISHING', 'true');
        vi.stubEnv('DEMO_MODE', 'false');
        vi.stubEnv('PUBLIC_MEDIA_BASE_URL', 'https://media.example.com');
        vi.stubEnv('MEDIA_SIGNING_KEY', 'ba'.repeat(32));
        sources.safeFetch.mockResolvedValueOnce({status: 200, headers: {'content-type': 'image/jpeg'}, body: Buffer.from('wrong')});
        expect((await POST(request(activation, 'POST', payload), context(activation))).status).toBe(422);
        sources.safeFetch.mockResolvedValueOnce({status: 200, headers: {'content-type': 'image/jpeg'}, body: bytes});
        const activated = await POST(request(activation, 'POST', payload), context(activation));
        expect(activated.status).toBe(200);
        expect((await activated.json()).data).toMatchObject({liveEnabled: true, masterPaused: true});
        expect((await prisma.publishJob.findUniqueOrThrow({where:{id:job.id}})).state).toBe('SCHEDULED');
        const deactivate = ['workspaces', workspaceId, 'automation', 'deactivate'];
        expect((await POST(request(deactivate, 'POST', {reason:'Sentetik test'}), context(deactivate))).status).toBe(200);
      } finally {
        vi.unstubAllEnvs();
      }
    } finally { await unlink(filename); await rmdir(feedDir); await rmdir(workspaceDir); await rmdir(temp); }
  });
  it('saves independent Studio revisions and renders the selected revision through the worker', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'presspell-studio-'));
    const studio = ['workspaces', workspaceId, 'studio'];
    try {
      vi.stubEnv('MEDIA_ROOT', temp);
      const sourceImage = join(temp, 'fixture.jpg');
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=blue:s=128x96:d=1', '-frames:v', '1', '-c:v', 'mjpeg', sourceImage], { timeout: 30000, windowsHide: true });
      await prisma.articleVersion.update({ where: { id: versionId }, data: { leadImageUrl: 'https://www.mansetalanya.com/synthetic-fixture.jpg' } });
      const settings = STUDIO_PRESETS[0]!.settings;
      const create = await studioPost(request(studio, 'POST', { action: 'create', name: 'Sentetik şablon', settings }), workspaceId);
      expect(create.status).toBe(201);
      const first = (await create.json()).data;
      const save = await studioPost(request(studio, 'POST', { action: 'save', name: 'İkinci sürüm', templateId: first.templateId, expectedVersionId: first.versionId, settings }), workspaceId);
      expect(save.status).toBe(200);
      const second = (await save.json()).data;
      expect(second.versionId).not.toBe(first.versionId);
      expect((await studioPost(request(studio, 'POST', { action: 'save', name: 'Eski form', templateId: first.templateId, expectedVersionId: first.versionId, settings }), workspaceId)).status).toBe(409);
      const queued = await studioPost(request(studio, 'POST', { action: 'preview', templateVersionId: second.versionId, articleVersionId: versionId, rightsConfirmed: true }, randomUUID()), workspaceId);
      expect(queued.status).toBe(202);
      const { previewId } = (await queued.json()).data;
      sources.safeFetch.mockResolvedValueOnce({ status: 200, headers: { 'content-type': 'image/jpeg' }, body: await readFile(sourceImage) });
      // Studio has one pending item for this workspace; old completed fixtures are ignored.
      await processStudioPreviews(randomUUID(), workspaceId);
      const status = await studioGet(new NextRequest(`${base}/api/v1/${studio.join('/')}?previewId=${previewId}`, { headers: { cookie } }), workspaceId);
      const preview = (await status.json()).data;
      expect(preview.status).toBe('DONE');
      const downloadPath = preview.media.url.replace('/api/v1/', '').split('/');
      const download = await GET(request(downloadPath), context(downloadPath));
      expect(download.status).toBe(200);
      expect(createHash('sha256').update(Buffer.from(await download.arrayBuffer())).digest('hex')).toBe(preview.media.sha256);
    } finally {
      vi.unstubAllEnvs();
      await rm(temp, { recursive: true, force: true });
    }
  }, 60_000);
  it('normalizes approved media domains and rejects private or wildcard host input', async () => {
    const path = ['workspaces', workspaceId, 'settings', 'media-hosts'];
    const before = await (await GET(request(path), context(path))).json(); const revision = before.data.revision;
    for (const host of ['127.0.0.1', '2130706433', '*.example.com', 'host.internal', 'example.com:443']) {
      const denied = await PATCH(request(path, 'PATCH', { revision, hosts: [host] }), context(path)); expect(denied.status).toBe(422);
    }
    const changed = await PATCH(request(path, 'PATCH', { revision, hosts: ['IMAGES.Example.COM', 'images.example.com'] }), context(path));
    expect(changed.status).toBe(200); expect((await changed.json()).data.hosts).toEqual(['images.example.com']);
    const stale = await PATCH(request(path, 'PATCH', { revision, hosts: [] }), context(path)); expect(stale.status).toBe(409);
  });
  it('reports actual persisted outcomes and paginates audit history', async () => {
    const from = new Date(Date.now() - 86400000).toISOString(); const to = new Date(Date.now() + 60000).toISOString();
    const analyticsPath = ['workspaces', workspaceId, 'analytics'];
    const analyticsRequest = new NextRequest(`${base}/api/v1/${analyticsPath.join('/')}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { headers: { cookie } });
    const response = await GET(analyticsRequest, context(analyticsPath)); expect(response.status).toBe(200); const data = (await response.json()).data;
    const expectedManual = await prisma.publishJob.count({ where: { workspaceId, state: 'MANUAL_CONFIRMED', updatedAt: { gte: new Date(from), lt: new Date(to) } } });
    expect(data.totals.manualConfirmed).toBe(expectedManual); expect(data.trafficAvailable).toBe(false); expect(data.provenance).toBe('internal');
    expect(data.trend.reduce((n: number, row: { manualConfirmed: number }) => n + row.manualConfirmed, 0)).toBe(expectedManual);
    const exportPath = [...analyticsPath, 'export'];
    const exportUrl = `${base}/api/v1/${exportPath.join('/')}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const denied = await GET(new NextRequest(exportUrl), context(exportPath));
    expect(denied.status).toBe(401);
    const csv = await GET(new NextRequest(exportUrl, { headers: { cookie } }), context(exportPath));
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-disposition')).toBe('attachment; filename="presspell-analiz.csv"');
    expect(csv.headers.get('cache-control')).toBe('private, no-store');
    const csvBytes = Buffer.from(await csv.arrayBuffer());
    expect(csvBytes.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(csvBytes.toString('utf8')).toContain(`"Toplamlar","Manuel onaylanan","",${expectedManual}\r\n`);
    const auditPath = ['workspaces', workspaceId, 'audit'];
    const first = await GET(new NextRequest(`${base}/api/v1/${auditPath.join('/')}?limit=1`, { headers: { cookie } }), context(auditPath));
    expect(first.status).toBe(200); const page = await first.json(); expect(page.data).toHaveLength(1); expect(page.meta.nextCursor).toBeTruthy();
    const second = await GET(new NextRequest(`${base}/api/v1/${auditPath.join('/')}?limit=1&cursor=${page.meta.nextCursor}`, { headers: { cookie } }), context(auditPath));
    expect(second.status).toBe(200); expect((await second.json()).data[0].id).not.toBe(page.data[0].id);
    const auditExportPath = [...auditPath, 'export'];
    const auditExportUrl = `${base}/api/v1/${auditExportPath.join('/')}?action=HANDOFF_CONFIRMED`;
    const auditExport = await GET(new NextRequest(auditExportUrl, { headers: { cookie } }), context(auditExportPath));
    expect(auditExport.status).toBe(200);
    expect(auditExport.headers.get('content-disposition')).toBe('attachment; filename="presspell-denetim.csv"');
    const auditBytes = Buffer.from(await auditExport.arrayBuffer());
    expect(auditBytes.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(auditBytes.toString('utf8')).toContain('"HANDOFF_CONFIRMED"');
    expect(auditBytes.toString('utf8')).not.toContain('"AUTOMATION_PAUSED"');
  });
  it('opts into caption processing explicitly and enforces a persistent synthetic request budget', async () => {
    const path = ['workspaces', workspaceId, 'settings', 'caption-selector'];
    const testPath = [...path, 'test'];
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ done: true, message: { content: '{"sentenceIds":[1]}' } })));
    vi.stubEnv('AI_PROVIDER', 'ollama');
    vi.stubEnv('OLLAMA_LOCAL_ONLY_CONFIRMED', 'true');
    vi.stubEnv('OLLAMA_MODEL', 'synthetic:local');
    vi.stubEnv('OLLAMA_BASE_URL', 'http://127.0.0.1:11434');
    vi.stubGlobal('fetch', transport);
    try {
      const original = (await (await GET(request(path), context(path))).json()).data;
      expect(original).toMatchObject({ enabled: false, provider: 'ollama', model: 'synthetic:local' });
      const update = { revision: original.revision, enabled: true, maxDaily: 1, acknowledged: false };
      expect((await PATCH(request(path, 'PATCH', update), context(path))).status).toBe(422);
      const optedIn = await PATCH(request(path, 'PATCH', { ...update, acknowledged: true }), context(path));
      expect(optedIn.status).toBe(200);
      expect((await POST(request(testPath, 'POST', { confirmed: true }), context(testPath))).status).toBe(200);
      expect((await POST(request(testPath, 'POST', { confirmed: true }), context(testPath))).status).toBe(429);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(String(transport.mock.calls[0]?.[1]?.body)).toContain('Örnek park yenileme çalışması başladı.');
      expect(await prisma.usageCounter.count({ where: { workspaceId, provider: 'CAPTION_CALL', units: 1 } })).toBe(1);
    } finally {
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  });
  it('selects a workspace only from existing memberships, even when a cookie is tampered with', async () => {
    const other = await prisma.workspace.create({ data: { slug: `alternate-${randomUUID()}`, displayName: 'Alternatif sentetik alan' } });
    const path = ['me', 'workspace'];
    expect((await POST(request(path, 'POST', { workspaceId: other.id }), context(path))).status).toBe(404);
    const me = ['me'];
    const forged = await GET(new NextRequest(`${base}/api/v1/me`, { headers: { cookie: `${cookie}; presspell_workspace=${other.id}` } }), context(me));
    expect((await forged.json()).data.workspaces.some((entry: { id: string }) => entry.id === other.id)).toBe(false);
    await prisma.membership.create({ data: { userId, workspaceId: other.id, role: 'VIEWER' } });
    try {
      const changed = await POST(request(path, 'POST', { workspaceId: other.id }), context(path));
      expect(changed.status).toBe(200);
      expect(changed.headers.get('set-cookie')).toContain(`presspell_workspace=${other.id}`);
      const preferred = await GET(new NextRequest(`${base}/api/v1/me`, { headers: { cookie: `${cookie}; presspell_workspace=${other.id}` } }), context(me));
      expect((await preferred.json()).data.workspaces[0]).toMatchObject({ id: other.id, role: 'VIEWER' });
    } finally {
      await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: other.id, userId } } });
      await prisma.workspace.delete({ where: { id: other.id } });
    }
  });
  it('measures recorded preparation and successful API timings on the workspace-local calendar', async () => {
    const createdAt = new Date('2020-01-02T22:45:00.000Z');
    const startedAt = new Date(createdAt.getTime() + 40_000);
    const finishedAt = new Date(startedAt.getTime() + 3200);
    const measuredJob = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'FACEBOOK', accountKey: 'timing-fixture', modeSnapshot: 'APPROVAL', policySnapshot: {}, state: 'PUBLISHED', runAt: createdAt, createdAt, updatedAt: finishedAt, idempotencyKey: randomUUID(), captionSnapshot: 'Sentetik metin', urlSnapshot: 'https://www.mansetalanya.com/timing-fixture' } });
    await prisma.publishAttempt.create({ data: { jobId: measuredJob.id, sequence: 1, phase: 'OUTBOUND_STARTED', outcome: 'PUBLISHED', startedAt, finishedAt } });
    await prisma.auditEvent.createMany({ data: [12_000, 16_000].map(offset => ({ workspaceId, actorType: 'WORKER', action: 'FEED_PHOTO_PREPARED', entityType: 'PublishJob', entityId: measuredJob.id, createdAt: new Date(createdAt.getTime() + offset), correlationId: randomUUID() })) });
    const path = ['workspaces', workspaceId, 'analytics'];
    const params = new URLSearchParams({ from: '2020-01-02T22:00:00Z', to: '2020-01-02T23:00:00Z' });
    const response = await GET(new NextRequest(`${base}/api/v1/${path.join('/')}?${params}`, { headers: { cookie } }), context(path));
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.latency.preparation).toEqual({ samples: 1, averageSeconds: 12 });
    expect(data.latency.processing).toEqual({ samples: 1, averageSeconds: 3.2 });
    expect(data.dailyChannels).toEqual([{ day: '2020-01-03', channel: 'FACEBOOK', count: 1 }]);
    const exportPath = [...path, 'export'];
    const csv = await GET(new NextRequest(`${base}/api/v1/${exportPath.join('/')}?${params}`, { headers: { cookie } }), context(exportPath));
    expect(await csv.text()).toContain('"Süreler","Medya hazırlama ortalaması (saniye)","",12');
  });
  it('configures and approves a Facebook link card, then probes its HTTPS source without any publish request', async () => {
    const channels = ['workspaces', workspaceId, 'channels'];
    const externalId = String(Date.now());
    const secret = await prisma.secret.create({ data: { workspaceId, kind: `META_PAGE:${externalId}`, cipherText: Buffer.from('fixture'), nonce: Buffer.alloc(12), authTag: Buffer.alloc(16), keyVersion: 1 } });
    const account = await prisma.socialAccount.create({ data: { workspaceId, externalId, accountType: 'FB_PAGE', name: 'Sentetik sayfa', health: 'CONNECTED', verifiedAt: new Date(), encryptedTokenRef: secret.id, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] } });
    const before = (await (await GET(request(channels), context(channels))).json()).data;
    const config = { revision: before.revision, channel: 'FACEBOOK', enabled: true, delaySeconds: 0, accountId: account.id, postType: 'LINK' };
    expect((await PATCH(request(channels, 'PATCH', { ...config, mode: 'MANUAL_ASSISTED' }), context(channels))).status).toBe(422);
    const saved = await PATCH(request(channels, 'PATCH', { ...config, mode: 'APPROVAL' }), context(channels));
    expect(saved.status).toBe(200);
    expect((await saved.json()).data.channel.textOptions.postType).toBe('LINK');
    const article = await prisma.article.findUniqueOrThrow({ where: { id: articleId } });
    const imports = ['workspaces', workspaceId, 'articles', 'import'];
    const prepare = { urls: [article.canonicalUrl], action: 'PREPARE', channels: ['FACEBOOK'] };
    const rejected = await POST(request(imports, 'POST', { ...prepare, imageRightsConfirmed: true }, randomUUID()), context(imports));
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error.code).toBe('CONTENT_RIGHTS_REQUIRED');
    const queued = await POST(request(imports, 'POST', { ...prepare, contentRightsConfirmed: true }, randomUUID()), context(imports));
    expect(queued.status).toBe(202);
    await prisma.$transaction(tx => prepareFacebookLinkJob(tx, workspaceId, articleId, versionId, new Date(), true));
    const linked = await prisma.publishJob.findFirstOrThrow({ where: { workspaceId, accountKey: account.id } });
    expect(linked.assetId).toBeNull();
    const detailPath = ['workspaces', workspaceId, 'jobs', linked.id];
    const detail = (await (await GET(request(detailPath), context(detailPath))).json()).data;
    const approve = [...detailPath, 'approve'];
    const approved = await POST(request(approve, 'POST', { revision: detail.revision, snapshotHash: detail.snapshotHash, decision: 'APPROVE' }), context(approve));
    expect(approved.status).toBe(200);
    const scheduled = (await approved.json()).data;
    const checklist = ['workspaces', workspaceId, 'automation', 'activation-check'];
    expect((await (await GET(request(checklist), context(checklist))).json()).data.candidates).toEqual(expect.arrayContaining([expect.objectContaining({ id: linked.id, format: 'LINK' })]));
    const activate = ['workspaces', workspaceId, 'automation', 'activate'];
    const activation = { jobId: linked.id, revision: scheduled.revision, confirmed: true };
    expect((await POST(request(activate, 'POST', activation), context(activate))).status).toBe(409);
    vi.stubEnv('ALLOW_LIVE_PUBLISHING', 'true');
    vi.stubEnv('PUBLIC_MEDIA_BASE_URL', '');
    sources.safeFetch.mockClear().mockResolvedValue({ status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<p>Sentetik haber.</p>') });
    try {
      const activated = await POST(request(activate, 'POST', activation), context(activate));
      expect(activated.status).toBe(200);
      expect((await activated.json()).data).toMatchObject({ masterPaused: true, publicLinkReachability: 'VERIFIED' });
      expect(sources.safeFetch.mock.calls).toEqual([[detail.policySnapshot.publicationLink, expect.objectContaining({ allowedHosts: expect.arrayContaining(['www.mansetalanya.com']) })]]);
    } finally {
      vi.unstubAllEnvs();
      sources.safeFetch.mockReset();
      await prisma.workspace.update({ where: { id: workspaceId }, data: { liveEnabled: false, masterPaused: true } });
    }
  });
  it('imports attributed GA4 traffic without inventing or incrementing counts on reimport', async () => {
    const path = ['workspaces', workspaceId, 'analytics', 'import'];
    const date = new Date().toISOString().slice(0, 10);
    const header = 'date,source,medium,content,sessions,users,clicks';
    const token = randomUUID();
    const csv = `${header}\n${date},instagram,social,${token},8,5,2\n`;
    const denied = await POST(new NextRequest(`${base}/api/v1/${path.join('/')}`, { method: 'POST', headers: { origin: 'https://example.invalid', cookie, 'content-type': 'application/json' }, body: JSON.stringify({ csv }) }), context(path));
    expect(denied.status).toBe(403);
    const imported = await POST(request(path, 'POST', { csv }), context(path));
    expect(imported.status).toBe(200);
    expect((await imported.json()).data).toEqual({ rows: 1, provenance: 'GA4_CSV' });
    const repeated = await POST(request(path, 'POST', { csv: `${header}\n${date},instagram,social,${token},10,6,3\n` }), context(path));
    expect(repeated.status).toBe(200);
    const reportPath = ['workspaces', workspaceId, 'analytics'];
    const response = await GET(request(reportPath), context(reportPath));
    const { data } = await response.json();
    expect(data.trafficAvailable).toBe(true);
    expect(data.traffic.provenance).toBe('GA4_CSV');
    expect(data.traffic.rows.filter((row: { content: string }) => row.content === token)).toEqual([{ date, source: 'instagram', medium: 'social', content: token, sessions: 10, users: 6, clicks: 3 }]);
    await prisma.analyticsEvent.deleteMany({ where: { workspaceId, type: 'TRAFFIC_DAILY_CSV', metrics: { path: ['content'], equals: token } } });
  });
  it('does not retry an ambiguous send and requires audited admin reconciliation', async () => {
    const unique = randomUUID();
    const job = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'FACEBOOK', accountKey: `unknown-${unique}`, modeSnapshot: 'AUTO', policySnapshot: {}, state: 'UNKNOWN', runAt: new Date(), idempotencyKey: `unknown-${unique}`, captionSnapshot: 'test', urlSnapshot: 'https://www.mansetalanya.com/test' } });
    const retryPath = ['workspaces', workspaceId, 'jobs', job.id, 'retry'];
    expect((await POST(request(retryPath, 'POST', { revision: job.revision, reason: 'test', correctable: true }), context(retryPath))).status).toBe(409);
    const resolvePath = ['workspaces', workspaceId, 'jobs', job.id, 'resolve'];
    const payload = { revision: job.revision, resolution: 'NOT_PUBLISHED', reason: 'Kontrol edildi', evidence: 'Sayfa kayıtları incelendi', confirmed: true };
    const resolved = await POST(request(resolvePath, 'POST', payload), context(resolvePath)); expect(resolved.status).toBe(200); expect((await resolved.json()).data.state).toBe('REVIEW');
    expect((await POST(request(resolvePath, 'POST', payload), context(resolvePath))).status).toBe(409);
    expect(await prisma.auditEvent.count({ where: { workspaceId, entityId: job.id, action: 'JOB_RESOLVE' } })).toBe(1);
  });
  it('versions draft edits, invalidates approval, and rejects stale or transmitted jobs', async () => {
    const unique = randomUUID(); const old = 'Kaynak metni';
    const job = await prisma.publishJob.create({ data: { workspaceId, articleId, articleVersionId: versionId, channel: 'INSTAGRAM_FEED', accountKey: `draft-${unique}`, modeSnapshot: 'APPROVAL', policySnapshot: {}, state: 'SCHEDULED', approvedAt: new Date(), approvedBy: userId, runAt: new Date(Date.now() + 3600000), idempotencyKey: `draft-${unique}`, captionSnapshot: old, urlSnapshot: 'https://www.mansetalanya.com/test' } });
    const path = ['workspaces', workspaceId, 'jobs', job.id, 'draft']; const caption = 'Editörün düzenlediği sentetik açıklama';
    const changed = await PATCH(request(path, 'PATCH', { revision: job.revision, caption, reason: 'Düzenleme testi' }), context(path));
    expect(changed.status).toBe(200); const result = (await changed.json()).data; expect(result.state).toBe('REVIEW'); expect(result.revision).toBe(job.revision + 1);
    const saved = await prisma.publishJob.findUniqueOrThrow({ where: { id: job.id } }); expect(saved.captionSnapshot).toBe(caption); expect(saved.approvedAt).toBeNull(); expect(saved.approvedBy).toBeNull(); expect((saved.policySnapshot as { humanEdited?: boolean }).humanEdited).toBe(true);
    const historyPath = ['workspaces', workspaceId, 'jobs', job.id, 'edits']; const history = await GET(request(historyPath), context(historyPath)); expect(history.status).toBe(200); const edits = (await history.json()).data; expect(edits).toHaveLength(1); expect(edits[0].previousCaption).toBe(old); expect(edits[0].newCaption).toBe(caption);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { workspaceId, entityId: job.id, action: 'JOB_DRAFT_UPDATED' } }); expect(JSON.stringify(audit.safeDetails)).not.toContain(caption);
    expect((await PATCH(request(path, 'PATCH', { revision: job.revision, caption: 'Eski işlem' }), context(path))).status).toBe(409);
    await prisma.publishJob.update({ where: { id: job.id }, data: { attemptCount: 1 } });
    expect((await PATCH(request(path, 'PATCH', { revision: result.revision, caption: 'Gönderimden sonra' }), context(path))).status).toBe(409);
  });
  it('persists scoped rules and queues an explicit APPLY_RULES request', async () => {
    const rulesPath = ['workspaces', workspaceId, 'rules'];
    const existing = await (await GET(request(rulesPath), context(rulesPath))).json();
    const rule = { revision: existing.data.revision, name: `Kural ${randomUUID()}`, priority: 10, enabled: true, predicate: { channels: ['X'], categories: ['gündem'], manual: true }, action: { delaySeconds: 75, requireApproval: true } };
    const created = await POST(request(rulesPath, 'POST', rule), context(rulesPath)); expect(created.status).toBe(201); const data = (await created.json()).data;
    const rulePath = ['workspaces', workspaceId, 'rules', data.rule.id];
    expect((await PATCH(request(rulePath, 'PATCH', { ...rule, name: 'Eski sürüm' }), context(rulePath))).status).toBe(409);
    const updated = await PATCH(request(rulePath, 'PATCH', { ...rule, revision: data.revision, name: 'Güncel kural' }), context(rulePath)); expect(updated.status).toBe(200); const after = (await updated.json()).data;
    const importPath = ['workspaces', workspaceId, 'articles', 'import']; const url = `https://www.mansetalanya.com/rule-${randomUUID()}`;
    const queued = await POST(request(importPath, 'POST', { urls: [url], action: 'APPLY_RULES', channels: ['X'], imageRightsConfirmed: false }, `rule-import-${randomUUID()}`), context(importPath)); expect(queued.status).toBe(202);
    const events = await prisma.outbox.findMany({ where: { workspaceId, topic: 'article.fetch', processedAt: null }, orderBy: { availableAt: 'desc' }, take: 30 });
    expect(events.some(event => { const payload = event.payload as Record<string, unknown>; return payload.url === url && payload.action === 'APPLY_RULES' && payload.imageRightsConfirmed === false; })).toBe(true);
    const deleted = await DELETE(request(rulePath, 'DELETE', { revision: after.revision }), context(rulePath)); expect(deleted.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { workspaceId, entityId: data.rule.id, action: { in: ['RULE_CREATED', 'RULE_UPDATED', 'RULE_DELETED'] } } })).toBe(3);
  });
  it('requires an administrator to change channel settings', async () => {
    const path = ['workspaces', workspaceId, 'channels'];
    const state = await (await GET(request(path), context(path))).json();
    const viewer = await prisma.user.create({ data: { email: `${randomUUID()}@example.invalid`, passwordHash: 'not-a-login-hash', displayName: 'Viewer' } });
    await prisma.membership.create({ data: { workspaceId, userId: viewer.id, role: 'VIEWER' } });
    const token = randomUUID(); await prisma.session.create({ data: { userId: viewer.id, tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 60000) } });
    const saved = cookie; cookie = `presspell_session=${token}`;
    try { expect((await PATCH(request(path, 'PATCH', { revision: state.data.revision, channel: 'X', enabled: false, delaySeconds: 60 }), context(path))).status).toBe(403); const audit = ['workspaces', workspaceId, 'audit']; expect((await GET(request(audit), context(audit))).status).toBe(403); }
    finally { cookie = saved; }
  });
  it('requires rights confirmation and does not claim unavailable channels', async () => {
    const path = ['workspaces', workspaceId, 'articles', 'import'];
    const denied = await POST(request(path, 'POST', { urls: ['https://www.mansetalanya.com/synthetic-test'], action: 'PREPARE', channels: ['INSTAGRAM_STORY'] }, 'rights-check-key'), context(path));
    expect(denied.status).toBe(422); expect((await denied.json()).error.code).toBe('IMAGE_RIGHTS_REQUIRED');
    const unsupported = await POST(request(path, 'POST', { urls: ['https://www.mansetalanya.com/synthetic-test'], action: 'PREPARE', channels: ['FACEBOOK'] }, 'unsupported-key'), context(path));
    expect(unsupported.status).toBe(422);
  });
  it('creates one reviewed correction for an explicitly confirmed changed version while preserving the published job', async () => {
    const source = await prisma.source.findFirstOrThrow({ where: { workspaceId } });
    const id = randomUUID(); const url = `https://www.mansetalanya.com/correction-${id}`;
    const article = await prisma.article.create({ data: { workspaceId, sourceId: source.id, canonicalUrl: url, canonicalUrlHash: `correction-${id}`, discoveryMode: 'MANUAL' } });
    const first = await prisma.articleVersion.create({ data: { workspaceId, articleId: article.id, revision: 1, title: 'Eski haber', bodyText: 'Eski metin', bodySanitizedHtml: '<p>Eski metin</p>', contentHash: `old-${id}`, qualityStatus: 'READY', qualityReasons: [] } });
    const current = await prisma.articleVersion.create({ data: { workspaceId, articleId: article.id, revision: 2, title: 'Düzeltilmiş haber', bodyText: 'Yeni metin', bodySanitizedHtml: '<p>Yeni metin</p>', contentHash: `new-${id}`, qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: article.id }, data: { currentVersionId: current.id } });
    await prisma.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'X' } }, data: { enabled: true, mode: 'ASSISTED' } });
    const original = await prisma.publishJob.create({ data: { workspaceId, articleId: article.id, articleVersionId: first.id, channel: 'X', accountKey: 'handoff', state: 'MANUAL_CONFIRMED', modeSnapshot: 'ASSISTED', policySnapshot: {}, runAt: new Date(), idempotencyKey: `correction-original-${id}`, captionSnapshot: first.title, urlSnapshot: url } });
    const detailPath = ['workspaces', workspaceId, 'jobs', original.id];
    const correctionPath = [...detailPath, 'corrections'];
    const detail = await (await GET(request(detailPath), context(detailPath))).json();
    expect(detail.data.correction).toEqual({ articleVersionId: current.id, rights: 'NONE' });
    const body = { revision: original.revision, articleVersionId: current.id, reason: 'Kaynak haber düzeltildi', confirmed: true };
    expect((await POST(request(correctionPath, 'POST', { ...body, articleVersionId: first.id }), context(correctionPath))).status).toBe(409);
    expect((await POST(request(correctionPath, 'POST', { ...body, confirmed: false }), context(correctionPath))).status).toBe(400);
    const submitted = await POST(request(correctionPath, 'POST', body), context(correctionPath)); expect(submitted.status).toBe(202);
    const receipt = (await submitted.json()).data; expect(receipt.status).toBe('QUEUED');
    expect((await POST(request(correctionPath, 'POST', body), context(correctionPath))).status).toBe(409);
    expect((await (await GET(request(detailPath), context(detailPath))).json()).data.correction.requestId).toBe(receipt.requestId);
    await processCorrections(`correction-test-${id}`, workspaceId);
    const statusPath = [...correctionPath, receipt.requestId];
    const result = (await (await GET(request(statusPath), context(statusPath))).json()).data;
    expect(result.status).toBe('READY');
    const prepared = await prisma.publishJob.findUniqueOrThrow({ where: { id: result.jobId } });
    expect(prepared).toMatchObject({ articleVersionId: current.id, generation: 2, state: 'APPROVAL', approvedAt: null, accountKey: 'handoff' });
    expect(prepared.policySnapshot).toMatchObject({ correction: { ancestorJobId: original.id, actorId: userId, reason: body.reason, generation: 2 } });
    expect(await prisma.publishJob.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({ state: 'MANUAL_CONFIRMED', articleVersionId: first.id, captionSnapshot: first.title });
    expect(await prisma.publishJob.count({ where: { workspaceId, articleId: article.id } })).toBe(2);
  });
});
