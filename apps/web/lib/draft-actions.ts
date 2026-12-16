import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';
import type { Prisma, PublishJob, Article, ArticleVersion } from '@prisma/client';

export class DraftError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
export type DraftInput = { revision: number; caption?: string; runAt?: string; reason?: string };
type DraftJob = PublishJob & { article: Article; articleVersion: ArticleVersion };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export function validateDraft(job: DraftJob, input: DraftInput, now: Date) {
  if (job.revision !== input.revision) throw new DraftError(409, 'REVISION_CONFLICT', 'İş değişti; yeniden yükleyin.');
  if (!['REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY'].includes(job.state) || job.attemptCount > 0 || job.externalContainerId || job.externalPostId) throw new DraftError(409, 'DRAFT_LOCKED', 'Gönderimi başlamış veya tamamlanmış iş düzenlenemez.');
  if (job.article.currentVersionId !== job.articleVersionId || job.article.status === 'REMOVED') throw new DraftError(409, 'ARTICLE_CHANGED', 'Haber değişti; önce güncel sürümü inceleyin.');
  const changedCaption = input.caption !== undefined && input.caption !== job.captionSnapshot;
  const runAt = input.runAt === undefined ? job.runAt : new Date(input.runAt);
  const changedTime = runAt.getTime() !== job.runAt.getTime();
  if (!changedCaption && !changedTime) throw new DraftError(422, 'NO_CHANGES', 'Kaydedilecek değişiklik yok.');
  if (input.runAt !== undefined && (!Number.isFinite(runAt.getTime()) || runAt.getTime() < now.getTime() || runAt.getTime() > job.createdAt.getTime() + 86400000)) throw new DraftError(422, 'SCHEDULE_INVALID', 'Zaman gelecekte ve haber işinin oluşturulmasından sonraki 24 saat içinde olmalıdır.');
  if (changedCaption) {
    const caption = input.caption!;
    if (!['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel)) throw new DraftError(422, 'CAPTION_FIXED', 'Bu kanalda kaynak başlığı ve medya değiştirilmez.');
    if (!caption.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(caption)) throw new DraftError(422, 'CAPTION_INVALID', 'Metin boş veya geçersiz karakter içeriyor.');
    if (job.channel === 'INSTAGRAM_FEED' && caption.length > 2200) throw new DraftError(422, 'CAPTION_TOO_LONG', 'Instagram metni 2200 karakteri aşamaz.');
    if (job.channel === 'FACEBOOK' && (caption.length > 60000 || !caption.includes(job.articleVersion.bodyText))) throw new DraftError(422, 'SOURCE_BODY_REQUIRED', 'Facebook metni haberin özgün gövdesini eksiksiz içermeli ve 60000 karakteri aşmamalıdır.');
    for (const credit of [job.articleVersion.credit, job.articleVersion.imageCredit]) if (credit && !caption.includes(credit)) throw new DraftError(422, 'CREDIT_REQUIRED', 'Kaynak ve görsel kredileri metinde korunmalıdır.');
  }
  const nextState: 'REVIEW' | 'APPROVAL' = job.state === 'REVIEW' || ['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel) ? 'REVIEW' : 'APPROVAL';
  return { caption: changedCaption ? input.caption! : job.captionSnapshot, runAt, changedCaption, changedTime, nextState };
}
export async function updateDraft(workspaceId: string, actorId: string, jobId: string, input: DraftInput) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${jobId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
    const job = await tx.publishJob.findFirst({ where: { id: jobId, workspaceId }, include: { article: true, articleVersion: true } });
    if (!job) throw new DraftError(404, 'NOT_FOUND', 'İş bulunamadı.');
    const next = validateDraft(job, input, new Date());
    const policy = job.policySnapshot && typeof job.policySnapshot === 'object' && !Array.isArray(job.policySnapshot) ? job.policySnapshot as Prisma.JsonObject : {};
    const newPolicy = next.changedCaption ? { ...policy, humanEdited: true, editedBy: actorId, editedAt: new Date().toISOString() } as Prisma.InputJsonObject : undefined;
    const revision = job.revision + 1;
    await tx.distributionEdit.create({ data: { workspaceId, jobId, actorId, revision, previousCaption: job.captionSnapshot, newCaption: next.caption, previousRunAt: job.runAt, newRunAt: next.runAt, reason: input.reason?.trim() || null } });
    await tx.publishJob.update({ where: { id: job.id }, data: { captionSnapshot: next.caption, runAt: next.runAt, state: next.nextState, revision, approvedAt: null, approvedBy: null, ...(newPolicy ? { policySnapshot: newPolicy } : {}), lastErrorCode: 'DRAFT_UPDATED', lastErrorSummary: 'Taslak değişti; yeniden inceleme veya onay gerekli.' } });
    await tx.auditEvent.create({ data: { workspaceId, actorId, actorType: 'USER', action: 'JOB_DRAFT_UPDATED', entityType: 'PublishJob', entityId: job.id, safeDetails: { revision, captionChanged: next.changedCaption, timeChanged: next.changedTime, previousCaptionHash: hash(job.captionSnapshot), newCaptionHash: hash(next.caption) }, correlationId: randomBytes(12).toString('hex') } });
    return { state: next.nextState, revision, runAt: next.runAt.toISOString(), captionSnapshot: next.caption, humanEdited: Boolean(newPolicy || policy.humanEdited === true) };
  });
}
export async function listDraftEdits(workspaceId: string, jobId: string) {
  if (!await prisma.publishJob.findFirst({ where: { id: jobId, workspaceId }, select: { id: true } })) throw new DraftError(404, 'NOT_FOUND', 'İş bulunamadı.');
  return prisma.distributionEdit.findMany({ where: { jobId, workspaceId }, orderBy: { revision: 'desc' }, take: 25, select: { id: true, revision: true, previousCaption: true, newCaption: true, previousRunAt: true, newRunAt: true, reason: true, createdAt: true, actor: { select: { displayName: true } } } });
}
