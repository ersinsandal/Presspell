/** A bounded, non-executable CSS subset: tag, class, id and simple attribute selectors, with descendant/child combinators. */
export interface SelectorProfile { title?: string; body?: string; image?: string; category?: string; }
export type SelectorField = keyof SelectorProfile;
const fields: SelectorField[] = ['title', 'body', 'image', 'category'];
const compound = /^(?:[a-z][a-z0-9_-]*)?(?:(?:[.#][a-z_][a-z0-9_-]*)|(?:\[[a-z_][a-z0-9_-]*(?:=(?:"[a-z0-9_.:-]+"|'[a-z0-9_.:-]+'|[a-z0-9_.:-]+))?\]))*$/i;
export function isSafeSelector(input: string): boolean {
  if (input.length < 1 || input.length > 160 || /[\u0000-\u001f\u007f]/u.test(input)) return false;
  const normalized = input.trim().replace(/\s*>\s*/g, ' > ').replace(/\s+/g, ' ');
  const tokens = normalized.split(' ');
  if (tokens.length > 11 || tokens[0] === '>' || tokens[tokens.length - 1] === '>') return false;
  let lastWasChild = false; let elements = 0;
  for (const token of tokens) {
    if (token === '>') { if (lastWasChild) return false; lastWasChild = true; continue; }
    if (!token || !compound.test(token)) return false;
    if (++elements > 6) return false;
    lastWasChild = false;
  }
  return elements > 0;
}
export function parseSelectorProfile(value: unknown): SelectorProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_SELECTOR_PROFILE');
  const entries = Object.entries(value);
  if (entries.some(([key]) => !fields.includes(key as SelectorField))) throw new Error('INVALID_SELECTOR_PROFILE');
  const result: SelectorProfile = {};
  for (const [key, raw] of entries) {
    if (typeof raw !== 'string') throw new Error('INVALID_SELECTOR_PROFILE');
    const selector = raw.trim();
    if (!selector) continue;
    if (!isSafeSelector(selector)) throw new Error('INVALID_SELECTOR');
    result[key as SelectorField] = selector;
  }
  return result;
}
