import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

const tracking = /^(utm_.+|fbclid|gclid|igshid)$/i;
export function normalizeUrl(input: string, base?: string): string {
  const url = new URL(input, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('INVALID_URL');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (tracking.test(key)) url.searchParams.delete(key);
  return url.toString();
}
export function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function allowedHost(host: string, allowlist: readonly string[]): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, '');
  return allowlist.some(item => normalized === item.toLowerCase().replace(/\.$/, ''));
}
export function isPublicIp(address: string): boolean {
  if (!isIP(address)) return false;
  let ip = ipaddr.parse(address);
  if (ip.kind() === 'ipv6' && (ip as ipaddr.IPv6).isIPv4MappedAddress()) ip = (ip as ipaddr.IPv6).toIPv4Address();
  return ip.range() === 'unicast';
}

