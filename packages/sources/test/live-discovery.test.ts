import { expect, it } from 'vitest';
import { discoverFeeds } from '../src/index';

it.skipIf(process.env.PRESSPELL_LIVE_RSS_DISCOVERY !== 'true')('discovers and verifies public RSS candidates without activating them', async () => {
  const feeds = await discoverFeeds('https://www.mansetalanya.com/rss-baglantilari', ['www.mansetalanya.com', 'mansetalanya.com']);
  console.log(JSON.stringify({ verifiedFeeds: feeds }));
  expect(Array.isArray(feeds)).toBe(true);
}, 120_000);
