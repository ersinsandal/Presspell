import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@presspell/db';
import { decryptSecret } from '@presspell/auth';
import { allowedHost, normalizeUrl } from '@presspell/sources';
import { spellSourceEnabled } from '../../../packages/core/src/source-authorization';
import { SpellSettingsError } from './spell-settings';

const MAX_BODY = 16 * 1024;
const inputSchema = z.object({ eventId: z.string().min(8).max(128).regex(/^[A-Za-z0-9_.:-]+$/), sourceId: z.string().uuid(), url: z.string().url().max(4096) }).strict();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export function validSpellSignature(secret: string, timestamp: string | null, signature: string | null, raw: string, now = Date.now()): boolean {
  if (!timestamp || !/^\d{10,11}$/.test(timestamp) || !signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  const age = now - Number(timestamp) * 1000;
  if (!Number.isFinite(age) || age > 300000 || age < -30000) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}
export async function readSpellBody(request: Request): Promise<string> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) throw new SpellSettingsError(415, 'CONTENT_TYPE', 'JSON içerik gereklidir.');
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw new SpellSettingsError(413, 'BODY_TOO_LARGE', 'Webhook gövdesi çok büyük.');
  const reader = request.body?.getReader();
  if (!reader) throw new SpellSettingsError(400, 'BODY_REQUIRED', 'Webhook gövdesi gereklidir.');
  const chunks: Uint8Array[] = []; let size = 0;
  const timeout = setTimeout(() => { void reader.cancel(); }, 10000);
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY) throw new SpellSettingsError(413, 'BODY_TOO_LARGE', 'Webhook gövdesi çok büyük.');
      chunks.push(part.value);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } finally { clearTimeout(timeout); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
export async function acceptSpellWebhook(request: Request, workspaceId: string) {
  if (!z.string().uuid().safeParse(workspaceId).success) throw new SpellSettingsError(401, 'SIGNATURE_INVALID', 'Webhook imzası doğrulanamadı.');
  const raw = await readSpellBody(request);
  const timestamp = request.headers.get('x-presspell-timestamp'); const signature = request.headers.get('x-presspell-signature');
  const stored = await prisma.secret.findFirst({ where: { workspaceId, kind: 'SPELL_WEBHOOK' }, orderBy: { updatedAt: 'desc' } });
  let secret = '';
  try { if (stored) secret = decryptSecret(stored, `${workspaceId}:SPELL_WEBHOOK`); } catch { /* same public error as missing or invalid signature */ }
  if (!secret || !validSpellSignature(secret, timestamp, signature, raw)) throw new SpellSettingsError(401, 'SIGNATURE_INVALID', 'Webhook imzası doğrulanamadı.');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new SpellSettingsError(400, 'INVALID_JSON', 'JSON gövdesi geçersiz.'); }
  const input = inputSchema.safeParse(parsed);
  if (!input.success) throw new SpellSettingsError(422, 'VALIDATION', 'eventId, sourceId ve haber URL adresi gereklidir.');
  let url: string;
  try { url = normalizeUrl(input.data.url); } catch { throw new SpellSettingsError(422, 'URL_INVALID', 'Haber URL adresi geçersiz.'); }
  const eventKey = `spell-hook:${workspaceId}:${hash(input.data.eventId)}`;
  const bodyHash = hash(JSON.stringify({ sourceId: input.data.sourceId, url }));
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    const latest = await tx.secret.findFirst({ where: { workspaceId, kind: 'SPELL_WEBHOOK' }, select: { id: true }, orderBy: { updatedAt: 'desc' } });
    if (latest?.id !== stored?.id) throw new SpellSettingsError(401, 'SIGNATURE_INVALID', 'Webhook anahtarı değişti.');
    const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
    const source = await tx.source.findFirst({ where: { id: input.data.sourceId, workspaceId, state: 'ACTIVE' } });
    if (!workspace || !source || !spellSourceEnabled(workspace.settings, source.id)) throw new SpellSettingsError(409, 'SPELL_DISABLED', 'Spell ve bu kaynağın kullanım izni etkin olmalıdır.');
    const hostname = new URL(url).hostname;
    const sourceHost = new URL(source.siteBase).hostname.replace(/^www\./, '');
    if (!allowedHost(hostname, workspace.allowedArticleHosts) || hostname.replace(/^www\./, '') !== sourceHost) throw new SpellSettingsError(422, 'HOST_NOT_ALLOWED', 'Haber adresi yetkili kaynağa ait değil.');
    const prior = await tx.outbox.findUnique({ where: { eventKey } });
    if (prior) {
      const payload = prior.payload as { webhookBodyHash?: string };
      if (payload.webhookBodyHash !== bodyHash) throw new SpellSettingsError(409, 'EVENT_CONFLICT', 'Bu olay kimliği başka içerikle kullanılmış.');
      return { accepted: true, duplicate: true, eventId: input.data.eventId, queuedId: prior.id };
    }
    const recent = await tx.auditEvent.count({ where: { workspaceId, action: 'SPELL_WEBHOOK_ACCEPTED', createdAt: { gte: new Date(Date.now() - 60000) } } });
    const pending = await tx.outbox.count({ where: { workspaceId, topic: 'article.fetch', processedAt: null } });
    if (recent >= 60 || pending >= 1000) throw new SpellSettingsError(429, 'RATE_LIMITED', 'Webhook sınırına ulaşıldı; daha sonra aynı olay kimliğiyle deneyin.');
    const event = await tx.outbox.create({ data: { workspaceId, entityId: source.id, topic: 'article.fetch', eventKey, payload: { sourceId: source.id, url, action: 'APPLY_RULES', origin: 'WEBHOOK', channels: [], webhookBodyHash: bodyHash } } });
    await tx.auditEvent.create({ data: { workspaceId, actorType: 'WEBHOOK', action: 'SPELL_WEBHOOK_ACCEPTED', entityType: 'Source', entityId: source.id, safeDetails: { eventHash: hash(input.data.eventId) }, correlationId: randomUUID() } });
    return { accepted: true, duplicate: false, eventId: input.data.eventId, queuedId: event.id };
  });
}
