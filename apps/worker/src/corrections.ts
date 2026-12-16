import { randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { correctionEligibility } from '../../../packages/core/src/correction-eligibility';
import { prepareXJob } from './jobs';
import { prepareStoryJob } from './story';
import { preparePhotoJob } from './photo';
import { prepareFacebookLinkJob } from './link';

class UnsafeCorrection extends Error {}
export async function processCorrections(workerId: string, workspaceId?: string): Promise<void> {
  const now = new Date();
  const events = await prisma.outbox.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), topic: 'correction.prepare', processedAt: null, availableAt: { lte: now }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }] }, orderBy: { availableAt: 'asc' }, take: 10 });
  for (const event of events) {
    const claim = await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }] }, data: { leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + 60000) } });
    if (!claim.count) continue;
    const payload = event.payload as Record<string, unknown>;
    try {
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${event.workspaceId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${event.entityId}::uuid AND "workspaceId" = ${event.workspaceId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "Outbox" WHERE id = ${event.id}::uuid FOR UPDATE`;
        const lease = await tx.outbox.findFirst({ where: { id: event.id, leaseOwner: workerId, processedAt: null } });
        if (!lease) throw new UnsafeCorrection('İstek başka bir işleyiciye devredildi.');
        const old = await tx.publishJob.findFirst({ where: { id: event.entityId, workspaceId: event.workspaceId }, include: { article: true } });
        if (!old || payload.ancestorJobId !== old.id || typeof payload.actorId !== 'string' || typeof payload.reason !== 'string' || !payload.reason.trim() || typeof payload.articleVersionId !== 'string') throw new UnsafeCorrection('Düzeltme isteği geçersiz.');
        await tx.$queryRaw`SELECT id FROM "Article" WHERE id = ${old.articleId}::uuid AND "workspaceId" = ${event.workspaceId}::uuid FOR UPDATE`;
        const article = await tx.article.findUniqueOrThrow({ where: { id: old.articleId } });
        const [config, membership] = await Promise.all([
          tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId: event.workspaceId, channel: old.channel } } }),
          tx.membership.findFirst({ where: { workspaceId: event.workspaceId, userId: payload.actorId, role: { in: ['OWNER', 'ADMIN', 'EDITOR'] }, user: { active: true } } }),
        ]);
        const eligible = correctionEligibility({ ...old, article }, config);
        if (!membership || !eligible || old.revision !== payload.ancestorRevision || eligible.articleVersionId !== payload.articleVersionId || eligible.rights !== payload.rights) throw new UnsafeCorrection('Yetki, haber sürümü veya kanal değişti; işlemi yeniden başlatın.');
        if (await tx.publishJob.findFirst({ where: { workspaceId: event.workspaceId, articleId: old.articleId, channel: old.channel, accountKey: old.accountKey, articleVersionId: payload.articleVersionId } })) throw new UnsafeCorrection('Bu sürüm için aynı kanalda zaten bir iş var.');
        const maximum = await tx.publishJob.aggregate({ where: { workspaceId: event.workspaceId, articleId: old.articleId, channel: old.channel, accountKey: old.accountKey }, _max: { generation: true } });
        const correction = { generation: (maximum._max.generation ?? 0) + 1, ancestorJobId: old.id, reason: payload.reason, actorId: payload.actorId };
        if (old.channel === 'X') await prepareXJob(tx, event.workspaceId, old.articleId, payload.articleVersionId, now, undefined, correction);
        else if (old.channel === 'INSTAGRAM_STORY') await prepareStoryJob(tx, event.workspaceId, old.articleId, payload.articleVersionId, now, true, undefined, correction);
        else if (old.channel === 'FACEBOOK' && eligible.rights === 'CONTENT') await prepareFacebookLinkJob(tx, event.workspaceId, old.articleId, payload.articleVersionId, now, true, undefined, correction);
        else if (old.channel === 'FACEBOOK' || old.channel === 'INSTAGRAM_FEED') await preparePhotoJob(tx, event.workspaceId, old.articleId, payload.articleVersionId, old.channel, now, true, undefined, correction);
        else throw new UnsafeCorrection('Kanal desteklenmiyor.');
        const job = await tx.publishJob.findFirst({ where: { workspaceId: event.workspaceId, articleId: old.articleId, channel: old.channel, accountKey: old.accountKey, generation: correction.generation } });
        if (!job) throw new UnsafeCorrection('Düzeltme hazırlığı oluşturulamadı.');
        await tx.auditEvent.create({ data: { workspaceId: event.workspaceId, actorType: 'WORKER', action: 'CORRECTION_PREPARED', entityType: 'PublishJob', entityId: job.id, safeDetails: { requestId: event.id, ancestorJobId: old.id, articleVersionId: payload.articleVersionId, generation: correction.generation }, correlationId: randomUUID() } });
        const completed = await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId, processedAt: null }, data: { processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, payload: { ...payload as Prisma.InputJsonObject, status: 'READY', jobId: job.id } } });
        if (!completed.count) throw new Error('CORRECTION_LEASE_LOST');
      });
    } catch (error) {
      const failed = error instanceof UnsafeCorrection || event.attempts >= 2;
      const description = error instanceof UnsafeCorrection ? error.message : 'Hazırlık tamamlanamadı; işlemi yeniden başlatın.';
      await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId, processedAt: null }, data: failed ? { processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, attempts: { increment: 1 }, payload: { ...payload as Prisma.InputJsonObject, status: 'FAILED', error: description } } : { leaseOwner: null, leaseExpiresAt: null, attempts: { increment: 1 }, availableAt: new Date(Date.now() + 30000) } });
    }
  }
}
