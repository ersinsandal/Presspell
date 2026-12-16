import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { assertBoundary } from './boundary.mjs';

// A trusted broker owns this dedicated volume. No path, URL, or executable is supplied by a job.
const root = '/capture-jobs';
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requestLimit = 2 * 1024 * 1024; const outputLimit = 8 * 1024 * 1024; const queueLimit = 50;
const csp = `<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><style>*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}</style>`;
function guardedHtml(html) {
  // Sanitized snapshots use a complete html/head document. Install the guard first
  // within that head and preserve source layout and root attributes.
  const head = /^(?:\uFEFF)?\s*(?:<!doctype\s+html\s*>\s*)?(<html(?:\s[^<>]*)?>\s*<head(?:\s[^<>]*)?>)/i.exec(html);
  return head ? '<!doctype html>' + head[1] + csp + html.slice(head[0].length) : '<!doctype html>' + csp + html;
}
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });

async function atomicFile(name, bytes, replace = false) {
  const temp = `${root}/.${randomUUID()}.tmp`;
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  try { if (replace) await rename(temp, `${root}/${name}`); else { await link(temp, `${root}/${name}`); await unlink(temp); } }
  catch (error) { await unlink(temp).catch(() => {}); throw error; }
}
async function readRequest(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size <= 0 || before.size > requestLimit) throw new Error('INVALID_REQUEST');
    const data = await handle.readFile(); const after = await handle.stat();
    if (data.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) throw new Error('INVALID_REQUEST');
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    if (!input || typeof input !== 'object' || Array.isArray(input) || !['html,version', 'html,requireArticle,version'].includes(Object.keys(input).sort().join(',')) || input.version !== 1 || typeof input.html !== 'string' || !input.html.trim() || (input.requireArticle !== undefined && typeof input.requireArticle !== 'boolean')) throw new Error('INVALID_REQUEST');
    return input;
  } finally { await handle.close(); }
}
async function readBounded(path, limit) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size <= 0 || info.size > limit) throw new Error('INVALID_OUTPUT');
    const bytes = await handle.readFile();
    if (bytes.length !== info.size) throw new Error('INVALID_OUTPUT');
    return bytes;
  } finally { await handle.close(); }
}
async function capture(input) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, chromiumSandbox: true, args: ['--disable-dev-shm-usage'] });
  try {
    const context = await browser.newContext({ viewport: { width: 540, height: 960 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'tr-TR', timezoneId: 'Europe/Istanbul', javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
    let blocked = false;
    await context.route('**/*', async route => { blocked = true; await route.abort('blockedbyclient'); });
    const page = await context.newPage();
    page.on('console', message => { if (/content security policy/i.test(message.text())) blocked = true; });
    page.on('popup', () => { blocked = true; });
    page.on('frameattached', () => { blocked = true; });
    page.on('request', () => { blocked = true; });
    await page.setContent(guardedHtml(input.html), { waitUntil: 'load', timeout: 10_000 });
    const viewport = await page.evaluate(() => ({ mode: document.compatMode, width: window.visualViewport?.width, height: window.visualViewport?.height, scale: window.visualViewport?.scale, dpr: window.devicePixelRatio }));
    if (viewport.mode !== 'CSS1Compat' || viewport.width === undefined || viewport.height === undefined || Math.abs(viewport.width - 540) > 0.01 || Math.abs(viewport.height - 960) > 0.01 || viewport.scale !== 1 || viewport.dpr !== 2) throw new Error('INVALID_VIEWPORT');
    if (input.requireArticle) {
      const heading = page.locator('[data-presspell-capture-heading]');
      const lead = page.locator('img[data-presspell-capture-lead]');
      const headingCount = await heading.count(); const markedLeadCount = await page.locator('[data-presspell-capture-lead]').count(); const leadCount = await lead.count();
      if (headingCount !== 1 || markedLeadCount !== 1 || leadCount !== 1) {
        console.error(JSON.stringify({ event: 'article_not_visible', headingCount, markedLeadCount, leadCount }));
        throw new Error('ARTICLE_NOT_VISIBLE');
      }
      // DevTools executes this trusted function even though page-authored JS remains disabled.
      // Preserve the actual DOM/layout; move only the viewport to place the title near its top.
      await heading.evaluate(element => {
        const rect = element.getBoundingClientRect(); const view = window.visualViewport;
        if (view && rect.width > 0 && rect.height > 0) {
          const max = Math.max(0, Math.min(10_000_000, (document.scrollingElement?.scrollHeight ?? 0) - view.height));
          const top = Math.max(0, Math.min(max, window.scrollY + rect.top - view.offsetTop - 55));
          window.scrollTo({ left: window.scrollX, top, behavior: 'instant' });
        }
      });
      const geometry = await page.evaluate(() => {
        const h = document.querySelector('[data-presspell-capture-heading]');
        const image = document.querySelector('img[data-presspell-capture-lead]');
        const summaries = document.querySelectorAll('[data-presspell-capture-summary]');
        const view = window.visualViewport;
        const num = value => Number.isFinite(value) ? Math.max(-10_000_000, Math.min(10_000_000, Math.round(value * 10) / 10)) : 0;
        const measure = element => {
          if (!element || !view) return { x: 0, y: 0, width: 0, height: 0, visible: false };
          const rect = element.getBoundingClientRect(); let visible = rect.width > 0 && rect.height > 0 && rect.bottom > view.offsetTop && rect.top < view.offsetTop + view.height && rect.right > view.offsetLeft && rect.left < view.offsetLeft + view.width;
          for (let current = element; current; current = current.parentElement) {
            const style = getComputedStyle(current);
            if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) visible = false;
          }
          return { x: num(rect.x), y: num(rect.y), width: num(rect.width), height: num(rect.height), visible };
        };
        const fits = element => {
          if (!view || !measure(element).visible) return false;
          const rect = element.getBoundingClientRect();
          return rect.top >= view.offsetTop && rect.bottom <= view.offsetTop + view.height &&
            rect.left >= view.offsetLeft && rect.right <= view.offsetLeft + view.width;
        };
        const storyVisible = fits(h) && fits(image) && (!summaries.length ||
          (summaries.length === 1 && Boolean(summaries[0].textContent?.trim()) && fits(summaries[0])));
        return { heading: measure(h), lead: measure(image), storyVisible, hasHeading: Boolean(h?.textContent?.trim()), decoded: image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && /^data:image\/(?:jpeg|png|webp);base64,/i.test(image.currentSrc || image.src), naturalWidth: image instanceof HTMLImageElement ? num(image.naturalWidth) : 0, naturalHeight: image instanceof HTMLImageElement ? num(image.naturalHeight) : 0 };
      });
      if (!geometry.hasHeading || !geometry.decoded || !geometry.heading.visible || !geometry.lead.visible || !geometry.storyVisible) {
        console.error(JSON.stringify({ event: 'article_not_visible', ...geometry }));
        throw new Error('ARTICLE_NOT_VISIBLE');
      }
    }
    const png = await page.screenshot({ type: 'png', animations: 'disabled', timeout: 10_000 });
    if (blocked || context.pages().length !== 1 || page.frames().length !== 1) throw new Error('RESOURCE_BLOCKED');
    if (png.length > outputLimit || png.length < 24 || !png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || png.readUInt32BE(16) !== 1080 || png.readUInt32BE(20) !== 1920) throw new Error('INVALID_OUTPUT');
    await context.close();
    return png;
  } finally { await browser.close(); }
}
async function processJob(id, recovered = false) {
  const path = `${root}/${id}.processing`;
  const timer = setTimeout(() => process.exit(1), 25_000); timer.unref();
  try {
    if (recovered) {
      try {
        const ready = JSON.parse((await readBounded(`${root}/${id}.ready.json`, 4096)).toString('utf8'));
        const png = await readBounded(`${root}/${id}.png`, outputLimit);
        if (ready.id === id && ready.version === 1 && ready.bytes === png.length && png.length <= outputLimit && ready.sha256 === createHash('sha256').update(png).digest('hex')) return;
      } catch { /* An incomplete prior attempt is surfaced for review. */ }
      throw new Error('CAPTURE_INTERRUPTED');
    }
    const input = await readRequest(path); const png = await capture(input);
    await atomicFile(`${id}.png`, png);
    await atomicFile(`${id}.ready.json`, JSON.stringify({ version: 1, id, sha256: createHash('sha256').update(png).digest('hex'), bytes: png.length, width: 1080, height: 1920, ...(input.requireArticle ? { articleVerified: true } : {}) }));
  } catch (error) {
    const code = ['INVALID_REQUEST', 'RESOURCE_BLOCKED', 'INVALID_OUTPUT', 'CAPTURE_INTERRUPTED', 'ARTICLE_NOT_VISIBLE', 'INVALID_VIEWPORT'].includes(error?.message) ? error.message : 'CAPTURE_FAILED';
    await atomicFile(`${id}.error.json`, JSON.stringify({ version: 1, id, code })).catch(() => {});
  } finally { clearTimeout(timer); await unlink(path).catch(() => {}); }
}

assertBoundary();
if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory()) throw new Error('JOB_VOLUME_INVALID');
// A restarted worker never silently retries a possibly partial or completed job.
async function tick() {
  await atomicFile('heartbeat.json', JSON.stringify({ updatedAt: new Date().toISOString() }), true);
  const directory = await opendir(root); const jobs = [];
  for await (const entry of directory) {
    const match = /^(.+)\.(request\.json|processing)$/.exec(entry.name);
    if (match && idPattern.test(match[1])) jobs.push({ id: match[1], recovery: match[2] === 'processing' });
    if (jobs.length >= queueLimit) break;
  }
  jobs.sort((a, b) => a.id.localeCompare(b.id) || Number(b.recovery) - Number(a.recovery));
  const job = jobs[0]; if (!job) return;
  if (!job.recovery) {
    try { await link(`${root}/${job.id}.request.json`, `${root}/${job.id}.processing`); await unlink(`${root}/${job.id}.request.json`); }
    catch { return; }
  }
  await processJob(job.id, job.recovery);
}
while (!stopping) {
  try { await tick(); } catch (error) { console.error(JSON.stringify({ event: 'capture_worker_error', code: error?.code || error?.message || 'UNKNOWN' })); }
  if (!stopping) await new Promise(resolve => setTimeout(resolve, 1000));
}

