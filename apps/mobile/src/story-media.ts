import type { Media, Session } from './http';

/** Accept only authenticated workspace assets; never send the bearer token to another origin. */
export function validateStoryMedia(session: Session, media: Media): { url: URL; extension: string } {
  let url: URL;
  try { url = new URL(media.url, session.server); } catch { throw new Error('Medya adresi geçersiz.'); }
  const prefix = `/api/v1/workspaces/${encodeURIComponent(session.workspaceId)}/assets/`;
  const assetId = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
  if (url.origin !== session.server || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assetId)) throw new Error('Medya adresi bu çalışma alanına ait değil.');
  if (!/^[a-f0-9]{64}$/i.test(media.sha256) || !Number.isSafeInteger(media.size) || media.size <= 0 || media.size > 50 * 1024 * 1024) throw new Error('Medya doğrulama bilgisi geçersiz veya medya 50 MB sınırını aşıyor.');
  const extension = media.mime === 'image/png' ? 'png' : media.mime === 'image/jpeg' ? 'jpg' : media.mime === 'video/mp4' ? 'mp4' : '';
  if (!extension) throw new Error('Bu medya biçimi desteklenmiyor.');
  return { url, extension };
}

/** Reject malformed or undersized PNG backgrounds before preview or sharing. */
export function validateStoryPng(bytes: Uint8Array): void {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33 || !signature.every((value, index) => bytes[index] === value)) throw new Error('Hikâye PNG dosyası geçersiz.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw new Error('Hikâye PNG başlığı geçersiz.');
  const width = view.getUint32(16), height = view.getUint32(20);
  if (width < 720 || height < 1280 || width > 8192 || height > 8192) throw new Error('Hikâye görseli desteklenen boyutlarda değil.');
}
