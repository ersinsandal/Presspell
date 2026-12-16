/** Validated, data-only Story fallback card settings. No arbitrary HTML or CSS. */
export interface StudioSettings {
  version: 1; background: string; accent: string; textColor: string;
  headlineSize: number; headlineTop: number; align: 'left' | 'center';
  ctaText: string; showSource: boolean; duration: number;
}

export const STUDIO_PRESETS: { name: string; settings: StudioSettings }[] = [
  { name: 'Gece', settings: { version: 1, background: '#0c1320', accent: '#7cdcc2', textColor: '#ffffff', headlineSize: 60, headlineTop: 200, align: 'left', ctaText: 'Haberin devamı için', showSource: true, duration: 8 } },
  { name: 'Aydınlık', settings: { version: 1, background: '#ffffff', accent: '#4338ca', textColor: '#111827', headlineSize: 60, headlineTop: 200, align: 'left', ctaText: 'Haberin devamı için', showSource: true, duration: 8 } },
  { name: 'Lacivert', settings: { version: 1, background: '#172554', accent: '#bfdbfe', textColor: '#ffffff', headlineSize: 56, headlineTop: 220, align: 'center', ctaText: 'Haberin devamı için', showSource: true, duration: 8 } },
];
const hex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
function luminance(color: string): number {
  const values = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * values[0]! + 0.7152 * values[1]! + 0.0722 * values[2]!;
}
function contrast(a: string, b: string): number { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
export function validateStudioSettings(value: unknown): StudioSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_STUDIO_SETTINGS');
  const o = value as Record<string, unknown>;
  const keys = ['version', 'background', 'accent', 'textColor', 'headlineSize', 'headlineTop', 'align', 'ctaText', 'showSource', 'duration'];
  if (Object.keys(o).length !== keys.length || Object.keys(o).some(key => !keys.includes(key)) || o.version !== 1 || !hex(o.background) || !hex(o.accent) || !hex(o.textColor) || contrast(o.background, o.textColor) < 4.5 || contrast(o.background, o.accent) < 4.5 || !Number.isInteger(o.headlineSize) || (o.headlineSize as number) < 44 || (o.headlineSize as number) > 72 || !Number.isInteger(o.headlineTop) || (o.headlineTop as number) < 190 || (o.headlineTop as number) > 300 || !['left', 'center'].includes(String(o.align)) || typeof o.ctaText !== 'string' || o.ctaText.length > 60 || /[\u0000-\u001f\u007f]/u.test(o.ctaText) || typeof o.showSource !== 'boolean' || !Number.isInteger(o.duration) || (o.duration as number) < 4 || (o.duration as number) > 12) throw new Error('INVALID_STUDIO_SETTINGS');
  return o as unknown as StudioSettings;
}
