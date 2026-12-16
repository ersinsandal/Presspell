import { createHash } from 'node:crypto';
import type { ChannelConfig, MediaAsset, PublishJob, SocialAccount, Article, ArticleVersion } from '@prisma/client';
import { attributionUrl, facebookLinkCaption, isFacebookPublicationLink } from '@presspell/publishing';
function stablePolicyJson(value: unknown): string {
  const ordered = (input: unknown): unknown => Array.isArray(input) ? input.map(ordered) : input && typeof input === 'object' ? Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)])) : input;
  return JSON.stringify(ordered(value));
}
export interface MetaApprovalContext {
  job: PublishJob; article: Article; version: ArticleVersion; asset: MediaAsset | null;
  config: ChannelConfig | null; account: SocialAccount | null; secretPresent: boolean; now: Date;
}
/** Approval binds the exact source version and authorized account, including the asset for photo posts. */
export function metaApprovalProblems(input: MetaApprovalContext): string[] {
  const { job, article, version, asset, config, account, secretPresent, now } = input;
  const problems: string[] = [];
  const assistedFeed = job.channel === 'INSTAGRAM_FEED' && job.modeSnapshot === 'ASSISTED';
  if (!['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel) || (!assistedFeed && !['AUTO', 'APPROVAL'].includes(job.modeSnapshot))) problems.push('MODE_UNSUPPORTED');
  if (article.currentVersionId !== version.id || article.status === 'REMOVED' || job.articleVersionId !== version.id || job.urlSnapshot !== article.canonicalUrl) problems.push('ARTICLE_CHANGED');
  const policy = job.policySnapshot && typeof job.policySnapshot === 'object' && !Array.isArray(job.policySnapshot) ? job.policySnapshot : null;
  const options = config?.textOptions && typeof config.textOptions === 'object' && !Array.isArray(config.textOptions) ? config.textOptions : null;
  const linkCard = job.channel === 'FACEBOOK' && policy?.postType === 'LINK';
  const linkOnly = linkCard && policy?.linkOnly === true;
  if (!policy || policy.rightsConfirmed !== true || policy.contentHash !== version.contentHash || !Array.isArray(policy.qualityReasons) || policy.qualityReasons.some(reason => !(job.channel === 'INSTAGRAM_FEED' && reason === 'SHORTENED_REQUIRES_REVIEW') && !(linkCard && reason === 'MISSING_MEDIA'))) problems.push('EDITORIAL_REVIEW_REQUIRED');
  if (linkCard) {
    if (asset || !isFacebookPublicationLink(article.canonicalUrl, policy?.publicationLink) || typeof policy?.utmEnabled !== 'boolean' || policy.publicationLink !== attributionUrl(article.canonicalUrl, 'FACEBOOK_LINK', policy.utmEnabled)) problems.push('LINK_UNAVAILABLE');
    if (linkOnly ? job.captionSnapshot !== '' : (!version.bodyText.trim() || job.captionSnapshot.length > 60_000 || job.captionSnapshot !== facebookLinkCaption(version, options?.includeHeadline === true))) problems.push('CAPTION_INVALID');
  } else {
    if (!asset || asset.kind !== 'FEED_JPEG' || asset.mime !== 'image/jpeg' || asset.workspaceId !== job.workspaceId || asset.articleVersionId !== version.id || asset.bytes <= 0n || asset.bytes > 8n * 1024n * 1024n || (job.channel === 'INSTAGRAM_FEED' && (!asset.width || !asset.height || asset.width / asset.height < 0.8 || asset.width / asset.height > 1.91))) problems.push('MEDIA_UNAVAILABLE');
    if (!job.captionSnapshot.trim() || (job.channel === 'INSTAGRAM_FEED' && job.captionSnapshot.length > 2200) || (job.channel === 'FACEBOOK' && !job.captionSnapshot.includes(version.bodyText))) problems.push('CAPTION_INVALID');
  }
  const fingerprint = config ? createHash('sha256').update(stablePolicyJson(config.textOptions)).digest('hex') : '';
  if (!config?.enabled || config.mode !== job.modeSnapshot || (config.accountId ?? 'unbound') !== job.accountKey || policy?.optionsFingerprint !== fingerprint || (job.channel === 'FACEBOOK' && linkCard !== (options?.postType === 'LINK'))) problems.push('CHANNEL_CHANGED');
  const required = job.channel === 'FACEBOOK' ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] : ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement'];
  const typeOk = job.channel === 'FACEBOOK' ? account?.accountType === 'FB_PAGE' : (account?.accountType === 'IG_BUSINESS' || account?.accountType === 'IG_CREATOR');
  if (!assistedFeed && (!account || account.id !== config?.accountId || account.workspaceId !== job.workspaceId || account.provider !== 'META' || account.health !== 'CONNECTED' || !account.verifiedAt || !account.encryptedTokenRef || !secretPresent || !typeOk || (account.tokenExpiresAt && account.tokenExpiresAt <= now) || required.some(scope => !account.scopes.includes(scope)))) problems.push('ACCOUNT_NOT_READY');
  return problems;
}
