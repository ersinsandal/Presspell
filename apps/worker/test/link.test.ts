import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@presspell/db';
import { prepareFacebookLinkJob } from '../src/link';

function fixture(postType = 'LINK') {
  const article = { id: 'article', workspaceId: 'workspace', currentVersionId: 'version', canonicalUrl: 'https://example.com/haber?id=4', publishedAt: null };
  const version = { id: 'version', articleId: 'article', workspaceId: 'workspace', title: 'Başlık', bodyText: 'Tam özgün haber metni.', credit: 'Ajans', category: null, contentHash: 'source-hash', qualityReasons: [] };
  const config = { enabled: true, mode: 'AUTO', accountId: 'account', delaySeconds: 60, textOptions: { postType, includeHeadline: true } };
  const createMany = vi.fn().mockResolvedValue({ count: 1 });
  const tx = { article: { findFirst: vi.fn().mockResolvedValue(article) }, articleVersion: { findFirst: vi.fn().mockResolvedValue(version) }, channelConfig: { findUnique: vi.fn().mockResolvedValue(config) }, workspace: { findUnique: vi.fn().mockResolvedValue({ settings: { tracking: { utmEnabled: true } } }) }, publishJob: { createMany } } as unknown as Prisma.TransactionClient;
  return { tx, createMany, version };
}

describe('Facebook link-card preparation', () => {
  it('snapshots the source link without adding a message or a photo', async () => {
    const { tx, createMany } = fixture();
    await prepareFacebookLinkJob(tx, 'workspace', 'article', 'version', new Date(0), true);
    const job = createMany.mock.calls[0][0].data[0];
    expect(job.state).toBe('REVIEW'); expect(job.assetId).toBeUndefined();
    expect(job.captionSnapshot).toBe('');
    expect(job.urlSnapshot).toBe('https://example.com/haber?id=4');
    expect(job.policySnapshot).toMatchObject({ postType: 'LINK', linkOnly: true, rightsConfirmed: true, qualityReasons: [] });
    const link = new URL(job.policySnapshot.publicationLink);
    expect(link.searchParams.get('id')).toBe('4'); expect(link.searchParams.get('utm_content')).toBe('link');
    expect(link.searchParams.get('utm_source')).toBe('facebook');
  });
  it('requires content rights and does not alter the default photo mode', async () => {
    const link = fixture(); await prepareFacebookLinkJob(link.tx, 'workspace', 'article', 'version', new Date(0), false);
    expect(link.createMany.mock.calls[0][0].data[0].policySnapshot.qualityReasons).toContain('CONTENT_RIGHTS_NOT_CONFIRMED');
    expect(link.createMany.mock.calls[0][0].data[0].lastErrorSummary).toContain('paylaşım hakkını');
    const photo = fixture('PHOTO'); await prepareFacebookLinkJob(photo.tx, 'workspace', 'article', 'version', new Date(0), true);
    expect(photo.createMany).not.toHaveBeenCalled();
  });
  it('does not include the source body in the link-only job', async () => {
    const empty = fixture(); empty.version.bodyText = '  ';
    await prepareFacebookLinkJob(empty.tx, 'workspace', 'article', 'version', new Date(0), true);
    expect(empty.createMany.mock.calls[0][0].data[0].captionSnapshot).toBe('');
    const long = fixture(); long.version.bodyText = 'x'.repeat(60_001);
    await prepareFacebookLinkJob(long.tx, 'workspace', 'article', 'version', new Date(0), true);
    const job = long.createMany.mock.calls[0][0].data[0];
    expect(job.captionSnapshot).toBe('');
  });
});
