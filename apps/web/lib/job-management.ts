import { randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';
import { transitionJob, TransitionError, type JobState } from '../../../packages/core/src/index';
import type { Prisma } from '@prisma/client';

export class JobManagementError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export type Operation =
  | { type: 'CANCEL'; revision: number; reason: string }
  | { type: 'RETRY'; revision: number; reason: string; correctable: true }
  | { type: 'RESOLVE'; revision: number; reason: string; evidence: string; confirmed: true; resolution: 'PUBLISHED' | 'NOT_PUBLISHED'; externalPostId?: string; externalPermalink?: string };
export interface OperationJob { state: JobState; revision: number; channel: 'INSTAGRAM_FEED' | 'INSTAGRAM_STORY' | 'FACEBOOK' | 'X'; }
export function decideJobOperation(job: OperationJob, role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER', op: Operation) {
  if (role === 'VIEWER') throw new JobManagementError(403, 'FORBIDDEN', 'Bu işlem için yetkiniz yok.');
  if (job.revision !== op.revision) throw new JobManagementError(409, 'REVISION_CONFLICT', 'İş değişti; yeniden inceleyin.');
  if (!op.reason.trim()) throw new JobManagementError(422, 'REASON_REQUIRED', 'İşlem gerekçesi gereklidir.');
  if (op.type === 'RESOLVE') {
    if (role !== 'OWNER' && role !== 'ADMIN') throw new JobManagementError(403, 'FORBIDDEN', 'Belirsiz sonuçları yalnızca yönetici çözebilir.');
    if (job.state !== 'UNKNOWN' || !['FACEBOOK', 'INSTAGRAM_FEED', 'INSTAGRAM_STORY'].includes(job.channel) || !op.confirmed || !op.evidence.trim()) throw new JobManagementError(409, 'RESOLUTION_INVALID', 'Önce platform sonucunu kanıtla doğrulayın.');
    if (op.resolution === 'NOT_PUBLISHED' && (op.externalPostId || op.externalPermalink)) throw new JobManagementError(422, 'EVIDENCE_INVALID', 'Yayımlanmadı sonucuna gönderi kimliği eklenemez.');
    if (op.resolution === 'PUBLISHED' && !op.externalPostId && !op.externalPermalink) throw new JobManagementError(422, 'EVIDENCE_REQUIRED', 'Yayın kimliği veya platform bağlantısı gereklidir.');
    if (op.externalPostId && !/^\d+(?:_\d+)?$/.test(op.externalPostId)) throw new JobManagementError(422, 'EVIDENCE_INVALID', 'Platform yayın kimliği geçersiz.');
    if (op.externalPermalink) {
      let url: URL;
      try { url = new URL(op.externalPermalink); } catch { throw new JobManagementError(422, 'EVIDENCE_INVALID', 'Platform bağlantısı geçersiz.'); }
      const domains = job.channel === 'FACEBOOK' ? ['facebook.com', 'www.facebook.com', 'm.facebook.com'] : ['instagram.com', 'www.instagram.com'];
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !domains.includes(url.hostname) || url.pathname === '/' || url.search || url.hash) throw new JobManagementError(422, 'EVIDENCE_INVALID', 'Yalnız ilgili platformun HTTPS bağlantısı kabul edilir.');
    }
    return { state: op.resolution === 'PUBLISHED' ? 'PUBLISHED' as const : 'REVIEW' as const, revision: job.revision + 1 };
  }
  try {
    const event = op.type === 'CANCEL' ? { type: 'CANCEL' as const, reason: op.reason } : { type: 'RETRY_FAILED' as const, correctable: op.correctable, explicitlyRequested: true };
    const result = transitionJob({ state: job.state, revision: job.revision }, op.revision, event);
    return { state: result.state, revision: result.revision };
  } catch (cause) {
    if (cause instanceof TransitionError) throw new JobManagementError(409, cause.code, 'İşin mevcut durumu bu işleme izin vermiyor.');
    throw cause;
  }
}
export async function manageJob(workspaceId: string, userId: string, role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER', jobId: string, operation: Operation) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${jobId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    const job = await tx.publishJob.findFirst({ where: { id: jobId, workspaceId } });
    if (!job) throw new JobManagementError(404, 'NOT_FOUND', 'İş bulunamadı.');
    const result = decideJobOperation(job, role, operation);
    const data: Prisma.PublishJobUpdateInput = { state: result.state, revision: result.revision };
    if (operation.type === 'RESOLVE') {
      data.lastErrorCode = operation.resolution === 'NOT_PUBLISHED' ? 'RECONCILED_REVIEW' : null;
      data.lastErrorSummary = operation.resolution === 'NOT_PUBLISHED' ? 'Yayımlanmadığı doğrulandı; yeniden inceleme gerekli.' : null;
      if (operation.resolution === 'NOT_PUBLISHED') { data.approvedAt = null; data.approvedBy = null; }
      if (operation.resolution === 'PUBLISHED') { data.externalPostId = operation.externalPostId ?? null; data.externalPermalink = operation.externalPermalink ?? null; }
    }
    await tx.publishJob.update({ where: { id: jobId }, data });
    const details: Prisma.InputJsonObject = { reason: operation.reason, previousState: job.state, nextState: result.state, ...(operation.type === 'RESOLVE' ? { resolution: operation.resolution, evidence: operation.evidence, externalPostId: operation.externalPostId ?? null, externalPermalink: operation.externalPermalink ?? null } : {}) };
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: `JOB_${operation.type}`, entityType: 'PublishJob', entityId: jobId, safeDetails: details, correlationId: randomBytes(12).toString('hex') } });
    return result;
  });
}
