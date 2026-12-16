import { randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { decryptSecret } from '@presspell/auth';
import { hash } from '@presspell/sources';
import { quietHoursFor, quietUntil } from '@presspell/core';

type TelegramSettings = { token: string; chatId: string; enabled: boolean };

export async function queueTelegram(tx: Prisma.TransactionClient, workspaceId: string, articleId: string, versionId: string): Promise<void> {
  const secret = await tx.secret.findFirst({ where: { workspaceId, kind: 'TELEGRAM_CHANNEL' }, orderBy: { updatedAt: 'desc' } });
  if (!secret) return;
  let settings: TelegramSettings;
  try { settings = JSON.parse(decryptSecret(secret, `${workspaceId}:TELEGRAM_CHANNEL`)) as TelegramSettings; }
  catch { return; }
  if (!settings.enabled) return;
  await tx.outbox.createMany({ data: [{ workspaceId, topic: 'telegram.send', entityId: articleId,
    eventKey: `telegram:${hash(JSON.stringify([workspaceId, articleId]))}`,
    payload: { articleId, versionId, secretId: secret.id, status: 'QUEUED' } }], skipDuplicates: true });
}

/** A request that may have reached Telegram is never repeated automatically. */
export async function processTelegram(workerId: string, workspaceId?: string, transport: typeof fetch = fetch): Promise<void> {
  if (transport !== fetch && process.env.NODE_ENV !== 'test') throw new Error('TEST_TRANSPORT_ONLY');
  if (process.env.ALLOW_LIVE_PUBLISHING !== 'true' || process.env.DEMO_MODE === 'true') return;
  const event = await prisma.outbox.findFirst({ where: { ...(workspaceId ? { workspaceId } : {}), topic: 'telegram.send', processedAt: null, availableAt: { lte: new Date() }, workspace: { masterPaused: false }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, orderBy: { availableAt: 'asc' } });
  if (!event) return;
  const payload = event.payload as Record<string, unknown>;
  if (payload.status === 'SENDING') {
    await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, leaseExpiresAt: { lt: new Date() } }, data: { payload: { ...payload, status: 'UNKNOWN' } as Prisma.InputJsonObject, processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
    return;
  }
  if (typeof payload.articleId !== 'string' || typeof payload.versionId !== 'string' || typeof payload.secretId !== 'string') return;
  const owner = `${workerId}:${randomUUID()}`;
  const claim = await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, data: { leaseOwner: owner, leaseExpiresAt: new Date(Date.now() + 120_000) } });
  if (!claim.count) return;
  const [workspace, article, secret] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: event.workspaceId } }),
    prisma.article.findFirst({ where: { id: payload.articleId, workspaceId: event.workspaceId } }),
    prisma.secret.findFirst({ where: { id: payload.secretId, workspaceId: event.workspaceId, kind: 'TELEGRAM_CHANNEL' } }),
  ]);
  if (!workspace || workspace.masterPaused) {
    await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: owner }, data: { leaseOwner: null, leaseExpiresAt: null } });
    return;
  }
  const until = quietUntil(new Date(), workspace.timezone, quietHoursFor(workspace.settings, 'TELEGRAM'));
  if (until) {
    await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: owner }, data: { availableAt: until, leaseOwner: null, leaseExpiresAt: null } });
    return;
  }
  let settings: TelegramSettings | null = null;
  try { if (secret) settings = JSON.parse(decryptSecret(secret, `${event.workspaceId}:TELEGRAM_CHANNEL`)) as TelegramSettings; } catch { /* invalid secret is reviewed */ }
  if (!article || article.status === 'REMOVED' || article.currentVersionId !== payload.versionId || !settings?.enabled || !/^\d{5,16}:[A-Za-z0-9_-]{30,100}$/.test(settings.token) || !/^(@[A-Za-z][A-Za-z0-9_]{4,31}|-100\d{5,20})$/.test(settings.chatId)) {
    await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: owner }, data: { payload: { ...payload, status: 'REVIEW' } as Prisma.InputJsonObject, processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
    return;
  }
  const sending = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${event.workspaceId}::uuid FOR UPDATE`;
    const [currentWorkspace, currentArticle, currentSecret] = await Promise.all([
      tx.workspace.findUnique({ where: { id: event.workspaceId } }),
      tx.article.findFirst({ where: { id: article.id, workspaceId: event.workspaceId } }),
      tx.secret.findFirst({ where: { workspaceId: event.workspaceId, kind: 'TELEGRAM_CHANNEL' }, orderBy: { updatedAt: 'desc' } }),
    ]);
    if (!currentWorkspace || currentWorkspace.masterPaused || !currentArticle || currentArticle.currentVersionId !== payload.versionId || currentArticle.status === 'REMOVED' || currentSecret?.id !== secret?.id) return { count: 0 };
    return tx.outbox.updateMany({ where: { id: event.id, leaseOwner: owner, processedAt: null }, data: { payload: { ...payload, status: 'SENDING' } as Prisma.InputJsonObject } });
  });
  if (!sending.count) return;
  let status = 'UNKNOWN'; let messageId: number | undefined;
  try {
    const response = await transport(`https://api.telegram.org/bot${settings.token}/sendMessage`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: settings.chatId, text: article.canonicalUrl }), signal: AbortSignal.timeout(15_000) });
    const result = await response.json() as { ok?: boolean; result?: { message_id?: unknown } };
    if (response.ok && result.ok === true && Number.isSafeInteger(result.result?.message_id)) { status = 'SENT'; messageId = result.result?.message_id as number; }
    else if (response.status >= 400 && response.status < 500 && result.ok === false) status = 'FAILED';
  } catch { /* A timeout or interruption can mean Telegram accepted the message. */ }
  await prisma.$transaction(async tx => {
    await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: owner, processedAt: null }, data: { payload: { ...payload, status, ...(messageId !== undefined ? { messageId } : {}) } as Prisma.InputJsonObject, processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
    await tx.auditEvent.create({ data: { workspaceId: event.workspaceId, actorType: 'WORKER', action: 'TELEGRAM_DELIVERY', entityType: 'Article', entityId: article.id, safeDetails: { status }, correlationId: randomUUID() } });
  });
}
