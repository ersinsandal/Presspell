import sharp, { type OverlayOptions } from 'sharp';
import { renderFallbackVideo, type FallbackCard } from './index';
import { validateStudioSettings } from './studio-settings';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function clean(input: string, max: number): string {
  const value = input.trim();
  if (!value || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('INVALID_STUDIO_TEXT');
  return escape(value);
}
export async function renderStudioCard(input: { image: Buffer; title: string; description?: string; sourceName: string; rightsConfirmed: boolean; settings: unknown }): Promise<FallbackCard> {
  const settings = validateStudioSettings(input.settings);
  if (!input.rightsConfirmed) throw new Error('IMAGE_RIGHTS_NOT_CONFIRMED');
  const image = input.image;
  const raster = image.length > 12 && ((image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) || image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || (image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP'));
  if (!raster || image.length > 20 * 1024 * 1024) throw new Error('INVALID_RASTER_IMAGE');
  const photo = sharp(image, { limitInputPixels: 40_000_000, animated: false, failOn: 'error' });
  const metadata = await photo.metadata();
  if (!['jpeg', 'png', 'webp'].includes(metadata.format ?? '') || !metadata.width || !metadata.height || metadata.width < 64 || metadata.height < 64 || (metadata.pages ?? 1) > 1) throw new Error('INVALID_RASTER_IMAGE');
  const text = async (value: string, color: string, size: number, bold = false) => sharp({ text: { text: `<span foreground="${color}">${value}</span>`, font: `sans ${bold ? 'bold ' : ''}${size}`, width: 936, align: settings.align === 'center' ? 'centre' : 'left', dpi: 72, rgba: true } }).png().toBuffer({ resolveWithObject: true });
  const title = await text(clean(input.title, 300), settings.textColor, settings.headlineSize, true);
  if (settings.headlineTop + title.info.height > 650) throw new Error('TITLE_REQUIRES_REVIEW');
  const source = settings.showSource ? await text(clean(input.sourceName, 100), settings.textColor, 27) : null;
  if (source && source.info.height > 55) throw new Error('SOURCE_NAME_TOO_LONG');
  const description = input.description?.trim() ? await text(clean(input.description, 600), settings.textColor, 34) : null;
  const descriptionTop = settings.headlineTop + title.info.height + 34;
  const photoTop = Math.max(530, descriptionTop + (description?.info.height ?? 0) + 42);
  if (photoTop > 980) throw new Error('STORY_TEXT_REQUIRES_REVIEW');
  const cta = settings.ctaText.trim() ? await text(clean(settings.ctaText, 60), settings.accent, 30, true) : null;
  if (cta && cta.info.height > 55) throw new Error('CTA_TOO_LONG');
  const photoBuffer = await photo.rotate().resize({ width: 936, height: Math.min(700, 1415 - photoTop), fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
  const photoEnd = photoTop + photoBuffer.info.height;
  const layers: OverlayOptions[] = [{ input: title.data, left: 72, top: settings.headlineTop }, { input: photoBuffer.data, left: Math.round((1080 - photoBuffer.info.width) / 2), top: photoTop }];
  if (description) layers.push({ input: description.data, left: 72, top: descriptionTop });
  if (cta) layers.push({ input: cta.data, left: 72, top: photoEnd + 40 });
  if (source) layers.push({ input: source.data, left: 72, top: photoEnd + (cta ? 110 : 40) });
  const png = await sharp({ create: { width: 1080, height: 1920, channels: 4, background: settings.background } }).composite(layers).png().toBuffer();
  return { png, width: 1080, height: 1920, kind: 'FALLBACK_CARD', requiresReview: true };
}
export async function renderStudioVideo(input: Parameters<typeof renderStudioCard>[0]) {
  const settings = validateStudioSettings(input.settings);
  const card = await renderStudioCard(input);
  return renderFallbackVideo(card, settings.duration);
}
