import { resolveMetaAppConfiguration, type MetaAppConfiguration } from './meta-app-settings';
import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';
import { decryptSecret, encryptSecret } from '@presspell/auth';

export class MetaConnectionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const fail = (status: number, code: string, message: string): never => { throw new MetaConnectionError(status, code, message); };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const requestedScopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish'];
async function admin(userId: string, workspaceId: string) {
  const membership = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, include: { user: true } });
  if (!membership || !membership.user.active || !['OWNER', 'ADMIN'].includes(membership.role)) fail(403, 'FORBIDDEN', 'Meta bağlantısını yalnızca yönetici değiştirebilir.');
}
async function graph(config: MetaAppConfiguration, path: string, params: Record<string, string>, token?: string): Promise<Record<string, unknown>> {
  const { version } = config;
  const url = new URL(`https://graph.facebook.com/${version}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let response: Response;
  try { response = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store' }); }
  catch { return fail(503, 'META_UNAVAILABLE', 'Meta bağlantısına ulaşılamadı.'); }
  let raw: string;
  try {
    if (!response.body) return fail(503, 'META_RESPONSE', 'Meta yanıtı okunamadı.');
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
    for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > 1024 * 1024) { await reader.cancel(); return fail(503, 'META_RESPONSE', 'Meta yanıtı beklenenden büyük.'); } chunks.push(next.value); }
    raw = Buffer.concat(chunks).toString('utf8');
  } catch (cause) { if (cause instanceof MetaConnectionError) throw cause; return fail(503, 'META_RESPONSE', 'Meta yanıtı okunamadı.'); }
  let payload: unknown; try { payload = JSON.parse(raw); } catch { return fail(503, 'META_RESPONSE', 'Meta yanıtı doğrulanamadı.'); }
  if (!response.ok || !payload || typeof payload !== 'object' || 'error' in payload) return fail(502, 'META_REQUEST_FAILED', 'Meta isteği reddetti. Uygulama izinlerini ve hesap durumunu kontrol edin.');
  return payload as Record<string, unknown>;
}
async function userToken(userId: string, workspaceId: string) {
  const kind = `META_USER:${userId}`;
  const item = await prisma.secret.findFirst({ where: { workspaceId, kind }, orderBy: { updatedAt: 'desc' } });
  if (!item) return fail(409, 'META_NOT_CONNECTED', 'Önce Meta hesabını bağlayın.');
  try {
    const payload = JSON.parse(decryptSecret(item, `${workspaceId}:${kind}`)) as { token?: unknown; expiresAt?: unknown };
    if (typeof payload.token !== 'string' || !payload.token || typeof payload.expiresAt !== 'number' || payload.expiresAt <= Date.now()) throw new Error('expired');
    return payload.token;
  } catch { return fail(409, 'META_REAUTHORIZE', 'Meta oturumu geçersiz veya süresi dolmuş; yeniden bağlayın.'); }
}
type Page = { id: string; name: string; access_token: string; instagram_business_account?: { id: string; username?: string } };
async function pages(config: MetaAppConfiguration, token: string): Promise<Page[]> {
  const collected: Page[] = [];
  let after: string | undefined;
  for (let i = 0; i < 10; i++) {
    const data = await graph(config, 'me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100', ...(after ? { after } : {}) }, token);
    if (!Array.isArray(data.data)) return fail(502, 'META_RESPONSE', 'Meta hesap listesi doğrulanamadı.');
    for (const value of data.data as unknown[]) {
      if (!value || typeof value !== 'object') continue;
      const p = value as Record<string, unknown>;
      if (typeof p.id !== 'string' || !/^\d+$/.test(p.id) || typeof p.name !== 'string' || typeof p.access_token !== 'string') continue;
      const ig = p.instagram_business_account;
      const instagram = ig && typeof ig === 'object' && typeof (ig as Record<string, unknown>).id === 'string' && /^\d+$/.test((ig as { id: string }).id) ? ig as Page['instagram_business_account'] : undefined;
      collected.push({ id: p.id, name: p.name, access_token: p.access_token, instagram_business_account: instagram });
    }
    const paging = data.paging as { next?: unknown; cursors?: { after?: unknown } } | undefined;
    if (!paging?.next || typeof paging.cursors?.after !== 'string') break;
    after = paging.cursors.after;
  }
  return collected;
}
export async function startMetaOAuth(userId: string, workspaceId: string) {
  await admin(userId, workspaceId);
  const config = await resolveMetaAppConfiguration(workspaceId);
  const state = randomBytes(32).toString('base64url');
  await prisma.oAuthState.create({ data: { userId, workspaceId, stateHash: digest(state), expiresAt: new Date(Date.now() + 10 * 60_000) } });
  const url = new URL(`https://www.facebook.com/${config.version}/dialog/oauth`);
  url.search = new URLSearchParams({ client_id: config.appId, redirect_uri: config.redirect, state, response_type: 'code', scope: requestedScopes.join(',') }).toString();
  return { url: url.toString() };
}
export async function completeMetaOAuth(userId: string, state: string, code: string) {
  if (!/^[\w-]{43}$/.test(state) || !code || code.length > 4096) return fail(400, 'OAUTH_INVALID', 'Meta doğrulaması geçersiz.');
  const found = await prisma.oAuthState.findUnique({ where: { stateHash: digest(state) } });
  if (!found || found.userId !== userId || found.consumedAt || found.expiresAt <= new Date()) return fail(400, 'OAUTH_STATE_INVALID', 'Meta doğrulama isteği geçersiz veya süresi dolmuş.');
  await admin(userId, found.workspaceId);
  const claimed = await prisma.oAuthState.updateMany({ where: { id: found.id, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
  if (!claimed.count) return fail(400, 'OAUTH_STATE_INVALID', 'Meta doğrulama isteği daha önce kullanılmış.');
  const config = await resolveMetaAppConfiguration(found.workspaceId);
  const response = await graph(config, 'oauth/access_token', { client_id: config.appId, client_secret: config.appSecret, redirect_uri: config.redirect, code });
  if (typeof response.access_token !== 'string' || !response.access_token || typeof response.expires_in !== 'number' || response.expires_in <= 0) return fail(502, 'META_RESPONSE', 'Meta erişim bilgisi doğrulanamadı.');
  const inspect = await graph(config, 'debug_token', { input_token: response.access_token }, `${config.appId}|${config.appSecret}`);
  const info = inspect.data as Record<string, unknown> | undefined;
  if (!info || info.is_valid !== true || String(info.app_id) !== config.appId) return fail(502, 'META_TOKEN_INVALID', 'Meta erişim bilgisi doğrulanamadı.');
  const kind = `META_USER:${userId}`;
  const secret = encryptSecret(JSON.stringify({ token: response.access_token, expiresAt: Date.now() + response.expires_in * 1000 }), `${found.workspaceId}:${kind}`);
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${found.workspaceId}::uuid FOR UPDATE`;
    if ((await resolveMetaAppConfiguration(found.workspaceId, tx)).fingerprint !== config.fingerprint) return fail(409, 'META_APP_CHANGED', 'Meta uygulaması değişti; yeniden bağlanın.');
    await tx.secret.deleteMany({ where: { workspaceId: found.workspaceId, kind } });
    await tx.secret.create({ data: { workspaceId: found.workspaceId, kind, ...secret } });
    await tx.auditEvent.create({ data: { workspaceId: found.workspaceId, actorId: userId, actorType: 'USER', action: 'META_AUTHORIZED', entityType: 'Workspace', entityId: found.workspaceId, correlationId: randomBytes(12).toString('hex') } });
  });
  return { workspaceId: found.workspaceId };
}
export async function listMetaPages(userId: string, workspaceId: string) {
  await admin(userId, workspaceId);
  return (await pages(await resolveMetaAppConfiguration(workspaceId), await userToken(userId, workspaceId))).map(({ id, name, instagram_business_account }) => ({ id, name, instagram: instagram_business_account ?? null }));
}
export async function selectMetaPage(userId: string, workspaceId: string, pageId: string) {
  await admin(userId, workspaceId);
  if (!/^\d+$/.test(pageId)) return fail(400, 'META_PAGE_INVALID', 'Sayfa seçimi geçersiz.');
  const config = await resolveMetaAppConfiguration(workspaceId);
  const token = await userToken(userId, workspaceId);
  const selected = (await pages(config, token)).find(page => page.id === pageId);
  if (!selected) return fail(404, 'META_PAGE_NOT_FOUND', 'Yetkili sayfa bulunamadı.');
  const permissionData = await graph(config, 'me/permissions', {}, token);
  const scopes = Array.isArray(permissionData.data) ? permissionData.data.filter((x: unknown): x is { permission: string; status: string } => !!x && typeof x === 'object' && typeof (x as { permission?: unknown }).permission === 'string' && (x as { status?: unknown }).status === 'granted').map(x => x.permission) : [];
  const accounts = [{ externalId: selected.id, name: selected.name, accountType: 'FB_PAGE' as const }, ...(selected.instagram_business_account ? [{ externalId: selected.instagram_business_account.id, name: selected.instagram_business_account.username || selected.name, accountType: 'IG_BUSINESS' as const }] : [])];
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    if ((await resolveMetaAppConfiguration(workspaceId, tx)).fingerprint !== config.fingerprint) return fail(409, 'META_APP_CHANGED', 'Meta uygulaması değişti; yeniden bağlanın.');
    const saved = [];
    for (const account of accounts) {
      const kind = `META_PAGE:${account.externalId}`;
      const encrypted = encryptSecret(selected.access_token, `${workspaceId}:${kind}`);
      const old = await tx.socialAccount.findUnique({ where: { workspaceId_provider_externalId: { workspaceId, provider: 'META', externalId: account.externalId } } });
      const secret = await tx.secret.create({ data: { workspaceId, kind, ...encrypted } });
      const row = await tx.socialAccount.upsert({ where: { workspaceId_provider_externalId: { workspaceId, provider: 'META', externalId: account.externalId } }, create: { workspaceId, ...account, scopes, encryptedTokenRef: secret.id, verifiedAt: new Date(), health: 'CONNECTED', apiVersion: config.version }, update: { name: account.name, scopes, encryptedTokenRef: secret.id, verifiedAt: new Date(), health: 'CONNECTED', apiVersion: config.version } });
      if (old?.encryptedTokenRef) await tx.secret.deleteMany({ where: { id: old.encryptedTokenRef, workspaceId } });
      saved.push({ id: row.id, name: row.name, accountType: row.accountType, externalId: row.externalId, health: row.health });
    }
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'META_PAGE_SELECTED', entityType: 'SocialAccount', entityId: selected.id, correlationId: randomBytes(12).toString('hex') } });
    return saved;
  });
}
export async function disconnectMetaAccount(userId: string, workspaceId: string, accountId: string) {
  await admin(userId, workspaceId);
  const account = await prisma.socialAccount.findFirst({ where: { id: accountId, workspaceId, provider: 'META' } });
  if (!account) return fail(404, 'NOT_FOUND', 'Hesap bulunamadı.');
  await prisma.$transaction(async tx => {
    await tx.channelConfig.updateMany({ where: { workspaceId, accountId }, data: { enabled: false } });
    await tx.publishJob.updateMany({ where: { workspaceId, accountKey: accountId, state: { in: ['NEW','PREPARING','REVIEW','APPROVAL','SCHEDULED','QUEUED','READY','RETRY'] } }, data: { state: 'PAUSED', lastErrorCode: 'ACCOUNT_DISCONNECTED' } });
    await tx.socialAccount.update({ where: { id: accountId }, data: { health: 'DISCONNECTED', encryptedTokenRef: null } });
    if (account.encryptedTokenRef) await tx.secret.deleteMany({ where: { id: account.encryptedTokenRef, workspaceId } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'META_DISCONNECTED', entityType: 'SocialAccount', entityId: accountId, correlationId: randomBytes(12).toString('hex') } });
  });
  return { disconnected: true };
}
