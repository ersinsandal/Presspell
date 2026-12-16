import { prisma } from '@presspell/db';
import { approveJob, jobSnapshotHash, JobActionError } from './job-actions';

export type SpellApproval = { id: string; revision: number; snapshotHash: string };
export function spellApprovable(job: { state: string; channel: string }) {
  return job.state === 'APPROVAL' || (job.state === 'REVIEW' && ['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel));
}
export async function spellPreview(workspaceId: string, articleId: string) {
  const article = await prisma.article.findFirst({ where: { id: articleId, workspaceId }, include: { versions: { orderBy: { revision: 'desc' } } } });
  if (!article) throw new JobActionError(404, 'NOT_FOUND', 'Haber bulunamadı.');
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const all = await prisma.publishJob.findMany({ where: { workspaceId, articleId, articleVersionId: article.currentVersionId ?? '', state: { notIn: ['CANCELLED', 'SKIPPED'] } }, include: { article: true, articleVersion: true, asset: true }, orderBy: { createdAt: 'desc' }, take: 50 });
  const channels = new Set<string>();
  const jobs = all.filter(job => { if (channels.has(job.channel)) return false; channels.add(job.channel); return true; });
  const accounts = await prisma.socialAccount.findMany({ where: { workspaceId }, select: { id: true, name: true } });
  return {
    canonicalUrl: article.canonicalUrl,
    title: article.versions.find(v => v.id === article.currentVersionId)?.title ?? 'Haber hazırlanıyor',
    articleVersionId: article.currentVersionId, removed: article.status === 'REMOVED', paused: workspace.masterPaused,
    live: workspace.liveEnabled && process.env.ALLOW_LIVE_PUBLISHING === 'true',
    jobs: jobs.map(job => ({ id: job.id, revision: job.revision, channel: job.channel, state: job.state, caption: job.captionSnapshot, url: job.urlSnapshot,
      snapshotHash: jobSnapshotHash(job), approvable: article.status !== 'REMOVED' && spellApprovable(job),
      automatic: ['AUTO', 'APPROVAL'].includes(job.modeSnapshot) && ['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel),
      account: accounts.find(a => a.id === job.accountKey)?.name ?? 'Uygulamada hesap seçilir',
      error: job.lastErrorSummary,
      media: job.asset ? { url: `/api/v1/workspaces/${workspaceId}/assets/${job.asset.id}`, mime: job.asset.mime } : null,
    })),
  };
}
export async function approveSpell(workspaceId: string, articleId: string, userId: string, selections: SpellApproval[]) {
  const results: { id: string; ok: boolean; state?: string; message?: string }[] = [];
  for (const selected of selections) {
    try {
      const job = await prisma.publishJob.findFirst({ where: { id: selected.id, workspaceId, articleId }, include: { article: true, articleVersion: true, asset: true } });
      if (!job) throw new JobActionError(404, 'NOT_FOUND', 'Bu habere ait paylaşım bulunamadı.');
      if (job.article.status === 'REMOVED' || job.articleVersionId !== job.article.currentVersionId || jobSnapshotHash(job) !== selected.snapshotHash) throw new JobActionError(409, 'SNAPSHOT_CHANGED', 'İçerik değişti; yeniden inceleyin.');
      // A repeated click or lost response must not initiate another publication.
      if (job.approvedAt && ['SCHEDULED', 'READY', 'OPENED', 'PUBLISHING', 'PUBLISHED', 'MANUAL_CONFIRMED'].includes(job.state)) {
        results.push({ id: job.id, ok: true, state: job.state }); continue;
      }
      const result = await approveJob(workspaceId, userId, job.id, { revision: selected.revision, snapshotHash: selected.snapshotHash, decision: 'APPROVE' });
      results.push({ id: job.id, ok: true, state: result.state });
    } catch (error) {
      results.push({ id: selected.id, ok: false, message: error instanceof JobActionError ? error.message : 'İşlem tamamlanamadı; durumu yenileyip kontrol edin.' });
    }
  }
  return { results };
}
