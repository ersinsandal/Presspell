import { expect, test } from '@playwright/test';
const w = '00000000-0000-4000-8000-000000000001';
const a = '00000000-0000-4000-8000-000000000002';
test('Spell tüm incelenen içerikleri tek istekte onaylar ve sonuçları ayrı gösterir', async ({ page }) => {
  let posts = 0; let approved = false;
  const jobs = [
    { id: '00000000-0000-4000-8000-000000000003', revision: 1, snapshotHash: 'a'.repeat(64), channel: 'FACEBOOK', state: 'REVIEW', caption: 'Doğrulanmış haber açıklaması', url: 'https://news.example/haber', account: 'Manşet Alanya', automatic: true, approvable: true, media: null, error: null },
    { id: '00000000-0000-4000-8000-000000000004', revision: 2, snapshotHash: 'b'.repeat(64), channel: 'X', state: 'APPROVAL', caption: 'Doğrulanmış haber başlığı', url: 'https://news.example/haber', account: 'Uygulamada hesap seçilir', automatic: false, approvable: true, media: null, error: null },
  ];
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: { workspaces: [{ id: w, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${w}/sharing?*`, r => r.fulfill({ json: { data: { telegramEnabled: false } } }));
  await page.route(`**/api/v1/workspaces/${w}/jobs/00000000-0000-4000-8000-000000000004`, r => r.fulfill({ json: { data: { ...jobs[1], state: 'READY', articleVersion: { title: 'Spell test haberi' }, captionSnapshot: jobs[1]!.caption, urlSnapshot: jobs[1]!.url, accountKey: 'handoff' } } }));
  await page.route(`**/api/v1/workspaces/${w}/jobs/00000000-0000-4000-8000-000000000004/handoff/open`, r => r.fulfill({ json: { data: { url: 'https://news.example/haber', intentUrl: 'https://x.com/intent/tweet?text=haber' } } }));
  await page.route(`**/api/v1/workspaces/${w}/articles/${a}/spell`, r => {
    if (r.request().method() === 'POST') {
      posts++; const body = r.request().postDataJSON(); expect(body.confirmed).toBe(true);
      expect(body.jobs).toEqual(jobs.map(({ id, revision, snapshotHash }) => ({ id, revision, snapshotHash })));
      approved = true;
      return r.fulfill({ json: { data: { results: [{ id: jobs[0]!.id, ok: false, message: 'Hesap izni eksik.' }, { id: jobs[1]!.id, ok: true, state: 'READY' }] } } });
    }
    return r.fulfill({ json: { data: { title: 'Spell test haberi', articleVersionId: 'v', removed: false, paused: true, live: false, jobs: jobs.map((j, i) => approved && i === 1 ? { ...j, state: 'READY', approvable: false, revision: 3 } : j) } } });
  });
  await page.goto(`/articles/${a}/spell`);
  await expect(page.getByRole('heading', { name: 'Bir haber, her yerde.' })).toBeVisible();
  const cast = page.getByRole('button', { name: 'Spell — 2 paylaşımı onayla' });
  await expect(cast).toBeEnabled();
  await cast.click();
  await expect(page.getByRole('status')).toContainText('1 paylaşım onaylandı');
  await expect(page.locator('main [role=alert]')).toContainText('Hesap izni eksik');
  await expect(page.getByText('Hazır', { exact: true })).toBeVisible();
  expect(posts).toBe(1);
  await page.getByRole('button', { name: 'Paylaşımı aç' }).click();
  await expect(page.getByRole('link', { name: 'X’te paylaş' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/articles/${a}/spell$`));
  await page.screenshot({ path: 'data/evidence/spell-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'data/evidence/spell-mobile.png', fullPage: true });
});
