import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma, type Prisma } from '@presspell/db';
import { STUDIO_PRESETS, validateStudioSettings } from '../../../packages/media/src/studio-settings';

const uuid = z.string().uuid();
const name = z.string().trim().min(1).max(80);
const operation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name, settings: z.unknown() }).strict(),
  z.object({ action: z.literal('save'), templateId: uuid, expectedVersionId: uuid, name, settings: z.unknown() }).strict(),
  z.object({ action: z.literal('default'), templateId: uuid }).strict(),
  z.object({ action: z.literal('archive'), templateId: uuid }).strict(),
  z.object({ action: z.literal('preview'), templateVersionId: uuid, articleVersionId: uuid, rightsConfirmed: z.literal(true) }).strict(),
]);
const fail = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store' } });
const data = (value: unknown, status = 200) => NextResponse.json({ data: value }, { status, headers: { 'Cache-Control': 'no-store' } });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function runtimeValid() {
  try {
    const base = new URL(process.env.APP_BASE_URL || '');
    if (base.username || base.password || base.search || base.hash || base.pathname !== '/') return false;
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && (process.env.NODE_ENV !== 'production' || process.env.ALLOW_INSECURE_LOCALHOST === 'true'))) return false;
    return process.env.NODE_ENV !== 'production' || ['APP_SECRET', 'TOKEN_ENCRYPTION_KEY', 'MEDIA_SIGNING_KEY', 'BOOTSTRAP_TOKEN'].every(name => { const value = process.env[name] || ''; return value.length >= 32 && !/change.?me|example|replace.?me/i.test(value); });
  } catch { return false; }
}
async function identity(req: NextRequest, workspaceId: string) {
  const token = req.cookies.get('presspell_session')?.value;
  if (!token || !uuid.safeParse(workspaceId).success) return null;
  const session = await prisma.session.findUnique({ where: { tokenHash: digest(token) }, include: { user: true } });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active) return null;
  const membership = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: session.userId } } });
  return membership ? { userId: session.userId, role: membership.role } : null;
}
function sameOrigin(req: NextRequest) {
  try { return !!req.headers.get('origin') && new URL(req.headers.get('origin')!).origin === new URL(process.env.APP_BASE_URL || req.url).origin; } catch { return false; }
}
async function audit(tx: Prisma.TransactionClient, workspaceId: string, userId: string, action: string, id: string) {
  await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action, entityType: 'Template', entityId: id, correlationId: randomUUID() } });
}
export async function studioGet(req: NextRequest, workspaceId: string) {
  if (!runtimeValid()) return fail(503, 'CONFIG_INVALID', 'Sunucu güvenlik yapılandırması eksik veya geçersiz.');
  const user = await identity(req, workspaceId); if (!user) return fail(404, 'NOT_FOUND', 'Çalışma alanı bulunamadı.');
  const previewId = req.nextUrl.searchParams.get('previewId');
  if (previewId) {
    if (!uuid.safeParse(previewId).success) return fail(400, 'INVALID_ID', 'Önizleme geçersiz.');
    const event = await prisma.outbox.findFirst({ where: { id: previewId, workspaceId, topic: 'studio.preview' } });
    if (!event) return fail(404, 'NOT_FOUND', 'Önizleme bulunamadı.');
    const payload = event.payload as Record<string, unknown>;
    if (payload.userId !== user.userId && !['OWNER', 'ADMIN'].includes(user.role)) return fail(404, 'NOT_FOUND', 'Önizleme bulunamadı.');
    if (payload.status === 'FAILED') return data({ status: 'FAILED', errorCode: payload.errorCode });
    if (payload.status === 'DONE' && typeof payload.assetId === 'string') {
      const asset = await prisma.mediaAsset.findFirst({ where: { id: payload.assetId, workspaceId, OR: [{ kind: 'STORY_PNG', mime: 'image/png' }, { kind: 'STORY_MP4', mime: 'video/mp4' }] } });
      if (!asset) return fail(404, 'MEDIA_MISSING', 'Önizleme dosyası bulunamadı.');
      return data({ status: 'DONE', media: { url: `/api/v1/workspaces/${workspaceId}/assets/${asset.id}`, mime: asset.mime, sha256: asset.sha256, size: Number(asset.bytes) } });
    }
    return data({ status: event.leaseOwner ? 'RENDERING' : 'QUEUED' });
  }
  const [templates, articles, channel] = await Promise.all([
    prisma.template.findMany({ where: { workspaceId, kind: 'STORY', archivedAt: null }, include: { versions: { orderBy: { revision: 'desc' }, take: 1 } }, orderBy: { name: 'asc' } }),
    prisma.article.findMany({ where: { workspaceId, currentVersionId: { not: null } }, include: { versions: { orderBy: { revision: 'desc' }, take: 1 } }, orderBy: { firstSeenAt: 'desc' }, take: 50 }),
    prisma.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: 'INSTAGRAM_STORY' } } }),
  ]);
  return data({ role: user.role, presets: STUDIO_PRESETS, templates, defaultTemplateId: channel?.templateId ?? null, articles: articles.flatMap(a => { const v = a.versions[0]; return v && v.id === a.currentVersionId && v.leadImageUrl ? [{ articleVersionId: v.id, title: v.title }] : []; }) });
}
export async function studioPost(req: NextRequest, workspaceId: string) {
  if (!runtimeValid()) return fail(503, 'CONFIG_INVALID', 'Sunucu güvenlik yapılandırması eksik veya geçersiz.');
  const user = await identity(req, workspaceId); if (!user) return fail(404, 'NOT_FOUND', 'Çalışma alanı bulunamadı.');
  if (user.role === 'VIEWER') return fail(403, 'FORBIDDEN', 'Bu işlem için yetkiniz yok.');
  if (!sameOrigin(req)) return fail(403, 'ORIGIN_INVALID', 'İstek kaynağı doğrulanamadı.');
  const contentLength = Number(req.headers.get('content-length') || 0); if (contentLength > 16384) return fail(413, 'TOO_LARGE', 'İstek çok büyük.');
  let raw: unknown; try { const body = await req.text(); if (body.length > 16384) return fail(413, 'TOO_LARGE', 'İstek çok büyük.'); raw = JSON.parse(body); } catch { return fail(400, 'VALIDATION', 'İstek okunamadı.'); }
  const result = operation.safeParse(raw); if (!result.success) return fail(400, 'VALIDATION', 'Şablon bilgilerini kontrol edin.');
  const input = result.data;
  if (input.action === 'create' || input.action === 'save') {
    let settings; try { settings = validateStudioSettings(input.settings); } catch { return fail(422, 'SETTINGS_INVALID', 'Renk kontrastını, konumları ve diğer şablon ayarlarını kontrol edin.'); }
    const saved = await prisma.$transaction(async tx => {
      if (input.action === 'create') {
        const template = await tx.template.create({ data: { workspaceId, kind: 'STORY', name: input.name } });
        const version = await tx.templateVersion.create({ data: { workspaceId, templateId: template.id, revision: 1, settings: { ...settings }, safeZones: { sticker: { x: 180, y: 1520, width: 720, height: 120 } }, renderVersion: 'studio-card-v1', createdBy: user.userId } });
        await tx.template.update({ where: { id: template.id }, data: { activeVersionId: version.id } });
        await audit(tx, workspaceId, user.userId, 'TEMPLATE_CREATED', template.id); return { templateId: template.id, versionId: version.id };
      }
      await tx.$queryRaw`SELECT id FROM "Template" WHERE id = ${input.templateId}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      const template = await tx.template.findFirst({ where: { id: input.templateId, workspaceId, kind: 'STORY', archivedAt: null } });
      if (!template || template.activeVersionId !== input.expectedVersionId) return null;
      const previous = await tx.templateVersion.findFirst({ where: { id: template.activeVersionId, templateId: template.id, workspaceId } });
      if (!previous) return null;
      const version = await tx.templateVersion.create({ data: { workspaceId, templateId: template.id, revision: previous.revision + 1, settings: { ...settings }, safeZones: { sticker: { x: 180, y: 1520, width: 720, height: 120 } }, renderVersion: 'studio-card-v1', createdBy: user.userId } });
      await tx.template.update({ where: { id: template.id }, data: { name: input.name, activeVersionId: version.id } });
      await audit(tx, workspaceId, user.userId, 'TEMPLATE_VERSION_CREATED', template.id); return { templateId: template.id, versionId: version.id };
    });
    return saved ? data(saved, input.action === 'create' ? 201 : 200) : fail(409, 'VERSION_CONFLICT', 'Şablon değişti. Yeniden yükleyin.');
  }
  if (input.action === 'default' || input.action === 'archive') {
    if (!['OWNER', 'ADMIN'].includes(user.role)) return fail(403, 'FORBIDDEN', 'Varsayılan veya arşiv ayarı için yönetici yetkisi gerekir.');
    const found = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
      const template = await tx.template.findFirst({ where: { id: input.templateId, workspaceId, kind: 'STORY', archivedAt: null } }); if (!template) return false;
      if (input.action === 'default') await tx.channelConfig.update({ where: { workspaceId_channel: { workspaceId, channel: 'INSTAGRAM_STORY' } }, data: { templateId: template.id } });
      else { await tx.template.update({ where: { id: template.id }, data: { archivedAt: new Date() } }); await tx.channelConfig.updateMany({ where: { workspaceId, channel: 'INSTAGRAM_STORY', templateId: template.id }, data: { templateId: null } }); }
      await audit(tx, workspaceId, user.userId, input.action === 'default' ? 'TEMPLATE_DEFAULT_SET' : 'TEMPLATE_ARCHIVED', template.id); return true;
    });
    return found ? data({ saved: true }) : fail(404, 'NOT_FOUND', 'Şablon bulunamadı.');
  }
  const [version, article] = await Promise.all([
    prisma.templateVersion.findFirst({ where: { id: input.templateVersionId, workspaceId, template: { archivedAt: null } } }),
    prisma.articleVersion.findFirst({ where: { id: input.articleVersionId, workspaceId }, include: { article: true } }),
  ]);
  if (!version || !article || !article.leadImageUrl || article.article.currentVersionId !== article.id) return fail(422, 'PREVIEW_UNAVAILABLE', 'Güncel haber, görsel veya şablon bulunamadı.');
  const key = req.headers.get('idempotency-key');
  if (!key || key.length < 8 || key.length > 128) return fail(400, 'IDEMPOTENCY_REQUIRED', 'Önizleme işlem anahtarı gereklidir.');
  const id = randomUUID(); const eventKey = `studio-preview:${digest(`${workspaceId}:${user.userId}:${key}`)}`;
  const queued = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    const previous = await tx.outbox.findUnique({ where: { eventKey } });
    if (previous) {
      const payload = previous.payload as Record<string, unknown>;
      return payload.templateVersionId === version.id && payload.articleVersionId === article.id ? { id: previous.id, conflict: false } : { id: '', conflict: true };
    }
    if (await tx.outbox.count({ where: { workspaceId, topic: 'studio.preview', processedAt: null } }) >= 3) return null;
    await tx.outbox.create({ data: { id, workspaceId, topic: 'studio.preview', entityId: version.id, eventKey, payload: { status: 'QUEUED', userId: user.userId, templateVersionId: version.id, articleVersionId: article.id, rightsConfirmed: true } } });
    await audit(tx, workspaceId, user.userId, 'TEMPLATE_PREVIEW_REQUESTED', version.templateId);
    return { id, conflict: false };
  });
  if (!queued) return fail(429, 'PREVIEW_BUSY', 'Önizleme kuyruğu dolu; mevcut işler bitince tekrar deneyin.');
  if (queued.conflict) return fail(409, 'IDEMPOTENCY_CONFLICT', 'İşlem anahtarı farklı içerikle kullanılmış.');
  return data({ previewId: queued.id }, 202);
}
