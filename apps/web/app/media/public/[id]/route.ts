import { prisma } from '@presspell/db';
import { parseSingleRange, verifyPublicMediaSignature } from '../../../../lib/media-signing';
import { verifiedAssetBytes } from '../../../../lib/media-assets';

export const runtime = 'nodejs';
const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
async function serve(req: Request, params: Promise<{ id: string }>, head: boolean) {
  try {
    const { id } = await params; const url = new URL(req.url);
    if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(id) || !/^\d{1,12}$/.test(url.searchParams.get('expires') || '')) return notFound();
    const asset = await prisma.mediaAsset.findUnique({ where: { id } });
    if (!asset || !['FEED_JPEG','STORY_MP4'].includes(asset.kind) || !verifyPublicMediaSignature(asset, Number(url.searchParams.get('expires')), url.searchParams.get('signature') || '')) return notFound();
    // Verify the hash of the exact bytes served, even if a local file was replaced in place.
    const bytes = await verifiedAssetBytes(asset); const size = bytes.length;
    const rangeHeader = req.headers.get('range'); const range = parseSingleRange(rangeHeader, size);
    if (rangeHeader && !range) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Cache-Control':'no-store' } });
    const start = range?.start ?? 0; const end = range?.end ?? size - 1;
    const headers = new Headers({ 'Content-Type': asset.mime, 'Content-Length': String(end - start + 1), 'Accept-Ranges':'bytes', 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff', 'ETag': `"${asset.sha256}"` });
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    const body = head ? null : Uint8Array.from(bytes.subarray(start, end + 1));
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch { return notFound(); }
}
export function GET(req: Request, context: { params: Promise<{id:string}> }) { return serve(req, context.params, false); }
export function HEAD(req: Request, context: { params: Promise<{id:string}> }) { return serve(req, context.params, true); }
