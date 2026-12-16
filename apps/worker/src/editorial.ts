import { randomUUID } from 'node:crypto';
import { evaluateEditorialRules, RuleInputSchema, type EditorialRule, type RuleDecision } from '@presspell/core';
import { hash } from '@presspell/sources';
import type { Prisma, Channel, ChannelConfig } from '@prisma/client';

type Tx = Prisma.TransactionClient;
export async function readRules(tx: Tx, workspaceId: string): Promise<EditorialRule[]> {
  const stored = await tx.automationRule.findMany({ where: { workspaceId, enabled: true }, orderBy: [{ priority: 'asc' }, { id: 'asc' }], take: 101 });
  if (stored.length > 100) throw new Error('RULE_LIMIT_EXCEEDED');
  return stored.map(row => {
    const parsed = RuleInputSchema.safeParse({ name: row.name, priority: row.priority, enabled: row.enabled, predicate: row.predicate, action: row.action });
    if (!parsed.success) throw new Error('RULE_CONFIGURATION_INVALID');
    return { id: row.id, ...parsed.data };
  });
}
export { evaluateEditorialRules };
/** Record an explicit rule skip or unavailable Story rights as a visible, nonpublishable job. */
export async function recordRuleOutcome(tx: Tx, args: { workspaceId: string; articleId: string; versionId: string; title: string; url: string; channel: Channel; config: ChannelConfig; decision: RuleDecision; now: Date; reason: 'RULE_SKIPPED' | 'IMAGE_RIGHTS_NOT_CONFIRMED' }): Promise<void> {
  const { workspaceId, articleId, versionId, title, url, channel, config, decision, now, reason } = args;
  const accountKey = channel === 'X' || channel === 'INSTAGRAM_STORY' ? 'handoff' : config.accountId ?? 'unbound';
  const id = randomUUID();
  const result = await tx.publishJob.createMany({ data: [{ id, workspaceId, articleId, articleVersionId: versionId, channel, accountKey, generation: 1, modeSnapshot: config.mode,
    policySnapshot: JSON.parse(JSON.stringify({ ruleDecision: decision, rightsConfirmed: false })) as Prisma.InputJsonObject,
    state: reason === 'RULE_SKIPPED' ? 'SKIPPED' : 'REVIEW', runAt: new Date(now.getTime() + decision.delaySeconds * 1000),
    idempotencyKey: hash(JSON.stringify([workspaceId, articleId, channel, accountKey, 1])), captionSnapshot: title, urlSnapshot: url,
    lastErrorCode: reason, lastErrorSummary: reason === 'RULE_SKIPPED' ? 'Kural bu kanalı atladı.' : 'Hikâye görselinin kullanım hakkı onaylanmalı.',
  }], skipDuplicates: true });
  if (result.count) await tx.auditEvent.create({ data: { workspaceId, actorType: 'WORKER', action: reason, entityType: 'PublishJob', entityId: id, safeDetails: { channel }, correlationId: randomUUID() } });
}
