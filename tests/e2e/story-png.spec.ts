import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { STUDIO_PRESETS } from '../../packages/media/src/studio-settings';

const workspace = '00000000-0000-4000-8000-000000000001';
const jobId = '00000000-0000-4000-8000-000000000002';
const assetId = '00000000-0000-4000-8000-000000000003';
const mediaPath = `/api/v1/workspaces/${workspace}/assets/${assetId}`;
const articleUrl = 'https://example.test/haber?bolum=1&utm_source=presspell';
const bytes = readFileSync(resolve('fixtures/worker-synthetic.png'));
const media = { url: mediaPath, mime: 'image/png', sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };

for (const mobile of [true, false]) {
  test(`PNG hikâyesi ${mobile ? 'Android' : 'masaüstü'} görünümünde paylaşım onayı bekler`, async ({ page }) => {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 });
    await page.addInitScript(({ mobile }) => {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: mobile ? 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' : 'Mozilla/5.0 desktop Chrome' });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { (window as unknown as { copied: string }).copied = value; } } });
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }: { files: File[] }) => { (window as unknown as { shared: string }).shared = `${files[0]?.name}:${files[0]?.type}`; } });
    }, { mobile });
    await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role: 'EDITOR' }] } } }));
    await page.route(`**/api/v1/workspaces/${workspace}/jobs/${jobId}`, route => route.fulfill({ json: { data: { id: jobId, channel: 'INSTAGRAM_STORY', state: 'READY', revision: 4, runAt: '2026-12-10T10:00:00Z', attemptCount: 0, snapshotHash: 'a'.repeat(64), captionSnapshot: 'Sentetik başlık', urlSnapshot: 'https://example.test/haber?bolum=1', accountKey: 'handoff', articleVersion: { title: 'Sentetik başlık' }, policySnapshot: { fallback: true }, media } } }));
    await page.route(`**${mediaPath}`, route => route.fulfill({ status: 200, contentType: 'image/png', body: bytes }));
    await page.route(`**/api/v1/workspaces/${workspace}/jobs/${jobId}/handoff/open`, route => route.fulfill({ json: { data: { url: articleUrl, caption: 'Sentetik başlık', media } } }));
    let confirmations = 0;
    await page.route(`**/api/v1/workspaces/${workspace}/jobs/${jobId}/handoff/confirm`, route => { confirmations++; return route.fulfill({ json: { data: { state: 'MANUAL_CONFIRMED' } } }); });
    await page.goto(`/inbox/${jobId}`);
    const preview = page.getByRole('img', { name: 'Hikâye önizlemesi' });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Paylaşımı hazırla' }).click();
    await expect(page.getByText('Instagram’da paylaşmaya hazır.')).toBeVisible();
    if (mobile) await expect(page.getByRole('button', { name: 'Şimdi hikâyeyi paylaş' })).toBeDisabled();
    await page.getByRole('button', { name: 'Bağlantıyı kopyala' }).click();
    expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(articleUrl);
    if (mobile) await expect(page.getByRole('link', { name: 'Şimdi hikâyeyi paylaş' })).toHaveAttribute('href', `presspell://story/${jobId}`);
    else await expect(page.getByRole('link', { name: 'Şimdi hikâyeyi paylaş' })).toHaveCount(0);
    await page.getByRole('button', { name: mobile ? 'Cihazın paylaşım menüsünü aç' : 'Şimdi hikâyeyi paylaş' }).click();
    expect(await page.evaluate(() => (window as unknown as { shared: string }).shared)).toBe('presspell-hikaye.png:image/png');
    await expect(page.getByRole('link', { name: 'Hikâyeyi indir' })).toHaveAttribute('href', /^blob:/);
    await expect(page.getByText(/GIF etiketlerinden birini kendiniz ekleyin/)).toBeVisible();
    if (process.env.PRESSPELL_VISUAL_PROBE === '1') await page.screenshot({ path: `data/story-${mobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
    expect(confirmations).toBe(0);
    await page.getByRole('button', { name: 'Evet, paylaştım' }).click();
    expect(confirmations).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('Story Studio gerçek PNG önizlemesini gösterir', async ({ page }) => {
  const versionId = '00000000-0000-4000-8000-000000000004';
  const templateId = '00000000-0000-4000-8000-000000000005';
  const articleVersionId = '00000000-0000-4000-8000-000000000006';
  await page.route('**/api/v1/me', route => route.fulfill({ json: { data: { workspaces: [{ id: workspace, role: 'EDITOR' }] } } }));
  await page.route(`**/api/v1/workspaces/${workspace}/studio**`, route => {
    const request = route.request();
    if (request.method() === 'POST') return route.fulfill({ json: { data: { previewId: assetId } } });
    if (new URL(request.url()).searchParams.has('previewId')) return route.fulfill({ json: { data: { status: 'DONE', media } } });
    return route.fulfill({ json: { data: { role: 'EDITOR', defaultTemplateId: templateId, templates: [{ id: templateId, name: 'Sentetik şablon', activeVersionId: versionId, versions: [{ id: versionId, revision: 1, settings: STUDIO_PRESETS[0]!.settings }] }], articles: [{ articleVersionId, title: 'Sentetik haber' }] } } });
  });
  await page.route(`**${mediaPath}`, route => route.fulfill({ status: 200, contentType: 'image/png', body: bytes }));
  await page.goto('/studio');
  await page.getByLabel('Kayıtlı şablon').selectOption(templateId);
  await page.getByLabel('Bu görseli önizlemede kullanma hakkımız var').check();
  await page.getByRole('button', { name: 'Gerçek önizleme oluştur' }).click();
  await expect(page.getByRole('img', { name: 'Gerçek hikâye önizlemesi' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Önizlemeyi indir' })).toHaveAttribute('download', 'presspell-onizleme.png');
  await expect(page.getByText(/Video süresi/)).toHaveCount(0);
});
