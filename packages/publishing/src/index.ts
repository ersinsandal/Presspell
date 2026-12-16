import { isIP } from 'node:net';
/** Meta protocol primitives. The caller must persist each phase before the next phase. */
export class PublishError extends Error {
  readonly code: string;
  readonly disposition: 'BLOCKED' | 'RETRY' | 'UNKNOWN';
  readonly status?: number;
  readonly retryAfter?: string;
  constructor(code: string, disposition: 'BLOCKED' | 'RETRY' | 'UNKNOWN', status?: number, retryAfter?: string) { super(code); this.code = code; this.disposition = disposition; this.status = status; this.retryAfter = retryAfter; }
}
export interface PublishGate { liveEnabled: boolean; masterPaused: boolean; channelEnabled: boolean; mediaOriginVerified: boolean; }
type Transport = typeof fetch;
interface GraphError { error?: { code?: number; error_subcode?: number; is_transient?: boolean }; }
const objectId = (value: string) => { if (!/^\d+$/.test(value)) throw new PublishError('INVALID_ID', 'BLOCKED'); return value; };
const mediaUrl = (input: string) => {
  let url: URL; try { url = new URL(input); } catch { throw new PublishError('INVALID_MEDIA_URL', 'BLOCKED'); }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || hostname === 'localhost' || hostname.endsWith('.localhost') || isIP(hostname.replace(/^\[|\]$/g, ''))) throw new PublishError('INVALID_MEDIA_URL', 'BLOCKED');
  return url.toString();
};
export class MetaClient {
  private readonly root: string;
  private readonly token: string;
  private readonly transport: Transport;
  constructor(token: string, version = 'v27.0', transport: Transport = fetch) {
    if (!/^v\d+\.\d+$/.test(version) || !token) throw new PublishError('INVALID_META_CONFIGURATION', 'BLOCKED');
    this.token = token; this.transport = transport;
    this.root = `https://graph.facebook.com/${version}`;
  }
  private gate(gate: PublishGate) {
    if (process.env.ALLOW_LIVE_PUBLISHING !== 'true' || process.env.DEMO_MODE === 'true' || !gate.liveEnabled || gate.masterPaused || !gate.channelEnabled || !gate.mediaOriginVerified) throw new PublishError('PUBLISH_DISABLED', 'BLOCKED');
  }
  private async call(path: string, method: 'GET' | 'POST', fields: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const url = new URL(`${this.root}/${path}`);
    if (method === 'GET') for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, value);
    let response: Response;
    try { response = await this.transport(url, { method, headers: { Authorization: `Bearer ${this.token}`, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: method === 'POST' ? new URLSearchParams(fields) : undefined, signal: AbortSignal.timeout(15000), redirect: 'error' }); }
    catch { throw new PublishError('META_TRANSPORT', method === 'POST' ? 'UNKNOWN' : 'RETRY'); }
    let body: Record<string, unknown>;
    try { body = await response.json() as Record<string, unknown>; } catch { throw new PublishError('META_INVALID_RESPONSE', method === 'POST' ? 'UNKNOWN' : 'RETRY', response.status); }
    if (!response.ok || body.error) {
      const provider = (body as GraphError).error;
      const code = `META_${provider?.code ?? response.status}`;
      const disposition = response.status >= 500 && method === 'POST' ? 'UNKNOWN' : response.status === 429 || provider?.is_transient ? 'RETRY' : 'BLOCKED';
      throw new PublishError(code, disposition, response.status, response.headers.get('retry-after') ?? undefined);
    }
    return body;
  }
  async instagramQuota(accountId: string) { return this.call(`${objectId(accountId)}/content_publishing_limit`, 'GET', { fields: 'quota_usage,config' }); }
  async instagramCreateImage(accountId: string, image: string, caption: string, gate: PublishGate): Promise<string> {
    this.gate(gate);
    const result = await this.call(`${objectId(accountId)}/media`, 'POST', { image_url: mediaUrl(image), caption });
    if (typeof result.id !== 'string' || !/^\d+$/.test(result.id)) throw new PublishError('META_MISSING_CONTAINER_ID', 'UNKNOWN');
    return result.id;
  }
  async instagramContainerStatus(containerId: string): Promise<string> {
    const result = await this.call(objectId(containerId), 'GET', { fields: 'status_code' });
    if (typeof result.status_code !== 'string') throw new PublishError('META_MISSING_STATUS', 'RETRY');
    return result.status_code;
  }
  async instagramPublish(accountId: string, containerId: string, gate: PublishGate, beforePublish?: () => Promise<PublishGate>): Promise<string> {
    this.gate(gate);
    const quota = await this.instagramQuota(accountId);
    const first = Array.isArray(quota.data) ? quota.data[0] as Record<string, unknown> | undefined : undefined;
    const config = first?.config as Record<string, unknown> | undefined;
    if (typeof first?.quota_usage !== 'number' || typeof config?.quota_total !== 'number') throw new PublishError('QUOTA_UNAVAILABLE', 'BLOCKED');
    if (first.quota_usage >= config.quota_total) throw new PublishError('QUOTA_EXHAUSTED', 'BLOCKED');
    const status = await this.instagramContainerStatus(containerId);
    if (status === 'IN_PROGRESS') throw new PublishError('CONTAINER_NOT_READY', 'RETRY');
    if (status === 'PUBLISHED') throw new PublishError('CONTAINER_ALREADY_PUBLISHED', 'UNKNOWN');
    if (status !== 'FINISHED') throw new PublishError(`CONTAINER_${status.replace(/[^A-Z_]/g, '').slice(0, 40) || 'UNKNOWN'}`, 'BLOCKED');
    // Caller must persist the container and mark the attempt in-flight before this non-idempotent call.
    this.gate(beforePublish ? await beforePublish() : gate);
    const result = await this.call(`${objectId(accountId)}/media_publish`, 'POST', { creation_id: objectId(containerId) });
    if (typeof result.id !== 'string' || !/^\d+$/.test(result.id)) throw new PublishError('META_MISSING_POST_ID', 'UNKNOWN');
    return result.id;
  }
  async instagramPermalink(mediaId: string): Promise<string | null> {
    const result = await this.call(objectId(mediaId), 'GET', { fields: 'permalink' });
    return typeof result.permalink === 'string' ? result.permalink : null;
  }
  async facebookPhoto(pageId: string, image: string, caption: string, gate: PublishGate): Promise<{ photoId: string; postId: string | null }> {
    this.gate(gate);
    const result = await this.call(`${objectId(pageId)}/photos`, 'POST', { url: mediaUrl(image), caption, published: 'true' });
    if (typeof result.id !== 'string' || !/^\d+$/.test(result.id)) throw new PublishError('META_MISSING_PHOTO_ID', 'UNKNOWN');
    return { photoId: result.id, postId: typeof result.post_id === 'string' ? result.post_id : null };
  }
  async facebookLink(pageId: string, link: string, message: string, gate: PublishGate): Promise<string> {
    this.gate(gate);
    let target: URL; try { target = new URL(link); } catch { throw new PublishError('INVALID_LINK', 'BLOCKED'); }
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new PublishError('INVALID_LINK', 'BLOCKED');
    const result = await this.call(`${objectId(pageId)}/feed`, 'POST', { link: target.toString(), ...(message ? { message } : {}) });
    if (typeof result.id !== 'string' || !/^\d+(?:_\d+)?$/.test(result.id)) throw new PublishError('META_MISSING_POST_ID', 'UNKNOWN');
    return result.id;
  }
}

