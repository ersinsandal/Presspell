import { expect, it } from 'vitest';
import sharp from 'sharp';
import { STUDIO_PRESETS, validateStudioSettings } from '../src/studio-settings';
import { renderStudioCard } from '../src/studio';

it('validates editable data and rejects injected fields and inaccessible color pairs', () => {
  for (const preset of STUDIO_PRESETS) expect(validateStudioSettings(preset.settings)).toEqual(preset.settings);
  expect(() => validateStudioSettings({ ...STUDIO_PRESETS[0]!.settings, arbitraryHtml: '<script>' })).toThrow();
  expect(() => validateStudioSettings({ ...STUDIO_PRESETS[0]!.settings, textColor: '#0c1320' })).toThrow();
  expect(() => validateStudioSettings({ ...STUDIO_PRESETS[0]!.settings, headlineTop: 1000 })).toThrow();
});
it('renders changed settings as real distinct 1080×1920 raster and requires image rights', async () => {
  const image = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#369' } }).png().toBuffer();
  const input = { image, title: 'Sentetik haber başlığı', sourceName: 'Sentetik', rightsConfirmed: true };
  const dark = await renderStudioCard({ ...input, settings: STUDIO_PRESETS[0]!.settings });
  const light = await renderStudioCard({ ...input, settings: STUDIO_PRESETS[1]!.settings });
  expect((await sharp(dark.png).metadata())).toMatchObject({ width: 1080, height: 1920 });
  expect(dark.png.equals(light.png)).toBe(false);
  await expect(renderStudioCard({ ...input, rightsConfirmed: false, settings: STUDIO_PRESETS[0]!.settings })).rejects.toThrow('IMAGE_RIGHTS_NOT_CONFIRMED');
});
