import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

test('izole PostgreSQL ile kurulum, kanal, kural ve CSV indirme', async ({ page, browser }) => {
  test.skip(process.env.PRESSPELL_DATABASE_E2E !== '1', 'İzole PostgreSQL ve ayrı test sunucusu gerekir.');
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:3100/setup');
  await page.getByLabel('Kurulum anahtarı').fill('synthetic-bootstrap-token-for-e2e-1234567890');
  await page.getByLabel('Adınız').fill('Sentetik Editör');
  await page.getByLabel('E-posta').fill('synthetic-editor@example.invalid');
  await page.getByLabel('Parola (en az 12 karakter)').fill('synthetic password 1234');
  await page.getByRole('button', { name: 'Hesabı oluştur' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('E-posta').fill('synthetic-editor@example.invalid');
  await page.getByLabel('Parola').fill('synthetic password 1234');
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('.topbar').getByText('Manşet Alanya')).toBeVisible();
  await page.goto('http://127.0.0.1:3100/sources');
  await expect(page.getByText('Manuel bağlantı: Açık')).toBeVisible();
  await expect(page.getByText('RSS kapalı')).toBeVisible();
  await page.getByText('Haber ayrıştırmasını test et', { exact: true }).click();
  await expect(page.getByLabel('Örnek haber bağlantısı')).toBeVisible();
  await page.goto('http://127.0.0.1:3100/automations');
  await expect(page.getByText('Duraklatıldı', { exact: true })).toBeVisible();
  const x = page.locator('form').filter({ has: page.getByRole('heading', { name:'X', exact:true }) });
  await x.getByLabel('Etkin').check();
  await x.getByLabel('Günlük üst sınır').fill('3');
  await x.getByLabel('Sessiz saatleri uygula').check();
  await x.getByLabel('Başlangıç').fill('22:00');
  await x.getByLabel('Bitiş').fill('06:00');
  await x.getByRole('button', { name:'Kaydet' }).click();
  await expect(page.getByRole('status')).toContainText('Kanal ayarı kaydedildi.');
  await page.reload(); await expect(x.getByLabel('Etkin')).toBeChecked();
  await expect(x.getByLabel('Günlük üst sınır')).toHaveValue('3');
  await expect(x.getByLabel('Sessiz saatleri uygula')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const rules = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Editoryal kurallar' }) });
  await rules.getByLabel('Ad', { exact: true }).fill('Sentetik editör kontrolü');
  await rules.getByLabel('X', { exact: true }).check();
  await rules.getByLabel('Editör onayı iste', { exact: true }).check();
  await rules.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(rules.getByRole('status')).toContainText('Kural kaydedildi');
  await page.reload();
  await expect(rules.getByText('Sentetik editör kontrolü', { exact: true })).toBeVisible();

  await page.goto('http://127.0.0.1:3100/articles');
  await page.getByLabel('Haber bağlantıları').fill('https://www.mansetalanya.com/synthetic-e2e-rule-queue');
  await page.getByLabel('Otomasyon kurallarını uygula').check();
  const [importResponse] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/articles/import') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Getir ve kuralları uygula' }).click(),
  ]);
  expect(importResponse.status()).toBe(202);
  expect(importResponse.request().postDataJSON().action).toBe('APPLY_RULES');

  await page.goto('http://127.0.0.1:3100/inbox');
  await expect(page.getByText('0 okunmamış', { exact: true })).toBeVisible();
  await page.goto('http://127.0.0.1:3100/settings');
  const system = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Sistem sağlığı' }) });
  await expect(system.getByText('Bağlı', { exact: true })).toBeVisible();

  await page.goto('http://127.0.0.1:3100/analytics');
  await expect(page.getByText('Oluşturulan iş', { exact: true })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'CSV indir' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('presspell-analiz.csv');
  const csv = await readFile(await download.path());
  expect(csv.subarray(0, 3).toString('hex')).toBe('efbbbf');
  expect(csv.toString('utf8')).toContain('"Toplamlar","Oluşturulan iş","",0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const currentDate = new Date().toISOString().slice(0, 10);
  await page.getByLabel('GA4 CSV dosyası').setInputFiles({ name: 'traffic.csv', mimeType: 'text/csv', buffer: Buffer.from(`date,source,medium,content,sessions,users,clicks\n${currentDate},instagram,social,hikaye,12,7,3\n`) });
  await page.getByRole('button', { name: 'CSV içe aktar' }).click();
  await expect(page.getByText('1 trafik satırı kaydedildi.', { exact: true })).toBeVisible();
  await expect(page.getByText('12 oturum · 7 kullanıcı · 3 tıklama', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.PRESSPELL_E2E_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.PRESSPELL_E2E_SCREENSHOTS, 'analiz-mobil.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1024 });
    await page.goto('http://127.0.0.1:3100/automations');
    await expect(page.getByText('Sentetik editör kontrolü', { exact: true })).toBeVisible();
    await page.screenshot({ path: join(process.env.PRESSPELL_E2E_SCREENSHOTS, 'otomasyon-masaustu.png'), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:3100/settings');
  const memberPanel = page.getByRole('region', { name: 'Çalışma alanı üyeleri' });
  await memberPanel.getByLabel('E-posta', { exact: true }).fill('sentetik-davet@example.invalid');
  await memberPanel.getByLabel('Davet rolü').selectOption('VIEWER');
  await memberPanel.getByRole('button', { name: 'Davet kodu oluştur' }).click();
  const code = memberPanel.getByLabel('Tek kullanımlık kod');
  await expect(code).toHaveValue(/^[A-Za-z0-9_-]{43}$/);
  const invited = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const guest = await invited.newPage();
    await guest.goto('http://127.0.0.1:3100/invite');
    await guest.getByLabel('Tek kullanımlık kod').fill(await code.inputValue());
    await guest.getByLabel('Adınız').fill('Sentetik İzleyici');
    await guest.getByLabel('Yeni parola (en az 12 karakter)').fill('private synthetic password 12345');
    await guest.getByRole('button', { name: 'Daveti kabul et' }).click();
    await expect(guest.getByRole('status')).toContainText('Davet kabul edildi.');
    await guest.getByRole('link', { name: 'Giriş ekranı' }).click();
    await guest.getByLabel('E-posta').fill('sentetik-davet@example.invalid');
    await guest.getByLabel('Parola', { exact: true }).fill('private synthetic password 12345');
    await guest.getByRole('button', { name: 'Giriş yap' }).click();
    await expect(guest).toHaveURL(/\/dashboard$/);
    await expect(guest.getByText('VIEWER', { exact: true })).toHaveCount(1);
    await expect(guest.getByRole('link', { name: '+ Haber ekle' })).toHaveCount(0);
  } finally { await invited.close(); }
  await page.reload();
  await expect(memberPanel.getByText('Sentetik İzleyici', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Instagram metin seçimi' }).getByText('Yerel cümle seçimi kullanılıyor.', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
