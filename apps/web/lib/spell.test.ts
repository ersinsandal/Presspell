import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), approve: vi.fn(), snapshot: vi.fn() }));
vi.mock('@presspell/db', () => ({ prisma: { publishJob: { findFirst: mocks.findFirst } } }));
vi.mock('./job-actions', () => ({ approveJob: mocks.approve, jobSnapshotHash: mocks.snapshot, JobActionError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message); } } }));
import { approveSpell, spellApprovable } from './spell';
const job = { id: 'j', articleVersionId: 'v', article: { currentVersionId: 'v', status: 'READY' }, state: 'APPROVAL', approvedAt: null };
beforeEach(() => { vi.resetAllMocks(); mocks.findFirst.mockResolvedValue(job); mocks.snapshot.mockReturnValue('hash'); mocks.approve.mockResolvedValue({ state: 'SCHEDULED' }); });
it('keeps workspace and article scope and delegates exact preview approval', async () => {
  expect(await approveSpell('w', 'a', 'u', [{ id: 'j', revision: 3, snapshotHash: 'hash' }])).toEqual({ results: [{ id: 'j', ok: true, state: 'SCHEDULED' }] });
  expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'j', workspaceId: 'w', articleId: 'a' } }));
  expect(mocks.approve).toHaveBeenCalledWith('w', 'u', 'j', { revision: 3, snapshotHash: 'hash', decision: 'APPROVE' });
});
it('rejects changed source and changed preview without approval', async () => {
  mocks.findFirst.mockResolvedValue({ ...job, article: { currentVersionId: 'other', status: 'READY' } });
  expect((await approveSpell('w', 'a', 'u', [{ id: 'j', revision: 3, snapshotHash: 'hash' }])).results[0]?.ok).toBe(false);
  mocks.findFirst.mockResolvedValue(job);
  expect((await approveSpell('w', 'a', 'u', [{ id: 'j', revision: 3, snapshotHash: 'wrong' }])).results[0]?.ok).toBe(false);
  expect(mocks.approve).not.toHaveBeenCalled();
});
it('does not approve again on retry after confirmed approval', async () => {
  mocks.findFirst.mockResolvedValue({ ...job, state: 'PUBLISHED', approvedAt: new Date() });
  expect((await approveSpell('w', 'a', 'u', [{ id: 'j', revision: 3, snapshotHash: 'hash' }])).results[0]?.state).toBe('PUBLISHED');
  expect(mocks.approve).not.toHaveBeenCalled();
});
it('one channel failure does not suppress another channel approval', async () => {
  mocks.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(job);
  const result = await approveSpell('w', 'a', 'u', [{ id: 'missing', revision: 3, snapshotHash: 'hash' }, { id: 'j', revision: 3, snapshotHash: 'hash' }]);
  expect(result.results.map(r => r.ok)).toEqual([false, true]);
});
it('unknown outcomes and published jobs are not offered for a new approval', () => {
  expect(spellApprovable({ state: 'UNKNOWN', channel: 'FACEBOOK' })).toBe(false);
  expect(spellApprovable({ state: 'PUBLISHED', channel: 'FACEBOOK' })).toBe(false);
  expect(spellApprovable({ state: 'REVIEW', channel: 'X' })).toBe(false);
  expect(spellApprovable({ state: 'REVIEW', channel: 'FACEBOOK' })).toBe(true);
});
