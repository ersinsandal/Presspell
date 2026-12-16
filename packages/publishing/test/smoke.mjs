import assert from 'node:assert/strict';
import { MetaClient, xIntent } from '../src/index.ts';
const gate = { liveEnabled: true, masterPaused: false, channelEnabled: true, mediaOriginVerified: true };
let calls = 0;
const transport = async (_url, options) => { calls++; assert.equal(options.headers.Authorization, 'Bearer fixture'); assert.equal(options.body.get('caption'), 'Haber'); return new Response('{"id":"456"}', { status: 200 }); };
const client = new MetaClient('fixture', 'v27.0', transport);
delete process.env.ALLOW_LIVE_PUBLISHING;
await assert.rejects(client.instagramCreateImage('123', 'https://example.com/p.jpg', 'Haber', gate), { code: 'PUBLISH_DISABLED' });
assert.equal(calls, 0);
process.env.ALLOW_LIVE_PUBLISHING = 'true';
assert.equal(await client.instagramCreateImage('123', 'https://example.com/p.jpg', 'Haber', gate), '456');
assert.equal(calls, 1);
await assert.rejects(client.instagramCreateImage('123', 'https://127.0.0.1/p.jpg', 'Haber', gate), { code: 'INVALID_MEDIA_URL' });
const failed = new MetaClient('fixture', 'v27.0', async () => { throw new Error('offline'); });
await assert.rejects(failed.facebookPhoto('123', 'https://example.com/p.jpg', 'Haber', gate), { disposition: 'UNKNOWN' });
assert.equal(new URL(xIntent('Alanya’da gelişme', 'https://example.com/?a=1')).searchParams.get('text'), 'Alanya’da gelişme');
delete process.env.ALLOW_LIVE_PUBLISHING;
console.log('5 publishing smoke assertions passed (mock transport; no external requests)');

