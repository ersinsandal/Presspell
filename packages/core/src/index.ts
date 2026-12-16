/** Database JobState names map to the more verbose lifecycle names in §11. */
export type JobState = 'NEW' | 'PREPARING' | 'REVIEW' | 'APPROVAL' | 'SCHEDULED' | 'QUEUED' | 'PUBLISHING' | 'READY' | 'OPENED' | 'MANUAL_CONFIRMED' | 'PUBLISHED' | 'RETRY' | 'PAUSED' | 'SKIPPED' | 'CANCELLED' | 'FAILED' | 'UNKNOWN';
export type PreSendState = 'NEW' | 'PREPARING' | 'REVIEW' | 'APPROVAL' | 'SCHEDULED' | 'QUEUED' | 'READY' | 'RETRY';
export type JobEvent =
  | { type: 'BEGIN_PREPARATION' }
  | { type: 'PREPARED'; destination: 'REVIEW' | 'APPROVAL' | 'SCHEDULED' | 'READY' }
  | { type: 'APPROVE'; destination: 'SCHEDULED' | 'READY'; snapshotMatches: boolean }
  | { type: 'APPROVE_REVIEW'; snapshotMatches: boolean }
  | { type: 'ENQUEUE' }
  | { type: 'BEGIN_PUBLISH'; liveAllowed: boolean; snapshotCurrent: boolean }
  | { type: 'PUBLISH_SUCCEEDED'; remoteId: string }
  | { type: 'PUBLISH_UNCERTAIN' }
  | { type: 'PUBLISH_FAILED'; delivery: 'NOT_SENT' | 'DEFINITIVELY_REJECTED' | 'AMBIGUOUS'; retryable: boolean }
  | { type: 'OPEN_HANDOFF'; allowed: boolean }
  | { type: 'RETURN_HANDOFF' }
  | { type: 'CONFIRM_MANUAL'; confirmed: boolean }
  | { type: 'PAUSE' | 'SKIP' | 'CANCEL'; reason: string }
  | { type: 'RESUME' }
  | { type: 'RETRY_FAILED'; correctable: boolean; explicitlyRequested: boolean }
  | { type: 'RESOLVE_UNKNOWN'; actorRole: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER'; resolution: 'PUBLISHED' | 'MANUAL_CONFIRMED' | 'NOT_PUBLISHED'; evidence: string; reason: string; explicitlyConfirmed: boolean };

export interface JobSnapshot { state: JobState; revision: number; pausedFrom?: PreSendState; }
export interface TransitionResult extends JobSnapshot { reasonCode: string; }
export class TransitionError extends Error {
  readonly status = 409;
  constructor(readonly code: string, message: string) { super(message); this.name = 'TransitionError'; }
}
const preSend = new Set<JobState>(['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY', 'RETRY']);
const terminal = new Set<JobState>(['PUBLISHED', 'MANUAL_CONFIRMED', 'SKIPPED', 'CANCELLED', 'FAILED']);
export const isTerminalJobState = (state: JobState): boolean => terminal.has(state);
const nonempty = (value: string): boolean => value.trim().length > 0;
function reject(code: string): never { throw new TransitionError(code, 'Job transition is not permitted.'); }

/**
 * Compute the next state without side effects. A caller must atomically compare
 * revision, persist the result, and write an audit record in the same transaction.
 */
export function transitionJob(job: JobSnapshot, expectedRevision: number, event: JobEvent): TransitionResult {
  if (!Number.isSafeInteger(job.revision) || job.revision < 1 || job.revision !== expectedRevision) reject('REVISION_CONFLICT');
  let next: JobState | undefined;
  switch (event.type) {
    case 'BEGIN_PREPARATION': if (job.state === 'NEW' || job.state === 'REVIEW') next = 'PREPARING'; break;
    case 'PREPARED': if (job.state === 'PREPARING') next = event.destination; break;
    case 'APPROVE': if (job.state === 'APPROVAL' && event.snapshotMatches) next = event.destination; break;
    case 'APPROVE_REVIEW': if (job.state === 'REVIEW' && event.snapshotMatches) next = 'SCHEDULED'; break;
    case 'ENQUEUE': if (job.state === 'SCHEDULED' || job.state === 'RETRY') next = 'QUEUED'; break;
    case 'BEGIN_PUBLISH': if (job.state === 'QUEUED' && event.liveAllowed && event.snapshotCurrent) next = 'PUBLISHING'; break;
    case 'PUBLISH_SUCCEEDED': if (job.state === 'PUBLISHING' && nonempty(event.remoteId)) next = 'PUBLISHED'; break;
    case 'PUBLISH_UNCERTAIN': if (job.state === 'PUBLISHING') next = 'UNKNOWN'; break;
    case 'PUBLISH_FAILED':
      if (job.state === 'PUBLISHING') next = event.delivery === 'AMBIGUOUS' ? 'UNKNOWN' : event.retryable ? 'RETRY' : 'FAILED';
      break;
    case 'OPEN_HANDOFF': if (job.state === 'READY' && event.allowed) next = 'OPENED'; break;
    case 'RETURN_HANDOFF': if (job.state === 'OPENED') next = 'READY'; break;
    case 'CONFIRM_MANUAL': if (job.state === 'OPENED' && event.confirmed) next = 'MANUAL_CONFIRMED'; break;
    case 'PAUSE': if (preSend.has(job.state) && nonempty(event.reason)) next = 'PAUSED'; break;
    case 'SKIP': if ((preSend.has(job.state) || job.state === 'PAUSED') && nonempty(event.reason)) next = 'SKIPPED'; break;
    case 'CANCEL': if ((preSend.has(job.state) || job.state === 'PAUSED') && nonempty(event.reason)) next = 'CANCELLED'; break;
    case 'RESUME': if (job.state === 'PAUSED' && job.pausedFrom && preSend.has(job.pausedFrom)) next = job.pausedFrom; break;
    case 'RETRY_FAILED': if (job.state === 'FAILED' && event.correctable && event.explicitlyRequested) next = 'REVIEW'; break;
    case 'RESOLVE_UNKNOWN':
      if (job.state === 'UNKNOWN' && (event.actorRole === 'OWNER' || event.actorRole === 'ADMIN') && event.explicitlyConfirmed && nonempty(event.reason) && nonempty(event.evidence)) {
        next = event.resolution === 'NOT_PUBLISHED' ? 'QUEUED' : event.resolution;
      }
      break;
  }
  if (!next) reject(job.state === 'UNKNOWN' ? 'UNKNOWN_REQUIRES_RECONCILIATION' : 'ILLEGAL_TRANSITION');
  return { state: next, revision: job.revision + 1, reasonCode: event.type, ...(event.type === 'PAUSE' ? { pausedFrom: job.state as PreSendState } : {}) };
}

/** Expired preparation leases can be retried; in-flight publication is ambiguous. */
export function recoverExpiredLease(state: JobState, outboundRequestStarted: boolean): JobState {
  if (state === 'PREPARING') return 'REVIEW';
  if (state === 'PUBLISHING') return outboundRequestStarted ? 'UNKNOWN' : 'QUEUED';
  return state;
}

export interface ApprovalSnapshot {
  articleRevision: number;
  captionHash: string;
  mediaFingerprint: string;
  accountId: string | null;
  mode: string;
  ruleVersion: number;
}
/** Approvals bind to the exact content, account and policy version the editor reviewed. */
export function approvalSnapshotMatches(approved: ApprovalSnapshot, current: ApprovalSnapshot): boolean {
  return approved.articleRevision === current.articleRevision && approved.captionHash === current.captionHash &&
    approved.mediaFingerprint === current.mediaFingerprint && approved.accountId === current.accountId &&
    approved.mode === current.mode && approved.ruleVersion === current.ruleVersion;
}

export * from './rules';
export * from './schedule';
