import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@presspell/db';
import { encryptSecret } from '@presspell/auth';
import { captionProviderSummary, GEMINI_SECRET_KIND, loadCaptionProviderConfig, storedCaptionProvider } from '../../../packages/db/src/caption-config';
import { GEMINI_FREE_MODELS, GEMINI_PRICING_CHECKED_AT } from '../../../packages/core/src/gemini-models';

export class CaptionProviderSettingsError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export const geminiSettingsSchema = z.object({
  apiKey: z.string().trim().regex(/^[A-Za-z0-9_-]{20,256}$/).optional(),
  model: z.enum(GEMINI_FREE_MODELS),
  freeTierConfirmed: z.literal(true),
}).strict();
async function requireAdmin(workspaceId: string, userId: string) {
  const member = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
  if (!member || !['OWNER', 'ADMIN'].includes(member.role)) throw new CaptionProviderSettingsError(403, 'FORBIDDEN', 'Gemini anahtarını yalnızca çalışma alanı yöneticisi değiştirebilir.');
}
export async function providerSettings(workspaceId: string) {
  const [config, stored] = await Promise.all([
    loadCaptionProviderConfig(workspaceId),
    prisma.secret.findFirst({ where: { workspaceId, kind: GEMINI_SECRET_KIND }, select: { id: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } }),
  ]);
  return { ...captionProviderSummary(config), storedKeyConfigured: Boolean(stored), configured: config.provider !== 'disabled', source: stored ? 'workspace' : config.provider === 'disabled' ? 'none' : 'environment', allowedModels: GEMINI_FREE_MODELS, pricingCheckedAt: GEMINI_PRICING_CHECKED_AT };
}
export async function saveGeminiProvider(workspaceId: string, userId: string, raw: unknown) {
  await requireAdmin(workspaceId, userId);
  const parsed = geminiSettingsSchema.safeParse(raw);
  if (!parsed.success) throw new CaptionProviderSettingsError(422, 'GEMINI_CONFIG_INVALID', 'Geçerli API anahtarı, listelenen ücretsiz model ve faturalandırması kapalı proje onayı gereklidir.');
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    const old = await tx.secret.findFirst({ where: { workspaceId, kind: GEMINI_SECRET_KIND }, orderBy: { updatedAt: 'desc' } });
    const oldConfig = old ? storedCaptionProvider(old, workspaceId) : null;
    const key = parsed.data.apiKey || (oldConfig?.provider === 'gemini_free' ? oldConfig.key : '');
    if (!key) throw new CaptionProviderSettingsError(422, 'GEMINI_KEY_REQUIRED', 'İlk bağlantı için Google AI Studio API anahtarınızı girin.');
    const encrypted = encryptSecret(JSON.stringify({ apiKey: key, model: parsed.data.model, freeTierConfirmed: true }), `${workspaceId}:${GEMINI_SECRET_KIND}`);
    await tx.secret.deleteMany({ where: { workspaceId, kind: GEMINI_SECRET_KIND } });
    await tx.secret.create({ data: { workspaceId, kind: GEMINI_SECRET_KIND, ...encrypted } });
    await tx.workspace.update({ where: { id: workspaceId }, data: { settingsVersion: { increment: 1 } } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'GEMINI_PROVIDER_CONFIGURED', entityType: 'Workspace', entityId: workspaceId, safeDetails: { model: parsed.data.model, freeTierConfirmed: true }, correlationId: randomUUID() } });
  });
  return providerSettings(workspaceId);
}
export async function removeGeminiProvider(workspaceId: string, userId: string) {
  await requireAdmin(workspaceId, userId);
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const settings = workspace.settings && typeof workspace.settings === 'object' && !Array.isArray(workspace.settings) ? workspace.settings : {};
    await tx.secret.deleteMany({ where: { workspaceId, kind: GEMINI_SECRET_KIND } });
    await tx.workspace.update({ where: { id: workspaceId }, data: { settings: { ...settings, captionSelector: { enabled: false, maxDaily: 10 } }, settingsVersion: { increment: 1 } } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'GEMINI_PROVIDER_REMOVED', entityType: 'Workspace', entityId: workspaceId, safeDetails: {}, correlationId: randomUUID() } });
  });
  return providerSettings(workspaceId);
}