const trafficTags = {
  INSTAGRAM_STORY: ['instagram', 'story'],
  FACEBOOK_PHOTO: ['facebook', 'photo'],
  FACEBOOK_LINK: ['facebook', 'link'],
  X: ['x', 'post'],
} as const;

export function attributionUrl(articleUrl: string, placement: keyof typeof trafficTags, enabled: boolean): string {
  const url = new URL(articleUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('INVALID_ARTICLE_URL');
  if (!enabled) return articleUrl;
  const replacedKeys = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']);
  for (const key of [...url.searchParams.keys()]) {
    if (replacedKeys.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  const [source, content] = trafficTags[placement];
  url.searchParams.set('utm_source', source);
  url.searchParams.set('utm_medium', 'social');
  url.searchParams.set('utm_campaign', 'presspell');
  url.searchParams.set('utm_content', content);
  return url.toString();
}

export function facebookLinkCaption(article: { title: string; bodyText: string; credit: string | null }, includeHeadline: boolean): string {
  const { title, bodyText, credit } = article;
  return [includeHeadline && !bodyText.startsWith(title) ? title : '', bodyText, credit && !bodyText.includes(credit) ? credit : ''].filter(Boolean).join('\n\n');
}

export function isFacebookPublicationLink(canonicalUrl: string, link: unknown): link is string {
  if (typeof link !== 'string') return false;
  try {
    const target = new URL(canonicalUrl);
    return target.protocol === 'https:' && !target.username && !target.password && !target.port &&
      (link === canonicalUrl || link === attributionUrl(canonicalUrl, 'FACEBOOK_LINK', true));
  } catch { return false; }
}

/** User-controlled composer only; this neither posts nor confirms a post. */
export function xIntent(headline: string, articleUrl: string): string {
  const target = new URL(articleUrl);
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) throw new Error('INVALID_ARTICLE_URL');
  const url = new URL('https://x.com/intent/tweet');
  url.searchParams.set('text', headline); url.searchParams.set('url', target.toString());
  return url.toString();
}

