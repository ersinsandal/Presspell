import { describe, expect, it } from 'vitest';
import { decideJobOperation, JobManagementError } from './job-management';
const job = { state: 'UNKNOWN', revision: 4, channel: 'FACEBOOK' } as const;
const resolution = { type: 'RESOLVE', revision: 4, reason: 'Hesap incelendi', evidence: 'Sayfa gönderileri kontrol edildi', confirmed: true, resolution: 'NOT_PUBLISHED' } as const;
describe('job management safety', () => {
  it('requires an administrator and explicit evidence for unknown outcomes', () => {
    expect(() => decideJobOperation(job, 'EDITOR', resolution)).toThrowError(JobManagementError);
    expect(() => decideJobOperation(job, 'ADMIN', { ...resolution, evidence: '' })).toThrowError(JobManagementError);
    expect(decideJobOperation(job, 'ADMIN', resolution)).toEqual({ state: 'REVIEW', revision: 5 });
    expect(() => decideJobOperation(job, 'ADMIN', { ...resolution, resolution: 'PUBLISHED' })).toThrowError(JobManagementError);
    expect(() => decideJobOperation(job, 'ADMIN', { ...resolution, resolution: 'PUBLISHED', externalPermalink: 'https://facebook.com.evil.invalid/post/1' })).toThrowError(JobManagementError);
    expect(decideJobOperation(job, 'OWNER', { ...resolution, resolution: 'PUBLISHED', externalPostId: '123_456' }).state).toBe('PUBLISHED');
  });
  it('prevents cancellation after handoff, publication, or an ambiguous remote request', () => {
    for (const state of ['OPENED', 'PUBLISHING', 'PUBLISHED', 'UNKNOWN'] as const) expect(() => decideJobOperation({ ...job, state }, 'ADMIN', { type: 'CANCEL', revision: 4, reason: 'duraklat' })).toThrowError(JobManagementError);
    expect(decideJobOperation({ ...job, state: 'QUEUED' }, 'EDITOR', { type: 'CANCEL', revision: 4, reason: 'iptal' }).state).toBe('CANCELLED');
  });
  it('does not retry UNKNOWN or skip a fresh review after a correctable failure', () => {
    const retry = { type: 'RETRY', revision: 4, reason: 'hesap düzeltildi', correctable: true } as const;
    expect(() => decideJobOperation(job, 'ADMIN', retry)).toThrowError(JobManagementError);
    expect(decideJobOperation({ ...job, state: 'FAILED' }, 'EDITOR', retry).state).toBe('REVIEW');
    expect(() => decideJobOperation({ ...job, state: 'FAILED' }, 'VIEWER', retry)).toThrowError(JobManagementError);
    expect(() => decideJobOperation({ ...job, state: 'FAILED' }, 'ADMIN', { ...retry, revision: 3 })).toThrowError(JobManagementError);
  });
});
