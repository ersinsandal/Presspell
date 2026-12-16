import { describe, expect, it } from 'vitest';
import { correctionEligibility } from '../src/correction-eligibility';

describe('correction eligibility', () => {
  const article = { currentVersionId: 'new', status: 'REVIEW' };
  const x = { state: 'MANUAL_CONFIRMED', channel: 'X', modeSnapshot: 'ASSISTED', accountKey: 'handoff', articleVersionId: 'old', policySnapshot: {}, article };
  const xConfig = { enabled: true, mode: 'ASSISTED', accountId: null, textOptions: {} };
  it('requires a prior terminal publication, current changed version and enabled unchanged handoff mode', () => {
    expect(correctionEligibility(x, xConfig)).toEqual({ articleVersionId: 'new', rights: 'NONE' });
    expect(correctionEligibility({ ...x, state: 'UNKNOWN' }, xConfig)).toBeNull();
    expect(correctionEligibility({ ...x, article: { ...article, currentVersionId: 'old' } }, xConfig)).toBeNull();
    expect(correctionEligibility({ ...x, article: { ...article, status: 'REMOVED' } }, xConfig)).toBeNull();
    expect(correctionEligibility(x, { ...xConfig, enabled: false })).toBeNull();
  });
  it('requires the same Facebook account, mode and format with distinct rights', () => {
    const facebook = { ...x, state: 'PUBLISHED', channel: 'FACEBOOK', modeSnapshot: 'APPROVAL', accountKey: 'account', policySnapshot: { postType: 'LINK' } };
    const config = { enabled: true, mode: 'APPROVAL', accountId: 'account', textOptions: { postType: 'LINK' } };
    expect(correctionEligibility(facebook, config)?.rights).toBe('CONTENT');
    expect(correctionEligibility(facebook, { ...config, accountId: 'other' })).toBeNull();
    expect(correctionEligibility(facebook, { ...config, textOptions: { postType: 'PHOTO' } })).toBeNull();
    expect(correctionEligibility({ ...facebook, policySnapshot: {} }, { ...config, textOptions: { postType: 'PHOTO' } })?.rights).toBe('IMAGE');
  });
});
