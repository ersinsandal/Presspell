import { expect, test } from '@playwright/test';

test('Facebook bağlantı kartı ayrı hak onayı ve sürüme bağlı editör kararıyla hazırlanır', async ({ page }) => {
  const workspace = '00000000-0000-4000-8000-000000000001';
  const job = '00000000-0000-4000-8000-000000000002';
  const account = '00000000-0000-4000-8000-000000000003';
  const prefix = `**/api/v1/workspaces/${workspace}`;
  const title = 'Sentetik haber';
  const url = 'https://news.example/haber';
  let postType = 'PHOTO'; let revision = 1; let imports = 0; let approvals = 0;
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { user: { displayName: 'Editör', email: 'editor@example.invalid' }, workspaces: [{ id: workspace, role: 'OWNER', displayName: 'Deneme' }] } } }));
  await page.route(`${prefix}/dashboard`, route => route.fulfill({ json: { data: { masterPaused: true } } }));
  await page.route(`${prefix}/rules`, route => route.fulfill({ json: { data: { revision, rules: [] } } }));
  await page.route(`${prefix}/sources`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${prefix}/studio`, route => route.fulfill({ json: { data: { templates: [] } } }));
  await page.route(`${prefix}/connections`, route => route.fulfill({ json: { data: [{ id: account, name: 'Deneme sayfası', accountType: 'FB_PAGE', health: 'CONNECTED' }] } }));
  await page.route(`${prefix}/channels`, route => {
    if (route.request().method() === 'PATCH') {
      const data = route.request().postDataJSON();
      expect(data).toMatchObject({ revision, channel: 'FACEBOOK', enabled: true, postType: 'LINK', mode: 'APPROVAL', accountId: account });
      postType = data.postType; revision++;
      return route.fulfill({ json: { data: {} } });
    }
    return route.fulfill({ json: { data: { revision, channels: [{ channel: 'FACEBOOK', mode: postType === 'LINK' ? 'APPROVAL' : 'MANUAL_ASSISTED', enabled: true, accountId: account, delaySeconds: 60, textOptions: { postType } }] } } });
  });
  await page.route(`${prefix}/articles`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${prefix}/articles/import`, route => {
    imports++;
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    expect(route.request().postDataJSON()).toEqual({ urls: [url], action: 'PREPARE', channels: ['FACEBOOK'], imageRightsConfirmed: false, contentRightsConfirmed: true });
    return route.fulfill({ json: { data: {} } });
  });
  await page.route(`${prefix}/jobs/${job}`, route => route.fulfill({ json: { data: { id: job, channel: 'FACEBOOK', state: 'REVIEW', revision: 4, snapshotHash: 'a'.repeat(64), captionSnapshot: 'Haberin özgün metni', urlSnapshot: url, accountKey: account, modeSnapshot: 'APPROVAL', articleVersion: { title }, policySnapshot: { postType: 'LINK', rightsConfirmed: true, publicationLink: `${url}?utm_source=facebook` } } } }));
  await page.route(`${prefix}/jobs/${job}/approve`, route => {
    approvals++;
    expect(route.request().postDataJSON()).toEqual({ revision: 4, snapshotHash: 'a'.repeat(64), decision: 'APPROVE' });
    return route.fulfill({ json: { data: { state: 'SCHEDULED', revision: 5 } } });
  });

  await page.goto('/automations');
  const channel = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Facebook Sayfası' }) });
  await channel.getByLabel('Gönderi biçimi').selectOption('LINK');
  await expect(channel.getByLabel('Mod')).toHaveValue('APPROVAL');
  await channel.getByRole('button', { name: 'Kaydet' }).click();
  await expect(page.getByRole('status')).toContainText('Kanal ayarı kaydedildi.');

  await page.goto('/articles');
  await page.getByLabel('Haber bağlantıları').fill(url);
  await page.getByLabel('Facebook bağlantı kartı').check();
  const rights = page.getByLabel('Haber metnini bağlantı kartında kullanma hakkımızı onaylıyorum');
  await expect(rights).toBeVisible();
  await page.getByRole('button', { name: 'Getir ve hazırla' }).click();
  expect(imports).toBe(0);
  await rights.check();
  await page.getByRole('button', { name: 'Getir ve hazırla' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Bağlantılar alınmak üzere kuyruğa eklendi.' })).toBeVisible();
  expect(imports).toBe(1);

  await page.goto(`/inbox/${job}`);
  await expect(page.getByText('Facebook’a gönderilecek bağlantı')).toBeVisible();
  await expect(page.getByText(`${url}?utm_source=facebook`)).toBeVisible();
  expect(approvals).toBe(0);
  await page.getByRole('button', { name: 'Onayla', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Görev onaylandı.');
  expect(approvals).toBe(1);
});

test('Facebook bağlantı kartı hak onayı olmadan onaylanamaz ve izleyici işlem yapamaz', async ({ page }) => {
  const workspace = '00000000-0000-4000-8000-000000000001';
  const job = '00000000-0000-4000-8000-000000000002';
  let role = 'EDITOR'; let requests = 0;
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role }] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/jobs/${job}`, route => route.fulfill({ json: { data: { id: job, channel: 'FACEBOOK', state: 'REVIEW', revision: 1, snapshotHash: 'a'.repeat(64), captionSnapshot: 'Haber metni', urlSnapshot: 'https://news.example/a', accountKey: 'account', modeSnapshot: 'APPROVAL', articleVersion: { title: 'Haber' }, policySnapshot: { postType: 'LINK', rightsConfirmed: false, publicationLink: 'https://news.example/a' } } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/jobs/${job}/approve`, route => { requests++; return route.abort(); });
  await page.goto(`/inbox/${job}`);
  await expect(page.getByText('Metin kullanım hakkını onaylayarak haberi yeniden hazırlayın.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Onayla', exact: true })).toBeDisabled();
  role = 'VIEWER';
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Haber' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Onayla', exact: true })).toHaveCount(0);
  expect(requests).toBe(0);
});
