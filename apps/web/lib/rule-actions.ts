import { randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';
import { RuleInputSchema, type RuleInput } from '@presspell/core';
import type { Prisma } from '@prisma/client';
export class RuleActionError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
export { RuleInputSchema };
const cleanJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
async function validateReferences(tx: Prisma.TransactionClient, workspaceId: string, rule: RuleInput) {
  if (rule.predicate.sourceId && !await tx.source.findFirst({ where: { id: rule.predicate.sourceId, workspaceId }, select: { id: true } })) throw new RuleActionError(422, 'SOURCE_INVALID', 'Kural kaynağı çalışma alanında bulunamadı.');
  if (rule.action.templateId) {
    const template = await tx.template.findFirst({ where: { id: rule.action.templateId, workspaceId, kind: 'STORY', archivedAt: null }, select: { id: true, activeVersionId: true } });
    if (!template?.activeVersionId || !await tx.templateVersion.findFirst({ where: { id: template.activeVersionId, templateId: template.id, workspaceId }, select: { id: true } })) throw new RuleActionError(422, 'TEMPLATE_INVALID', 'Etkin hikâye şablonu bulunamadı.');
  }
}
export async function listRules(workspaceId: string) {
  const [workspace, rules] = await Promise.all([prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { settingsVersion: true } }), prisma.automationRule.findMany({ where: { workspaceId }, orderBy: [{ priority: 'asc' }, { id: 'asc' }], take: 100 })]);
  return { revision: workspace.settingsVersion, rules };
}
export async function saveRule(workspaceId: string, userId: string, revision: number, data: RuleInput, id?: string) {
  return prisma.$transaction(async tx => {
    const updated = await tx.workspace.updateMany({ where: { id: workspaceId, settingsVersion: revision }, data: { settingsVersion: { increment: 1 } } });
    if (!updated.count) throw new RuleActionError(409, 'REVISION_CONFLICT', 'Ayarlar değişti; yeniden yükleyin.');
    await validateReferences(tx, workspaceId, data);
    const existing = id ? await tx.automationRule.findFirst({ where: { id, workspaceId } }) : null;
    if (id && !existing) throw new RuleActionError(404, 'NOT_FOUND', 'Kural bulunamadı.');
    if (!id && await tx.automationRule.count({ where: { workspaceId } }) >= 100) throw new RuleActionError(422, 'RULE_LIMIT', 'En fazla 100 kural oluşturulabilir.');
    const values = { name: data.name, enabled: data.enabled, priority: data.priority, predicate: cleanJson(data.predicate), action: cleanJson(data.action) };
    const rule = id ? await tx.automationRule.update({ where: { id }, data: values }) : await tx.automationRule.create({ data: { workspaceId, ...values } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: id ? 'RULE_UPDATED' : 'RULE_CREATED', entityType: 'AutomationRule', entityId: rule.id, safeDetails: { name: rule.name, priority: rule.priority, enabled: rule.enabled }, correlationId: randomBytes(12).toString('hex') } });
    return { revision: revision + 1, rule };
  });
}
export async function deleteRule(workspaceId: string, userId: string, revision: number, id: string) {
  return prisma.$transaction(async tx => {
    const updated = await tx.workspace.updateMany({ where: { id: workspaceId, settingsVersion: revision }, data: { settingsVersion: { increment: 1 } } });
    if (!updated.count) throw new RuleActionError(409, 'REVISION_CONFLICT', 'Ayarlar değişti; yeniden yükleyin.');
    const rule = await tx.automationRule.findFirst({ where: { id, workspaceId } });
    if (!rule) throw new RuleActionError(404, 'NOT_FOUND', 'Kural bulunamadı.');
    await tx.automationRule.delete({ where: { id } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'RULE_DELETED', entityType: 'AutomationRule', entityId: id, safeDetails: { name: rule.name }, correlationId: randomBytes(12).toString('hex') } });
    return { revision: revision + 1 };
  });
}
