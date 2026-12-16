import { spellApprovalAuthority } from '../../../packages/core/src/spell-policy';
import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';
import { transitionJob } from '../../../packages/core/src/index';
import { attributionUrl, xIntent } from '../../../packages/publishing/src/index';
import type { Prisma } from '@prisma/client';
import { verifiedAssetBytes, verifiedStoryBytes } from './media-assets';
import { metaApprovalProblems } from './meta-approval';
import { metaSharingAppId } from './meta-app-settings';
import { scheduleGate } from '../../worker/src/schedule-gate';

export class JobActionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const correlation = () => randomBytes(12).toString('hex');
type LoadedJob = Prisma.PublishJobGetPayload<{ include: { article: true; articleVersion: true; asset: true } }>;
export function jobSnapshotHash(job: LoadedJob): string {
  return hash(JSON.stringify([job.articleVersionId, job.articleVersion.contentHash, hash(job.captionSnapshot), job.asset?.sha256 ?? null, job.accountKey, job.modeSnapshot, job.policySnapshot]));
}
function isStory(job: LoadedJob) { return job.channel === 'INSTAGRAM_STORY'; }
async function checkCurrent(job: LoadedJob) {
  if (job.article.currentVersionId !== job.articleVersionId) throw new JobActionError(409, 'ARTICLE_CHANGED', 'Haber değişti; yeniden inceleyin.');
  if (isStory(job)) {
    const policy = job.policySnapshot;
    if (!job.asset || !['STORY_PNG', 'STORY_MP4'].includes(job.asset.kind) || job.asset.articleVersionId !== job.articleVersionId || !policy || typeof policy !== 'object' || Array.isArray(policy) || policy.rightsConfirmed !== true) throw new JobActionError(422, 'MEDIA_UNAVAILABLE', 'Onaylanmış hikâye medyası bulunamadı.');
    await verifiedStoryBytes(job.asset);
  }
  if (job.channel === 'INSTAGRAM_FEED' && job.modeSnapshot === 'ASSISTED') {
    const policy = job.policySnapshot;
    if (!job.asset || job.asset.kind !== 'FEED_JPEG' || job.asset.articleVersionId !== job.articleVersionId || !policy || typeof policy !== 'object' || Array.isArray(policy) || policy.rightsConfirmed !== true || policy.contentHash !== job.articleVersion.contentHash) throw new JobActionError(422, 'MEDIA_UNAVAILABLE', 'Onaylanmış gönderi fotoğrafı bulunamadı.');
    await verifiedAssetBytes(job.asset);
  }
}
async function lockWorkspace(tx: Prisma.TransactionClient, workspaceId: string) {
  await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
  const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  return workspace;
}
async function lockedJob(tx: Prisma.TransactionClient, workspaceId: string, jobId: string) {
  await tx.$queryRaw`SELECT id FROM "PublishJob" WHERE id = ${jobId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
  const job = await tx.publishJob.findFirst({ where: { id: jobId, workspaceId }, include: { article: true, articleVersion: true, asset: true } });
  if (!job) throw new JobActionError(404, 'NOT_FOUND', 'İş bulunamadı.');
  return job;
}
async function audit(tx: Prisma.TransactionClient, workspaceId: string, userId: string, jobId: string, action: string, details: Prisma.InputJsonValue = {}) {
  await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action, entityType: 'PublishJob', entityId: jobId, safeDetails: details, correlationId: correlation() } });
}
export async function approveJob(workspaceId: string, userId: string, jobId: string, input: { revision: number; snapshotHash: string; decision: 'APPROVE' | 'REJECT'; reason?: string }, authority?: { standingSpell: true }) {
  return prisma.$transaction(async tx => {
    const workspace = await lockWorkspace(tx, workspaceId);
    const job = await lockedJob(tx, workspaceId, jobId);
    if (authority?.standingSpell) {
      const actor = spellApprovalAuthority({ settings: workspace.settings, sourceId: job.article.sourceId, createdAt: job.createdAt, mode: job.modeSnapshot, channel: job.channel, policy: job.policySnapshot, sourceRemoved: job.article.status === 'REMOVED', now: new Date() });
      const member = actor ? await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actor } }, include: { user: true } }) : null;
      if (actor !== userId || !member?.user.active || !['OWNER', 'ADMIN'].includes(member.role)) throw new JobActionError(403, 'SPELL_AUTHORITY_CHANGED', 'Kaynak yayın yetkisi değişti; Spell ayarlarını kontrol edin.');
    }
    const meta = ['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel);
    const metaReview = job.state === 'REVIEW' && meta;
    if (job.revision !== input.revision || (!metaReview && job.state !== 'APPROVAL') || jobSnapshotHash(job) !== input.snapshotHash) throw new JobActionError(409, 'SNAPSHOT_CHANGED', 'İş değişti; yeniden inceleyin.');
    await checkCurrent(job);
    if (input.decision === 'REJECT' && !input.reason?.trim()) throw new JobActionError(422, 'REASON_REQUIRED', 'Ret için gerekçe gerekli.');
    if (!['X', 'INSTAGRAM_STORY', 'INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel)) throw new JobActionError(422, 'CHANNEL_UNSUPPORTED', 'Bu kanal için onay akışı henüz kullanılamıyor.');
    if (meta && input.decision === 'APPROVE') {
      const config = await tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: job.channel } } });
      const account = config?.accountId ? await tx.socialAccount.findFirst({ where: { id: config.accountId, workspaceId } }) : null;
      const secretPresent = account?.encryptedTokenRef ? Boolean(await tx.secret.findFirst({ where: { id: account.encryptedTokenRef, workspaceId, kind: `META_PAGE:${account.externalId}` } })) : false;
      const policy = job.policySnapshot;
      const linkCard = job.channel === 'FACEBOOK' && policy && typeof policy === 'object' && !Array.isArray(policy) && policy.postType === 'LINK';
      if (linkCard && policy.rightsConfirmed !== true) throw new JobActionError(422, 'CONTENT_RIGHTS_REQUIRED', 'Haber metninin kullanım hakkını onaylayarak bağlantı kartını yeniden hazırlayın.');
      const problems = metaApprovalProblems({ job, article: job.article, version: job.articleVersion, asset: job.asset, config, account, secretPresent, now: new Date() });
      if (linkCard && problems.includes('CAPTION_INVALID')) throw new JobActionError(422, 'CAPTION_INVALID', policy.linkOnly === true ? 'Bağlantı paylaşımına metin eklenemez.' : 'Bağlantı kartında tam haber metni gerekir ve metin 60.000 karakteri aşamaz.');
      if (problems.length) throw new JobActionError(422, problems[0]!, 'Yayın hazırlığı veya bağlı hesap doğrulanamadı.');
      if (job.asset) await verifiedAssetBytes(job.asset);
    }
    const gate = input.decision === 'APPROVE' && !meta ? await scheduleGate(tx, job, new Date()) : null;
    const next = input.decision === 'REJECT' ? 'REVIEW' : metaReview || gate || job.runAt > new Date() ? 'SCHEDULED' : 'READY';
    if (input.decision === 'APPROVE') transitionJob({ state: job.state, revision: job.revision }, input.revision, metaReview ? { type: 'APPROVE_REVIEW', snapshotMatches: true } : { type: 'APPROVE', destination: next as 'SCHEDULED' | 'READY', snapshotMatches: true });
    await tx.approval.create({ data: { jobId, articleVersionId: job.articleVersionId, captionHash: hash(job.captionSnapshot), assetFingerprint: job.asset?.sha256 ?? null, decision: input.decision, actorId: userId, reason: input.reason ?? null } });
    await tx.publishJob.update({ where: { id: jobId }, data: { state: next, revision: { increment: 1 }, approvedBy: input.decision === 'APPROVE' ? userId : null, approvedAt: input.decision === 'APPROVE' ? new Date() : null, ...(gate ? { runAt: gate.until > job.runAt ? gate.until : job.runAt, lastErrorCode: gate.code, lastErrorSummary: gate.code === 'QUIET_HOURS' ? 'Sessiz saatlerin bitmesi bekleniyor.' : 'Günlük kanal sınırına ulaşıldı.' } : {}) } });
    await audit(tx, workspaceId, userId, jobId, input.decision === 'APPROVE' ? authority?.standingSpell ? 'SPELL_AUTO_APPROVED' : 'JOB_APPROVED' : 'JOB_REJECTED', { snapshotHash: input.snapshotHash });
    return { state: next, revision: job.revision + 1 };
  });
}
export async function openHandoff(workspaceId: string, userId: string, jobId: string) {
  return prisma.$transaction(async tx => {
    const workspace = await lockWorkspace(tx, workspaceId);
    const job = await lockedJob(tx, workspaceId, jobId);
    if (workspace.masterPaused) throw new JobActionError(409, 'AUTOMATION_PAUSED', 'Acil durdurma etkin; paylaşım açılamaz.');
    const channel = await tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: job.channel } } });
    const supportedMode = job.channel === 'X' || job.channel === 'INSTAGRAM_FEED' ? 'ASSISTED' : job.channel === 'INSTAGRAM_STORY' ? 'ASSISTED_LINK' : null;
    if (!supportedMode || !channel?.enabled || channel.mode !== supportedMode || job.modeSnapshot !== supportedMode) throw new JobActionError(409, 'CHANNEL_DISABLED', 'Kanal paylaşımı etkin değil.');
    if (!['READY', 'OPENED'].includes(job.state) || job.runAt > new Date()) throw new JobActionError(409, 'HANDOFF_NOT_READY', 'Paylaşım henüz hazır değil.');
    const gate = await scheduleGate(tx, job, new Date(), true);
    if (gate) throw new JobActionError(409, gate.code, gate.code === 'QUIET_HOURS' ? 'Sessiz saatler sürüyor; paylaşım daha sonra açılabilir.' : 'Günlük kanal sınırına ulaşıldı.');
    await checkCurrent(job);
    if (isStory(job) || job.channel === 'INSTAGRAM_FEED') {
      const approval = await tx.approval.findFirst({ where: { jobId }, orderBy: { createdAt: 'desc' } });
      if (!job.approvedAt || !approval || approval.decision !== 'APPROVE' || approval.articleVersionId !== job.articleVersionId || approval.captionHash !== hash(job.captionSnapshot) || approval.assetFingerprint !== job.asset?.sha256) throw new JobActionError(409, 'APPROVAL_STALE', 'Paylaşım onayı geçersiz; yeniden inceleyin.');
      if (job.channel === 'INSTAGRAM_FEED') {
        const problems = metaApprovalProblems({ job, article: job.article, version: job.articleVersion, asset: job.asset, config: channel, account: null, secretPresent: false, now: new Date() });
        if (problems.length) throw new JobActionError(409, problems[0]!, 'Gönderi ayarları değişti; yeniden inceleyin.');
      }
    }
    if (job.state === 'READY') {
      transitionJob({ state: job.state, revision: job.revision }, job.revision, { type: 'OPEN_HANDOFF', allowed: true });
      await tx.publishJob.update({ where: { id: jobId }, data: { state: 'OPENED', revision: { increment: 1 } } });
    }
    await tx.handoff.upsert({ where: { jobId }, create: { jobId, instructionsVersion: '1', status: 'OPENED', openedAt: new Date(), lastOpenedBy: userId }, update: { status: 'OPENED', openedAt: new Date(), lastOpenedBy: userId } });
    await audit(tx, workspaceId, userId, jobId, 'HANDOFF_OPENED');
    const shareUrl = attributionUrl(job.urlSnapshot, job.channel === 'X' ? 'X' : 'INSTAGRAM_STORY', process.env.TRAFFIC_UTM_ENABLED !== 'false');
    const sharingAppId = job.asset && (isStory(job) || job.channel === 'INSTAGRAM_FEED') ? await metaSharingAppId(workspaceId, tx) : undefined;
    return {
      url: shareUrl, canonicalUrl: job.urlSnapshot, caption: job.captionSnapshot,
      ...(job.channel === 'X' ? { intentUrl: xIntent(job.captionSnapshot, shareUrl) } : {}),
      ...(job.asset && (isStory(job) || job.channel === 'INSTAGRAM_FEED') ? { media: { url: `/api/v1/workspaces/${workspaceId}/assets/${job.asset.id}`, mime: job.asset.mime, sha256: job.asset.sha256, size: Number(job.asset.bytes) }, ...(sharingAppId ? { metaAppId: sharingAppId } : {}) } : {}),
    };
  });
}
export async function confirmHandoff(workspaceId: string, userId: string, jobId: string, key: string, published: boolean) {
  const endpoint = `jobs/${jobId}/handoff/confirm`;
  const scope = { workspaceId, userId, endpoint, key };
  const payloadHash = hash(JSON.stringify({ published }));
  try {
    return await prisma.$transaction(async tx => {
      await lockWorkspace(tx, workspaceId);
      const existing = await tx.idempotencyRecord.findUnique({ where: { workspaceId_userId_endpoint_key: scope } });
      if (existing) {
        if (existing.payloadHash !== payloadHash) throw new JobActionError(409, 'IDEMPOTENCY_CONFLICT', 'İşlem anahtarı farklı içerikle kullanılmış.');
        return existing.response;
      }
      const job = await lockedJob(tx, workspaceId, jobId);
      if (job.state !== 'OPENED' || !['X', 'INSTAGRAM_STORY', 'INSTAGRAM_FEED'].includes(job.channel) || (job.channel === 'INSTAGRAM_FEED' && job.modeSnapshot !== 'ASSISTED')) throw new JobActionError(409, 'HANDOFF_NOT_OPEN', 'Önce paylaşım ekranını açın.');
      const next = transitionJob({ state: job.state, revision: job.revision }, job.revision, published ? { type: 'CONFIRM_MANUAL', confirmed: true } : { type: 'RETURN_HANDOFF' });
      const now = new Date();
      await tx.publishJob.update({ where: { id: job.id }, data: { state: next.state, revision: next.revision } });
      await tx.handoff.update({ where: { jobId }, data: { status: next.state, confirmationAt: published ? now : null, confirmationBy: published ? userId : null } });
      await audit(tx, workspaceId, userId, jobId, published ? 'HANDOFF_CONFIRMED' : 'HANDOFF_NOT_PUBLISHED');
      const result = { state: next.state, revision: next.revision };
      await tx.idempotencyRecord.create({ data: { ...scope, payloadHash, response: result, expiresAt: new Date(Date.now() + 86400000) } });
      return result;
    });
  } catch (cause) {
    const prior = await prisma.idempotencyRecord.findUnique({ where: { workspaceId_userId_endpoint_key: scope } });
    if (prior) {
      if (prior.payloadHash !== payloadHash) throw new JobActionError(409, 'IDEMPOTENCY_CONFLICT', 'İşlem anahtarı farklı içerikle kullanılmış.');
      return prior.response;
    }
    throw cause;
  }
}
