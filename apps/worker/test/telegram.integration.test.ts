import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from '@presspell/db';
import { encryptSecret } from '@presspell/auth';
import { isolatedIntegrationDatabase } from './integration-safety';
import { processTelegram, queueTelegram } from '../src/telegram';

const integration = isolatedIntegrationDatabase(process.env.PRESSPELL_INTEGRATION_TEST, process.env.DATABASE_URL) ? describe : describe.skip;
integration('Telegram channel delivery', () => {
  const workspaceId = randomUUID(), articleId = randomUUID(), versionId = randomUUID(), sourceId = randomUUID();
  const previous = { key: process.env.TOKEN_ENCRYPTION_KEY, live: process.env.ALLOW_LIVE_PUBLISHING, demo: process.env.DEMO_MODE };
  const channel = '@synthetic_channel';
  const token = '12345678:' + 'a'.repeat(35);
  beforeAll(async () => {
    process.env.TOKEN_ENCRYPTION_KEY = '42'.repeat(32);
    process.env.ALLOW_LIVE_PUBLISHING = 'false';
    process.env.DEMO_MODE = 'false';
    await prisma.workspace.create({ data: { id: workspaceId, slug: randomUUID(), displayName: 'Test', allowedArticleHosts: ['example.com'], allowedMediaHosts: [], liveEnabled: false, masterPaused: false } });
    await prisma.source.create({ data: { id: sourceId, workspaceId, name: 'Test', siteBase: 'https://example.com' } });
    await prisma.article.create({ data: { id: articleId, workspaceId, sourceId, canonicalUrl: 'https://example.com/synthetic', canonicalUrlHash: randomUUID(), discoveryMode: 'MANUAL' } });
    await prisma.articleVersion.create({ data: { id: versionId, workspaceId, articleId, revision: 1, title: 'Test', bodyText: 'Test', bodySanitizedHtml: '<p>Test</p>', contentHash: randomUUID(), qualityStatus: 'READY', qualityReasons: [] } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: versionId } });
    await prisma.secret.create({ data: { workspaceId, kind: 'TELEGRAM_CHANNEL', ...encryptSecret(JSON.stringify({ token, chatId: channel, enabled: true }), `${workspaceId}:TELEGRAM_CHANNEL`) } });
  });
  afterAll(async () => {
    await prisma.auditEvent.deleteMany({ where: { workspaceId } });
    await prisma.outbox.deleteMany({ where: { workspaceId } });
    await prisma.secret.deleteMany({ where: { workspaceId } });
    await prisma.article.update({ where: { id: articleId }, data: { currentVersionId: null } });
    await prisma.articleVersion.deleteMany({ where: { workspaceId } });
    await prisma.article.deleteMany({ where: { workspaceId } });
    await prisma.source.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
    for (const [name, value] of Object.entries({ TOKEN_ENCRYPTION_KEY: previous.key, ALLOW_LIVE_PUBLISHING: previous.live, DEMO_MODE: previous.demo })) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await prisma.$disconnect();
  });
  it('deduplicates work, honors the hard live switch and pause, and leaves Meta activation independent', async () => {
    await prisma.$transaction(tx => queueTelegram(tx, workspaceId, articleId, versionId));
    await prisma.$transaction(tx => queueTelegram(tx, workspaceId, articleId, versionId));
    expect(await prisma.outbox.count({ where: { workspaceId, topic: 'telegram.send' } })).toBe(1);
    const send = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ chat_id: channel, text: 'https://example.com/synthetic' });
      return Response.json({ ok: true, result: { message_id: 12 } });
    });
    await processTelegram('test', workspaceId, send as typeof fetch);
    expect(send).not.toHaveBeenCalled();
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: true } });
    await processTelegram('test', workspaceId, send as typeof fetch);
    expect(send).not.toHaveBeenCalled();
    await prisma.workspace.update({ where: { id: workspaceId }, data: { masterPaused: false } });
    await Promise.all([processTelegram('one', workspaceId, send as typeof fetch), processTelegram('two', workspaceId, send as typeof fetch)]);
    expect(send).toHaveBeenCalledTimes(1);
    const event = await prisma.outbox.findFirstOrThrow({ where: { workspaceId, topic: 'telegram.send' } });
    expect(event.payload).toMatchObject({ status: 'SENT', messageId: 12 });
    expect(JSON.stringify(event.payload)).not.toContain(token);
  });
  it('marks an interrupted sending attempt unknown without resending', async () => {
    const item = await prisma.outbox.create({ data: { workspaceId, entityId: articleId, eventKey: randomUUID(), topic: 'telegram.send', leaseExpiresAt: new Date(Date.now() - 1000), payload: { articleId, versionId, secretId: randomUUID(), status: 'SENDING' } } });
    const send = vi.fn();
    await processTelegram('test', workspaceId, send as typeof fetch);
    expect(send).not.toHaveBeenCalled();
    expect((await prisma.outbox.findUniqueOrThrow({ where: { id: item.id } })).payload).toMatchObject({ status: 'UNKNOWN' });
  });
  it('keeps ambiguous network failures unknown instead of retrying', async () => {
    const secret = await prisma.secret.findFirstOrThrow({ where: { workspaceId, kind: 'TELEGRAM_CHANNEL' } });
    const item = await prisma.outbox.create({ data: { workspaceId, entityId: articleId, eventKey: randomUUID(), topic: 'telegram.send', payload: { articleId, versionId, secretId: secret.id, status: 'QUEUED' } } });
    const send = vi.fn(async () => { throw new Error('synthetic timeout'); });
    await processTelegram('test', workspaceId, send as typeof fetch);
    await processTelegram('test', workspaceId, send as typeof fetch);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await prisma.outbox.findUniqueOrThrow({ where: { id: item.id } })).payload).toMatchObject({ status: 'UNKNOWN' });
  });
});
