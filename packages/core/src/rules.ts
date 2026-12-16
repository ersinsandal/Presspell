import { z } from 'zod';
export const RuleChannel = z.enum(['INSTAGRAM_FEED', 'INSTAGRAM_STORY', 'FACEBOOK', 'X']);
const nonemptyList = z.array(z.string().trim().min(1).max(120).refine(value => /[\p{L}\p{N}]/u.test(value), 'INVALID_TEXT')).min(1).max(30);
export const RulePredicateSchema = z.object({
  channels: z.array(RuleChannel).min(1).max(4).optional(),
  categories: nonemptyList.optional(),
  excludedCategories: nonemptyList.optional(),
  titleKeywords: nonemptyList.optional(),
  sourceId: z.string().uuid().optional(),
  manual: z.boolean().optional(),
  minAgeMinutes: z.number().int().min(0).max(525600).optional(),
  maxAgeMinutes: z.number().int().min(0).max(525600).optional(),
}).strict().refine(value => value.minAgeMinutes === undefined || value.maxAgeMinutes === undefined || value.minAgeMinutes <= value.maxAgeMinutes, 'INVALID_AGE_RANGE');
export const RuleActionSchema = z.object({
  skip: z.literal(true).optional(),
  delaySeconds: z.number().int().min(0).max(3600).optional(),
  requireApproval: z.literal(true).optional(),
  templateId: z.string().uuid().optional(),
}).strict().refine(value => Object.keys(value).length > 0, 'ACTION_REQUIRED');
export const RuleInputSchema = z.object({
  name: z.string().trim().min(1).max(100), priority: z.number().int().min(0).max(100000), enabled: z.boolean(),
  predicate: RulePredicateSchema, action: RuleActionSchema,
}).strict();
export type RuleInput = z.infer<typeof RuleInputSchema>;
export type EditorialRule = RuleInput & { id: string };
export interface RuleContext { channel: z.infer<typeof RuleChannel>; category: string | null; title: string; sourceId: string; manual: boolean; publishedAt: Date | null; now: Date; enabled: boolean; mode: string; masterPaused: boolean; liveEnabled: boolean; }
export interface RuleDecision { skip: boolean; delaySeconds: number; requireApproval: boolean; templateId?: string; executionBlocked: 'CHANNEL_OFF' | 'MASTER_PAUSED' | 'LIVE_DISABLED' | null; matches: { field: string; ruleId: string; ruleName: string }[]; }
export function normalizeTurkish(value: string): string { return value.normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' '); }
function matches(rule: EditorialRule, context: RuleContext): boolean {
  const p = rule.predicate; const category = normalizeTurkish(context.category ?? '');
  if (p.channels && !p.channels.includes(context.channel)) return false;
  if (p.categories && !p.categories.some(item => normalizeTurkish(item) === category)) return false;
  if (p.excludedCategories && p.excludedCategories.some(item => normalizeTurkish(item) === category)) return false;
  if (p.titleKeywords && !p.titleKeywords.some(item => normalizeTurkish(context.title).includes(normalizeTurkish(item)))) return false;
  if (p.sourceId && p.sourceId !== context.sourceId) return false;
  if (p.manual !== undefined && p.manual !== context.manual) return false;
  if (p.minAgeMinutes !== undefined || p.maxAgeMinutes !== undefined) {
    if (!context.publishedAt) return false;
    const age = (context.now.getTime() - context.publishedAt.getTime()) / 60000;
    if (!Number.isFinite(age) || age < 0 || (p.minAgeMinutes !== undefined && age < p.minAgeMinutes) || (p.maxAgeMinutes !== undefined && age > p.maxAgeMinutes)) return false;
  }
  return true;
}
/** Rules only narrow behavior; hard safety gates are never cleared by a rule. */
export function evaluateEditorialRules(rules: EditorialRule[], context: RuleContext, defaultDelaySeconds: number): RuleDecision {
  const output: RuleDecision = { skip: false, delaySeconds: defaultDelaySeconds, requireApproval: false, executionBlocked: !context.enabled || context.mode === 'OFF' ? 'CHANNEL_OFF' : context.masterPaused ? 'MASTER_PAUSED' : ['AUTO', 'APPROVAL'].includes(context.mode) && !context.liveEnabled ? 'LIVE_DISABLED' : null, matches: [] };
  if (output.executionBlocked === 'CHANNEL_OFF') { output.skip = true; return output; }
  const decided = new Set<string>();
  for (const rule of [...rules].filter(rule => rule.enabled).sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!matches(rule, context)) continue;
    for (const field of ['skip', 'delaySeconds', 'requireApproval', 'templateId'] as const) {
      const value = rule.action[field]; if (value === undefined || decided.has(field)) continue;
      if (field === 'templateId' && context.channel !== 'INSTAGRAM_STORY') continue;
      if (field === 'skip' && value === true) output.skip = true;
      else if (field === 'delaySeconds' && typeof value === 'number') output.delaySeconds = value;
      else if (field === 'requireApproval' && value === true) output.requireApproval = true;
      else if (field === 'templateId' && typeof value === 'string') output.templateId = value;
      decided.add(field); output.matches.push({ field, ruleId: rule.id, ruleName: rule.name });
    }
  }
  return output;
}
