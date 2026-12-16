import { randomBytes, randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { encryptSecret } from '@presspell/auth';
import { z } from 'zod';
import { spellSourceGrant } from '../../../packages/core/src/source-authorization';

export class SpellSettingsError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export const spellSettingsInput = z.object({
  revision: z.number().int().positive(), enabled: z.boolean(),
  sourceRights: z.array(z.string().uuid()).max(100), rightsConfirmed: z.literal(true),
}).strict().refine(value => !value.enabled || value.sourceRights.length > 0, 'SOURCE_REQUIRED');
type Input = z.infer<typeof spellSettingsInput>;
export const spellWebhookPath = (workspaceId: string) => `/api/hooks/spell/${workspaceId}`;
async function requireAdmin(tx: Prisma.TransactionClient, workspaceId: string, userId: string) {
  const member = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
  if (!member || !['OWNER', 'ADMIN'].includes(member.role)) throw new SpellSettingsError(403, 'FORBIDDEN', 'Spell kaynak izinlerini yalnızca yönetici değiştirebilir.');
}
export async function readSpellSettings(workspaceId: string) {
  const [workspace, sourceList, secret] = await Promise.all([
    prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { settings: true, settingsVersion: true } }),
    prisma.source.findMany({ where: { workspaceId }, select: { id: true, name: true, siteBase: true }, orderBy: { name: 'asc' } }),
    prisma.secret.findFirst({ where: { workspaceId, kind: 'SPELL_WEBHOOK' }, select: { id: true } }),
  ]);
  const grant = spellSourceGrant(workspace.settings);
  return { revision: workspace.settingsVersion, enabled: grant?.enabled ?? false, sourceRights: grant?.sourceRights ?? [], authorizedBy: grant?.authorizedBy ?? null, authorizedAt: grant?.authorizedAt ?? null, webhookConfigured: Boolean(secret), webhookPath: spellWebhookPath(workspaceId), sources: sourceList };
}
export async function saveSpellSettings(workspaceId: string, userId: string, raw: Input) {
  const parsed = spellSettingsInput.safeParse(raw);
  if (!parsed.success) throw new SpellSettingsError(422, 'VALIDATION', 'Kaynakları, izin onayını ve ayar sürümünü kontrol edin.');
  const input = parsed.data;
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await requireAdmin(tx, workspaceId, userId);
    const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    if (workspace.settingsVersion !== input.revision) throw new SpellSettingsError(409, 'REVISION_CONFLICT', 'Ayarlar değişti; yeniden yükleyin.');
    const sourceRights = [...new Set(input.sourceRights)];
    const count = await tx.source.count({ where: { workspaceId, id: { in: sourceRights } } });
    if (count !== sourceRights.length) throw new SpellSettingsError(422, 'SOURCE_INVALID', 'Kaynak bu çalışma alanında bulunamadı.');
    const current = workspace.settings && typeof workspace.settings === 'object' && !Array.isArray(workspace.settings) ? workspace.settings : {};
    await tx.workspace.update({ where: { id: workspaceId }, data: { settings: { ...current, spell: { enabled: input.enabled, sourceRights, authorizedBy: userId, authorizedAt: new Date().toISOString() } }, settingsVersion: { increment: 1 } } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'SPELL_SOURCE_AUTHORIZATION_UPDATED', entityType: 'Workspace', entityId: workspaceId, safeDetails: { enabled: input.enabled, sourceRights, grantsContentAndImageRights: true }, correlationId: randomUUID() } });
  });
  return readSpellSettings(workspaceId);
}
export async function rotateSpellWebhook(workspaceId: string, userId: string) {
  const secret = randomBytes(32).toString('hex');
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await requireAdmin(tx, workspaceId, userId);
    await tx.secret.deleteMany({ where: { workspaceId, kind: 'SPELL_WEBHOOK' } });
    await tx.secret.create({ data: { workspaceId, kind: 'SPELL_WEBHOOK', ...encryptSecret(secret, `${workspaceId}:SPELL_WEBHOOK`) } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'SPELL_WEBHOOK_KEY_ROTATED', entityType: 'Workspace', entityId: workspaceId, safeDetails: {}, correlationId: randomUUID() } });
  });
  return { secret, webhookPath: spellWebhookPath(workspaceId) };
}
