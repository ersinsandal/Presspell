import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { prisma } from '@presspell/db';
import { allowedHost, safeFetch, storyDescription } from '@presspell/sources';
import { renderStudioCard } from '../../../packages/media/src/studio';

/** Render static Studio previews in the worker. */
export async function processStudioPreviews(workerId: string, workspaceId?: string): Promise<void> {
  const event = await prisma.outbox.findFirst({ where: { ...(workspaceId ? { workspaceId } : {}), topic: 'studio.preview', processedAt: null, availableAt: { lte: new Date() }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, orderBy: { availableAt: 'asc' } });
  if (!event) return;
  const claim = await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, data: { leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + 180_000) } });
  if (!claim.count) return;
  const payload = event.payload as Record<string, unknown>;
  let path: string | undefined;
  try {
    if (typeof payload.templateVersionId !== 'string' || typeof payload.articleVersionId !== 'string' || payload.rightsConfirmed !== true) throw new Error('INVALID_PREVIEW');
    const [version, articleVersion, workspace] = await Promise.all([
      prisma.templateVersion.findFirst({ where: { id: payload.templateVersionId, workspaceId: event.workspaceId } }),
      prisma.articleVersion.findFirst({ where: { id: payload.articleVersionId, workspaceId: event.workspaceId }, include: { article: true } }),
      prisma.workspace.findUnique({ where: { id: event.workspaceId } }),
    ]);
    if (!version || !articleVersion || !workspace || articleVersion.article.currentVersionId !== articleVersion.id || !articleVersion.leadImageUrl) throw new Error('ARTICLE_OR_IMAGE_UNAVAILABLE');
    const hosts = [...new Set([...workspace.allowedArticleHosts, ...workspace.allowedMediaHosts])];
    const imageUrl = new URL(articleVersion.leadImageUrl);
    if (!allowedHost(imageUrl.hostname, hosts)) throw new Error('MEDIA_HOST_NOT_ALLOWED');
    const image = await safeFetch(imageUrl.toString(), { allowedHosts: hosts, maxBytes: 20 * 1024 * 1024 });
    if (image.status !== 200 || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(String(image.headers['content-type'] ?? ''))) throw new Error('INVALID_IMAGE_RESPONSE');
    const description = storyDescription(articleVersion);
    if (!description) throw new Error('MISSING_STORY_DESCRIPTION');
    const { png } = await renderStudioCard({ image: image.body, title: articleVersion.title, description, sourceName: articleVersion.sourceName || workspace.displayName, rightsConfirmed: true, settings: version.settings });
    const id = randomUUID(); const storageKey = `${workspace.id}/story/${id}.png`;
    const root = resolve(process.env.MEDIA_ROOT || './data/media'); path = resolve(root, ...storageKey.split('/'));
    if (!path.startsWith(root + sep)) throw new Error('INVALID_MEDIA_PATH');
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, png, { flag: 'wx', mode: 0o600 });
    await prisma.$transaction(async tx => {
      await tx.mediaAsset.create({ data: { id, workspaceId: workspace.id, articleVersionId: articleVersion.id, templateVersionId: version.id, kind: 'STORY_PNG', storageKey, sha256: createHash('sha256').update(png).digest('hex'), mime: 'image/png', bytes: BigInt(png.length), width: 1080, height: 1920, expiresAt: new Date(Date.now() + 86400_000) } });
      const changed = await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId, processedAt: null }, data: { payload: { ...payload, status: 'DONE', assetId: id }, processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
      if (!changed.count) throw new Error('PREVIEW_LEASE_LOST');
    });
    path = undefined;
  } catch (error) {
    if (path) await rm(path, { force: true }).catch(() => undefined);
    const code = error instanceof Error ? error.message.split(':')[0]!.slice(0, 80) : 'PREVIEW_FAILED';
    await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId, processedAt: null }, data: { payload: { ...payload, status: 'FAILED', errorCode: code }, processedAt: new Date(), attempts: { increment: 1 }, leaseOwner: null, leaseExpiresAt: null } });
    console.error(JSON.stringify({ event: 'studio_preview_failed', id: event.id, code }));
  }
}
