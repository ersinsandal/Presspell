import { afterEach, describe, expect, it, vi } from 'vitest';
import { attributionUrl, MetaClient, PublishError, xIntent } from '../src/index.js';

const gate = { liveEnabled: true, masterPaused: false, channelEnabled: true, mediaOriginVerified: true };
afterEach(() => { delete process.env.ALLOW_LIVE_PUBLISHING; delete process.env.DEMO_MODE; });
describe('Meta safety and protocol', () => {
  it('blocks all publication by default before making a request', async () => {
    const transport = vi.fn(); const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    await expect(client.instagramCreateImage('123', 'https://example.com/a.jpg', 'news', gate)).rejects.toMatchObject({ code: 'PUBLISH_DISABLED' });
    expect(transport).not.toHaveBeenCalled();
  });
  it('blocks publishing in demo mode even if the live switch is set', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true'; process.env.DEMO_MODE = 'true';
    const transport = vi.fn(); const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    await expect(client.facebookLink('123', 'https://example.com/news', 'news', gate)).rejects.toMatchObject({ code: 'PUBLISH_DISABLED' });
    expect(transport).not.toHaveBeenCalled();
  });
  it('posts a container with the correct fields and bearer header', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn().mockResolvedValue(new Response('{"id":"456"}', { status: 200 }));
    const client = new MetaClient('secret', 'v27.0', transport as typeof fetch);
    expect(await client.instagramCreateImage('123', 'https://example.com/a.jpg', 'Türkçe haber', gate)).toBe('456');
    const [url, options] = transport.mock.calls[0];
    expect(String(url)).toBe('https://graph.facebook.com/v27.0/123/media');
    expect(options.headers.Authorization).toBe('Bearer secret');
    expect(options.body.get('caption')).toBe('Türkçe haber');
  });
  it('marks an interrupted POST unknown and does not retry', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn().mockRejectedValue(new Error('socket closed'));
    const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    await expect(client.facebookPhoto('123', 'https://example.com/a.jpg', 'news', gate)).rejects.toMatchObject({ disposition: 'UNKNOWN' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('publishes a link-card with one feed request and treats a missing ID as unknown', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn().mockResolvedValueOnce(new Response('{"id":"123_456"}', { status: 200 })).mockResolvedValueOnce(new Response('{"id":""}', { status: 200 }));
    const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    expect(await client.facebookLink('123', 'https://example.com/news?a=1', 'Tam haber', gate)).toBe('123_456');
    const [url, request] = transport.mock.calls[0];
    expect(String(url)).toBe('https://graph.facebook.com/v27.0/123/feed');
    expect(request.body.get('link')).toBe('https://example.com/news?a=1'); expect(request.body.get('message')).toBe('Tam haber');
    expect(request.body.has('url')).toBe(false); expect(request.body.has('source')).toBe(false);
    await expect(client.facebookLink('123', 'https://example.com/news', 'Tam haber', gate)).rejects.toMatchObject({ code: 'META_MISSING_POST_ID', disposition: 'UNKNOWN' });
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('checks quota and container status before publishing the saved container', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn()
      .mockResolvedValueOnce(new Response('{"data":[{"quota_usage":2,"config":{"quota_total":100}}]}'))
      .mockResolvedValueOnce(new Response('{"status_code":"FINISHED"}'))
      .mockResolvedValueOnce(new Response('{"id":"789"}'));
    const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    expect(await client.instagramPublish('123', '456', gate)).toBe('789');
    expect(transport).toHaveBeenCalledTimes(3);
    expect(String(transport.mock.calls[0][0])).toContain('/123/content_publishing_limit');
    expect(String(transport.mock.calls[1][0])).toContain('/456?fields=status_code');
    expect(transport.mock.calls[2][1].body.get('creation_id')).toBe('456');
  });
  it('does not publish if the quota is exhausted or unavailable', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn().mockResolvedValue(new Response('{"data":[{"quota_usage":100,"config":{"quota_total":100}}]}'));
    const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    await expect(client.instagramPublish('123', '456', gate)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it('never re-publishes a container already marked published', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn().mockResolvedValueOnce(new Response('{"data":[{"quota_usage":2,"config":{"quota_total":100}}]}')).mockResolvedValueOnce(new Response('{"status_code":"PUBLISHED"}'));
    const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    await expect(client.instagramPublish('123', '456', gate)).rejects.toMatchObject({ code: 'CONTAINER_ALREADY_PUBLISHED', disposition: 'UNKNOWN' });
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('blocks invalid media before transmission', async () => {
    process.env.ALLOW_LIVE_PUBLISHING = 'true';
    const transport = vi.fn(); const client = new MetaClient('token', 'v27.0', transport as typeof fetch);
    await expect(client.instagramCreateImage('123', 'http://127.0.0.1/a.jpg', 'news', gate)).rejects.toBeInstanceOf(PublishError);
    expect(transport).not.toHaveBeenCalled();
  });
  it('encodes Turkish headline and URL separately for the user-controlled X composer', () => {
    const intent = new URL(xIntent('Alanya’da gelişme', 'https://example.com/haber?kim=Çağrı'));
    expect(intent.searchParams.get('text')).toBe('Alanya’da gelişme');
    expect(new URL(intent.searchParams.get('url')!).searchParams.get('kim')).toBe('Çağrı');
  });
  it('replaces old attribution keys without removing article parameters or the fragment', () => {
    const original = 'https://example.com/haber?id=42&UTM_SOURCE=old&utm_source=other&utm_term=stale&dil=tr#foto';
    const tagged = new URL(attributionUrl(original, 'INSTAGRAM_STORY', true));
    expect(Object.fromEntries(tagged.searchParams)).toEqual({ id: '42', dil: 'tr', utm_source: 'instagram', utm_medium: 'social', utm_campaign: 'presspell', utm_content: 'story' });
    expect(tagged.hash).toBe('#foto');
    expect(attributionUrl(original, 'X', false)).toBe(original);
    expect(() => attributionUrl('javascript:alert(1)', 'X', true)).toThrow('INVALID_ARTICLE_URL');
  });
});

