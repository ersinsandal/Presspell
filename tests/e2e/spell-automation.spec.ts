import { test, expect } from '@playwright/test';
const w = '00000000-0000-4000-8000-000000000001';
const s = '00000000-0000-4000-8000-000000000002';
const grant = { revision: 1, enabled: true, sourceRights: [s], authorizedAt: '2026-12-15T00:00:00.000Z', sources: [{ id: s, name: 'Sentetik gazete', siteBase: 'https://www.example.com' }], webhookConfigured: false, webhookPath: `/api/hooks/spell/${w}` };
const me = { user: { id: 'owner', displayName: 'Test editörü' }, workspaces: [{ id: w, displayName: 'Sentetik gazete', role: 'OWNER' }] };

test('Spell izinli bağlantı tek istekle otomatik hazırlamaya gider', async ({ page }) => {
  let imported = false;
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: me } }));
  await page.route(`**/api/v1/workspaces/${w}/sources`, r => r.fulfill({ json: { data: [] } }));
  await page.route(`**/api/v1/workspaces/${w}/settings/spell`, r => r.fulfill({ json: { data: grant } }));
  await page.route(`**/api/v1/workspaces/${w}/articles`, r => r.fulfill({ json: { data: [] } }));
  await page.route(`**/api/v1/workspaces/${w}/articles/import`, r => {
    expect(r.request().postDataJSON()).toEqual({ urls: ['https://example.com/haber'], action: 'APPLY_RULES' });
    imported = true;
    return r.fulfill({ status: 202, json: { data: { queued: 1 } } });
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Haberleriniz' })).toBeVisible();
  await page.getByLabel('Haber bağlantısı', { exact: true }).fill('https://example.com/haber');
  await page.getByRole('button', { name: 'Haberi getir' }).click();
  await expect(page.getByRole('status')).toContainText('Haber alınıyor');
  expect(imported).toBe(true);
  await expect(page.getByText('Görsel kullanım hakkını onaylıyorum')).toHaveCount(0);
});

test('Spell, webhook, Meta ve Gemini ayarları gerçek form isteklerine bağlanır', async ({ page }) => {
  let saves = 0, geminiSaved = false;
  await page.route('**/api/v1/**', r => r.fulfill({ status: 503, json: { error: { message: 'Test kapsamı dışındaki servis.' } } }));
  await page.route('**/api/v1/me', r => r.fulfill({ json: { data: me } }));
  await page.route(`**/api/v1/workspaces/${w}/sharing`, r => r.fulfill({ json: { data: { whatsappChannelUrl: '' } } }));
  await page.route(`**/api/v1/workspaces/${w}/settings/spell`, r => {
    if (r.request().method() === 'PATCH') { expect(r.request().postDataJSON()).toMatchObject({ enabled: true, sourceRights: [s], rightsConfirmed: true }); saves++; }
    return r.fulfill({ json: { data: grant } });
  });
  await page.route(`**/api/v1/workspaces/${w}/settings/spell/webhook-key`, r => r.fulfill({ json: { data: { secret: 'synthetic-one-time-key', webhookPath: grant.webhookPath } } }));
  await page.route(`**/api/v1/workspaces/${w}/settings/meta-app`, r => {
    if (r.request().method() === 'POST') { expect(r.request().postDataJSON()).toEqual({ appId: '12345', appSecret: 'synthetic-secret', version: 'v27.0' }); saves++; }
    return r.fulfill({ json: { data: { appId: '', version: 'v27.0', callbackUrl: 'https://presspell.example/api/v1/oauth/meta/callback' } } });
  });
  await page.route(`**/api/v1/workspaces/${w}/settings/caption-selector`, r => r.fulfill({ json: { data: { revision: 1, provider: geminiSaved ? 'gemini_free' : 'disabled', enabled: false, maxDaily: 10 } } }));
  await page.route(`**/api/v1/workspaces/${w}/settings/caption-provider`, r => {
    if (r.request().method() === 'POST') { expect(r.request().postDataJSON()).toMatchObject({ apiKey: 'synthetic-gemini-key-123456', freeTierConfirmed: true }); geminiSaved = true; saves++; }
    return r.fulfill({ json: { data: { provider: geminiSaved ? 'gemini_free' : 'disabled', model: 'gemini-2.5-flash-lite', storedKeyConfigured: geminiSaved, configured: geminiSaved, source: geminiSaved ? 'workspace' : 'none' } } });
  });
  await page.route(`**/api/v1/workspaces/${w}/sources`, r => r.fulfill({ json: { data: [{ name: 'Gazetenin Tam Adı', state: 'ACTIVE', rssEnabled: true, feeds: [{ active: true }] }] } }));
  await page.goto('/settings');
  await expect(page.locator('.topbar-publication strong')).toHaveText('Gazetenin Tam Adı');
  await expect(page.locator('.topbar-user')).toContainText('Test editörü');
  await page.screenshot({ path: 'data/evidence/settings-desktop.png', fullPage: false });
  await page.getByRole('button', { name: 'Kalıcı izinleri ve Spell’i kaydet' }).click();
  await expect(page.getByText('Kalıcı kaynak izni ve Spell ayarları kaydedildi.')).toBeVisible();
  await page.getByText('CMS Webhook bağlantısı', { exact: true }).click();
  await page.getByRole('button', { name: 'Webhook anahtarı oluştur' }).click();
  await expect(page.getByLabel('Bir kez gösterilen anahtar')).toHaveValue('synthetic-one-time-key');
  await page.getByLabel('Uygulama kimliği', { exact: true }).fill('12345');
  await page.getByLabel('Gizli anahtar', { exact: true }).fill('synthetic-secret');
  await page.getByRole('button', { name: 'Meta uygulamasını kaydet' }).click();
  await expect(page.getByLabel('Gizli anahtar', { exact: true })).toBeEmpty();
  await page.getByText('Açıklama ve yapay zekâ', { exact: true }).click();
  await page.getByLabel('Gemini API anahtarı', { exact: true }).fill('synthetic-gemini-key-123456');
  await page.getByLabel('Bu anahtarın projesinde faturalandırma kapalı;', { exact: false }).check();
  await page.getByRole('button', { name: 'Gemini bağlantısını kaydet' }).click();
  await expect(page.getByText('Gemini anahtarı şifreli kaydedildi.', { exact: false })).toBeVisible();
  expect(saves).toBe(3);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
