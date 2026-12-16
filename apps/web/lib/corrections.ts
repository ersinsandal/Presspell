import { randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';
import { JobActionError } from './job-actions';

import { correctionEligibility } from '../../../packages/core/src/correction-eligibility';

export async function requestCorrection(workspaceId: string, actorId: string, jobId: string, input: { revision: number; articleVersionId: string; reason: string; confirmed: true; imageRightsConfirmed?: boolean; contentRightsConfirmed?: boolean }) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${jobId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    const job = await tx.publishJob.findFirst({ where: { id: jobId, workspaceId }, include: { article: true } });
    if (!job) throw new JobActionError(404, 'NOT_FOUND', 'İş bulunamadı.');
    await tx.$queryRaw`SELECT id FROM "Article" WHERE id = ${job.articleId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    const article = await tx.article.findUniqueOrThrow({ where: { id: job.articleId } });
    const config = await tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: job.channel } } });
    const eligible = correctionEligibility({ ...job, article }, config);
    if (job.revision !== input.revision || !eligible || eligible.articleVersionId !== input.articleVersionId) throw new JobActionError(409, 'CORRECTION_CHANGED', 'İş, haber sürümü veya kanal değişti; yeniden inceleyin.');
    if ((eligible.rights === 'IMAGE' && input.imageRightsConfirmed !== true) || (eligible.rights === 'CONTENT' && input.contentRightsConfirmed !== true)) throw new JobActionError(422, 'RIGHTS_REQUIRED', 'Bu düzeltme için ilgili kullanım hakkını onaylayın.');
    const duplicate = await tx.publishJob.findFirst({ where: { workspaceId, articleId: job.articleId, channel: job.channel, accountKey: job.accountKey, articleVersionId: input.articleVersionId } });
    if (duplicate) throw new JobActionError(409, 'CORRECTION_EXISTS', 'Bu sürüm için aynı kanalda zaten bir iş bulunuyor.');
    const eventKey = `correction:${workspaceId}:${job.articleId}:${job.channel}:${job.accountKey}:${input.articleVersionId}`;
    const prior = await tx.outbox.findUnique({ where: { eventKey } });
    const previousPayload = prior?.payload as Record<string, unknown> | undefined;
    if (prior && (previousPayload?.status !== 'FAILED' || !prior.processedAt)) throw new JobActionError(409, 'CORRECTION_EXISTS', 'Bu sürüm için düzeltme zaten istendi.');
    const payload = { actorId, ancestorJobId: jobId, ancestorRevision: input.revision, articleVersionId: input.articleVersionId, reason: input.reason, rights: eligible.rights, status: 'QUEUED' };
    const event = prior ? await tx.outbox.update({ where: { id: prior.id }, data: { entityId: jobId, payload, processedAt: null, attempts: 0, availableAt: new Date(), leaseOwner: null, leaseExpiresAt: null } }) : await tx.outbox.create({ data: { workspaceId, topic: 'correction.prepare', entityId: jobId, eventKey, payload } });
    await tx.auditEvent.create({ data: { workspaceId, actorId, actorType: 'USER', action: 'CORRECTION_REQUESTED', entityType: 'PublishJob', entityId: jobId, safeDetails: { requestId: event.id, articleVersionId: input.articleVersionId, reason: input.reason, rights: eligible.rights }, correlationId: randomBytes(12).toString('hex') } });
    return { requestId: event.id, status: 'QUEUED' as const };
  });
}

export async function correctionStatus(workspaceId: string, jobId: string, requestId: string) {
  const event = await prisma.outbox.findFirst({ where: { id: requestId, workspaceId, entityId: jobId, topic: 'correction.prepare' } });
  if (!event) throw new JobActionError(404, 'NOT_FOUND', 'Düzeltme isteği bulunamadı.');
  const p = event.payload as Record<string, unknown>;
  return { requestId, status: p.status === 'READY' || p.status === 'FAILED' ? p.status : 'QUEUED', ...(typeof p.jobId === 'string' ? { jobId: p.jobId } : {}), ...(typeof p.error === 'string' ? { error: p.error } : {}) };
}

