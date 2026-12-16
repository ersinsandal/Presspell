import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('../src/http', () => mock);
import { buildCaptureSnapshot, CAPTURE_SOURCE_CHANGED, extractArticle, sanitizeCaptureCss, storyDescription } from '../src/index';

const pageUrl = 'https://news.example/haber';
const imageUrl = 'https://media.example/lead.png';
const hosts = ['news.example']; const mediaHosts = ['media.example'];
const png = readFileSync(resolve(__dirname, '../../../fixtures/worker-synthetic.png'));
const body = 'Güncel ve doğrulanmış haber metni bölge sakinlerine bilgi verir. '.repeat(5);
const page = `<!doctype html><html><head><title>Örnek haber</title><meta property="og:title" content="Örnek haber"><meta property="og:image" content="${imageUrl}"><link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="https://untrusted.example/ad.css"><style>body{margin:0;color:#222}.title{font-size:28px}.bad{background:url(https://bad.example/i)}.bad:before{content:"uydurma"}</style></head><body onload="alert(1)"><header class="site" data-presspell-capture-heading="fake" data-presspell-capture-lead="fake">Gazete</header><main><article><h1 class="title">Örnek haber</h1><img class="lead" data-src="${imageUrl}" src="/pixel.png" onerror="alert(1)"><p>${body}</p><a href="https://untrusted.example/track" ping="https://untrusted.example/p">Kaynak</a></article></main><iframe src="https://untrusted.example/frame"></iframe><script>alert(1)</script></body></html>`;
const extracted = extractArticle(page, pageUrl, hosts);
const input = { url: pageUrl, allowedArticleHosts: hosts, allowedMediaHosts: mediaHosts, expected: { canonicalUrl: extracted.canonicalUrl, contentHash: extracted.contentHash, title: extracted.title, leadImageUrl: imageUrl } };

