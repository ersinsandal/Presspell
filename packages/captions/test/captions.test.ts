import { describe, expect, it } from 'vitest';
import { evaluatePolicy, facebookCaption, instagramCaption, normalizeCategory, prepareCaptionSelection } from '../src/index.js';

describe('editorial fidelity', () => {
  it('preserves text within limit exactly, including Unicode and whitespace', () => {
    const source = 'İlçede gelişme 👩‍👩‍👧‍👦\n\nTürkçe haber.  ';
    expect(instagramCaption(source).text).toBe(source); expect(facebookCaption(source)).toBe(source);
    expect(instagramCaption('a'.repeat(2200)).shortened).toBe(false);
  });
  it('never slices a long sentence or silently publishes an extractive result', () => {
    expect(instagramCaption('a'.repeat(2201)).reason).toBe('NO_SAFE_SELECTION');
    const body = 'İlk cümle. '.repeat(300); const result = instagramCaption(body);
    expect(result.shortened).toBe(true); expect(result.requiresReview).toBe(true); expect(result.text.length).toBeLessThanOrEqual(2200);
    expect(result.text.split(' ').filter(Boolean).every(word => body.includes(word))).toBe(true);
  });
  it('blocks sensitive or restricted content, stale approvals and inappropriate X modes', () => {
    const base = { channel: 'X' as const, mode: 'ASSISTED' as const, masterPaused: false, liveEnabled: false, rights: 'CONFIRMED' as const, stale: false, qualityReady: true, sensitive: false };
    expect(evaluatePolicy(base).outcome).toBe('READY');
    expect(evaluatePolicy({ ...base, sensitive: true }).outcome).toBe('REVIEW');
    expect(evaluatePolicy({ ...base, rights: 'RESTRICTED' }).outcome).toBe('REVIEW');
    expect(evaluatePolicy({ ...base, stale: true }).outcome).toBe('REVIEW');
    expect(() => evaluatePolicy({ ...base, mode: 'AUTO' })).toThrow('INVALID_CHANNEL_MODE');
  });
  it('normalizes Turkish category case', () => { expect(normalizeCategory('İLÇE / HABER')).toBe(normalizeCategory('ilçe haber')); });
  it('reconstructs only whole, ordered source sentences and preserves attribution context', () => {
    const body = 'Park yenilemesi başladı. Görevliler ilk alanı açtı.\n\nYetkili 12 ağaç dikildiğini açıkladı. Ancak sayının geçici olduğu belirtildi.\n\nÇalışmalar mahalle sakinlerine duyuruldu.';
    const selection = prepareCaptionSelection(body, 85, 'Fotoğraf ajansı')!;
    expect(selection.input.requiredIds).toEqual([1]);
    expect(selection.reconstruct([1, 2], 'fixture')).toMatchObject({ text: 'Park yenilemesi başladı. Görevliler ilk alanı açtı.\n\nFotoğraf ajansı', shortened: true, requiresReview: true });
    for (const invalid of [[2], [1, 1], [1, 4, 3], [1, 7], [1, 3], [1, 4]]) expect(selection.reconstruct(invalid, 'fixture')).toBeNull();
    expect(prepareCaptionSelection(body, 2200, '')).toBeNull();
  });
});
