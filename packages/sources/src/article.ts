import * as cheerio from 'cheerio';
import { allowedHost, hash, normalizeUrl } from './url';
import { parseSelectorProfile, type SelectorField, type SelectorProfile } from './selector-profile';

export interface SelectorCheck { field: SelectorField; selector: string; matches: number; valueFound: boolean; }
export interface Article { canonicalUrl: string; title: string; spot: string | null; bodyText: string; bodySanitizedHtml: string; category: string | null; author: string | null; credit: string | null; sourceName: string | null; leadImageUrl: string | null; imageCredit: string | null; publishedAt: Date | null; modifiedAt: Date | null; contentHash: string; quality: 'READY' | 'REVIEW'; qualityReasons: string[]; selector: string | null; selectorChecks: SelectorCheck[]; }
type Json = Record<string, unknown>;
const record = (v: unknown): Json => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {};
const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/[\t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const date = (v: unknown): Date | null => { if (typeof v !== 'string') return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; };
function nodes(value: unknown): Json[] { if (Array.isArray(value)) return value.flatMap(nodes); const node = record(value); return [node, ...nodes(node['@graph'] ?? [])]; }
function textField(v: unknown): string { if (typeof v === 'string') return clean(v); if (Array.isArray(v)) return v.map(textField).filter(Boolean).join(', '); return typeof record(v).name === 'string' ? clean(record(v).name as string) : ''; }
function imageField(v: unknown): string { if (typeof v === 'string') return v; if (Array.isArray(v)) return imageField(v[0]); return String(record(v).url ?? record(v).contentUrl ?? ''); }

/** Publisher's spot, or a short excerpt from the first substantive paragraph. */
export function storyDescription(article: Pick<Article, 'spot' | 'bodyText'>): string {
  const excerpt = article.spot?.trim() || article.bodyText.split(/\n{2,}/).find(paragraph => paragraph.trim().length >= 50) || article.bodyText;
  const text = excerpt.replace(/\s+/g, ' ').trim();
  const characters = Array.from(text);
  if (characters.length <= 300) return text;
  const shortened = characters.slice(0, 299).join('');
  const lastSpace = shortened.lastIndexOf(' ');
  return (lastSpace >= 235 ? shortened.slice(0, lastSpace) : shortened) + '…';
}

export function extractArticle(html: string, pageUrl: string, hosts: readonly string[], selectors: SelectorProfile = {}): Article {
  const profile = parseSelectorProfile(selectors);
  const $ = cheerio.load(html);
  const structured: Json[] = [];
  $('script[type="application/ld+json"]').each((_i, el) => { try { structured.push(...nodes(JSON.parse($(el).text()))); } catch { /* malformed metadata is ignored */ } });
  const article = structured.find(node => (Array.isArray(node['@type']) ? node['@type'] : [node['@type']]).some(v => v === 'NewsArticle' || v === 'Article')) ?? {};
  const meta = (name: string) => $(`meta[property="${name}"],meta[name="${name}"]`).first().attr('content')?.trim() ?? '';
  const canonicalCandidate = $('link[rel="canonical"]').first().attr('href') || textField(record(article.mainEntityOfPage)['@id']) || (typeof article.mainEntityOfPage === 'string' ? article.mainEntityOfPage : '') || pageUrl;
  let canonicalUrl = normalizeUrl(pageUrl);
  try { const candidate = normalizeUrl(canonicalCandidate, pageUrl); if (allowedHost(new URL(candidate).hostname, hosts)) canonicalUrl = candidate; } catch { /* retain verified final URL */ }
  const metadataTitle = clean(textField(article.headline) || $('h1').first().text() || meta('og:title'));
  const spot = textField(article.description) || meta('og:description') || null;
  $('script,style,noscript,nav,footer,aside,form,iframe,button,figure figcaption,.advertisement,.advert,.ads,.related,.related-news,.recommended-news,.news-related,.comments,.reklam,[data-ad-slot],[aria-hidden="true"]').remove();
  const checks: SelectorCheck[] = [];
  function profileText(field: 'title' | 'category'): string {
    const selector = profile[field]; if (!selector) return '';
    const matches = $(selector); const value = clean(matches.first().text());
    checks.push({ field, selector, matches: matches.length, valueFound: Boolean(value) });
    return value;
  }
  const selectedTitle = profileText('title');
  const title = selectedTitle || metadataTitle;
  const selectedCategory = profileText('category');
  const category = selectedCategory || textField(article.articleSection) || meta('article:section') || null;
  let body = ''; let selector: string | null = null;
  const bodySelectors = profile.body ? [profile.body] : ['[itemprop="articleBody"]', '[property="articleBody"]', '.article-text', '.news-content', '.article-content', '.news-detail-content', 'article', 'main'];
  // Publisher-declared articleBody excludes inline recommendation cards on TE Bilişim.
  if (!profile.body && typeof article.articleBody === 'string' && clean(article.articleBody).length >= 100) {
    body = clean(cheerio.load(article.articleBody).text()); selector = 'json-ld:articleBody';
  }
  for (const candidate of body ? [] : bodySelectors) {
    const matches = $(candidate); const container = matches.first();
    const parts = container.is('p,li,h2,h3,blockquote') ? [clean(container.text())] : container.find('p,li,h2,h3,blockquote').toArray().map(el => clean($(el).text())).filter(Boolean);
    const result = parts.join('\n\n') || (profile.body ? clean(container.text()) : '');
    if (profile.body) checks.push({ field: 'body', selector: candidate, matches: matches.length, valueFound: Boolean(result) });
    if (result.length > body.length) { body = result; selector = candidate; }
    // A wider ancestor also contains sidebars and recommendations. Never replace
    // a valid, specific article body merely because the ancestor has more text.
    if (result.length >= 100) break;
  }
  if (!profile.body && body.length < 100 && typeof article.articleBody === 'string' && clean(article.articleBody).length > body.length) { body = clean(article.articleBody); selector = 'json-ld:articleBody'; }
  let selectedImage = '';
  if (profile.image) {
    const matches = $(profile.image); const container = matches.first(); const image = container.is('img') ? container : container.find('img').first();
    const srcset = image.attr('data-srcset') || image.attr('srcset') || '';
    selectedImage = image.attr('data-src') || image.attr('data-lazy-src') || image.attr('src') || srcset.split(',').map(value => value.trim().split(/\s+/)[0]).filter(Boolean).pop() || '';
    checks.push({ field: 'image', selector: profile.image, matches: matches.length, valueFound: Boolean(selectedImage) });
  }
  const imageRaw = selectedImage || imageField(article.image) || meta('og:image') || $('article img').first().attr('data-src') || $('article img').first().attr('src') || '';
  let leadImageUrl: string | null = null;
  try { if (imageRaw && !/(logo|placeholder|pixel|avatar|banner)/i.test(imageRaw)) leadImageUrl = normalizeUrl(imageRaw, pageUrl); } catch { /* invalid metadata */ }
  if (profile.image && !leadImageUrl) { const check = checks.find(item => item.field === 'image'); if (check) check.valueFound = false; }
  const author = textField(article.author) || meta('author') || null;
  const sourceName = textField(article.publisher) || meta('og:site_name') || null;
  const credit = meta('article:author') || null;
  const reasons: string[] = [];
  if (!title) reasons.push('MISSING_TITLE');
  if (body.length < 100 || (spot && body === spot)) reasons.push('INSUFFICIENT_BODY');
  if (!leadImageUrl) reasons.push('MISSING_MEDIA');
  for (const check of checks) if (!check.matches || !check.valueFound) reasons.push(`SELECTOR_${check.field.toUpperCase()}_MISSING`);
  if (selectedTitle && metadataTitle && selectedTitle.normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, '') !== metadataTitle.normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, '')) reasons.push('TITLE_MISMATCH');
  if (!Object.keys(article).length && !$('article,[itemprop="articleBody"]').length && !(profile.title && profile.body && selectedTitle && body.length >= 100)) reasons.push('NO_ARTICLE_EVIDENCE');
  const bodySanitizedHtml = body.split(/\n{2,}/).map(p => `<p>${escaped(p).replace(/\n/g, '<br>')}</p>`).join('');
  return { canonicalUrl, title, spot, bodyText: body, bodySanitizedHtml, category, author, credit, sourceName, leadImageUrl, imageCredit: null, publishedAt: date(article.datePublished ?? meta('article:published_time')), modifiedAt: date(article.dateModified ?? meta('article:modified_time')), contentHash: hash(JSON.stringify([title, body, leadImageUrl, category, credit])), quality: reasons.length ? 'REVIEW' : 'READY', qualityReasons: reasons, selector, selectorChecks: checks };
}
