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
  await page.getByRole('button', { name: 'Düzenle / ayrıntı' }).last().click();
  await expect(page.getByRole('link', { name: 'X’te paylaş' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/articles/${a}/spell$`));
  await page.screenshot({ path: 'data/evidence/spell-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'data/evidence/spell-mobile.png', fullPage: true });
});

test('X tek tıkta onaylanır ve paylaşım ekranına açılır; yayın onayı verilmez', async ({ page, context }) => {
  const job = { id: '00000000-0000-4000-8000-000000000004', revision: 2, snapshotHash: 'b'.repeat(64), channel: 'X', state: 'APPROVAL', caption: 'Başlık', url: 'https://news.example/haber', account: 'Hesap seçilir', automatic: false, approvable: true, media: null, error: null };
  let approvals = 0, handoffs = 0, confirmations = 0;
  await context.route('https://x.com/intent/tweet?*', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Sentetik X ekranı</title>' }));
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: { workspaces: [{ id: w, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${w}/sharing?*`, r => r.fulfill({ json: { data: {} } }));
  await page.route(`**/api/v1/workspaces/${w}/jobs/${job.id}/handoff/confirm`, r => { confirmations++; return r.fulfill({ status: 500 }); });
  await page.route(`**/api/v1/workspaces/${w}/jobs/${job.id}/handoff/open`, r => { handoffs++; return r.fulfill({ json: { data: { url: job.url, intentUrl: 'https://x.com/intent/tweet?text=haber' } } }); });
  await page.route(`**/api/v1/workspaces/${w}/articles/${a}/spell`, r => {
    if (r.request().method() === 'POST') { approvals++; expect(r.request().postDataJSON()).toEqual({ confirmed: true, jobs: [{ id: job.id, revision: job.revision, snapshotHash: job.snapshotHash }] }); return r.fulfill({ json: { data: { results: [{ id: job.id, ok: true, state: 'READY' }] } } }); }
    return r.fulfill({ json: { data: { title: 'Test haberi', articleVersionId: 'v', removed: false, paused: false, live: false, jobs: [job] } } });
  });
  await page.goto(`/articles/${a}/spell`);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'X’te paylaş' }).click();
  const popup = await popupPromise;
  await popup.waitForURL('https://x.com/intent/tweet?text=haber');
  expect(approvals).toBe(1); expect(handoffs).toBe(1); expect(confirmations).toBe(0);
  await expect(page.getByRole('status')).toContainText('Gönderiyi X’te tamamlayın');
});

test('X taslağı değişmişse pencere kapanır ve paylaşım ekranı açılmaz', async ({ page }) => {
  const job = { id: '00000000-0000-4000-8000-000000000004', revision: 1, snapshotHash: 'a'.repeat(64), channel: 'X', state: 'APPROVAL', caption: 'Başlık', url: 'https://news.example/haber', account: 'Hesap seçilir', automatic: false, approvable: true, media: null, error: null };
  let opened = 0;
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: { workspaces: [{ id: w, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${w}/sharing?*`, r => r.fulfill({ json: { data: {} } }));
  await page.route(`**/api/v1/workspaces/${w}/jobs/${job.id}/handoff/open`, r => { opened++; return r.fulfill({ status: 500 }); });
  await page.route(`**/api/v1/workspaces/${w}/articles/${a}/spell`, r => r.request().method() === 'POST' ? r.fulfill({ json: { data: { results: [{ id: job.id, ok: false, message: 'İçerik değişti; yeniden inceleyin.' }] } } }) : r.fulfill({ json: { data: { title: 'Test', articleVersionId: 'v', removed: false, paused: false, live: false, jobs: [job] } } }));
  await page.goto(`/articles/${a}/spell`);
  await page.getByRole('button', { name: 'X’te paylaş' }).click();
  await expect(page.locator('main [role=alert]')).toContainText('İçerik değişti');
  expect(opened).toBe(0);
});

test('Daha önce açılmış X taslağı doğrudan yeniden açılır', async ({ page, context }) => {
  const job = { id: '00000000-0000-4000-8000-000000000004', revision: 3, snapshotHash: 'c'.repeat(64), channel: 'X', state: 'OPENED', caption: 'Başlık', url: 'https://news.example/haber', account: 'Hesap seçilir', automatic: false, approvable: false, media: null, error: null };
  let approvals = 0, handoffs = 0;
  await context.route('https://x.com/intent/tweet?*', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Sentetik X ekranı</title>' }));
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: { workspaces: [{ id: w, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${w}/sharing?*`, r => r.fulfill({ json: { data: {} } }));
  await page.route(`**/api/v1/workspaces/${w}/jobs/${job.id}/handoff/open`, r => { handoffs++; return r.fulfill({ json: { data: { intentUrl: 'https://x.com/intent/tweet?text=haber' } } }); });
  await page.route(`**/api/v1/workspaces/${w}/articles/${a}/spell`, r => { if (r.request().method() === 'POST') approvals++; return r.fulfill({ json: { data: { title: 'Test', articleVersionId: 'v', removed: false, paused: false, live: false, jobs: [job] } } }); });
  await page.goto(`/articles/${a}/spell`);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'X’te paylaş' }).click();
  const popup = await popupPromise;
  await popup.waitForURL('https://x.com/intent/tweet?text=haber');
  expect(approvals).toBe(0); expect(handoffs).toBe(1);
});
