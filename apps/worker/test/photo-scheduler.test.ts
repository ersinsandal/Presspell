import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ findMany: vi.fn(), updateMany: vi.fn(), transaction: vi.fn() }));
vi.mock('@presspell/db', () => ({ prisma: { publishJob: { findMany: db.findMany, updateMany: db.updateMany }, $transaction: db.transaction } }));
import { processDuePhotoJobs } from '../src/photo-publisher';

describe('photo scheduler safety', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    delete process.env.DEMO_MODE;
    db.updateMany.mockResolvedValue({ count: 1 });
  });
  afterEach(() => { delete process.env.ALLOW_LIVE_PUBLISHING; delete process.env.DEMO_MODE; });

  it('defers a busy account and inspects the next independent job', async () => {
    db.findMany.mockResolvedValue([{ id: 'busy', revision: 1 }, { id: 'other', revision: 3 }]);
    db.transaction.mockRejectedValueOnce(new Error('ACCOUNT_BUSY')).mockRejectedValueOnce(new Error('SOURCE_CHANGED_OR_UNAVAILABLE'));
    const transport = vi.fn();
    await processDuePhotoJobs(transport as typeof fetch, 'fixture-workspace');
    expect(db.transaction).toHaveBeenCalledTimes(2);
    expect(db.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ id: 'busy', revision: 1 }), data: expect.objectContaining({ runAt: expect.any(Date) }) }));
    expect(db.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: expect.objectContaining({ id: 'other', revision: 3 }), data: expect.objectContaining({ state: 'REVIEW' }) }));
    expect(transport).not.toHaveBeenCalled();
  });

  it('cannot invalidate a newer revision after a stale preflight failure', async () => {
    const current = { revision: 2, state: 'SCHEDULED', approvedBy: 'editor' };
    db.findMany.mockResolvedValue([{ id: 'job', revision: 1 }]);
    db.transaction.mockRejectedValueOnce(new Error('SNAPSHOT_CHANGED'));
    db.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.revision !== current.revision) return { count: 0 };
      Object.assign(current, data); return { count: 1 };
    });
    await processDuePhotoJobs(vi.fn() as typeof fetch, 'fixture-workspace');
    expect(current).toEqual({ revision: 2, state: 'SCHEDULED', approvedBy: 'editor' });
    expect(db.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ revision: 1 }) }));
  });

  it('does nothing when demo mode is enabled', async () => {
    process.env.DEMO_MODE = 'true'; const transport = vi.fn();
    await processDuePhotoJobs(transport as typeof fetch, 'fixture-workspace');
    expect(db.findMany).not.toHaveBeenCalled(); expect(transport).not.toHaveBeenCalled();
  });
});
