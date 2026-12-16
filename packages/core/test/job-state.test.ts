import { describe, expect, it } from 'vitest';
import { isTerminalJobState, recoverExpiredLease, transitionJob, TransitionError, type JobSnapshot } from '../src/index';
const job = (state: JobSnapshot['state']): JobSnapshot => ({ state, revision: 3 });
const move = (state: JobSnapshot['state'], event: Parameters<typeof transitionJob>[2]) => transitionJob(job(state), 3, event);

describe('publication lifecycle', () => {
  it('requires a fresh revision and a matching approval snapshot', () => {
    expect(() => transitionJob(job('APPROVAL'), 2, { type: 'APPROVE', destination: 'SCHEDULED', snapshotMatches: true })).toThrowError(TransitionError);
    expect(() => move('APPROVAL', { type: 'APPROVE', destination: 'SCHEDULED', snapshotMatches: false })).toThrowError(TransitionError);
    expect(move('APPROVAL', { type: 'APPROVE', destination: 'SCHEDULED', snapshotMatches: true })).toMatchObject({ state: 'SCHEDULED', revision: 4 });
  });
  it('requires live permission and a current snapshot immediately before publishing', () => {
    expect(() => move('QUEUED', { type: 'BEGIN_PUBLISH', liveAllowed: false, snapshotCurrent: true })).toThrowError(TransitionError);
    expect(() => move('QUEUED', { type: 'BEGIN_PUBLISH', liveAllowed: true, snapshotCurrent: false })).toThrowError(TransitionError);
    expect(move('QUEUED', { type: 'BEGIN_PUBLISH', liveAllowed: true, snapshotCurrent: true }).state).toBe('PUBLISHING');
  });
  it('never converts an ambiguous send into a retry', () => {
    expect(move('PUBLISHING', { type: 'PUBLISH_FAILED', delivery: 'AMBIGUOUS', retryable: true }).state).toBe('UNKNOWN');
    expect(move('PUBLISHING', { type: 'PUBLISH_FAILED', delivery: 'NOT_SENT', retryable: true }).state).toBe('RETRY');
    expect(() => move('UNKNOWN', { type: 'ENQUEUE' })).toThrowError(TransitionError);
    expect(() => move('UNKNOWN', { type: 'RETRY_FAILED', correctable: true, explicitlyRequested: true })).toThrowError(TransitionError);
    expect(recoverExpiredLease('PUBLISHING', true)).toBe('UNKNOWN');
    expect(recoverExpiredLease('PUBLISHING', false)).toBe('QUEUED');
  });
  it('requires admin evidence and explicit confirmation to resolve UNKNOWN', () => {
    const base = { type: 'RESOLVE_UNKNOWN', resolution: 'NOT_PUBLISHED', reason: 'account checked', evidence: 'operator inspection', explicitlyConfirmed: true } as const;
    expect(() => move('UNKNOWN', { ...base, actorRole: 'EDITOR' })).toThrowError(TransitionError);
    expect(() => move('UNKNOWN', { ...base, actorRole: 'ADMIN', evidence: '' })).toThrowError(TransitionError);
    expect(() => move('UNKNOWN', { ...base, actorRole: 'ADMIN', explicitlyConfirmed: false })).toThrowError(TransitionError);
    expect(move('UNKNOWN', { ...base, actorRole: 'ADMIN' }).state).toBe('QUEUED');
    expect(move('UNKNOWN', { ...base, actorRole: 'OWNER', resolution: 'PUBLISHED' }).state).toBe('PUBLISHED');
  });
  it('does not treat opening a composer as a publication', () => {
    expect(() => move('READY', { type: 'OPEN_HANDOFF', allowed: false })).toThrowError(TransitionError);
    expect(move('READY', { type: 'OPEN_HANDOFF', allowed: true }).state).toBe('OPENED');
    expect(() => move('OPENED', { type: 'CONFIRM_MANUAL', confirmed: false })).toThrowError(TransitionError);
    expect(move('OPENED', { type: 'CONFIRM_MANUAL', confirmed: true }).state).toBe('MANUAL_CONFIRMED');
  });
  it('preserves the paused state and protects final outcomes', () => {
    const paused = move('SCHEDULED', { type: 'PAUSE', reason: 'emergency' });
    expect(transitionJob(paused, 4, { type: 'RESUME' }).state).toBe('SCHEDULED');
    expect(() => move('PUBLISHED', { type: 'CANCEL', reason: 'late' })).toThrowError(TransitionError);
    expect(() => move('MANUAL_CONFIRMED', { type: 'BEGIN_PREPARATION' })).toThrowError(TransitionError);
    expect(isTerminalJobState('PUBLISHED')).toBe(true);
    expect(isTerminalJobState('FAILED')).toBe(true);
    expect(isTerminalJobState('UNKNOWN')).toBe(false);
    expect(() => move('FAILED', { type: 'RETRY_FAILED', correctable: false, explicitlyRequested: true })).toThrowError(TransitionError);
    expect(move('FAILED', { type: 'RETRY_FAILED', correctable: true, explicitlyRequested: true }).state).toBe('REVIEW');
  });
});

describe('approval binding', () => {
  it('invalidates the snapshot when content, account or policy changes', async () => {
    const { approvalSnapshotMatches } = await import('../src/index');
    const approved = { articleRevision: 1, captionHash: 'caption', mediaFingerprint: 'image', accountId: 'account', mode: 'APPROVAL', ruleVersion: 2 };
    expect(approvalSnapshotMatches(approved, { ...approved })).toBe(true);
    for (const change of [{ articleRevision: 2 }, { captionHash: 'edited' }, { mediaFingerprint: 'new' }, { accountId: 'other' }, { mode: 'AUTO' }, { ruleVersion: 3 }]) {
      expect(approvalSnapshotMatches(approved, { ...approved, ...change })).toBe(false);
    }
  });
});
