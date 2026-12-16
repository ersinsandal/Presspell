export interface CaptionResult { text: string; shortened: boolean; requiresReview: boolean; retainedSentenceIds: number[]; reductionPercent: number; reason: string | null; algorithm: string; }
interface Fragment { id: number; text: string; paragraph: number; }
const maxUtf16 = (s: string) => s.length;
const abbreviation = /(?:\b(?:Dr|Prof|Doç|Av|Sn|T\.C|No|vb|vs|Cad|Sok)\.)$/iu;
const contextCue = /[“”"«»%\p{N}]|\b(?:ancak|iddia|iddiası|iddiaları|yalanladı|reddetti|doğrulanmadı|göre|belirtti|açıkladı|değil|oysa|buna rağmen)\b/iu;

/** Sentence fragments always originate in the supplied article; no model or invented prose. */
function sentences(body: string): Fragment[] {
  const output: Fragment[] = [];
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('tr', { granularity: 'sentence' }) : null;
  for (const [paragraph, block] of body.split(/\n\s*\n/u).entries()) {
    const pieces = segmenter ? Array.from(segmenter.segment(block), part => part.segment) : (block.match(/[^.!?]+(?:[.!?]+(?:[”"']+)?|$)/gu) ?? [block]);
    let pending = '';
    for (const part of pieces) {
      pending += part;
      if (abbreviation.test(pending.trimEnd())) continue;
      const text = pending.trim(); if (text) output.push({ id: output.length + 1, text, paragraph });
      pending = '';
    }
    const text = pending.trim(); if (text) output.push({ id: output.length + 1, text, paragraph });
  }
  return output;
}
function assemble(selected: Fragment[]): string {
  return selected.map((fragment, index) => `${index === 0 ? '' : fragment.paragraph === selected[index - 1]?.paragraph ? ' ' : '\n\n'}${fragment.text}`).join('');
}
function creditSuffix(body: string, credit: string): string {
  return credit && !body.includes(credit) ? `\n\n${credit}` : '';
}
/** Counts conservatively by UTF-16 code units and never truncates a grapheme or sentence. */
export function instagramCaption(body: string, limit = 2200, requiredCredit = ''): CaptionResult {
  if (!Number.isInteger(limit) || limit < 1 || limit > 2200) throw new Error('INVALID_CAPTION_LIMIT');
  const suffix = creditSuffix(body, requiredCredit);
  if (maxUtf16(body + suffix) <= limit) return { text: body + suffix, shortened: false, requiresReview: false, retainedSentenceIds: [], reductionPercent: 0, reason: null, algorithm: 'original-v1' };
  const candidates = sentences(body); const selected: Fragment[] = [];
  for (const fragment of candidates) {
    const proposed = assemble([...selected, fragment]) + suffix;
    if (maxUtf16(proposed) > limit) break;
    selected.push(fragment);
  }
  // A missing lead, excessive required credit, quotation or incomplete context is never auto-published.
  const usable = selected.length > 0 && maxUtf16(assemble(selected) + suffix) <= limit;
  const text = usable ? assemble(selected) + suffix : '';
  return { text, shortened: true, requiresReview: true, retainedSentenceIds: selected.map(x => x.id), reductionPercent: body.length ? Math.max(0, Math.round((1 - assemble(selected).length / body.length) * 100)) : 0, reason: usable ? 'SHORTENED_REQUIRES_REVIEW' : 'NO_SAFE_SELECTION', algorithm: 'extractive-v1' };
}

/** Only published, opted-in articles should reach the transport using this input. */
export function prepareCaptionSelection(body: string, limit: number, credit: string) {
  const fallback = instagramCaption(body, limit, credit);
  if (!fallback.shortened || body.length > 16_000 || !body.trim()) return null;
  const fragments = sentences(body);
  const first = fragments[0];
  const suffix = creditSuffix(body, credit);
  const budget = limit - suffix.length;
  if (!first || first.text.length > budget || fragments.length < 3 || fragments.length > 100) return null;

  return {
    input: { sentences: fragments.map(({ id, text }) => ({ id, text })), budget, requiredIds: [first.id] },
    reconstruct(ids: readonly number[], algorithm: string): CaptionResult | null {
      if (!ids.length || ids[0] !== first.id || ids.some((id, index) => !Number.isSafeInteger(id) || id > fragments.length || (index > 0 && id <= (ids[index - 1] ?? 0)))) return null;
      const chosen = new Set(ids);
      for (const [index, fragment] of fragments.entries()) {
        const previous = fragments[index - 1];
        if (previous && previous.paragraph === fragment.paragraph && (contextCue.test(previous.text) || contextCue.test(fragment.text)) && chosen.has(previous.id) !== chosen.has(fragment.id)) return null;
      }
      const content = assemble(fragments.filter(fragment => chosen.has(fragment.id)));
      if (!content || content.length > budget) return null;
      return { text: content + suffix, shortened: true, requiresReview: true, retainedSentenceIds: [...ids], reductionPercent: Math.max(0, Math.round((1 - content.length / body.length) * 100)), reason: 'SHORTENED_REQUIRES_REVIEW', algorithm };
    },
  };
}
export function facebookCaption(body: string): string { return body; }

export type Channel = 'INSTAGRAM_FEED' | 'INSTAGRAM_STORY' | 'FACEBOOK' | 'X';
export type Mode = 'OFF' | 'AUTO' | 'APPROVAL' | 'ASSISTED' | 'ASSISTED_LINK' | 'AUTO_LINKLESS_API' | 'APPROVAL_LINKLESS_API' | 'MANUAL_ASSISTED';
const allowed: Record<Channel, readonly Mode[]> = {
  INSTAGRAM_FEED: ['OFF', 'AUTO', 'APPROVAL', 'MANUAL_ASSISTED'], INSTAGRAM_STORY: ['OFF', 'ASSISTED_LINK', 'AUTO_LINKLESS_API', 'APPROVAL_LINKLESS_API'], FACEBOOK: ['OFF', 'AUTO', 'APPROVAL', 'MANUAL_ASSISTED'], X: ['OFF', 'ASSISTED'],
};
export function normalizeCategory(value: string) { return value.normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
export interface PolicyInput { channel: Channel; mode: Mode; masterPaused: boolean; liveEnabled: boolean; rights: 'CONFIRMED' | 'REVIEW' | 'RESTRICTED'; stale: boolean; qualityReady: boolean; sensitive: boolean; linklessOptIn?: boolean; }
export function evaluatePolicy(input: PolicyInput): { outcome: 'OFF' | 'PAUSED' | 'REVIEW' | 'READY'; reason: string } {
  if (!allowed[input.channel].includes(input.mode)) throw new Error('INVALID_CHANNEL_MODE');
  if (input.mode === 'OFF') return { outcome: 'OFF', reason: 'CHANNEL_OFF' };
  if (input.masterPaused) return { outcome: 'PAUSED', reason: 'MASTER_PAUSED' };
  if (input.stale) return { outcome: 'REVIEW', reason: 'STALE_VERSION' };
  if (input.rights !== 'CONFIRMED') return { outcome: 'REVIEW', reason: `RIGHTS_${input.rights}` };
  if (!input.qualityReady) return { outcome: 'REVIEW', reason: 'QUALITY_REVIEW' };
  if (input.sensitive) return { outcome: 'REVIEW', reason: 'SENSITIVE_REVIEW' };
  if ((input.mode === 'AUTO_LINKLESS_API' || input.mode === 'APPROVAL_LINKLESS_API') && !input.linklessOptIn) return { outcome: 'REVIEW', reason: 'LINKLESS_OPT_IN_REQUIRED' };
  if (['AUTO', 'AUTO_LINKLESS_API'].includes(input.mode) && !input.liveEnabled) return { outcome: 'PAUSED', reason: 'LIVE_DISABLED' };
  if (['APPROVAL', 'APPROVAL_LINKLESS_API'].includes(input.mode)) return { outcome: 'REVIEW', reason: 'APPROVAL_REQUIRED' };
  return { outcome: 'READY', reason: 'READY' };
}
