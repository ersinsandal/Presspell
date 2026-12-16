import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import { extractArticle, storyDescription } from './article';
import { safeFetch } from './http';
import { parseSelectorProfile, type SelectorProfile } from './selector-profile';
import { allowedHost, normalizeUrl } from './url';

/** Offline input only; capturing must happen in a separately network-isolated browser. */
export type CaptureSnapshotInput = {
  url: string;
  allowedArticleHosts: readonly string[];
  allowedMediaHosts: readonly string[];
  expected: { canonicalUrl: string; contentHash: string; title: string; leadImageUrl: string };
  selectorProfile?: SelectorProfile;
  story?: { description: string; sourceName: string };
};
export type CaptureSnapshot = { html: string; canonicalUrl: string; contentHash: string; leadImageSha256: string; stylesheetCount: number; warnings: string[] };
export const CAPTURE_SOURCE_CHANGED = 'CAPTURE_SOURCE_CHANGED' as const;
const MAX_PAGE = 1024 * 1024, MAX_IMAGE = 750 * 1024, MAX_CSS = 512 * 1024, MAX_STYLES = 4, MAX_STYLE_FETCHES = 4, MAX_STYLE_CANDIDATES = 32, MAX_OUTPUT = 2 * 1024 * 1024;
const unsafeCss = /\\|\/\*|\*\/|[\u0000-\u0008\u000b\u000c\u000e-\u001f<]|@(?:import|font-face|namespace)|\b(?:url|image|image-set|cross-fade|element|expression)\s*\(|(?:^|[;{])\s*(?:content|behavior|-moz-binding)\s*:/i;
const safeStyle = (value: string) => value.length <= MAX_CSS && !unsafeCss.test(value) && !/[{}]/.test(value);

/** Keep safe source rules and nested media queries; discard complex or resource-bearing rules. */
export function sanitizeCaptureCss(css: string): string {
  if (Buffer.byteLength(css) > MAX_CSS) return '';
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\/\*|\*\/|[\u0000-\u0008\u000b\u000c\u000e-\u001f<]/.test(css)) return '';
  function rules(input: string, depth: number): string {
    if (depth > 4) return '';
    let out = '', i = 0;
    while (i < input.length) {
      while (/\s/.test(input[i] ?? '') && i < input.length) i++;
      if (i >= input.length) break;
      if (input[i] === '@' && /^@(import|charset|namespace)\b/i.test(input.slice(i))) {
        const end = input.indexOf(';', i); if (end < 0) break; i = end + 1; continue;
      }
      const start = i; let quote = '', parens = 0;
      for (; i < input.length; i++) {
        const ch = input[i]!;
        if (quote) { if (ch === quote) quote = ''; continue; }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '(') parens++; else if (ch === ')') parens--;
        if (parens < 0) return out;
        if (ch === '{' && parens === 0) break;
        if (ch === '}' && parens === 0) return out;
      }
      if (i >= input.length || quote || parens) break;
      const header = input.slice(start, i).trim(); const bodyStart = ++i;
      let level = 1; quote = '';
      for (; i < input.length && level; i++) {
        const ch = input[i]!;
        if (quote) { if (ch === quote) quote = ''; continue; }
        if (ch === '"' || ch === "'") { quote = ch; continue; }
        if (ch === '{') level++; else if (ch === '}') level--;
      }
      if (level || quote) break;
      const body = input.slice(bodyStart, i - 1);
      if (!header || unsafeCss.test(header)) continue;
      if (/^@(media|supports|layer)\b/i.test(header)) { const nested = rules(body, depth + 1); if (nested) out += `${header}{${nested}}`; }
      else if (!header.startsWith('@') && !/[{}]/.test(body) && !unsafeCss.test(body)) out += `${header}{${body}}`;
    }
    return out;
  }
  return rules(css, 0);
}

