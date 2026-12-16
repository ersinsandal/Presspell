import { expect, test } from '@playwright/test';

test('editör yeni haber sürümü için gerekçe ve teyitle düzeltme işini hazırlar', async ({ page }) => {
  const workspace = '00000000-0000-4000-8000-000000000011';
  const oldJob = '00000000-0000-4000-8000-000000000012';
  const newJob = '00000000-0000-4000-8000-000000000013';
  const article = '00000000-0000-4000-8000-000000000014';
  const currentVersion = '00000000-0000-4000-8000-000000000015';
  const requestId = '00000000-0000-4000-8000-000000000016';
  const prefix = `**/api/v1/workspaces/${workspace}/jobs/${oldJob}`;
  const title = 'Sentetik olarak yayımlanmış haber';
  let submissions = 0;
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role: 'EDITOR' }] } } }));
  await page.route(prefix, route => route.fulfill({ json: { data: {
    id: oldJob, articleId: article, channel: 'X', state: 'MANUAL_CONFIRMED', revision: 4,
    captionSnapshot: title, urlSnapshot: 'https://news.example/correction', articleVersion: { title },
    correction: { articleVersionId: currentVersion, rights: 'NONE' },
  } } }));
  await page.route(`${prefix}/corrections`, route => {
    submissions++;
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ revision: 4, reason: 'Haber tarihi düzeltildi.', confirmed: true, articleVersionId: currentVersion });
    return route.fulfill({ status: 202, json: { data: { requestId, status: 'QUEUED' } } });
  });
  await page.route(`${prefix}/corrections/${requestId}`, route => route.fulfill({ json: { data: { requestId, status: 'READY', jobId: newJob } } }));

  await page.goto(`/inbox/${oldJob}`);
  await expect(page.getByRole('heading', { name: 'Düzeltme gerekli' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Kaynak sürümlerini karşılaştır' })).toHaveAttribute('href', `/articles/${article}`);
  const submit = page.getByRole('button', { name: 'Düzeltme işini hazırla' });
  await expect(submit).toBeDisabled();
  await page.getByLabel('Düzeltme gerekçesi').fill('Haber tarihi düzeltildi.');
  await expect(submit).toBeDisabled();
  await page.getByLabel('Güncel haber sürümünü inceledim ve yeni düzeltme işi istiyorum').check();
  await submit.click();
  await expect(page.getByRole('link', { name: 'Düzeltme işini aç' })).toHaveAttribute('href', `/inbox/${newJob}`);
  await expect(page.getByText('Manuel olarak onaylandı')).toBeVisible();
  expect(submissions).toBe(1);
});
