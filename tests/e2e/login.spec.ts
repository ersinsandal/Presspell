import { expect, test } from '@playwright/test';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 360, height: 800 }]) {
  test(`giriş ekranı ${viewport.width}px genişlikte çalışır`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route('**/api/v1/setup/status', route => route.fulfill({ json: { data: { initialized: true } } }));
    await page.route('**/api/v1/auth/login', route => route.fulfill({ status: 401, json: { error: { code: 'INVALID_CREDENTIALS', message: 'E-posta veya parola hatalı.' } } }));
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Tekrar hoş geldiniz' })).toBeVisible();
    await page.getByLabel('E-posta').fill('editor@example.test');
    await page.getByLabel('Parola').fill('yanlis-parola');
    await page.getByRole('button', { name: 'Giriş yap' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'E-posta veya parola hatalı.' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
