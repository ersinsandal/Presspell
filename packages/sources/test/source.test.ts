import { describe, expect, it } from 'vitest';
import { classifyFeedEntries, extractArticle, isPublicIp, normalizeUrl, parseFeed, safeFetch } from '../src/index';

describe('safe source handling', () => {
  it('keeps the specific body instead of the longer main page and recommendations', () => {
    const body = 'Asıl haberin doğrulanmış ayrıntıları ve açıklaması. '.repeat(5);
    const html = `<main><article><div itemprop="articleBody"><p>${body}</p></div><div class="related-news"><h2>Başka haber</h2></div></article><section><p>${'Reklam ve gündem başlıkları. '.repeat(60)}</p></section></main>`;
    const result = extractArticle(html, 'https://example.com/news', ['example.com']);
    expect(result.bodyText).toBe(body.trim());
    expect(result.selector).toBe('[itemprop="articleBody"]');
  });
  it('uses publisher articleBody without inline news cards and keeps all original paragraphs', () => {
    const body = 'Haberin ilk paragrafı. '.repeat(8) + '\n\nSon paragraf ve asıl haberin sonucu.';
    const html = `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', headline: 'Haber', articleBody: body })}</script><article><p>${body}</p><a href="/other"><h2>Yanlış haber başlığı</h2></a></article>`;
    const result = extractArticle(html, 'https://example.com/news', ['example.com']);
    expect(result.bodyText).toContain('Son paragraf ve asıl haberin sonucu.');
    expect(result.bodyText).not.toContain('Yanlış haber');
    expect(result.selector).toBe('json-ld:articleBody');
  });
  it('normalizes trackers while retaining meaningful parameters and path case', () => {
    expect(normalizeUrl('HTTPS://Example.COM/News/?utm_source=x&id=2#test')).toBe('https://example.com/News/?id=2');
    expect(() => normalizeUrl('http://user:pass@example.com/')).toThrow('INVALID_URL');
  });
  it('blocks loopback, private, metadata and mapped addresses', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:192.168.1.1']) expect(isPublicIp(ip)).toBe(false);
    expect(isPublicIp('8.8.8.8')).toBe(true);
  });
  it('rejects loopback before making a network connection', async () => {
    await expect(safeFetch('http://127.0.0.1/', { allowedHosts: ['127.0.0.1'] })).rejects.toThrow('UNSAFE_ADDRESS');
  });
  it('parses relative Atom links and protects first synchronization', () => {
    const items = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>a</id><title>Başlık</title><link href="/haber"/><published>2026-12-07T10:00:00Z</published></entry></feed>', 'https://example.com/feed');
    expect(items[0].url).toBe('https://example.com/haber');
    expect(classifyFeedEntries(items, new Set(), true, new Date('2026-12-07T11:00:00Z'))[0].disposition).toBe('BASELINED');
    expect(classifyFeedEntries(items, new Set(), false, new Date('2026-12-07T11:00:00Z'))[0].disposition).toBe('NEW');
  });
  it('parses RSS identifiers, escaped query parameters and categories', () => {
    const items = parseFeed('<rss version="2.0"><channel><title>Sentetik</title><item><guid>haber-1</guid><link>https://example.com/haber?a=1&amp;b=2</link><title>Haber</title><category>Alanya</category><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>', 'https://example.com/feed');
    expect(items[0].id).toBe('haber-1');
    expect(items[0].url).toBe('https://example.com/haber?a=1&b=2');
    expect(items[0].categories).toEqual(['Alanya']);
    expect(items[0].publishedAt?.toISOString()).toBe('2026-12-07T10:00:00.000Z');
  });
  it('rejects entity declarations and malformed feeds', () => {
    expect(() => parseFeed('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel/></rss>', 'https://example.com')).toThrow('UNSAFE_XML');
    expect(() => parseFeed('<rss><channel>', 'https://example.com')).toThrow('INVALID_XML');
  });
  it('extracts article paragraphs and does not trust another host canonical', () => {
    const html = `<html><head><link rel="canonical" href="https://evil.example/hijack"><script type="application/ld+json">{"@type":"NewsArticle","headline":"Alanya haberi","image":"https://example.com/photo.jpg"}</script></head><body><article><p>${'Bu önemli bir haber cümlesidir. '.repeat(5)}</p><aside>Reklam</aside><script>alert(1)</script></article></body></html>`;
    const article = extractArticle(html, 'https://example.com/haber', ['example.com']);
    expect(article.canonicalUrl).toBe('https://example.com/haber');
    expect(article.quality).toBe('READY'); expect(article.bodyText).not.toContain('Reklam'); expect(article.bodySanitizedHtml).not.toContain('<script');
  });
});

