import { expect, test } from '@playwright/test';

test('haber ayrıntısı etkin kaynak sürümünü ve önceki paylaşımı gösterir', async ({ page }) => {
  const workspace = '00000000-0000-4000-8000-000000000001';
  const article = '00000000-0000-4000-8000-000000000002';
  const job = '00000000-0000-4000-8000-000000000003';
  const current = '00000000-0000-4000-8000-000000000004';
  const other = '00000000-0000-4000-8000-000000000005';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/articles/${article}`, route => route.fulfill({ json: { data: {
    canonicalUrl: 'https://news.example/haber', currentVersionId: current, status: 'REVIEW',
    versions: [
      { id: other, revision: 2, title: 'Diğer sürüm', bodyText: 'Diğer kaynak metni', qualityReasons: [] },
      { id: current, revision: 1, title: 'Tekrar etkin olan kaynak', bodyText: 'Güncel kaynak metni', qualityReasons: [] },
    ],
    jobs: [{ id: job, channel: 'X', state: 'MANUAL_CONFIRMED', articleVersionId: other }],
  } } }));
  await page.goto(`/articles/${article}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Tekrar etkin olan kaynak' })).toBeVisible();
  await page.getByText('Önceki sürümler', { exact: true }).click();
  await page.getByText('Paylaşım geçmişi', { exact: true }).click();
  await page.getByLabel('Karşılaştırılacak sürüm').selectOption(other);
  const comparison = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Kaynak sürümlerini karşılaştır' }) });
  await expect(comparison.getByText('Diğer kaynak metni', { exact: true })).toBeVisible();
  await expect(comparison.getByText('Güncel kaynak metni', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'X', exact: true })).toHaveAttribute('href', `/inbox/${job}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
