import { it, expect, vi } from 'vitest';
const db = vi.hoisted(() => ({ findMany: vi.fn(), updateMany: vi.fn() }));
const approval = vi.hoisted(() => vi.fn());
vi.mock('@presspell/db', () => ({ prisma: { publishJob: db } }));
vi.mock('../../web/lib/job-actions', () => ({ approveJob: approval, jobSnapshotHash: () => 'snapshot', JobActionError: class extends Error {} }));
import { processSpellApprovals } from '../src/auto-approval';

it('preserves render failure diagnostics instead of treating missing media as an approval task', async () => {
  db.findMany.mockResolvedValue([
    { id: 'story', channel: 'INSTAGRAM_STORY', state: 'REVIEW', asset: null, policySnapshot: {}, lastErrorCode: 'MEDIA_HOST_NOT_ALLOWED' },
    { id: 'feed', channel: 'INSTAGRAM_FEED', state: 'REVIEW', asset: null, policySnapshot: {}, lastErrorCode: 'CACHED_MEDIA_INVALID' },
    { id: 'facebook', channel: 'FACEBOOK', state: 'REVIEW', asset: null, policySnapshot: { postType: 'PHOTO' }, lastErrorCode: 'MEDIA_HOST_NOT_ALLOWED' },
  ]);
  await processSpellApprovals('test');
  expect(approval).not.toHaveBeenCalled();
  expect(db.updateMany).not.toHaveBeenCalled();
});
