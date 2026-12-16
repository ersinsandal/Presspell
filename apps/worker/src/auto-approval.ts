import { prisma } from '@presspell/db';
import { spellApprovalAuthority } from '../../../packages/core/src/spell-policy';
import { approveJob, jobSnapshotHash, JobActionError } from '../../web/lib/job-actions';

let cursor: string | undefined;

/** Uses the same transactional approval and publication gates as the editor UI. */
export async function processSpellApprovals(_workerId: string) {
  const jobs = await prisma.publishJob.findMany({ where: { state: { in: ['REVIEW', 'APPROVAL'] }, approvedAt: null, createdAt: { gte: new Date(Date.now() - 86400000) }, updatedAt: { lte: new Date(Date.now() - 5000) } }, include: { workspace: true, article: true, articleVersion: true, asset: true }, orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: 40 });
  cursor = jobs.length === 40 ? jobs[jobs.length - 1]?.id : undefined;
  for (const job of jobs) {
    // A render failure is not an approval task. Keep its actionable error intact.
    const policy = job.policySnapshot && typeof job.policySnapshot === 'object' && !Array.isArray(job.policySnapshot) ? job.policySnapshot : {};
    if (job.channel === 'INSTAGRAM_STORY' && job.state !== 'APPROVAL') continue;
    if (['INSTAGRAM_STORY', 'INSTAGRAM_FEED'].includes(job.channel) && !job.asset) continue;
    if (job.channel === 'FACEBOOK' && policy.postType !== 'LINK' && !job.asset) continue;
    const actor = spellApprovalAuthority({ settings: job.workspace.settings, sourceId: job.article.sourceId, createdAt: job.createdAt, mode: job.modeSnapshot, channel: job.channel, policy: job.policySnapshot, sourceRemoved: job.article.status === 'REMOVED', now: new Date() });
    if (!actor) continue;
    try {
      await approveJob(job.workspaceId, actor, job.id, { revision: job.revision, snapshotHash: jobSnapshotHash(job), decision: 'APPROVE' }, { standingSpell: true });
    } catch (error) {
      const code = error instanceof JobActionError ? error.code : 'SPELL_APPROVAL_UNAVAILABLE';
      await prisma.publishJob.updateMany({ where: { id: job.id, revision: job.revision, state: job.state }, data: { lastErrorCode: code, lastErrorSummary: error instanceof JobActionError ? error.message : 'Spell onayı tamamlanamadı; tekrar kontrol edilecek.' } });
    }
  }
}
