import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { metaApprovalProblems, type MetaApprovalContext } from './meta-approval';
const optionsFingerprint = createHash('sha256').update('{}').digest('hex');
function valid(): MetaApprovalContext {
  return { now: new Date('2026-12-08T00:00:00Z'), secretPresent: true,
    job: { channel: 'FACEBOOK', modeSnapshot: 'APPROVAL', accountKey: 'account', workspaceId: 'workspace', articleVersionId: 'version', urlSnapshot: 'https://news.example/a', captionSnapshot: 'Original body', policySnapshot: { rightsConfirmed: true, contentHash: 'content', optionsFingerprint, qualityReasons: [] } },
    article: { currentVersionId: 'version', canonicalUrl: 'https://news.example/a' }, version: { id: 'version', contentHash: 'content', bodyText: 'Original body' },
    asset: { kind: 'FEED_JPEG', mime: 'image/jpeg', workspaceId: 'workspace', articleVersionId: 'version', bytes: 1000n, width: 1080, height: 1080 },
    config: { enabled: true, mode: 'APPROVAL', accountId: 'account', textOptions: {} },
    account: { id: 'account', workspaceId: 'workspace', provider: 'META', health: 'CONNECTED', accountType: 'FB_PAGE', verifiedAt: new Date('2026-12-01'), encryptedTokenRef: 'secret', tokenExpiresAt: null, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] },
  } as unknown as MetaApprovalContext;
}
describe('Meta photo approval guard', () => {
  it('reports an unconnected account without falsely claiming the saved channel changed', () => {
    const input = valid();
    const problems = metaApprovalProblems({ ...input, account: null, secretPresent: false, config: { ...input.config!, accountId: null }, job: { ...input.job, accountKey: 'unbound' } });
    expect(problems).toEqual(['ACCOUNT_NOT_READY']);
  });
  it('accepts only a rights-cleared photo, exact source version, account and required permissions', () => {
    const input = valid(); expect(metaApprovalProblems(input)).toEqual([]);
    expect(metaApprovalProblems({ ...input, secretPresent: false })).toContain('ACCOUNT_NOT_READY');
    expect(metaApprovalProblems({ ...input, account: { ...input.account!, scopes: [] } })).toContain('ACCOUNT_NOT_READY');
    expect(metaApprovalProblems({ ...input, config: { ...input.config!, accountId: 'other' } })).toContain('CHANNEL_CHANGED');
    expect(metaApprovalProblems({ ...input, article: { ...input.article, currentVersionId: 'other' } })).toContain('ARTICLE_CHANGED');
    expect(metaApprovalProblems({ ...input, job: { ...input.job, policySnapshot: { rightsConfirmed: true, contentHash: 'content', qualityReasons: ['SENSITIVE_REVIEW'] } } })).toContain('EDITORIAL_REVIEW_REQUIRED');
    const instagram = { ...input, job: { ...input.job, channel: 'INSTAGRAM_FEED' as const, policySnapshot: { rightsConfirmed: true, contentHash: 'content', optionsFingerprint, qualityReasons: ['SHORTENED_REQUIRES_REVIEW'] } }, account: { ...input.account!, accountType: 'IG_CREATOR' as const, scopes: ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement'] } };
    expect(metaApprovalProblems(instagram)).toEqual([]);
    expect(metaApprovalProblems({ ...instagram, job: { ...instagram.job, policySnapshot: { rightsConfirmed: true, contentHash: 'content', qualityReasons: ['NO_SAFE_SELECTION'] } } })).toContain('EDITORIAL_REVIEW_REQUIRED');
    expect(metaApprovalProblems({ ...input, asset: null })).toContain('MEDIA_UNAVAILABLE');
    expect(metaApprovalProblems({ ...input, job: { ...input.job, captionSnapshot: 'truncated' } })).toContain('CAPTION_INVALID');
  });
  it('binds an assetless Facebook approval to the explicitly cleared full text and canonical link', () => {
    const input = valid();
    const textOptions = { postType: 'LINK' };
    const policySnapshot = { rightsConfirmed: true, contentHash: 'content', optionsFingerprint: createHash('sha256').update(JSON.stringify(textOptions)).digest('hex'), qualityReasons: ['MISSING_MEDIA'], postType: 'LINK', utmEnabled: false, publicationLink: input.article.canonicalUrl };
    const linked = { ...input, asset: null, config: { ...input.config!, textOptions }, job: { ...input.job, policySnapshot } };
    expect(metaApprovalProblems(linked)).toEqual([]);
    expect(metaApprovalProblems({ ...linked, job: { ...linked.job, captionSnapshot: 'Original body plus an unapproved edit' } })).toContain('CAPTION_INVALID');
    expect(metaApprovalProblems({ ...linked, job: { ...linked.job, policySnapshot: { ...policySnapshot, publicationLink: 'https://other.example/a' } } })).toContain('LINK_UNAVAILABLE');
    expect(metaApprovalProblems({ ...linked, job: { ...linked.job, policySnapshot: { ...policySnapshot, rightsConfirmed: false } } })).toContain('EDITORIAL_REVIEW_REQUIRED');
    const onlyLink = { ...linked, job: { ...linked.job, captionSnapshot: '', policySnapshot: { ...policySnapshot, linkOnly: true } } };
    expect(metaApprovalProblems(onlyLink)).toEqual([]);
    expect(metaApprovalProblems({ ...onlyLink, job: { ...onlyLink.job, captionSnapshot: 'İstenmeyen metin' } })).toContain('CAPTION_INVALID');
    expect(metaApprovalProblems({ ...onlyLink, job: { ...onlyLink.job, policySnapshot: { ...policySnapshot, linkOnly: true, rightsConfirmed: false } } })).toContain('EDITORIAL_REVIEW_REQUIRED');
  });
});
