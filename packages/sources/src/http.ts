import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import { allowedHost, isPublicIp, normalizeUrl } from './url';
export interface SafeFetchOptions { allowedHosts: readonly string[]; maxBytes?: number; headers?: Record<string, string>; timeoutMs?: number; }
export interface SafeResponse { url: string; status: number; headers: IncomingMessage['headers']; body: Buffer; }

/** Resolve all addresses, reject mixed/private answers, and pin the connection to a checked address. */
export async function safeFetch(input: string, options: SafeFetchOptions): Promise<SafeResponse> {
  const deadline = Date.now() + (options.timeoutMs ?? 15000);
  let target = normalizeUrl(input);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = new URL(target);
    if (!allowedHost(url.hostname, options.allowedHosts)) throw new Error('HOST_NOT_ALLOWED');
    const dnsRemaining = deadline - Date.now();
    if (dnsRemaining <= 0) throw new Error('TIMEOUT');
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([
      lookup(url.hostname, { all: true, verbatim: true }),
      new Promise<never>((_resolve, reject) => { dnsTimer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), Math.min(5000, dnsRemaining)); }),
    ]).finally(() => { if (dnsTimer) clearTimeout(dnsTimer); });
    const chosen = addresses[0];
    if (!chosen || addresses.some(entry => !isPublicIp(entry.address))) throw new Error('UNSAFE_ADDRESS');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('TIMEOUT');
    const response = await new Promise<SafeResponse>((resolve, reject) => {
      const requester = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = requester(url, {
        method: 'GET', headers: { 'user-agent': 'Presspell/1.0 (newsroom distribution; configured source)', accept: '*/*', 'accept-encoding': 'gzip, deflate, br', ...options.headers },
        lookup: (_host, lookupOptions, callback) => lookupOptions.all ? callback(null, [chosen]) : callback(null, chosen.address, chosen.family),
      }, res => {
        const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
        const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : undefined;
        if (encoding && encoding !== 'identity' && !decoder) { res.destroy(); reject(new Error('UNSUPPORTED_ENCODING')); return; }
        const stream = decoder ? res.pipe(decoder) : res;
        const chunks: Buffer[] = []; let size = 0;
        stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size > (options.maxBytes ?? 5 * 1024 * 1024)) { reject(new Error('RESPONSE_TOO_LARGE')); req.destroy(); stream.destroy(); } else chunks.push(chunk); });
        stream.on('error', reject); res.on('error', reject);
        stream.on('end', () => resolve({ url: target, status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      const timer = setTimeout(() => req.destroy(new Error('TIMEOUT')), remaining);
      req.once('close', () => clearTimeout(timer));
      req.setTimeout(Math.min(5000, remaining), () => req.destroy(new Error('CONNECT_TIMEOUT')));
      req.on('error', reject); req.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === 3 || !response.headers.location) throw new Error('INVALID_REDIRECT');
      target = normalizeUrl(response.headers.location, target); continue;
    }
    return response;
  }
  throw new Error('INVALID_REDIRECT');
}

