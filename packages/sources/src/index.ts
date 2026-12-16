import * as cheerio from 'cheerio';
import { safeFetch } from './http';
import { extractArticle } from './article';
import { parseFeed } from './feed';
import { allowedHost, normalizeUrl } from './url';
import { parseSelectorProfile, type SelectorProfile } from './selector-profile';
export * from './http';
export * from './url';
export * from './feed';
export * from './article';
export * from './selector-profile';
export * from './capture-snapshot';

export interface ArticleSourceAdapter {
  discoverFeeds(discoveryUrl: string, hosts: readonly string[]): Promise<string[]>;
  parseFeed: typeof parseFeed;
  extractArticle: typeof extractArticle;
  captureSelectors: readonly string[];
  validateArticle: (article: ReturnType<typeof extractArticle>) => string[];
}

export async function discoverFeeds(discoveryUrl: string, hosts: readonly string[]): Promise<string[]> {
  const deadline = Date.now() + 25_000;
  const response = await safeFetch(discoveryUrl, { allowedHosts: hosts, maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000 });
  if (response.status !== 200 || !String(response.headers['content-type'] ?? '').includes('html')) throw new Error('DISCOVERY_UNAVAILABLE');
  const $ = cheerio.load(response.body.toString('utf8')); const candidates = new Set<string>();
  $('link[rel~="alternate"][type*="rss"], link[rel~="alternate"][type*="atom"], input[value], a[href]').each((_i, el) => {
    const raw = $(el).attr('href') || $(el).attr('value') || '';
    if (!raw || (!/rss|atom|feed|xml/i.test(raw) && $(el).prop('tagName') !== 'LINK')) return;
    try { const url = normalizeUrl(raw, response.url); if (allowedHost(new URL(url).hostname, hosts)) candidates.add(url); } catch { /* ignore unrelated values */ }
  });
  const verified: string[] = [];
  for (const candidate of [...candidates].slice(0, 10)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try { const feed = await safeFetch(candidate, { allowedHosts: hosts, timeoutMs: Math.min(remaining, 15_000) }); if (feed.status === 200 && /(?:application|text)\/(?:rss\+xml|atom\+xml|xml)(?:;|$)/i.test(String(feed.headers['content-type'] ?? ''))) { parseFeed(feed.body.toString('utf8'), feed.url); verified.push(feed.url); } } catch { /* invalid candidates are not offered as verified */ }
  }
  return [...new Set(verified)];
}

export class ArticleHttpError extends Error {
  constructor(readonly status: number) { super(`ARTICLE_HTTP_${status}`); }
}

export async function fetchArticle(url: string, hosts: readonly string[], selectorProfile: SelectorProfile = {}) {
  const response = await safeFetch(url, { allowedHosts: hosts, maxBytes: 5 * 1024 * 1024 });
  if (response.status !== 200) throw new ArticleHttpError(response.status);
  if (!/text\/html|application\/xhtml\+xml/i.test(String(response.headers['content-type'] ?? ''))) throw new Error('ARTICLE_CONTENT_TYPE');
  return extractArticle(response.body.toString('utf8'), response.url, hosts, parseSelectorProfile(selectorProfile));
}

export const genericAdapter: ArticleSourceAdapter = { discoverFeeds, parseFeed, extractArticle, captureSelectors: ['[itemprop="articleBody"]', 'article', 'main'], validateArticle: article => article.qualityReasons };
export const tebilisimAdapter = genericAdapter;

