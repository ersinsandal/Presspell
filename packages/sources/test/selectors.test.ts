import { describe, expect, it } from 'vitest';
import { extractArticle, isSafeSelector, parseSelectorProfile } from '../src/index';
const host = ['example.com'];
const paragraph = 'Gazetecilikte doğrulanmış bilgilerin korunması önemlidir. '.repeat(4);
const article = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`;
const ld = '<script type="application/ld+json">{"@type":"NewsArticle","headline":"Doğrulanmış haber","image":"https://example.com/photo.jpg"}</script>';

describe('source selector profiles', () => {
  it('accepts a bounded simple CSS subset and rejects pseudo classes, combinators and injected syntax', () => {
    for (const value of ['article .news-body', 'main > article.content', '[itemprop="articleBody"]', 'h1#title', '.news_image img[data-src]']) expect(isSafeSelector(value)).toBe(true);
    for (const value of ['article:has(img)', 'div,script', 'a[href^="http"]', '*', 'a + b', 'a ~ b', 'article > > p', 'body<script', 'p\n.foo', '#id\\ escape', 'a'.repeat(161)]) expect(isSafeSelector(value)).toBe(false);
    expect(() => parseSelectorProfile({ body: 'article:has(img)' })).toThrow('INVALID_SELECTOR');
    expect(() => parseSelectorProfile({ javascript: 'alert(1)' })).toThrow('INVALID_SELECTOR_PROFILE');
    expect(parseSelectorProfile({ title: ' h1 ', body: '' })).toEqual({ title: 'h1' });
  });
  it('uses configured fields ahead of longer generic content and reports match diagnostics', () => {
    const html = article(`<h1 class="heading">Doğrulanmış haber</h1><span class="topic">Gündem</span><div class="lead"><img data-src="/custom.jpg"></div><div class="target"><p>${paragraph}</p></div><article><p>${paragraph.repeat(3)}</p></article>`, ld);
    const result = extractArticle(html, 'https://example.com/news', host, { title: 'h1.heading', body: '.target', image: '.lead img', category: 'span.topic' });
    expect(result.title).toBe('Doğrulanmış haber'); expect(result.category).toBe('Gündem'); expect(result.leadImageUrl).toBe('https://example.com/custom.jpg');
    expect(result.bodyText).toBe(paragraph.trim()); expect(result.selector).toBe('.target'); expect(result.selectorChecks).toHaveLength(4); expect(result.selectorChecks.every(check => check.matches === 1 && check.valueFound)).toBe(true); expect(result.quality).toBe('READY');
  });
  it('marks missing, empty and conflicting override selectors for review rather than silently succeeding', () => {
    const html = article(`<h1>Farklı başlık</h1><article><p>${paragraph}</p></article><div class="empty"></div>`, ld);
    const result = extractArticle(html, 'https://example.com/news', host, { title: 'h1', body: '.empty', image: '.missing' });
    expect(result.quality).toBe('REVIEW'); expect(result.qualityReasons).toContain('TITLE_MISMATCH'); expect(result.qualityReasons).toContain('SELECTOR_BODY_MISSING'); expect(result.qualityReasons).toContain('SELECTOR_IMAGE_MISSING'); expect(result.bodyText).toBe('');
  });
  it('handles six distinct synthetic article layouts without trusting external canonical links', () => {
    const layouts = [
      article(`<h1>Doğrulanmış haber</h1><article><p>${paragraph}</p></article>`, ld),
      article(`<h1>Doğrulanmış haber</h1><main><div itemprop="articleBody"><p>${paragraph}</p></div></main>`, ld),
      article(`<h1>Doğrulanmış haber</h1><main><p>${paragraph}</p></main>`, ld),
      article('<h1>Doğrulanmış haber</h1>', `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', headline: 'Doğrulanmış haber', articleBody: paragraph, image: 'https://example.com/a.jpg' })}</script>`),
      article(`<h1>Doğrulanmış haber</h1><article><p>${paragraph}</p><aside>Reklam</aside></article>`, `${ld}<link rel="canonical" href="https://other.example/hijack">`),
      article(`<h1>Doğrulanmış haber</h1><article><img data-src="/lead.jpg"><p>${paragraph}</p></article>`, '<meta property="og:title" content="Doğrulanmış haber">'),
    ];
    for (const layout of layouts) { const result = extractArticle(layout, 'https://example.com/news', host); expect(result.bodyText.length).toBeGreaterThan(100); expect(result.canonicalUrl).toBe('https://example.com/news'); expect(result.bodyText).not.toContain('Reklam'); }
  });
});
