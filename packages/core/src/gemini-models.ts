/** Text-only models whose standard API has a free tier; recheck when updating this list. */
export const GEMINI_FREE_MODELS = ['gemini-2.5-flash-lite', 'gemini-3.1-flash-lite'] as const;
export const DEFAULT_GEMINI_MODEL = GEMINI_FREE_MODELS[0];
export const GEMINI_PRICING_CHECKED_AT = '2026-12-15';
export function isFreeGeminiModel(value: unknown): value is typeof GEMINI_FREE_MODELS[number] {
  return typeof value === 'string' && (GEMINI_FREE_MODELS as readonly string[]).includes(value);
}
