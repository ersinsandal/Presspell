import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const workspaceId = '00000000-0000-4000-8000-000000000001';
const jobId = '00000000-0000-4000-8000-000000000002';
const articleUrl = 'https://example.test/haber?bolum=1';

test('X ekranı açılmadan ve kullanıcı onaylamadan yayınlandı sayılmaz', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspaceId, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${workspaceId}/jobs/${jobId}`, route => route.fulfill({ json: { data: { id: jobId, channel: 'X', state: 'READY', captionSnapshot: 'Deneme başlığı', urlSnapshot: articleUrl, accountKey: 'handoff', articleVersion: { title: 'Deneme başlığı' } } } }));
  let confirmations = 0; const keys: string[] = [];
  await page.route(`**/api/v1/workspaces/${workspaceId}/jobs/${jobId}/handoff/open`, route => route.fulfill({ json: { data: { url: articleUrl, caption: 'Deneme başlığı', intentUrl: `https://x.com/intent/tweet?text=Deneme&url=${encodeURIComponent(articleUrl)}` } } }));
  await page.route(`**/api/v1/workspaces/${workspaceId}/jobs/${jobId}/handoff/confirm`, route => {
    confirmations++; keys.push(route.request().headers()['idempotency-key'] || '');
    if (confirmations === 1) return route.abort('failed');
    return route.fulfill({ json: { data: { state: 'MANUAL_CONFIRMED' } } });
  });
  await page.goto(`/inbox/${jobId}`);
  await expect(page.getByRole('heading', { name: 'Deneme başlığı' })).toBeVisible();
  await page.getByRole('button', { name: 'Paylaşımı hazırla' }).click();
  await expect(page.getByRole('link', { name: 'X’te paylaş' })).toHaveAttribute('href', /^https:\/\/x\.com\/intent\/tweet\?/);
  expect(confirmations).toBe(0);
  await page.getByRole('button', { name: 'Evet, paylaştım' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Sunucuya ulaşılamadı' })).toBeVisible();
  await page.getByRole('button', { name: 'Evet, paylaştım' }).click();
  await expect(page.getByRole('status')).toContainText('Manuel paylaşım onayınız kaydedildi.');
  expect(confirmations).toBe(2);
  expect(keys[0]).toBeTruthy(); expect(keys[1]).toBe(keys[0]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('PWA önbelleği özel API yanıtlarını ve giriş yapılmış sayfaları saklamaz', async ({ page }) => {
  await page.route('**/api/v1/setup/status', route => route.fulfill({ json: { data: { initialized: true } } }));
  await page.goto('/login');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const cached = await page.evaluate(async () => {
    const entries: string[] = [];
    for (const key of await caches.keys()) for (const request of await (await caches.open(key)).keys()) entries.push(new URL(request.url).pathname);
    return entries;
  });
  expect(cached).toContain('/offline.html');
  expect(cached.some(path => path.startsWith('/api/') || path === '/login' || path === '/inbox')).toBe(false);
});

for (const valid of [true, false]) {
  test(`Hikâye onayı medya özeti ${valid ? 'doğruysa açılır' : 'yanlışsa engellenir'}`, async ({ page }) => {
    const bytes = readFileSync(resolve('fixtures/test-story.mp4'));
    const sha256 = createHash('sha256').update(valid ? bytes : Buffer.from('başka içerik')).digest('hex');
    const mediaPath = `/api/v1/workspaces/${workspaceId}/assets/00000000-0000-4000-8000-000000000003`;
    await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspaceId, role: 'EDITOR' }] } } }));
    await page.route(`**/api/v1/workspaces/${workspaceId}/jobs/${jobId}`, route => route.fulfill({ json: { data: { id: jobId, channel: 'INSTAGRAM_STORY', state: 'APPROVAL', revision: 4, snapshotHash: 'a'.repeat(64), captionSnapshot: 'Deneme başlığı', urlSnapshot: articleUrl, accountKey: 'handoff', articleVersion: { title: 'Deneme başlığı' }, media: { url: mediaPath, mime: 'video/mp4', sha256, size: bytes.length } } } }));
    await page.route(`**${mediaPath}`, route => route.fulfill({ status: 200, contentType: 'video/mp4', body: bytes }));
    let approval = 0;
    await page.route(`**/api/v1/workspaces/${workspaceId}/jobs/${jobId}/approve`, async route => {
      approval++; expect(route.request().postDataJSON()).toEqual({ revision: 4, snapshotHash: 'a'.repeat(64), decision: 'APPROVE' });
      await route.fulfill({ json: { data: { state: 'READY', revision: 5 } } });
    });
    await page.route(`**/api/v1/workspaces/${workspaceId}/jobs/${jobId}/handoff/open`, route => route.fulfill({ json: { data: { url: articleUrl, caption: 'Deneme başlığı', media: { url: mediaPath, mime: 'video/mp4', sha256, size: bytes.length } } } }));
    await page.goto(`/inbox/${jobId}`);
    const button = page.getByRole('button', { name: 'Onayla', exact: true });
    if (valid) {
      await expect(page.getByLabel('Onaylanacak hikâye')).toBeVisible();
      await expect.poll(() => page.getByLabel('Onaylanacak hikâye').evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThan(0);
      await expect(button).toBeEnabled(); await button.click();
      await expect(page.getByRole('status')).toContainText('Görev onaylandı.'); expect(approval).toBe(1);
      await page.getByRole('button', { name: 'Paylaşımı hazırla' }).click();
      await expect(page.getByLabel('Hikâye önizlemesi')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Hikâyeyi indir' })).toHaveAttribute('href', /^blob:/);
      await expect(page.getByRole('link', { name: 'Instagram’ı aç' })).toHaveAttribute('href', 'https://www.instagram.com/');
    } else {
      await expect(page.getByRole('alert').filter({ hasText: 'Medya özeti doğrulanamadı.' })).toBeVisible();
      await expect(button).toBeDisabled(); expect(approval).toBe(0);
    }
  });
}
