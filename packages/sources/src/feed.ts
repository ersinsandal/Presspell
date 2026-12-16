import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { normalizeUrl } from './url';

export interface FeedItem { id: string; url: string; title: string; publishedAt: Date | null; updatedAt: Date | null; categories: string[]; imageUrl: string | null; description: string; }
type Node = Record<string, unknown>;
const object = (x: unknown): Node => x && typeof x === 'object' && !Array.isArray(x) ? x as Node : {};
const array = (x: unknown): unknown[] => x == null ? [] : Array.isArray(x) ? x : [x];
const string = (x: unknown): string => typeof x === 'string' || typeof x === 'number' ? String(x) : typeof object(x)['#text'] === 'string' ? object(x)['#text'] as string : '';
const date = (x: unknown): Date | null => { const text = string(x); const d = new Date(text); return text && !Number.isNaN(d.getTime()) ? d : null; };
function link(x: unknown): string {
  for (const item of array(x)) { const n = object(item); if (!n['@_rel'] || n['@_rel'] === 'alternate') { const candidate = string(n['@_href']) || string(item); if (candidate) return candidate; } }
  return '';
}

export function parseFeed(xml: string, feedUrl: string): FeedItem[] {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('UNSAFE_XML');
  if (XMLValidator.validate(xml) !== true) throw new Error('INVALID_XML');
  // DTD and entity declarations were rejected above; decode predefined XML entities.
  const parsed = object(new XMLParser({ ignoreAttributes: false, processEntities: true, parseTagValue: false, trimValues: true }).parse(xml));
  const rss = object(parsed.rss); const channel = object(rss.channel); const atom = object(parsed.feed);
  const isRss = Object.keys(rss).length > 0 && Object.keys(channel).length > 0;
  const isAtom = Object.keys(atom).length > 0;
  if (!isRss && !isAtom) throw new Error('INVALID_FEED');
  return array(isRss ? channel.item : atom.entry).map(raw => {
    const item = object(raw);
    const rawUrl = link(item.link);
    if (!rawUrl) throw new Error('FEED_ITEM_MISSING_URL');
    const url = normalizeUrl(rawUrl, feedUrl);
    const image = object(item.enclosure)['@_url'] ?? object(item['media:content'])['@_url'] ?? object(item['media:thumbnail'])['@_url'];
    return { id: string(item.guid) || string(item.id) || url, url, title: string(item.title), publishedAt: date(item.pubDate ?? item.published ?? item['dc:date']), updatedAt: date(item.updated), categories: array(item.category).map(x => string(object(x)['@_term']) || string(x)).filter(Boolean), imageUrl: image ? normalizeUrl(string(image), feedUrl) : null, description: string(item['content:encoded'] ?? item.description ?? item.summary) };
  });
}

export function classifyFeedEntries(items: FeedItem[], seenKeys: ReadonlySet<string>, firstSync: boolean, now: Date, catchUpHours = 24) {
  return items.filter(item => !seenKeys.has(item.id)).map(item => ({ item, disposition: firstSync ? 'BASELINED' : item.publishedAt && item.publishedAt.getTime() > now.getTime() ? 'FUTURE_REVIEW' : item.publishedAt && item.publishedAt.getTime() < now.getTime() - catchUpHours * 3600000 ? 'HISTORICAL_REVIEW' : 'NEW' })).sort((a, b) => (a.item.publishedAt?.getTime() ?? now.getTime()) - (b.item.publishedAt?.getTime() ?? now.getTime()));
}

