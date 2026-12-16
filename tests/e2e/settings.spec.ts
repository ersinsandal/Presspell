import { expect, test } from '@playwright/test';
const workspace = '00000000-0000-4000-8000-000000000001';

test('kanal ayarı API isteğiyle kaydedilir', async ({ page }) => {
  let enabled = false; let revision = 1; let saves = 0;
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role: 'OWNER' }] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/dashboard`, route => route.fulfill({ json: { data: { masterPaused: true } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/rules`, route => route.fulfill({ json: { data: { revision, rules: [] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/sources`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`**/api/v1/workspaces/${workspace}/studio`, route => route.fulfill({ json: { data: { templates: [] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/channels`, route => {
    if (route.request().method() === 'PATCH') { const data = route.request().postDataJSON(); expect(data.revision).toBe(revision); enabled = data.enabled; revision++; saves++; return route.fulfill({ json: { data: {} } }); }
    return route.fulfill({ json: { data: { revision, channels: [{ channel: 'X', mode: 'ASSISTED', enabled, delaySeconds: 60 }] } } });
  });
  await page.goto('/automations');
  const channelForm = page.locator('form').filter({ has: page.getByRole('heading', { name: 'X', exact: true }) });
  await channelForm.getByLabel('Etkin').check();
  await channelForm.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('status')).toContainText('Kanal ayarı kaydedildi.');
  expect(saves).toBe(1);
  await expect(page.getByText('Açık', { exact: true })).toBeVisible();
});

test('Meta sayfa seçimi hesap yetkisini açmadan sunucuya iletilir', async ({ page }) => {
  let chosen = '';
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role: 'OWNER' }] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/connections`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`**/api/v1/workspaces/${workspace}/connections/meta/pages`, route => route.fulfill({ json: { data: [{ id: '55', name: 'Deneme sayfası', instagram: null }] } }));
  await page.route(`**/api/v1/workspaces/${workspace}/connections/meta/select`, route => { chosen = route.request().postDataJSON().pageId; return route.fulfill({ json: { data: [] } }); });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/connections');
  await page.getByRole('button', { name: 'Yetkili sayfaları getir' }).click();
  await page.getByRole('button', { name: 'Bu sayfayı seç' }).click();
  await expect(page.getByRole('status')).toContainText('Bu işlem paylaşım yapmadı.');
  expect(chosen).toBe('55');
});