function imageInfo(bytes: Buffer): { mime: string; width: number; height: number } | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && bytes.toString('ascii', 12, 16) === 'IHDR') return { mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const kind = bytes.toString('ascii', 12, 16);
    if (kind === 'VP8X') return { mime: 'image/webp', width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    if (kind === 'VP8L' && bytes[20] === 0x2f) { const v = bytes.readUInt32LE(21); return { mime: 'image/webp', width: (v & 0x3fff) + 1, height: ((v >>> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return { mime: 'image/webp', width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 4 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++]; if (marker === undefined || marker === 0xd9 || marker === 0xda) return null;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > bytes.length) return null;
      const length = bytes.readUInt16BE(i); if (length < 2 || i + length > bytes.length) return null;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && length >= 7) return { mime: 'image/jpeg', height: bytes.readUInt16BE(i + 3), width: bytes.readUInt16BE(i + 5) };
      i += length;
    }
  }
  return null;
}

function storySnapshot(title: string, description: string, sourceName: string, image: Buffer, mime: string): string {
  const $ = cheerio.load(`<!doctype html><html lang="tr"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; background: #faf8f2; color: #17241e; }
      main { padding: 76px 14px 28px; font: 16px/1.44 sans-serif; }
      .source { margin: 0 0 16px; padding: 0 0 12px; border-bottom: 2px solid #366452;
        color: #366452; font-size: 13px; font-weight: 700; overflow-wrap: anywhere; }
      h1 { margin: 0; font: bold ${title.length > 165 ? 24 : title.length > 100 ? 28 : 34}px/1.12 Georgia, serif; overflow-wrap: anywhere; }
      .description { margin: 17px 0 20px; color: #39483d; overflow-wrap: anywhere; }
      img { width: 100%; height: 270px; display: block; object-fit: contain; object-position: center top; }
    </style></head><body><main><p class="source"></p><h1 data-presspell-capture-heading></h1>
    <p class="description" data-presspell-capture-summary></p><img data-presspell-capture-lead alt=""></main></body></html>`);
  $('.source').text(sourceName);
  $('h1').text(title);
  $('.description').text(description);
  $('img').attr('src', `data:${mime};base64,${image.toString('base64')}`);
  return $.html();
}

export async function buildCaptureSnapshot(input: CaptureSnapshotInput): Promise<CaptureSnapshot> {
  const deadline = Date.now() + 20_000;
  const remaining = () => { const n = deadline - Date.now(); if (n <= 0) throw new Error('CAPTURE_FETCH_TIMEOUT'); return n; };
  const profile = parseSelectorProfile(input.selectorProfile ?? {});
  const url = normalizeUrl(input.url); const expectedUrl = normalizeUrl(input.expected.canonicalUrl);
  if (!allowedHost(new URL(url).hostname, input.allowedArticleHosts) || !allowedHost(new URL(expectedUrl).hostname, input.allowedArticleHosts) || !/^[a-f0-9]{64}$/.test(input.expected.contentHash) || !input.expected.title.trim()) throw new Error('CAPTURE_EXPECTATION_INVALID');
  const page = await safeFetch(url, { allowedHosts: input.allowedArticleHosts, maxBytes: MAX_PAGE, timeoutMs: remaining(), headers: { accept: 'text/html,application/xhtml+xml' } });
  if (page.status !== 200 || !/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(String(page.headers['content-type'] ?? ''))) throw new Error('CAPTURE_PAGE_UNAVAILABLE');
  const raw = page.body.toString('utf8'); const $ = cheerio.load(raw);
  const consentGate = $('[role="dialog"]').toArray().some(el => /cookie|çerez|consent/i.test($(el).text())) || $('[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i]').toArray().some(el => /cookie|çerez|consent/i.test($(el).text()) && /accept|agree|allow|kabul|onay/i.test($(el).text()));
  if ($('input[type="password"], [id*="captcha" i], [class*="captcha" i], [id*="challenge" i], [class*="challenge" i], [id*="paywall" i], [class*="paywall" i], [data-paywall]').length || /^(just a moment|attention required|access denied|erişim engellendi)/i.test($('title').first().text().trim()) || consentGate) throw new Error('CAPTURE_ACCESS_GATE');
  const extracted = extractArticle(raw, page.url, input.allowedArticleHosts, profile);
  if (!extracted.title || !extracted.leadImageUrl || extracted.qualityReasons.length) throw new Error('CAPTURE_SOURCE_UNVERIFIABLE');
  if (extracted.canonicalUrl !== expectedUrl || extracted.contentHash !== input.expected.contentHash || extracted.title !== input.expected.title || normalizeUrl(extracted.leadImageUrl) !== normalizeUrl(input.expected.leadImageUrl)) throw new Error(CAPTURE_SOURCE_CHANGED);
  if (input.story && storyDescription(extracted) !== input.story.description) throw new Error(CAPTURE_SOURCE_CHANGED);
  const leadUrl = normalizeUrl(input.expected.leadImageUrl, page.url);
  const mediaHosts = [...new Set([...input.allowedArticleHosts, ...input.allowedMediaHosts])];
  if (!allowedHost(new URL(leadUrl).hostname, mediaHosts)) throw new Error('CAPTURE_MEDIA_HOST_DENIED');
  const image = await safeFetch(leadUrl, { allowedHosts: mediaHosts, maxBytes: MAX_IMAGE, timeoutMs: remaining(), headers: { accept: 'image/jpeg,image/png,image/webp' } });
  const info = imageInfo(image.body);
  if (image.status !== 200 || !info || String(image.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() !== info.mime || info.width < 32 || info.height < 32 || info.width > 8192 || info.height > 8192 || info.width * info.height > 20_000_000) throw new Error('CAPTURE_MEDIA_INVALID');
  const leadImageSha256 = createHash('sha256').update(image.body).digest('hex');
  if (input.story) {
    const html = storySnapshot(extracted.title, input.story.description, input.story.sourceName, image.body, info.mime);
    remaining();
    if (Buffer.byteLength(JSON.stringify({ version: 1, html })) > MAX_OUTPUT) throw new Error('CAPTURE_SNAPSHOT_TOO_LARGE');
    return { html, canonicalUrl: extracted.canonicalUrl, contentHash: extracted.contentHash, leadImageSha256, stylesheetCount: 0, warnings: [] };
  }
  const heading = $(profile.title ?? 'h1').first();
  if (!heading.length || heading.text().replace(/\s+/g, ' ').trim() !== input.expected.title.replace(/\s+/g, ' ').trim()) throw new Error('CAPTURE_LAYOUT_UNSUPPORTED');
  const imageNodes = $('img').toArray();
  let leadNode: (typeof imageNodes)[number] | undefined;
  for (const el of imageNodes) {
    const img = $(el); const values = [img.attr('src'), img.attr('data-src'), img.attr('data-lazy-src'), img.attr('data-original'), ...(img.attr('srcset') ?? '').split(',').map(x => x.trim().split(/\s+/)[0]), ...(img.attr('data-srcset') ?? '').split(',').map(x => x.trim().split(/\s+/)[0])];
    if (values.some(value => { try { return Boolean(value) && normalizeUrl(value!, page.url) === leadUrl; } catch { return false; } })) { leadNode = el; break; }
  }
  if (!leadNode) throw new Error('CAPTURE_LAYOUT_UNSUPPORTED');
  const warnings: string[] = []; const styles: string[] = [];
  const entries = $('style,link[rel]').toArray().filter(el => el.tagName === 'style' || ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet'));
  if (entries.length > MAX_STYLE_CANDIDATES) warnings.push('STYLESHEET_LIMIT');
  let fetches = 0; let linkedStyles = 0;
  for (const el of entries.slice(0, MAX_STYLE_CANDIDATES)) {
    if (styles.length >= MAX_STYLES) { warnings.push('STYLESHEET_LIMIT'); break; }
    const item = $(el); let css = '';
    if (el.tagName === 'style') css = item.html() ?? '';
    else {
      if (!(item.attr('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet')) continue;
      const href = item.attr('href'); if (!href) continue;
      try {
        const target = normalizeUrl(href, page.url);
        if (!allowedHost(new URL(target).hostname, mediaHosts)) { warnings.push('STYLESHEET_HOST_DENIED'); continue; }
        if (fetches >= MAX_STYLE_FETCHES) { warnings.push('STYLESHEET_FETCH_LIMIT'); continue; }
        fetches++;
        const response = await safeFetch(target, { allowedHosts: mediaHosts, maxBytes: MAX_CSS, timeoutMs: remaining(), headers: { accept: 'text/css' } });
        if (response.status !== 200 || !/^text\/css(?:;|$)/i.test(String(response.headers['content-type'] ?? ''))) { warnings.push('STYLESHEET_UNAVAILABLE'); continue; }
        css = response.body.toString('utf8');
      } catch { warnings.push('STYLESHEET_UNAVAILABLE'); continue; }
    }
    const safe = sanitizeCaptureCss(css); if (safe.trim()) { styles.push(safe); if (el.tagName === 'link') linkedStyles++; } else warnings.push('STYLESHEET_FILTERED');
  }
  if (!styles.length || (entries.some(el => el.tagName === 'link') && linkedStyles === 0)) throw new Error('CAPTURE_STYLES_UNAVAILABLE');
  $('script,noscript,iframe,frame,frameset,object,embed,base,form,input,button,select,textarea,link,meta,svg,canvas,video,audio,source,track,style').remove();
  $('img').each((_i, el) => { if (el !== leadNode) $(el).remove(); });
  const allowedAttrs = new Set(['id', 'class', 'style', 'alt', 'width', 'height', 'lang', 'dir', 'role', 'aria-label', 'aria-hidden', 'itemprop']);
  $('*').each((_i, el) => {
    for (const [name, value] of Object.entries($(el).attr() ?? {})) if (!allowedAttrs.has(name.toLowerCase()) || value.length > 4096 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) || (name.toLowerCase() === 'style' && !safeStyle(value))) $(el).removeAttr(name);
  });
  const attached = new Set<unknown>($('html *').toArray());
  const headingNode = heading[0];
  if (!headingNode || !leadNode || !attached.has(headingNode) || !attached.has(leadNode)) throw new Error('CAPTURE_LAYOUT_UNSUPPORTED');
  $(headingNode).attr('data-presspell-capture-heading', '');
  $(leadNode).attr('data-presspell-capture-lead', '');
  if ($('[data-presspell-capture-heading]').length !== 1 || $('[data-presspell-capture-lead]').length !== 1) throw new Error('CAPTURE_LAYOUT_UNSUPPORTED');
  $(leadNode!).attr('src', `data:${info.mime};base64,${image.body.toString('base64')}`);
  $('head').prepend('<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; img-src data:; style-src &apos;unsafe-inline&apos;; font-src &apos;none&apos;; frame-src &apos;none&apos;; base-uri &apos;none&apos;; form-action &apos;none&apos;">');
  $('head').append(`<style>${styles.join('\n')}</style>`);
  const html = $.html();
  remaining();
  if (Buffer.byteLength(JSON.stringify({ version: 1, html })) > MAX_OUTPUT) throw new Error('CAPTURE_SNAPSHOT_TOO_LARGE');
  return { html, canonicalUrl: extracted.canonicalUrl, contentHash: extracted.contentHash, leadImageSha256, stylesheetCount: styles.length, warnings };
}
