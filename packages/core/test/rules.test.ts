import { describe, expect, it } from 'vitest';
import { evaluateEditorialRules, normalizeTurkish, RuleInputSchema, type EditorialRule, type RuleContext } from '../src/rules';
const context: RuleContext = { channel: 'X', category: 'GÜNDEM', title: 'İlçede yeni proje', sourceId: 'source', manual: true, publishedAt: new Date('2026-12-08T10:00:00Z'), now: new Date('2026-12-08T11:00:00Z'), enabled: true, mode: 'ASSISTED', masterPaused: false, liveEnabled: false };
const rule = (id: string, priority: number, action: EditorialRule['action'], predicate: EditorialRule['predicate'] = {}): EditorialRule => ({ id, priority, name: id, enabled: true, predicate, action });
describe('editorial rule evaluation', () => {
  it('uses Turkish folding and deterministic priority with field-by-field first match', () => {
    expect(normalizeTurkish('İSTANBUL  /  GÜNDEM')).toBe('istanbul gündem');
    const result = evaluateEditorialRules([rule('b', 1, { delaySeconds: 200, requireApproval: true }), rule('a', 1, { delaySeconds: 30 }, { categories: ['gündem'], titleKeywords: ['İLÇE'] })], context, 60);
    expect(result.delaySeconds).toBe(30); expect(result.requireApproval).toBe(true); expect(result.matches.map(x => x.ruleId)).toEqual(['a', 'b']);
  });
  it('never clears OFF, emergency pause or the live switch', () => {
    const skip = [rule('a', 1, { delaySeconds: 1 })];
    expect(evaluateEditorialRules(skip, { ...context, enabled: false }, 60)).toMatchObject({ skip: true, executionBlocked: 'CHANNEL_OFF' });
    expect(evaluateEditorialRules(skip, { ...context, masterPaused: true }, 60).executionBlocked).toBe('MASTER_PAUSED');
    expect(evaluateEditorialRules(skip, { ...context, channel: 'FACEBOOK', mode: 'AUTO', liveEnabled: false }, 60).executionBlocked).toBe('LIVE_DISABLED');
  });
  it('handles manual/source/age predicates without guessing missing or future dates', () => {
    const rules = [rule('a', 1, { skip: true }, { manual: true, minAgeMinutes: 30, maxAgeMinutes: 90 })];
    expect(evaluateEditorialRules(rules, context, 60).skip).toBe(true);
    expect(evaluateEditorialRules(rules, { ...context, publishedAt: null }, 60).skip).toBe(false);
    expect(evaluateEditorialRules(rules, { ...context, publishedAt: new Date('2026-12-09T10:00:00Z') }, 60).skip).toBe(false);
    expect(evaluateEditorialRules(rules, { ...context, manual: false }, 60).skip).toBe(false);
  });
  it('rejects unknown fields, paid modes and empty or meaningless conditions', () => {
    const base = { name: 'Test', priority: 1, enabled: true, predicate: {}, action: { skip: true } };
    expect(RuleInputSchema.safeParse(base).success).toBe(true);
    expect(RuleInputSchema.safeParse({ ...base, action: { mode: 'AUTO' } }).success).toBe(false);
    expect(RuleInputSchema.safeParse({ ...base, predicate: { titleKeywords: ['!!!'] } }).success).toBe(false);
    expect(RuleInputSchema.safeParse({ ...base, action: { requireApproval: false } }).success).toBe(false);
  });
});
