import { chromium } from 'playwright-core';
import { assertBoundary } from './boundary.mjs';

assertBoundary();

// Synthetic content only. A failed Chromium sandbox must fail closed; --no-sandbox is never used.
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true, args: ['--disable-dev-shm-usage'] });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
  const page = await context.newPage();
  await page.setContent('<!doctype html><html lang="tr"><body><h1>Sentetik güvenlik denemesi</h1></body></html>');
  const screenshot = await page.screenshot({ type: 'png' });
  if (!screenshot.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new Error('SCREENSHOT_INVALID');
  await context.close();
  console.log(JSON.stringify({ nonRoot: true, inetSocketsBlocked: true, chromiumSandboxRequested: true, syntheticPngBytes: screenshot.length }));
} finally { await browser.close(); }
