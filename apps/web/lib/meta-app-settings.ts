import { createHash, randomUUID } from 'node:crypto';
import { decryptSecret, encryptSecret } from '@presspell/auth';
import { prisma, type Prisma } from '@presspell/db';
import { z } from 'zod';

export class MetaAppSettingsError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const fail = (status: number, code: string, message: string): never => { throw new MetaAppSettingsError(status, code, message); };
const kind = 'META_APP';
const schema = z.object({ appId: z.string().regex(/^\d{1,40}$/), appSecret: z.string().min(1).max(512).regex(/^\S+$/).optional(), version: z.string().regex(/^v\d{1,3}\.\d{1,2}$/) }).strict();
type Credentials = { appId: string; appSecret: string; version: string };
export type MetaAppConfiguration = Credentials & { redirect: string; fingerprint: string; source: 'workspace' | 'environment' };
type Reader = Pick<Prisma.TransactionClient, 'secret'>;

async function admin(userId: string, workspaceId: string) {
  const membership = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, include: { user: true } });
  if (!membership?.user.active || !['OWNER', 'ADMIN'].includes(membership.role)) fail(403, 'FORBIDDEN', 'Meta uygulama ayarlarını yalnızca yönetici değiştirebilir.');
}
function callback() {
  try {
    const base = new URL(process.env.APP_BASE_URL || '');
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error();
    return new URL('/api/v1/oauth/meta/callback', base).toString();
  } catch { return fail(503, 'META_CONFIG', 'Meta bağlantısı için APP_BASE_URL gerçek HTTPS uygulama adresiniz olmalıdır. Anahtarları şimdi kaydedebilirsiniz.'); }
}
async function stored(workspaceId: string, db: Reader = prisma): Promise<Credentials | null> {
  const row = await db.secret.findFirst({ where: { workspaceId, kind }, orderBy: { updatedAt: 'desc' } });
  if (!row) return null;
  try {
    const parsed = schema.parse(JSON.parse(decryptSecret(row, `${workspaceId}:${kind}`)));
    if (!parsed.appSecret) throw new Error();
    return { ...parsed, appSecret: parsed.appSecret };
  } catch { return fail(503, 'META_CONFIG_INVALID', 'Kaydedilmiş Meta uygulama anahtarı okunamadı. Ayarlardan yeni anahtar kaydedin veya kaydı kaldırın.'); }
}
function environment(): Credentials {
  return { appId: process.env.META_APP_ID || '', appSecret: process.env.META_APP_SECRET || '', version: process.env.META_GRAPH_API_VERSION || '' };
}
/** Sharing only needs the public App ID, not OAuth callback readiness or secrets. */
export async function metaSharingAppId(workspaceId: string, db: Reader = prisma): Promise<string | undefined> {
  const credentials = await stored(workspaceId, db);
  const appId = credentials?.appId || process.env.META_APP_ID || '';
  return /^\d{1,40}$/.test(appId) ? appId : undefined;
}
export async function resolveMetaAppConfiguration(workspaceId: string, db: Reader = prisma): Promise<MetaAppConfiguration> {
  const saved = await stored(workspaceId, db);
  const credentials = saved || environment();
  if (!schema.safeParse(credentials).success || !credentials.appSecret) return fail(503, 'META_CONFIG', 'Ayarlar bölümünden Meta uygulama kimliğini, gizli anahtarını ve Graph API sürümünü kaydedin.');
  const redirect = callback();
  // Existing deployments may pin a callback in their environment. It must be exact.
  if (!saved && process.env.META_REDIRECT_URI && process.env.META_REDIRECT_URI !== redirect) return fail(503, 'META_CONFIG', 'Meta geri dönüş adresi uygulamanın HTTPS adresiyle birebir eşleşmiyor.');
  return { ...credentials, redirect, source: saved ? 'workspace' : 'environment', fingerprint: createHash('sha256').update(JSON.stringify({ ...credentials, redirect })).digest('hex') };
}
export async function getMetaAppSettings(userId: string, workspaceId: string) {
  await admin(userId, workspaceId);
  let saved: Credentials | null = null;
  let configError = '';
  try { saved = await stored(workspaceId); } catch (cause) { configError = cause instanceof MetaAppSettingsError ? cause.message : 'Meta ayarı okunamadı.'; }
  const credentials = saved || environment();
  let callbackUrl = ''; let callbackReady = false;
  try { callbackUrl = callback(); callbackReady = true; } catch (cause) { configError ||= cause instanceof Error ? cause.message : 'HTTPS adresi eksik.'; }
  if (!saved && process.env.META_REDIRECT_URI && callbackUrl && process.env.META_REDIRECT_URI !== callbackUrl) { callbackReady = false; configError ||= 'META_REDIRECT_URI, gösterilen HTTPS geri dönüş adresiyle birebir eşleşmelidir.'; }
  return { appId: credentials.appId, version: credentials.version, hasSecret: Boolean(credentials.appSecret), source: saved ? 'workspace' as const : credentials.appSecret ? 'environment' as const : 'none' as const, callbackUrl, callbackReady, configError };
}
async function revokeConnections(tx: Prisma.TransactionClient, workspaceId: string) {
  const accounts = await tx.socialAccount.findMany({ where: { workspaceId, provider: 'META' }, select: { id: true, encryptedTokenRef: true } });
  const ids = accounts.map(account => account.id);
  await tx.oAuthState.updateMany({ where: { workspaceId, consumedAt: null }, data: { consumedAt: new Date() } });
  await tx.secret.deleteMany({ where: { workspaceId, OR: [{ kind: { startsWith: 'META_USER:' } }, { id: { in: accounts.flatMap(account => account.encryptedTokenRef ? [account.encryptedTokenRef] : []) } }] } });
  await tx.channelConfig.updateMany({ where: { workspaceId, accountId: { in: ids } }, data: { enabled: false } });
  await tx.publishJob.updateMany({ where: { workspaceId, accountKey: { in: ids }, state: { in: ['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY', 'RETRY'] } }, data: { state: 'PAUSED', lastErrorCode: 'META_APP_CHANGED' } });
  await tx.socialAccount.updateMany({ where: { workspaceId, provider: 'META' }, data: { health: 'DISCONNECTED', encryptedTokenRef: null } });
}
export async function saveMetaAppSettings(userId: string, workspaceId: string, input: unknown) {
  await admin(userId, workspaceId);
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail(400, 'META_CONFIG_INVALID', 'Sayısal uygulama kimliği, geçerli gizli anahtar ve sabit Graph API sürümü (vX.Y) girin.');
  let previous: Credentials | null = null;
  try { previous = await stored(workspaceId); } catch { /* Replacing an unreadable encrypted record is allowed. */ }
  const fallback = previous || environment();
  const appSecret = parsed.data.appSecret || (parsed.data.appId === fallback.appId ? fallback.appSecret : '');
  if (!appSecret) return fail(400, 'META_SECRET_REQUIRED', 'Bu Meta uygulaması için gizli anahtarı girin.');
  const credentials: Credentials = { appId: parsed.data.appId, appSecret, version: parsed.data.version };
  const encrypted = encryptSecret(JSON.stringify(credentials), `${workspaceId}:${kind}`);
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await revokeConnections(tx, workspaceId);
    await tx.secret.deleteMany({ where: { workspaceId, kind } });
    await tx.secret.create({ data: { workspaceId, kind, ...encrypted } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'META_APP_CONFIGURED', entityType: 'Workspace', entityId: workspaceId, correlationId: randomUUID() } });
  });
  return getMetaAppSettings(userId, workspaceId);
}
export async function deleteMetaAppSettings(userId: string, workspaceId: string) {
  await admin(userId, workspaceId);
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    await revokeConnections(tx, workspaceId);
    await tx.secret.deleteMany({ where: { workspaceId, kind } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'META_APP_REMOVED', entityType: 'Workspace', entityId: workspaceId, correlationId: randomUUID() } });
  });
  return getMetaAppSettings(userId, workspaceId);
}