describe('offline capture snapshot', () => {
  beforeEach(() => {
    mock.safeFetch.mockReset();
    mock.safeFetch.mockImplementation(async (url: string, options: { maxBytes?: number }) => {
      const content = url === pageUrl ? { type: 'text/html; charset=utf-8', body: Buffer.from(page) } : url === imageUrl ? { type: 'image/png', body: png } : url === 'https://news.example/site.css' ? { type: 'text/css', body: Buffer.from('@import "https://evil.example/a.css"; @media (max-width:600px){.title{font-size:30px}.x{background:url(https://evil.example/x)}} article{display:block}') } : null;
      if (!content) throw new Error('UNEXPECTED_FETCH');
      if (content.body.length > (options.maxBytes ?? Infinity)) throw new Error('RESPONSE_TOO_LARGE');
      return { status: 200, url, headers: { 'content-type': content.type }, body: content.body };
    });
  });
  it('preserves actual source DOM and safe styles while stripping active and remote content', async () => {
    const snapshot = await buildCaptureSnapshot(input);
    expect(snapshot.contentHash).toBe(extracted.contentHash);
    expect(snapshot.leadImageSha256).toBe(createHash('sha256').update(png).digest('hex'));
    expect(snapshot.html).toContain('Örnek haber'); expect(snapshot.html).toContain('Gazete');
    expect(snapshot.html).toContain('data:image/png;base64,');
    expect(snapshot.html.match(/data-presspell-capture-heading=/g)).toHaveLength(1);
    expect(snapshot.html.match(/data-presspell-capture-lead=/g)).toHaveLength(1);
    expect(snapshot.html).toContain('.title{font-size:28px}'); expect(snapshot.html).toContain('article{display:block}');
    expect(snapshot.html).not.toContain('evil.example'); expect(snapshot.html).not.toContain('untrusted.example');
    expect(snapshot.html).not.toMatch(/<script|<iframe|onload=|onerror=|\sping=|\shref=|srcset=/i);
    expect(snapshot.html).not.toContain('uydurma');
    expect(snapshot.warnings).toContain('STYLESHEET_HOST_DENIED');
    expect(mock.safeFetch.mock.calls.map(([url]) => url)).toEqual([pageUrl, imageUrl, 'https://news.example/site.css']);
    expect(Buffer.byteLength(JSON.stringify({ version: 1, html: snapshot.html }))).toBeLessThan(2 * 1024 * 1024);
  });
  it('marks a proven changed version distinctly from unverified or gated source', async () => {
    await expect(buildCaptureSnapshot({ ...input, expected: { ...input.expected, contentHash: 'a'.repeat(64) } })).rejects.toThrow(CAPTURE_SOURCE_CHANGED);
    expect(mock.safeFetch).toHaveBeenCalledTimes(1);
    mock.safeFetch.mockImplementationOnce(async () => ({ status: 200, url: pageUrl, headers: { 'content-type': 'text/html' }, body: Buffer.from('<title>Just a moment</title><div class="captcha"></div>') }));
    await expect(buildCaptureSnapshot(input)).rejects.toThrow('CAPTURE_ACCESS_GATE');
  });
  it('does not call an unstyled page a valid capture when every linked stylesheet is blocked', async () => {
    const withoutAllowedCss = page.replace('href="/site.css"', 'href="https://untrusted.example/site.css"');
    mock.safeFetch.mockImplementationOnce(async () => ({ status: 200, url: pageUrl, headers: { 'content-type': 'text/html' }, body: Buffer.from(withoutAllowedCss) }));
    await expect(buildCaptureSnapshot(input)).rejects.toThrow('CAPTURE_STYLES_UNAVAILABLE');
  });
  it('includes the source excerpt and photo in the phone view and detects a changed spot', async () => {
    const story = { description: storyDescription(extracted), sourceName: '<Gazete>' };
    const snapshot = await buildCaptureSnapshot({ ...input, story });
    expect(snapshot.html).toContain('data-presspell-capture-summary');
    expect(snapshot.html).toContain(story.description);
    expect(snapshot.html).toContain('&lt;Gazete&gt;');
    expect(snapshot.html).toContain('data:image/png;base64,');
    expect(snapshot.html).not.toContain('untrusted.example');
    expect(mock.safeFetch.mock.calls.map(([url]) => url)).toEqual([pageUrl, imageUrl]);
    await expect(buildCaptureSnapshot({ ...input, story: { ...story, description: 'Değiştirilmiş spot.' } })).rejects.toThrow(CAPTURE_SOURCE_CHANGED);
  });
  it('does not invent a lead image or allow an unapproved media host', async () => {
    await expect(buildCaptureSnapshot({ ...input, allowedMediaHosts: [] })).rejects.toThrow('CAPTURE_MEDIA_HOST_DENIED');
    const noImage = page.replace(`<img class="lead" data-src="${imageUrl}" src="/pixel.png" onerror="alert(1)">`, '');
    mock.safeFetch.mockImplementationOnce(async () => ({ status: 200, url: pageUrl, headers: { 'content-type': 'text/html' }, body: Buffer.from(noImage) }));
    await expect(buildCaptureSnapshot(input)).rejects.toThrow('CAPTURE_LAYOUT_UNSUPPORTED');
    const detachedHeading = page.replace('<h1 class="title">Örnek haber</h1>', '<form><h1 class="title">Örnek haber</h1></form>');
    mock.safeFetch.mockImplementationOnce(async () => ({ status: 200, url: pageUrl, headers: { 'content-type': 'text/html' }, body: Buffer.from(detachedHeading) }));
    await expect(buildCaptureSnapshot(input)).rejects.toThrow('CAPTURE_LAYOUT_UNSUPPORTED');
  });
  it('removes resource-bearing and fabricated content rules, including encoded and comment-obfuscated forms', () => {
    const css = '/* test */h1{color:red}.fake::before{content:"no"}.img{background:u/**/rl(https://evil.example/x)}@media (max-width:600px){p{font-size:20px}}';
    const sanitized = sanitizeCaptureCss(css);
    expect(sanitized).toContain('h1{color:red}'); expect(sanitized).toContain('p{font-size:20px}');
    expect(sanitized).not.toContain('evil'); expect(sanitized).not.toContain('content');
    expect(sanitizeCaptureCss('p{background:u\\72l(https://evil.example)}')).toBe('');
    expect(sanitizeCaptureCss('article > h1{color:red}')).toContain('article > h1{color:red}');
  });
  it('uses explicitly approved stylesheet CDN hosts without denied hosts consuming style slots', async () => {
    const denied = Array.from({ length: 6 }, (_, i) => `<link rel="stylesheet" href="https://denied.example/${i}.css">`).join('');
    const changed = page.replace('<link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="https://untrusted.example/ad.css">', `${denied}<link rel="stylesheet" href="https://media.example/site.css">`);
    mock.safeFetch.mockImplementation(async (url: string) => {
      const resource = url === pageUrl ? { type: 'text/html', body: Buffer.from(changed) } : url === imageUrl ? { type: 'image/png', body: png } : url === 'https://media.example/site.css' ? { type: 'text/css', body: Buffer.from('article > h1{font-size:27px}') } : null;
      if (!resource) throw new Error('UNEXPECTED_FETCH');
      return { status: 200, url, headers: { 'content-type': resource.type }, body: resource.body };
    });
    const snapshot = await buildCaptureSnapshot(input);
    expect(snapshot.html).toContain('article > h1{font-size:27px}');
    expect(snapshot.stylesheetCount).toBe(2);
    expect(snapshot.warnings.filter(item => item === 'STYLESHEET_HOST_DENIED')).toHaveLength(6);
    expect(mock.safeFetch.mock.calls.map(([url]) => url)).toEqual([pageUrl, imageUrl, 'https://media.example/site.css']);
    expect(mock.safeFetch.mock.calls[2]?.[1].allowedHosts).toEqual(['news.example', 'media.example']);
  });
});
