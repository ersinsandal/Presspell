import { expect, test } from '@playwright/test';

test('sade ana ekran bağlantıyı yalnızca getirir ve mobilde taşmaz', async ({ page }) => {
  let imported = false;
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: { workspaces: [{ id: 'w', displayName: 'Manşet Alanya', role: 'EDITOR' }] } } }));
  await page.route('**/api/v1/workspaces/w/sources', r => r.fulfill({ json: { data: [{ name: 'Gazetenin Tam Adı', state: 'ACTIVE', rssEnabled: true, feeds: [{ active: true }] }] } }));
  await page.route('**/api/v1/workspaces/w/settings/spell', r => r.fulfill({ json: { data: { enabled: false, sourceRights: [], sources: [] } } }));
  await page.route('**/api/v1/workspaces/w/articles', r => r.fulfill({ json: { data: imported ? [{ id: 'a', status: 'READY', firstSeenAt: '2026-12-15T10:00:00Z', versions: [{ id: 'v1', title: 'Alanya’dan son haber', leadImageUrl: 'https://news.example/photo.jpg' }] }] : [] } }));
  await page.route('**/api/v1/workspaces/w/articles/a/thumbnail?*', r => r.fulfill({ status: 200, path: 'apps/web/public/icon-192.png', contentType: 'image/png' }));
  await page.route('**/api/v1/workspaces/w/articles/import', r => {
    expect(r.request().postDataJSON()).toEqual({ urls: ['https://www.mansetalanya.com/haber'], action: 'PREVIEW' });
    expect(r.request().headers()['idempotency-key']).toBeTruthy(); imported = true;
    return r.fulfill({ status: 202, json: { data: { queued: 1 } } });
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Bir haber, tek tıkla, her yerde!' })).toBeVisible();
  await expect(page.locator('.news-publication')).toHaveText(/Gazetenin Tam Adı/);
  await expect(page.getByText('Hikâye Stüdyosu')).toHaveCount(0);
  await page.getByLabel('Haber bağlantısı', { exact: true }).fill('https://www.mansetalanya.com/haber');
  await page.getByRole('button', { name: 'Haberi getir' }).click();
  await expect(page.getByRole('heading', { name: 'Alanya’dan son haber' })).toBeVisible();
  await expect(page.locator('.news-thumbnail img')).toBeVisible();
  await expect.poll(() => page.locator('.news-thumbnail img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: 'data/evidence/newsroom-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'data/evidence/newsroom-mobile.png', fullPage: true });
});

test('bağlantı alım hatası görünür ve kullanıcı tekrar deneyebilir', async ({ page }) => {
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: { workspaces: [{ id: 'w', role: 'EDITOR' }] } } }));
  await page.route('**/api/v1/workspaces/w/**', r => r.fulfill({ json: { data: [] } }));
  await page.route('**/api/v1/workspaces/w/articles/import', r => r.fulfill({ status: 422, json: { error: { message: 'Bu haber kaynağına izin verilmiyor.' } } }));
  await page.goto('/dashboard');
  await page.getByLabel('Haber bağlantısı', { exact: true }).fill('https://other.example/haber');
  await page.getByRole('button', { name: 'Haberi getir' }).click();
  await expect(page.locator('main [role=alert]')).toContainText('Bu haber kaynağına izin verilmiyor.');
  await expect(page.getByRole('button', { name: 'Haberi getir' })).toBeEnabled();
});
