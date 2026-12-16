import { describe, expect, it } from 'vitest';
import { DraftError, validateDraft, type DraftInput } from './draft-actions';
const now = new Date('2026-12-09T12:00:00Z');
type DraftJob = Parameters<typeof validateDraft>[0];
const base = { revision: 2, state: 'SCHEDULED', attemptCount: 0, externalContainerId: null, externalPostId: null, channel: 'INSTAGRAM_FEED', captionSnapshot: 'Eski metin Kaynak', runAt: new Date('2026-12-09T12:30:00Z'), createdAt: new Date('2026-12-09T11:00:00Z'), articleVersionId: 'version', article: { currentVersionId: 'version', status: 'READY' }, articleVersion: { bodyText: 'Özgün haber gövdesi', credit: 'Kaynak', imageCredit: null } } as unknown as DraftJob;
const edit = { revision: 2, caption: 'Yeni metin Kaynak' } satisfies DraftInput;
describe('draft safeguards', () => {
  it('routes a changed Meta draft to review, preserving explicit approval requirements', () => {
    expect(validateDraft(base, edit, now)).toMatchObject({ caption: 'Yeni metin Kaynak', changedCaption: true, nextState: 'REVIEW' });
    expect(() => validateDraft(base, { ...edit, caption: 'Kredisiz metin' }, now)).toThrowError(DraftError);
    expect(() => validateDraft(base, { ...edit, caption: `${'a'.repeat(2200)} Kaynak` }, now)).toThrowError(DraftError);
  });
  it('enforces revision, source version and no transmission or ambiguous outcome', () => {
    expect(() => validateDraft(base, { ...edit, revision: 1 }, now)).toThrowError(DraftError);
    expect(() => validateDraft({ ...base, state: 'UNKNOWN' }, edit, now)).toThrowError(DraftError);
    expect(() => validateDraft({ ...base, attemptCount: 1 }, edit, now)).toThrowError(DraftError);
    expect(() => validateDraft({ ...base, externalContainerId: '123' }, edit, now)).toThrowError(DraftError);
    expect(() => validateDraft({ ...base, article: { ...base.article, currentVersionId: 'other' } }, edit, now)).toThrowError(DraftError);
  });
  it('preserves Facebook body, X headline and Story media', () => {
    const facebook = { ...base, channel: 'FACEBOOK' as const };
    expect(() => validateDraft(facebook, edit, now)).toThrowError(DraftError);
    expect(validateDraft(facebook, { ...edit, caption: 'Özgün haber gövdesi\n\nKaynak' }, now).nextState).toBe('REVIEW');
    expect(() => validateDraft({ ...base, channel: 'X' }, edit, now)).toThrowError(DraftError);
    expect(() => validateDraft({ ...base, channel: 'INSTAGRAM_STORY' }, edit, now)).toThrowError(DraftError);
  });
  it('requires a future time within the existing stale-review boundary', () => {
    expect(() => validateDraft(base, { revision: 2, runAt: '2026-12-09T11:59:00Z' }, now)).toThrowError(DraftError);
    expect(() => validateDraft(base, { revision: 2, runAt: '2026-12-10T12:00:00Z' }, now)).toThrowError(DraftError);
    expect(validateDraft({ ...base, channel: 'X' }, { revision: 2, runAt: '2026-12-09T13:00:00Z' }, now).nextState).toBe('APPROVAL');
    expect(() => validateDraft(base, { revision: 2, caption: base.captionSnapshot }, now)).toThrowError(DraftError);
  });
});
