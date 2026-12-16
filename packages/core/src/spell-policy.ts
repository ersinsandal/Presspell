import { spellSourceGrant } from './source-authorization';

/** Standing publication authority only covers new work from explicitly owned sources. */
export function spellApprovalAuthority(input: {
  settings: unknown; sourceId: string; createdAt: Date; mode: string; channel: string;
  policy: unknown; sourceRemoved: boolean; now: Date;
}): string | null {
  const grant = spellSourceGrant(input.settings);
  if (!grant?.enabled || !grant.sourceRights.includes(input.sourceId) || input.sourceRemoved || !['AUTO', 'ASSISTED', 'ASSISTED_LINK'].includes(input.mode)) return null;
  if (input.createdAt.getTime() < Date.parse(grant.authorizedAt) || input.now.getTime() - input.createdAt.getTime() > 86400000) return null;
  const policy = input.policy && typeof input.policy === 'object' && !Array.isArray(input.policy) ? input.policy as Record<string, unknown> : null;
  if (!policy || (input.channel !== 'X' && policy.rightsConfirmed !== true)) return null;
  const rule = policy.ruleDecision as { requireApproval?: boolean } | undefined;
  if (rule?.requireApproval || policy.correction || policy.captureFallback === true) return null;
  if (input.channel === 'INSTAGRAM_STORY' && policy.fallback === true && !policy.templateVersionId) return null;
  const reasons = Array.isArray(policy.qualityReasons) ? policy.qualityReasons : [];
  if (reasons.some(reason => !(input.channel === 'INSTAGRAM_FEED' && reason === 'SHORTENED_REQUIRES_REVIEW') && !(input.channel === 'FACEBOOK' && policy.postType === 'LINK' && reason === 'MISSING_MEDIA'))) return null;
  return grant.authorizedBy;
}
