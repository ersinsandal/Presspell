type Previous = { state: string; channel: string; modeSnapshot: string; accountKey: string; articleVersionId: string; policySnapshot: unknown; article: { currentVersionId: string | null; status: string } };
type Config = { enabled: boolean; mode: string; accountId: string | null; textOptions: unknown } | null;
export function correctionEligibility(job: Previous, config: Config): { articleVersionId: string; rights: 'IMAGE' | 'CONTENT' | 'NONE' } | null {
  const current = job.article.currentVersionId;
  if (!['PUBLISHED', 'MANUAL_CONFIRMED'].includes(job.state) || !current || current === job.articleVersionId || ['REMOVED', 'ARCHIVED'].includes(job.article.status) || !config?.enabled || config.mode !== job.modeSnapshot) return null;
  if (job.channel === 'X') return job.modeSnapshot === 'ASSISTED' && job.accountKey === 'handoff' ? { articleVersionId: current, rights: 'NONE' } : null;
  if (job.channel === 'INSTAGRAM_STORY') return job.modeSnapshot === 'ASSISTED_LINK' && job.accountKey === 'handoff' ? { articleVersionId: current, rights: 'IMAGE' } : null;
  if (!['FACEBOOK', 'INSTAGRAM_FEED'].includes(job.channel) || !['AUTO', 'APPROVAL'].includes(job.modeSnapshot) || !config.accountId || config.accountId !== job.accountKey) return null;
  const options = config.textOptions && typeof config.textOptions === 'object' && !Array.isArray(config.textOptions) ? config.textOptions as Record<string, unknown> : {};
  const old = job.policySnapshot && typeof job.policySnapshot === 'object' && !Array.isArray(job.policySnapshot) ? job.policySnapshot as Record<string, unknown> : {};
  const link = job.channel === 'FACEBOOK' && options.postType === 'LINK';
  if (job.channel === 'FACEBOOK' && link !== (old.postType === 'LINK')) return null;
  if (link && !['AUTO', 'APPROVAL'].includes(job.modeSnapshot)) return null;
  return { articleVersionId: current, rights: link ? 'CONTENT' : 'IMAGE' };
}


