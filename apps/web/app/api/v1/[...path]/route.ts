import { getMetaAppSettings, saveMetaAppSettings, deleteMetaAppSettings, MetaAppSettingsError } from '../../../../lib/meta-app-settings';
import { providerSettings, saveGeminiProvider, removeGeminiProvider, CaptionProviderSettingsError } from '../../../../lib/caption-provider-settings';
import { loadCaptionProviderConfig } from '../../../../../../packages/db/src/caption-config';
import { readSpellSettings, saveSpellSettings, rotateSpellWebhook, spellSettingsInput, SpellSettingsError } from '../../../../lib/spell-settings';
import { hasSourceRights, spellSourceEnabled } from '../../../../../../packages/core/src/source-authorization';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { hash as passwordHash, verify as verifyPassword, argon2id } from 'argon2';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@presspell/db';
import { decryptSecret, encryptSecret } from '@presspell/auth';
import { allowedHost, normalizeUrl, parseFeed, safeFetch, discoverFeeds, fetchArticle } from '@presspell/sources';
import { createPairCode, pairDevice, rotateDevice, deviceIdentity, revokeDevice, secureDeviceRequest, DeviceAuthError } from '../../../../lib/device-auth';
import { spellPreview, approveSpell } from '../../../../lib/spell';
import { approveJob, confirmHandoff, openHandoff, jobSnapshotHash, JobActionError } from '../../../../lib/job-actions';
import { requestCorrection, correctionStatus } from '../../../../lib/corrections';
import { correctionEligibility } from '../../../../../../packages/core/src/correction-eligibility';
import { captionProviderConfig, captionSettings, makeCaptionSelector } from '../../../../../../packages/core/src/caption-provider';
import { withinCaptionBudget } from '../../../../../../packages/db/src/caption-budget';
import { quietHoursSchema } from '@presspell/core';
import { acceptInvitation, changeMember, consumeReset, inviteMember, issueReset, limitMemberCode, listMembers, MemberError, revokeInvitation, transferOwnership } from '../../../../lib/members';
import { manageJob, JobManagementError } from '../../../../lib/job-management';
import { updateDraft, listDraftEdits, DraftError } from '../../../../lib/draft-actions';
import { listRules, saveRule, deleteRule, RuleInputSchema, RuleActionError } from '../../../../lib/rule-actions';
import { inspectSource, selectorProfile, sourcePreview, saveSelectors, SourceInspectionError } from '../../../../lib/source-inspection';
import { activateLive, activationChecklist, ActivationError } from '../../../../lib/activation';
import { readWorkerHealth } from '../../../../lib/worker-health';
import { verifiedAssetBytes, MediaAssetError } from '../../../../lib/media-assets';
import { analyticsCsv, auditCsv, getAnalytics, getAudit, ReportingError } from '../../../../lib/reporting';
import { importTrafficReport, listTrafficRows } from '../../../../lib/traffic';
import { workspaceDiagnostics } from '../../../../lib/diagnostics';
import { startMetaOAuth, completeMetaOAuth, listMetaPages, selectMetaPage, disconnectMetaAccount, MetaConnectionError } from '../../../../lib/meta-connection';
export const runtime = 'nodejs';
const cookieName = 'presspell_session';
const workspaceCookieName = 'presspell_workspace';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const error = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message, correlationId: randomBytes(12).toString('hex') } }, { status, headers: { 'Cache-Control': 'no-store' } });
const json = (data: unknown, status = 200, meta?: unknown) => NextResponse.json(meta ? { data, meta } : { data }, { status, headers: { 'Cache-Control': 'no-store' } });
function downloadCsv(data: string, filename: 'presspell-analiz.csv' | 'presspell-denetim.csv') {
  return new Response(data, { headers: {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  } });
}
const email = z.string().trim().email().max(254).transform(v => v.toLowerCase());
const loginSchema = z.object({ email, password: z.string().min(1).max(1024) }).strict();
const setupSchema = z.object({ bootstrapToken: z.string().min(1), email, password: z.string().min(12).max(1024), displayName: z.string().trim().min(1).max(100) }).strict();
const importSchema = z.object({ urls: z.array(z.string().url().max(4096)).min(1).max(20), action: z.enum(['PREVIEW', 'PREPARE', 'APPLY_RULES']).default('PREVIEW'), channels: z.array(z.enum(['INSTAGRAM_FEED', 'INSTAGRAM_STORY', 'FACEBOOK', 'X', 'TELEGRAM'])).max(5).optional(), imageRightsConfirmed: z.boolean().optional(), contentRightsConfirmed: z.boolean().optional() }).strict();
function normalizedMediaHost(value: string): string {
  const host = domainToASCII(value.trim().replace(/\.$/, '').toLowerCase());
  if (!host || host.length > 253 || !host.includes('.') || /[\s/:@*]/.test(host) || isIP(host) || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) throw new Error('HOST_INVALID');
  const labels = host.split('.');
  if (labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error('HOST_INVALID');
  const parsed = new URL(`https://${host}`);
  if (parsed.hostname !== host || isIP(parsed.hostname)) throw new Error('HOST_INVALID');
  return host;
}
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(process.env.APP_BASE_URL || req.url).origin; } catch { return false; }
}
function equalsSecret(a: string, b: string): boolean {
  const first = Buffer.from(digest(a), 'hex'); const second = Buffer.from(digest(b), 'hex');
  return timingSafeEqual(first, second);
}
async function identity(req: NextRequest) {
  const token = req.cookies.get(cookieName)?.value;
  if (!token) return null;
  const session = await prisma.session.findUnique({ where: { tokenHash: digest(token) }, include: { user: true } });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active) return null;
  return session.user;
}
async function workspaceFor(userId: string, value: string) {
  return prisma.membership.findFirst({ where: { userId, workspace: { OR: [{ slug: value }, ...(z.string().uuid().safeParse(value).success ? [{ id: value }] : [])] } }, include: { workspace: true } });
}
function localDayStart(timeZone: string): Date {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
  const nominal = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  let guess = nominal;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(formatter.formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    const shown = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    guess += nominal - shown;
  }
  return new Date(guess);
}
async function parse(req: NextRequest, maxBytes = 32768): Promise<unknown> {
  if (!req.body) return null;
  const reader = req.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch { return null; } finally { reader.releaseLock(); }
}
const invalidPasswordHash = passwordHash(randomBytes(32).toString('base64url'), { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
function requestAddress(req: NextRequest): string {
  // Forwarded headers may be forged unless an operator has configured a trusted proxy.
  return process.env.TRUST_PROXY === 'true' ? (req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown') : 'unknown';
}
function validRuntimeConfiguration(): boolean {
  try {
    const base = new URL(process.env.APP_BASE_URL ?? '');
    if (base.username || base.password || base.search || base.hash || base.pathname !== '/') return false;
    const localHttp = base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) && (process.env.NODE_ENV !== 'production' || process.env.ALLOW_INSECURE_LOCALHOST === 'true');
    if (base.protocol !== 'https:' && !localHttp) return false;
    if (process.env.NODE_ENV === 'production') {
      for (const name of ['APP_SECRET', 'TOKEN_ENCRYPTION_KEY', 'MEDIA_SIGNING_KEY', 'BOOTSTRAP_TOKEN']) {
        const value = process.env[name] ?? '';
        if (value.length < 32 || /change.?me|example|replace.?me/i.test(value)) return false;
      }
    }
    return true;
  } catch { return false; }
}
async function route(req: NextRequest, parts: string[]) {
  if (!validRuntimeConfiguration()) return error(503, 'CONFIG_INVALID', 'Sunucu güvenlik yapılandırması eksik veya geçersiz.');
  const method = req.method;
  const path = parts.join('/');
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '')?.[1];
  const device = bearer && secureDeviceRequest(req.url, req.headers.get('x-forwarded-proto')) ? await deviceIdentity(bearer) : null;
  const deviceEntry = method === 'POST' && (path === 'devices/pair' || path === 'devices/refresh');
  if (deviceEntry && !secureDeviceRequest(req.url, req.headers.get('x-forwarded-proto'))) return error(403, 'HTTPS_REQUIRED', 'Cihaz bağlantısı HTTPS gerektirir.');
  if (method !== 'GET' && !deviceEntry && !device && !sameOrigin(req)) return error(403, 'ORIGIN_INVALID', 'İstek kaynağı doğrulanamadı.');
  if (deviceEntry && path === 'devices/pair') {
    const input = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/), label: z.string().trim().min(1).max(100), platform: z.string().trim().min(1).max(40) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Cihaz bilgilerini kontrol edin.');
    return json(await pairDevice(input.data, requestAddress(req)));
  }
  if (deviceEntry && path === 'devices/refresh') {
    const input = z.object({ refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Cihaz oturumu geçersiz.');
    return json(await rotateDevice(input.data.refreshToken));
  }
  if (method === 'POST' && parts.join('/') === 'setup') {
    const input = setupSchema.safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Kurulum bilgilerini kontrol edin.');
    const setupKey = digest(`setup:${requestAddress(req)}`);
    if (await prisma.loginAttempt.count({ where: { keyHash: setupKey, attemptedAt: { gte: new Date(Date.now() - 15 * 60_000) } } }) >= 10) return error(429, 'RATE_LIMIT', 'Çok fazla kurulum denemesi. Daha sonra tekrar deneyin.');
    const secret = process.env.BOOTSTRAP_TOKEN;
    if (!secret || secret.length < 32 || !equalsSecret(input.data.bootstrapToken, secret)) {
      await prisma.loginAttempt.create({ data: { keyHash: setupKey } });
      return error(403, 'SETUP_DENIED', 'Kurulum anahtarı geçersiz.');
    }
    const hashed = await passwordHash(input.data.password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const result = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(78122410)::text`;
      if (await tx.user.count()) return null;
      const workspace = await tx.workspace.upsert({ where: { slug: 'manset-alanya' }, update: {}, create: { slug: 'manset-alanya', displayName: 'Manşet Alanya', allowedArticleHosts: ['www.mansetalanya.com', 'mansetalanya.com'], allowedMediaHosts: [] } });
      if (!await tx.source.findFirst({ where: { workspaceId: workspace.id, siteBase: 'https://www.mansetalanya.com' } })) {
        await tx.source.create({ data: { workspaceId: workspace.id, name: 'Man\u015fet Alanya', siteBase: 'https://www.mansetalanya.com', adapterType: 'tebilisim', rssEnabled: false, manualEnabled: true } });
      }
      const channels = [
        { channel: 'INSTAGRAM_FEED', mode: 'AUTO', textOptions: { maxCaptionCharacters: 2200, includeHeadline: false, includeLink: false, shortening: 'EXTRACTIVE' } },
        { channel: 'INSTAGRAM_STORY', mode: 'ASSISTED_LINK', textOptions: { template: 'classic-screenshot', allowLinklessApi: false } },
        { channel: 'FACEBOOK', mode: 'AUTO', textOptions: { postType: 'LINK', includeHeadline: false, includeLink: true, body: 'ORIGINAL_FULL' } },
        { channel: 'X', mode: 'ASSISTED', textOptions: { body: 'HEADLINE_AND_LINK', uploadImage: false } },
      ] as const;
      for (const channel of channels) await tx.channelConfig.upsert({ where: { workspaceId_channel: { workspaceId: workspace.id, channel: channel.channel } }, update: {}, create: { workspaceId: workspace.id, ...channel, enabled: false, delaySeconds: 60 } });
      const user = await tx.user.create({ data: { email: input.data.email, displayName: input.data.displayName, passwordHash: hashed } });
      await tx.membership.create({ data: { workspaceId: workspace.id, userId: user.id, role: 'OWNER' } });
      return user.id;
    });
    return result ? json({ initialized: true }, 201) : error(409, 'ALREADY_INITIALIZED', 'Kurulum daha önce tamamlandı.');
  }
  if (method === 'GET' && parts.join('/') === 'setup/status') return json({ initialized: (await prisma.user.count()) > 0 });
  if (method === 'POST' && parts.join('/') === 'auth/login') {
    const input = loginSchema.safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'E-posta ve parolanızı kontrol edin.');
    const ip = requestAddress(req);
    const keys = [digest(`ip:${ip}`), digest(`account:${input.data.email}`)];
    const recent = new Date(Date.now() - 15 * 60_000);
    if (await prisma.loginAttempt.count({ where: { keyHash: { in: keys }, attemptedAt: { gte: recent } } }) >= 10) return error(429, 'RATE_LIMIT', 'Çok fazla giriş denemesi. Daha sonra tekrar deneyin.');
    const user = await prisma.user.findUnique({ where: { email: input.data.email } });
    const validPassword = await verifyPassword(user?.passwordHash ?? await invalidPasswordHash, input.data.password).catch(() => false);
    const valid = Boolean(user?.active && validPassword);
    if (!valid || !user) {
      await prisma.loginAttempt.createMany({ data: keys.map(keyHash => ({ keyHash })) });
      return error(401, 'INVALID_CREDENTIALS', 'E-posta veya parola hatalı.');
    }
    const token = randomBytes(32).toString('base64url'); const expiresAt = new Date(Date.now() + 12 * 60 * 60_000);
    await prisma.$transaction([prisma.session.create({ data: { tokenHash: digest(token), userId: user.id, expiresAt } }), prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })]);
    const res = json({ user: { id: user.id, displayName: user.displayName } });
    res.cookies.set(cookieName, token, { httpOnly: true, secure: new URL(process.env.APP_BASE_URL!).protocol === 'https:', sameSite: 'lax', path: '/', expires: expiresAt });
    return res;
  }
  if (method === 'POST' && (path === 'auth/invitations/accept' || path === 'auth/password-reset/consume')) {
    await limitMemberCode(requestAddress(req));
    const code = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
    const password = z.string().min(12).max(1024);
    if (path === 'auth/password-reset/consume') {
      const input = z.object({ code, password }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Kod ve en az 12 karakterli parola gereklidir.');
      return json(await consumeReset(input.data));
    }
    const input = z.object({ code, password: password.optional(), displayName: z.string().trim().min(1).max(100).optional() }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Davet bilgilerini kontrol edin.');
    const sessionUser = await identity(req);
    const result = await acceptInvitation(input.data, sessionUser?.id ?? null, req.cookies.get(cookieName)?.value ?? null);
    const res = json(result); if (sessionUser) res.cookies.delete(cookieName); return res;
  }
  const user = device?.user ?? await identity(req);
  if (!user) return error(401, 'UNAUTHENTICATED', 'Oturum açmanız gerekiyor.');
  if (method === 'GET' && path === 'oauth/meta/callback') {
    if (device) return error(403, 'FORBIDDEN', 'Bağlantı için web oturumu gerekli.');
    const state = req.nextUrl.searchParams.get('state'); const code = req.nextUrl.searchParams.get('code');
    if (!state || !code || state.length > 256 || code.length > 4096) return error(400, 'OAUTH_INVALID', 'Bağlantı yanıtı geçersiz.');
    await completeMetaOAuth(user.id, state, code);
    const response = NextResponse.redirect(new URL('/connections?meta=connected', process.env.APP_BASE_URL));
    response.headers.set('Cache-Control', 'no-store'); response.headers.set('Referrer-Policy', 'no-referrer'); return response;
  }
  if (method === 'POST' && parts.join('/') === 'auth/logout') {
    if (device) { await revokeDevice(user.id, device.workspaceId, device.deviceId); return json({ signedOut: true }); }
    const token = req.cookies.get(cookieName)?.value;
    if (token) await prisma.session.updateMany({ where: { tokenHash: digest(token), userId: user.id }, data: { revokedAt: new Date() } });
    const res = json({ signedOut: true }); res.cookies.delete(cookieName); res.cookies.delete(workspaceCookieName); return res;
  }
  if (method === 'POST' && path === 'me/workspace') {
    if (device) return error(403, 'FORBIDDEN', 'Mobil cihaz yalnız eşleştirildiği çalışma alanını kullanır.');
    const input = z.object({ workspaceId: z.string().uuid() }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Geçerli bir çalışma alanı seçin.');
    const selected = await prisma.membership.findUnique({ where: { workspaceId_userId: { userId: user.id, workspaceId: input.data.workspaceId } } });
    if (!selected) return error(404, 'NOT_FOUND', 'Çalışma alanı bulunamadı.');
    const res = json({ workspaceId: selected.workspaceId });
    res.cookies.set(workspaceCookieName, selected.workspaceId, { httpOnly: true, secure: new URL(process.env.APP_BASE_URL!).protocol === 'https:', sameSite: 'lax', path: '/', maxAge: 12 * 60 * 60 });
    return res;
  }
  if (method === 'GET' && parts.join('/') === 'me') {
    const memberships = await prisma.membership.findMany({ where: { userId: user.id, ...(device ? { workspaceId: device.workspaceId } : {}) }, include: { workspace: true }, orderBy: { workspaceId: 'asc' } });
    const preferred = device ? undefined : req.cookies.get(workspaceCookieName)?.value;
    const workspaces = memberships.map(m => ({ id: m.workspace.id, slug: m.workspace.slug, displayName: m.workspace.displayName, timezone: m.workspace.timezone, role: m.role }));
    const index = workspaces.findIndex(candidate => candidate.id === preferred);
    if (index > 0) workspaces.unshift(...workspaces.splice(index, 1));
    return json({ user: { id: user.id, email: user.email, displayName: user.displayName }, workspaces });
  }
  if (method === 'POST' && path === 'devices/pair-codes') {
    if (device) return error(403, 'FORBIDDEN', 'Yeni cihaz kodu web oturumundan oluşturulmalıdır.');
    const input = z.object({ workspaceId: z.string().uuid() }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Çalışma alanını seçin.');
    return json(await createPairCode(user.id, input.data.workspaceId), 201);
  }
  if (method === 'GET' && path === 'devices') {
    const workspaceId = req.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId || (device && device.workspaceId !== workspaceId)) return error(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
    const membership = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: user.id } } });
    if (!membership) return error(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
    return json(await prisma.device.findMany({ where: { workspaceId, ...(['OWNER', 'ADMIN'].includes(membership.role) && !device ? {} : { userId: user.id }) }, select: { id: true, label: true, platform: true, lastSeenAt: true, revokedAt: true } }));
  }
  if (method === 'DELETE' && parts[0] === 'devices' && parts.length === 2 && z.string().uuid().safeParse(parts[1]).success) {
    const workspaceId = req.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId || (device && device.workspaceId !== workspaceId)) return error(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
    await revokeDevice(user.id, workspaceId, parts[1]!); return json({ revoked: true });
  }
  if (parts[0] !== 'workspaces' || !parts[1]) return error(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
  const membership = await workspaceFor(user.id, parts[1]);
  if (!membership) return error(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
  const workspace = membership.workspace; const w = workspace.id; const endpoint = parts.slice(2).join('/');
  if (device && device.workspaceId !== w) return error(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
  if (method !== 'GET' && membership.role === 'VIEWER') return error(403, 'FORBIDDEN', 'Bu işlem için yetkiniz yok.');
  if (parts[2] === 'articles' && parts[4] === 'spell' && parts.length === 5 && z.string().uuid().safeParse(parts[3]).success) {
    if (method === 'GET') return json(await spellPreview(w, parts[3]!));
    if (method === 'POST') {
      const input = z.object({ confirmed: z.literal(true), jobs: z.array(z.object({ id: z.string().uuid(), revision: z.number().int().positive(), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1).max(4) }).strict().safeParse(await parse(req));
      if (!input.success || new Set(input.data.jobs.map(job => job.id)).size !== input.data.jobs.length) return error(422, 'VALIDATION', 'İncelenen paylaşımları seçip toplu onay verin.');
      return json(await approveSpell(w, parts[3]!, user.id, input.data.jobs));
    }
  }
  if (endpoint === 'settings/meta-app' || endpoint === 'settings/caption-provider') {
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'API bağlantılarını yönetici düzenleyebilir.');
    if (endpoint === 'settings/meta-app') {
      if (method === 'GET') return json(await getMetaAppSettings(user.id, w));
      if (method === 'POST') return json(await saveMetaAppSettings(user.id, w, await parse(req)));
      if (method === 'DELETE') return json(await deleteMetaAppSettings(user.id, w));
    } else {
      if (method === 'GET') return json(await providerSettings(w));
      if (method === 'POST') return json(await saveGeminiProvider(w, user.id, await parse(req)));
      if (method === 'DELETE') return json(await removeGeminiProvider(w, user.id));
    }
  }
  if (endpoint === 'settings/spell') {
    if (method === 'GET') return json(await readSpellSettings(w));
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Spell ayarlarını yönetici değiştirebilir.');
    if (method === 'PATCH') {
      const input = spellSettingsInput.safeParse(await parse(req));
      if (!input.success) return error(422, 'VALIDATION', 'Kaynak izinlerini ve ayarları kontrol edin.');
      return json(await saveSpellSettings(w, user.id, input.data));
    }
  }
  if (method === 'POST' && endpoint === 'settings/spell/webhook-key') {
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Webhook anahtarını yönetici oluşturabilir.');
    return json(await rotateSpellWebhook(w, user.id));
  }
  if (endpoint === 'sharing') {
    const saved = workspace.settings && typeof workspace.settings === 'object' && !Array.isArray(workspace.settings) ? workspace.settings : {};
    if (method === 'GET') {
      const channels = await prisma.channelConfig.findMany({ where: { workspaceId: w }, select: { channel: true, mode: true, enabled: true } });
      const secret = await prisma.secret.findFirst({ where: { workspaceId: w, kind: 'TELEGRAM_CHANNEL' }, orderBy: { updatedAt: 'desc' } });
      let telegramEnabled = false;
      try { if (secret) telegramEnabled = JSON.parse(decryptSecret(secret, `${w}:TELEGRAM_CHANNEL`)).enabled === true; } catch { /* unavailable connection */ }
      const articleId = req.nextUrl.searchParams.get('articleId');
      const events = articleId && z.string().uuid().safeParse(articleId).success ? await prisma.outbox.findMany({ where: { workspaceId: w, entityId: articleId, topic: 'telegram.send' }, take: 1, orderBy: { availableAt: 'desc' } }) : [];
      const sourceArticle = articleId && z.string().uuid().safeParse(articleId).success ? await prisma.article.findFirst({ where: { id: articleId, workspaceId: w }, select: { sourceId: true } }) : null;
      const payload = events[0]?.payload as { status?: string } | undefined;
      return json({ sourceRights: Boolean(sourceArticle && hasSourceRights(workspace.settings, sourceArticle.sourceId)), spellEnabled: Boolean(sourceArticle && spellSourceEnabled(workspace.settings, sourceArticle.sourceId)), channels, whatsappChannelUrl: typeof saved.whatsappChannelUrl === 'string' ? saved.whatsappChannelUrl : '', telegramEnabled, telegramStatus: payload?.status ?? null, paused: workspace.masterPaused, live: workspace.liveEnabled && process.env.ALLOW_LIVE_PUBLISHING === 'true', role: membership.role });
    }
    if (method === 'PATCH') {
      if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kanal adresini yönetici kaydedebilir.');
      const input = z.object({ whatsappChannelUrl: z.string().max(300).refine(value => !value || /^https:\/\/(?:www\.)?whatsapp\.com\/channel\/[A-Za-z0-9_-]+$/.test(value)) }).strict().safeParse(await parse(req));
      if (!input.success) return error(422, 'VALIDATION', 'WhatsApp kanal paylaşım adresini girin: https://whatsapp.com/channel/…');
      const changed = await prisma.workspace.updateMany({ where: { id: w, settingsVersion: workspace.settingsVersion }, data: { settings: { ...saved, whatsappChannelUrl: input.data.whatsappChannelUrl }, settingsVersion: { increment: 1 } } });
      if (!changed.count) return error(409, 'CONFLICT', 'Ayarlar değişti; sayfayı yenileyin.');
      return json({ saved: true });
    }
  }
  if (endpoint === 'connections/telegram') {
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Telegram bağlantısını yalnızca yöneticiler düzenleyebilir.');
    if (method === 'GET') {
      const secret = await prisma.secret.findFirst({ where: { workspaceId: w, kind: 'TELEGRAM_CHANNEL' }, orderBy: { updatedAt: 'desc' } });
      let settings: { chatId: string; enabled: boolean } | null = null;
      try { if (secret) settings = JSON.parse(decryptSecret(secret, `${w}:TELEGRAM_CHANNEL`)); } catch { return error(422, 'TELEGRAM_CONFIG_INVALID', 'Telegram ayarları okunamadı.'); }
      const events = await prisma.outbox.findMany({ where: { workspaceId: w, topic: 'telegram.send' }, select: { entityId: true, payload: true, processedAt: true, availableAt: true }, take: 10, orderBy: { availableAt: 'desc' } });
      return json({ configured: Boolean(settings), chatId: settings?.chatId ?? '', enabled: settings?.enabled ?? false, events: events.map(item => ({ articleId: item.entityId, status: (item.payload as { status?: string }).status, createdAt: item.availableAt, processedAt: item.processedAt })) });
    }
    if (method === 'POST') {
      const input = z.object({ token: z.string().regex(/^\d{5,16}:[A-Za-z0-9_-]{30,100}$/), chatId: z.string().regex(/^(@[A-Za-z][A-Za-z0-9_]{4,31}|-100\d{5,20})$/), enabled: z.boolean() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Bot anahtarını ve kanal kullanıcı adını veya kanal kimliğini kontrol edin.');
      const encrypted = encryptSecret(JSON.stringify(input.data), `${w}:TELEGRAM_CHANNEL`);
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${w}::uuid FOR UPDATE`;
        await tx.secret.deleteMany({ where: { workspaceId: w, kind: 'TELEGRAM_CHANNEL' } });
        await tx.secret.create({ data: { workspaceId: w, kind: 'TELEGRAM_CHANNEL', ...encrypted } });
        await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'TELEGRAM_CONFIGURED', entityType: 'Workspace', entityId: w, safeDetails: { enabled: input.data.enabled }, correlationId: randomBytes(12).toString('hex') } });
      });
      return json({ configured: true, enabled: input.data.enabled });
    }
    if (method === 'DELETE') {
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${w}::uuid FOR UPDATE`;
        await tx.secret.deleteMany({ where: { workspaceId: w, kind: 'TELEGRAM_CHANNEL' } });
        await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'TELEGRAM_DISCONNECTED', entityType: 'Workspace', entityId: w, safeDetails: {}, correlationId: randomBytes(12).toString('hex') } });
      });
      return json({ configured: false });
    }
  }
  if (method === 'POST' && endpoint === 'ownership/transfer') {
    if (device) return error(403, 'FORBIDDEN', 'Sahiplik devri için web oturumu gereklidir.');
    const input = z.object({ userId: z.string().uuid(), confirmed: z.literal(true) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Etkin üye ve açık onay gereklidir.');
    return json(await transferOwnership(w, user.id, input.data.userId));
  }
  if (parts[2] === 'members' || parts[2] === 'invitations') {
    if (device) return error(403, 'FORBIDDEN', 'Üye yönetimi için web oturumu gereklidir.');
    if (method === 'GET' && endpoint === 'members') return json(await listMembers(w, user.id));
    if (method === 'POST' && endpoint === 'invitations') {
      const input = z.object({ email, role: z.enum(['ADMIN', 'EDITOR', 'VIEWER']) }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Davet e-postasını ve rolünü kontrol edin.');
      await limitMemberCode(`issue:${w}:${user.id}`);
      return json(await inviteMember(w, user.id, input.data), 201);
    }
    if (method === 'DELETE' && parts[2] === 'invitations' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) return json(await revokeInvitation(w, user.id, parts[3]!));
    if (parts[2] === 'members' && z.string().uuid().safeParse(parts[3]).success) {
      const target = parts[3]!;
      if (method === 'PATCH' && parts.length === 4) {
        const input = z.object({ role: z.enum(['OWNER', 'ADMIN', 'EDITOR', 'VIEWER']), confirmed: z.literal(true) }).strict().safeParse(await parse(req));
        if (!input.success) return error(400, 'VALIDATION', 'Rol ve açık onay gereklidir.');
        return json(await changeMember(w, user.id, target, input.data.role));
      }
      if (method === 'DELETE' && parts.length === 4) {
        const input = z.object({ confirmed: z.literal(true) }).strict().safeParse(await parse(req));
        if (!input.success) return error(400, 'VALIDATION', 'Üye çıkarma için açık onay gereklidir.');
        return json(await changeMember(w, user.id, target, null));
      }
      if (method === 'POST' && parts.length === 5 && parts[4] === 'reset') {
        const input = z.object({ confirmed: z.literal(true) }).strict().safeParse(await parse(req));
        if (!input.success) return error(400, 'VALIDATION', 'Parola sıfırlaması için açık onay gereklidir.');
        await limitMemberCode(`issue:${w}:${user.id}`);
        return json(await issueReset(w, user.id, target), 201);
      }
    }
    return error(404, 'NOT_FOUND', 'İstenen işlem bulunamadı.');
  }
  if (method === 'GET' && endpoint === 'settings/diagnostics') {
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Tanılama verilerini yalnızca web yöneticileri görebilir.');
    return json(await workspaceDiagnostics(w));
  }
  if (endpoint === 'settings/caption-selector' || endpoint === 'settings/caption-selector/test') {
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Metin seçimi ayarları için web yönetici oturumu gerekir.');
    const config = await loadCaptionProviderConfig(w);
    const settings = captionSettings(workspace.settings);
    const provider = config.provider === 'disabled' ? { provider: config.provider } : { provider: config.provider, model: config.model };
    if (method === 'GET' && endpoint === 'settings/caption-selector') return json({ revision: workspace.settingsVersion, ...settings, ...provider });
    if (method === 'PATCH' && endpoint === 'settings/caption-selector') {
      const input = z.object({ revision: z.number().int().positive(), enabled: z.boolean(), maxDaily: z.number().int().min(1).max(10), acknowledged: z.boolean() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Metin seçimi ayarlarını kontrol edin.');
      const { revision, enabled, maxDaily, acknowledged } = input.data;
      if (enabled && (config.provider === 'disabled' || !acknowledged)) return error(422, 'CAPTION_OPT_IN_REQUIRED', 'Sunucuda sağlayıcıyı hazırlayın ve metin işleme koşullarını onaylayın.');
      const current = workspace.settings && typeof workspace.settings === 'object' && !Array.isArray(workspace.settings) ? workspace.settings : {};
      const next = { enabled, maxDaily };
      const changed = await prisma.$transaction(async tx => {
        const result = await tx.workspace.updateMany({ where: { id: w, settingsVersion: revision }, data: { settings: { ...current, captionSelector: next }, settingsVersion: { increment: 1 } } });
        if (result.count) await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'CAPTION_SELECTOR_UPDATED', entityType: 'Workspace', entityId: w, safeDetails: { ...next, provider: config.provider }, correlationId: randomBytes(12).toString('hex') } });
        return result.count;
      });
      return changed ? json({ revision: revision + 1, ...next, ...provider }) : error(409, 'REVISION_CONFLICT', 'Ayarlar başka bir oturumda değişti.');
    }
    if (method === 'POST' && endpoint === 'settings/caption-selector/test') {
      const input = z.object({ confirmed: z.literal(true) }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Sentetik metinle bağlantı denemesini onaylayın.');
      const selector = makeCaptionSelector(config);
      if (!selector) return error(422, 'CAPTION_PROVIDER_DISABLED', 'Sunucuda izinli bir sağlayıcı etkinleştirin.');
      const result = await withinCaptionBudget(w, settings.maxDaily, undefined, async () => {
        const sample = await selector.select({ budget: 78, requiredIds: [1], sentences: [{ id: 1, text: 'Örnek park yenileme çalışması başladı.' }, { id: 2, text: 'Görevliler çalışma alanını işaretledi.' }, { id: 3, text: 'Deneme verisi eğitim amacıyla hazırlandı.' }] });
        const candidates = sample.sentenceIds;
        if (candidates[0] !== 1 || candidates.length > 2 || (candidates[1] !== undefined && candidates[1] !== 2 && candidates[1] !== 3)) throw new Error('AI_SELECTION_INVALID');
        return true;
      });
      await prisma.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'CAPTION_SELECTOR_TESTED', entityType: 'Workspace', entityId: w, safeDetails: { provider: config.provider, status: result.status }, correlationId: randomBytes(12).toString('hex') } });
      if (result.status === 'DEFERRED') return error(429, 'CAPTION_PROVIDER_BUSY', 'Günlük sınır, geçici durdurma veya devam eden bir bağlantı denemesi var.');
      if (result.status === 'FALLBACK') return error(422, 'CAPTION_PROVIDER_UNAVAILABLE', 'Sağlayıcıdan geçerli seçim alınamadı. Yerel cümle seçimi kullanılabilir.');
      return json({ verified: true, ...provider });
    }
  }
  if (method === 'GET' && endpoint === 'settings/media-hosts') return json({ revision: workspace.settingsVersion, hosts: workspace.allowedMediaHosts });
  if (method === 'PATCH' && endpoint === 'settings/media-hosts') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Medya kaynaklarını yalnızca yönetici değiştirebilir.');
    const input = z.object({ revision: z.number().int().positive(), hosts: z.array(z.string().min(1).max(253)).max(20) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Medya alan adlarını kontrol edin.');
    let hosts: string[];
    try { hosts = [...new Set(input.data.hosts.map(normalizedMediaHost))]; } catch { return error(422, 'HOST_INVALID', 'Yalnız tam, herkese açık alan adları kabul edilir.'); }
    const updated = await prisma.$transaction(async tx => {
      const result = await tx.workspace.updateMany({ where: { id: w, settingsVersion: input.data.revision }, data: { allowedMediaHosts: hosts, settingsVersion: { increment: 1 } } });
      if (result.count) await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'MEDIA_HOSTS_UPDATED', entityType: 'Workspace', entityId: w, safeDetails: { hosts }, correlationId: randomBytes(12).toString('hex') } });
      return result;
    });
    return updated.count ? json({ revision: input.data.revision + 1, hosts }) : error(409, 'REVISION_CONFLICT', 'Ayarlar başka bir oturumda değişti.');
  }
  if (method === 'GET' && endpoint === 'rules') return json(await listRules(w));
  if ((method === 'POST' && endpoint === 'rules') || (method === 'PATCH' && parts[2] === 'rules' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success)) {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kuralları yalnızca yönetici değiştirebilir.');
    const input = RuleInputSchema.extend({ revision: z.number().int().positive() }).safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Kural bilgilerini kontrol edin.');
    const { revision, ...rule } = input.data;
    return json(await saveRule(w, user.id, revision, rule, method === 'PATCH' ? parts[3] : undefined), method === 'POST' ? 201 : 200);
  }
  if (method === 'DELETE' && parts[2] === 'rules' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kuralları yalnızca yönetici değiştirebilir.');
    const input = z.object({ revision: z.number().int().positive() }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Kural sürümü gereklidir.');
    return json(await deleteRule(w, user.id, input.data.revision, parts[3]!));
  }
  if (method === 'GET' && endpoint === 'channels') {
    const settings = workspace.settings && typeof workspace.settings === 'object' && !Array.isArray(workspace.settings) ? workspace.settings : {};
    return json({ revision: workspace.settingsVersion, timezone: workspace.timezone, quietHours: settings.quietHours ?? {}, channels: await prisma.channelConfig.findMany({ where: { workspaceId: w }, orderBy: { channel: 'asc' } }) });
  }
  if (method === 'PATCH' && endpoint === 'channels') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kanal ayarlarını yalnızca yönetici değiştirebilir.');
    const input = z.object({ revision: z.number().int().positive(), channel: z.enum(['X', 'INSTAGRAM_STORY', 'INSTAGRAM_FEED', 'FACEBOOK']), enabled: z.boolean(), delaySeconds: z.number().int().min(0).max(3600), mode: z.enum(['AUTO', 'APPROVAL', 'MANUAL_ASSISTED', 'ASSISTED', 'ASSISTED_LINK']).optional(), accountId: z.string().uuid().nullable().optional(), postType: z.enum(['PHOTO', 'LINK']).optional(), maxDaily: z.number().int().min(1).max(1000).nullable().optional(), quietHours: quietHoursSchema.optional() }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Kanal ayarlarını kontrol edin.');
    const fallbackMode = input.data.channel === 'X' ? 'ASSISTED' : input.data.channel === 'INSTAGRAM_STORY' ? 'ASSISTED_LINK' : 'MANUAL_ASSISTED';
    const chosenMode = input.data.mode ?? fallbackMode;
    const allowedModes = input.data.channel === 'X' ? ['ASSISTED'] : input.data.channel === 'INSTAGRAM_STORY' ? ['ASSISTED_LINK'] : input.data.channel === 'INSTAGRAM_FEED' ? ['AUTO', 'APPROVAL', 'MANUAL_ASSISTED', 'ASSISTED'] : ['AUTO', 'APPROVAL', 'MANUAL_ASSISTED'];
    if (!allowedModes.includes(chosenMode) || (input.data.channel === 'X' && input.data.accountId) || (input.data.postType && input.data.channel !== 'FACEBOOK')) return error(422, 'MODE_UNSUPPORTED', 'Bu kanal için seçilen mod, biçim veya hesap desteklenmiyor.');
    const result = await prisma.$transaction(async tx => {
      const updated = await tx.workspace.updateMany({ where: { id: w, settingsVersion: input.data.revision }, data: { settingsVersion: { increment: 1 } } });
      if (!updated.count) return null;
      const existing = await tx.channelConfig.findUniqueOrThrow({ where: { workspaceId_channel: { workspaceId: w, channel: input.data.channel } } });
      const currentWorkspace = await tx.workspace.findUniqueOrThrow({ where: { id: w } });
      const oldSettings = currentWorkspace.settings && typeof currentWorkspace.settings === 'object' && !Array.isArray(currentWorkspace.settings) ? currentWorkspace.settings : {};
      const oldQuiet = oldSettings.quietHours && typeof oldSettings.quietHours === 'object' && !Array.isArray(oldSettings.quietHours) ? oldSettings.quietHours : {};
      const quietChanged = input.data.quietHours !== undefined && JSON.stringify(oldQuiet[input.data.channel]) !== JSON.stringify(input.data.quietHours);
      const limitChanged = input.data.maxDaily !== undefined && input.data.maxDaily !== existing.maxDaily;
      if (quietChanged) await tx.workspace.update({ where: { id: w }, data: { settings: { ...oldSettings, quietHours: { ...oldQuiet, [input.data.channel]: input.data.quietHours! } } } });
      const oldOptions = existing.textOptions && typeof existing.textOptions === 'object' && !Array.isArray(existing.textOptions) ? existing.textOptions : {};
      const oldPostType = oldOptions.postType === 'LINK' ? 'LINK' : 'PHOTO';
      const postType = input.data.postType ?? oldPostType;
      if (input.data.enabled && input.data.channel === 'FACEBOOK' && postType === 'LINK' && chosenMode === 'MANUAL_ASSISTED') throw new JobManagementError(422, 'MODE_UNSUPPORTED', 'Bağlantı kartı için editör onaylı API yayını seçin.');
      const accountId = input.data.accountId === undefined ? existing.accountId : input.data.accountId;
      if (accountId && !await tx.socialAccount.findFirst({ where: { id: accountId, workspaceId: w } })) throw new JobManagementError(422, 'ACCOUNT_NOT_READY', 'Seçilen hesap bulunamadı.');
      if (input.data.enabled && ['AUTO', 'APPROVAL'].includes(chosenMode)) {
        const account = accountId ? await tx.socialAccount.findFirst({ where: { id: accountId, workspaceId: w, provider: 'META', health: 'CONNECTED' } }) : null;
        const required = input.data.channel === 'FACEBOOK' ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] : ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement'];
        const correctType = input.data.channel === 'FACEBOOK' ? account?.accountType === 'FB_PAGE' : account?.accountType === 'IG_BUSINESS' || account?.accountType === 'IG_CREATOR';
        const secret = account?.encryptedTokenRef ? await tx.secret.findFirst({ where: { id: account.encryptedTokenRef, workspaceId: w } }) : null;
        if (!account || !correctType || !account.verifiedAt || !secret || (account.tokenExpiresAt && account.tokenExpiresAt <= new Date()) || required.some(scope => !account.scopes.includes(scope))) throw new JobManagementError(422, 'ACCOUNT_NOT_READY', 'Seçilen Meta hesabı veya izinleri doğrulanamadı.');
      }
      const mode = input.data.enabled ? chosenMode : 'OFF';
      const formatChanged = input.data.channel === 'FACEBOOK' && postType !== oldPostType;
      const config = await tx.channelConfig.update({ where: { workspaceId_channel: { workspaceId: w, channel: input.data.channel } }, data: { enabled: input.data.enabled, mode, accountId, delaySeconds: input.data.delaySeconds, ...(input.data.maxDaily !== undefined ? { maxDaily: input.data.maxDaily } : {}), ...(formatChanged ? { textOptions: { ...oldOptions, postType } } : {}) } });
      if (quietChanged || limitChanged) await tx.publishJob.updateMany({ where: { workspaceId: w, channel: input.data.channel, state: { in: ['SCHEDULED', 'RETRY'] }, lastErrorCode: { in: ['QUIET_HOURS', 'DAILY_LIMIT'] } }, data: { runAt: new Date(), revision: { increment: 1 }, lastErrorCode: null, lastErrorSummary: null } });
      if (existing.mode !== mode || existing.accountId !== accountId || formatChanged || !input.data.enabled) await tx.publishJob.updateMany({ where: { workspaceId: w, channel: input.data.channel, state: { in: ['PREPARING', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY', 'RETRY'] } }, data: { state: 'REVIEW', approvedAt: null, approvedBy: null, revision: { increment: 1 }, lastErrorCode: 'CHANNEL_CHANGED', lastErrorSummary: 'Kanal ayarı değişti. İşi yeniden inceleyin.' } });
      await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'CHANNEL_UPDATED', entityType: 'ChannelConfig', entityId: config.id, safeDetails: { channel: input.data.channel, enabled: input.data.enabled, mode, accountId, delaySeconds: input.data.delaySeconds, maxDaily: config.maxDaily, ...(input.data.quietHours ? { quietHours: input.data.quietHours } : {}), ...(input.data.channel === 'FACEBOOK' ? { postType } : {}) }, correlationId: randomBytes(12).toString('hex') } });
      return config;
    });
    return result ? json({ revision: input.data.revision + 1, channel: result }) : error(409, 'REVISION_CONFLICT', 'Ayarlar başka bir oturumda değişti.');
  }
  if (method === 'GET' && endpoint === 'automation/activation-check') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Yayın ayarlarını yalnızca yönetici görebilir.');
    return json(await activationChecklist(w));
  }
  if (method === 'POST' && endpoint === 'automation/activate') {
    if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Canlı yayını yalnızca web oturumundaki yönetici değiştirebilir.');
    const input = z.object({ jobId: z.string().uuid(), revision: z.number().int().positive(), confirmed: z.literal(true) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Bir yayın işi seçin ve etkinleştirmeyi onaylayın.');
    return json(await activateLive(w, user.id, input.data.jobId, input.data.revision));
  }
  if (method === 'POST' && endpoint === 'automation/deactivate') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Canlı yayını yalnızca yönetici değiştirebilir.');
    const input = z.object({ reason: z.string().trim().min(1).max(500) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'İşlem gerekçesi gereklidir.');
    return json(await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${w}::uuid FOR UPDATE`;
      const inFlight = await tx.publishJob.count({ where: { workspaceId: w, state: 'PUBLISHING' } });
      await tx.workspace.update({ where: { id: w }, data: { liveEnabled: false, settingsVersion: { increment: 1 } } });
      await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'LIVE_DEACTIVATED', entityType: 'Workspace', entityId: w, safeDetails: { reason: input.data.reason, inFlight }, correlationId: randomBytes(12).toString('hex') } });
      return { liveEnabled: false, inFlight };
    }));
  }
  if (method === 'POST' && (endpoint === 'automation/pause' || endpoint === 'automation/resume')) {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Otomasyonu yalnızca yönetici değiştirebilir.');
    const pausing = endpoint.endsWith('/pause');
    const input = pausing ? z.object({ reason: z.string().trim().min(1).max(500) }).strict().safeParse(await parse(req)) : z.object({ confirmed: z.literal(true) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'İşlem onayı veya gerekçesi gerekli.');
    const result = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${w}::uuid FOR UPDATE`;
      const inFlight = await tx.publishJob.count({ where: { workspaceId: w, state: 'PUBLISHING' } });
      let stale = 0;
      if (!pausing) stale = (await tx.publishJob.updateMany({ where: { workspaceId: w, state: { in: ['SCHEDULED', 'QUEUED', 'READY'] }, runAt: { lt: new Date(Date.now() - 86400000) } }, data: { state: 'REVIEW', revision: { increment: 1 }, lastErrorCode: 'STALE_REVIEW', lastErrorSummary: 'Eski iş yeniden incelenmeli.' } })).count;
      await tx.workspace.update({ where: { id: w }, data: { masterPaused: pausing, settingsVersion: { increment: 1 } } });
      await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: pausing ? 'AUTOMATION_PAUSED' : 'AUTOMATION_RESUMED', entityType: 'Workspace', entityId: w, safeDetails: pausing && 'reason' in input.data ? { reason: input.data.reason } : { stale }, correlationId: randomBytes(12).toString('hex') } });
      return { masterPaused: pausing, inFlight, staleReview: stale };
    });
    return json(result);
  }
  if (method === 'GET' && endpoint === 'connections') return json(await prisma.socialAccount.findMany({ where: { workspaceId: w }, select: { id: true, name: true, accountType: true, externalId: true, health: true, scopes: true, verifiedAt: true } }));
  if (method === 'POST' && endpoint === 'connections/meta/start') { if (device) return error(403, 'FORBIDDEN', 'Bağlantı için web oturumu gerekli.'); return json(await startMetaOAuth(user.id, w)); }
  if (method === 'GET' && endpoint === 'connections/meta/pages') { if (device) return error(403, 'FORBIDDEN', 'Bağlantı için web oturumu gerekli.'); return json(await listMetaPages(user.id, w)); }
  if (method === 'POST' && endpoint === 'connections/meta/select') {
    if (device) return error(403, 'FORBIDDEN', 'Bağlantı için web oturumu gerekli.');
    const input = z.object({ pageId: z.string().regex(/^\d+$/).max(100) }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'Sayfa seçimi geçersiz.');
    return json(await selectMetaPage(user.id, w, input.data.pageId));
  }
  if (method === 'DELETE' && parts[2] === 'connections' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) {
    if (device) return error(403, 'FORBIDDEN', 'Bağlantı için web oturumu gerekli.');
    return json(await disconnectMetaAccount(user.id, w, parts[3]!));
  }
  if (method === 'GET' && (endpoint === 'analytics' || endpoint === 'analytics/export')) {
    const params = z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() }).strict().safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!params.success) return error(400, 'VALIDATION', 'Tarih aralığını kontrol edin.');
    const to = params.data.to ? new Date(params.data.to) : new Date();
    const from = params.data.from ? new Date(params.data.from) : new Date(to.getTime() - 30 * 86400000);
    if (from >= to || to.getTime() - from.getTime() > 366 * 86400000) return error(400, 'VALIDATION', 'Tarih aralığı en fazla 366 gün olabilir.');
    if (endpoint === 'analytics/export') {
      const csv = analyticsCsv(await getAnalytics(w, workspace.timezone, from, to));
      await prisma.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'ANALYTICS_CSV_EXPORTED', entityType: 'Workspace', entityId: w, safeDetails: { from: from.toISOString(), to: to.toISOString(), provenance: 'internal' }, correlationId: randomBytes(12).toString('hex') } });
      return downloadCsv(csv, 'presspell-analiz.csv');
    }
    const [report, traffic] = await Promise.all([getAnalytics(w, workspace.timezone, from, to), listTrafficRows(w, from, to, workspace.timezone)]);
    return json({ ...report, traffic, trafficAvailable: traffic.rows.length > 0 });
  }
  if (method === 'POST' && endpoint === 'analytics/import') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Trafik raporunu yalnızca yönetici içe aktarabilir.');
    const input = z.object({ csv: z.string().min(1).max(128 * 1024) }).strict().safeParse(await parse(req, 800 * 1024));
    if (!input.success) return error(400, 'VALIDATION', 'CSV dosyası gerekli.');
    return json(await importTrafficReport(w, user.id, input.data.csv));
  }
  if (method === 'GET' && endpoint === 'audit') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Denetim geçmişini yalnızca yönetici görebilir.');
    const params = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().uuid().optional(), action: z.string().trim().min(1).max(100).optional() }).strict().safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!params.success) return error(400, 'VALIDATION', 'Denetim filtresini kontrol edin.');
    const result = await getAudit(w, params.data.limit, params.data.cursor, params.data.action);
    return json(result.data, 200, { nextCursor: result.nextCursor });
  }
  if (method === 'GET' && endpoint === 'audit/export') {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Denetim geçmişini yalnızca yönetici dışa aktarabilir.');
    const params = z.object({ action: z.string().trim().min(1).max(100).optional() }).strict().safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!params.success) return error(400, 'VALIDATION', 'Denetim filtresini kontrol edin.');
    const until = new Date();
    const since = new Date(until.getTime() - 30 * 86400000);
    const csv = await auditCsv(w, since, until, params.data.action);
    await prisma.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'AUDIT_CSV_EXPORTED', entityType: 'Workspace', entityId: w, safeDetails: { from: since.toISOString(), to: until.toISOString(), actionFilterApplied: Boolean(params.data.action) }, correlationId: randomBytes(12).toString('hex') } });
    return downloadCsv(csv, 'presspell-denetim.csv');
  }
  if (method === 'GET' && endpoint === 'dashboard') {
    const today = localDayStart(workspace.timezone);
    const [detectedToday, apiPublishedToday, manualConfirmedToday, pending, errors, sourceCount, feed, worker] = await Promise.all([
      prisma.article.count({ where: { workspaceId: w, firstSeenAt: { gte: today } } }),
      prisma.publishJob.count({ where: { workspaceId: w, state: 'PUBLISHED', updatedAt: { gte: today } } }),
      prisma.publishJob.count({ where: { workspaceId: w, state: 'MANUAL_CONFIRMED', updatedAt: { gte: today } } }),
      prisma.publishJob.count({ where: { workspaceId: w, state: { in: ['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'PUBLISHING', 'READY', 'OPENED', 'RETRY', 'PAUSED'] } } }),
      prisma.publishJob.count({ where: { workspaceId: w, state: { in: ['FAILED', 'UNKNOWN'] } } }),
      prisma.source.count({ where: { workspaceId: w } }), prisma.feed.findFirst({ where: { workspaceId: w, lastPollAt: { not: null } }, orderBy: { lastPollAt: 'desc' } }),
      readWorkerHealth(),
    ]);
    return json({ detectedToday, apiPublishedToday, manualConfirmedToday, pending, errors, sourceCount, latestFeedCheck: feed?.lastPollAt ?? null, masterPaused: workspace.masterPaused, liveEnabled: workspace.liveEnabled, worker });
  }
  if (method === 'GET' && endpoint === 'inbox') {
    const [items, unreadNotifications] = await Promise.all([
      prisma.publishJob.findMany({ where: { workspaceId: w, state: { in: ['READY', 'OPENED', 'APPROVAL', 'REVIEW'] } }, include: { article: true, articleVersion: true, asset: true }, orderBy: { runAt: 'asc' }, take: 100 }),
      prisma.notification.count({ where: { workspaceId: w, userId: user.id, readAt: null } }),
    ]);
    return json(items.map(({ asset, article, articleVersion, ...item }) => ({ ...item, title: articleVersion.title, snapshotHash: jobSnapshotHash({ ...item, asset, article, articleVersion }) })), 200, { unreadNotifications });
  }
  if (method === 'GET' && endpoint === 'notifications') {
    const params = z.object({ cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }).strict().safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!params.success) return error(400, 'VALIDATION', 'Bildirim sayfasını kontrol edin.');
    const scope = { workspaceId: w, userId: user.id };
    const anchor = params.data.cursor ? await prisma.notification.findFirst({ where: { ...scope, id: params.data.cursor }, select: { id: true, createdAt: true } }) : null;
    if (params.data.cursor && !anchor) return error(400, 'INVALID_CURSOR', 'Bildirim sayfası bulunamadı.');
    const [rows, unread] = await Promise.all([
      prisma.notification.findMany({ where: { ...scope, ...(anchor ? { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] } : {}) }, select: { id: true, jobId: true, type: true, title: true, safeBody: true, createdAt: true, readAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: params.data.limit + 1 }),
      prisma.notification.count({ where: { ...scope, readAt: null } }),
    ]);
    const items = rows.slice(0, params.data.limit);
    return json({ items, unread, nextCursor: rows.length > params.data.limit ? items[items.length - 1]?.id ?? null : null });
  }
  if (method === 'POST' && endpoint === 'notifications/read-all') {
    const readAt = new Date();
    const changed = await prisma.notification.updateMany({ where: { workspaceId: w, userId: user.id, readAt: null, createdAt: { lte: readAt } }, data: { readAt } });
    return json({ changed: changed.count });
  }
  if (method === 'POST' && parts[2] === 'notifications' && parts.length === 5 && parts[4] === 'read' && z.string().uuid().safeParse(parts[3]).success) {
    const scope = { id: parts[3]!, workspaceId: w, userId: user.id };
    const changed = await prisma.notification.updateMany({ where: { ...scope, readAt: null }, data: { readAt: new Date() } });
    if (!changed.count && !await prisma.notification.findFirst({ where: scope, select: { id: true } })) return error(404, 'NOT_FOUND', 'Bildirim bulunamadı.');
    return json({ read: true });
  }
  if (method === 'GET' && endpoint === 'sources') return json(await prisma.source.findMany({ where: { workspaceId: w }, include: { feeds: true }, orderBy: { name: 'asc' } }));
  if (parts[2] === 'sources' && parts[3] && z.string().uuid().safeParse(parts[3]).success) {
    const source = await prisma.source.findFirst({ where: { id: parts[3]!, workspaceId: w } });
    if (!source) return error(404, 'NOT_FOUND', 'Kaynak bulunamadı.');
    if (method === 'PATCH' && parts.length === 4) {
      if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kaynak ayarlarını yalnızca yönetici değiştirebilir.');
      const input = z.object({ rssEnabled: z.boolean().optional(), manualEnabled: z.boolean().optional(), intervalSeconds: z.number().int().min(30).max(600).optional(), revision: z.number().int().positive() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Kaynak ayarlarını kontrol edin.');
      if (input.data.rssEnabled && !await prisma.feed.count({ where: { sourceId: source.id, workspaceId: w, active: true, verifiedAt: { not: null } } })) return error(422, 'NO_VERIFIED_FEED', 'Önce doğrulanmış bir RSS kaynağını etkinleştirin.');
      const { revision, ...changes } = input.data;
      const result = await prisma.$transaction(async tx => {
        const updated = await tx.source.updateMany({ where: { id: source.id, workspaceId: w, revision }, data: { ...changes, revision: { increment: 1 } } });
        if (updated.count) await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'SOURCE_UPDATED', entityType: 'Source', entityId: source.id, safeDetails: changes, correlationId: randomBytes(12).toString('hex') } });
        return updated;
      });
      if (!result.count) return error(409, 'REVISION_CONFLICT', 'Kaynak ayarları başka bir oturumda değişti.');
      return json(await prisma.source.findUnique({ where: { id: source.id }, include: { feeds: true } }));
    }
    if (method === 'POST' && parts[4] === 'discover' && parts.length === 5) {
      if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kaynak keşfini yalnızca yönetici başlatabilir.');
      if (source.adapterType !== 'tebilisim') return error(422, 'DISCOVERY_UNSUPPORTED', 'Bu kaynak için keşif adresi tanımlı değil.');
      try {
        const discoveryUrl = new URL('/rss-baglantilari', source.siteBase).toString();
        const urls = await discoverFeeds(discoveryUrl, workspace.allowedArticleHosts);
        return json({ candidates: urls.map(url => ({ url, verified: true })) });
      } catch { return error(422, 'DISCOVERY_FAILED', 'RSS keşfi tamamlanamadı; kaynağın erişimini kontrol edin.'); }
    }
    if (method === 'POST' && parts[4] === 'test' && parts.length === 5) {
      if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Haber ayrıştırmasını yalnız web yöneticisi test edebilir.');
      const input = z.object({ url: z.string().url().max(4096), selectorProfile: z.unknown().optional() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Bir haber bağlantısı girin.');
      const profile = selectorProfile(input.data.selectorProfile ?? source.selectorProfile);
      return json(sourcePreview(await inspectSource(source, workspace.allowedArticleHosts, input.data.url, profile)));
    }
    if (method === 'PATCH' && parts[4] === 'selectors' && parts.length === 5) {
      if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'Kaynak seçicilerini yalnız web yöneticisi değiştirebilir.');
      const input = z.object({ url: z.string().url().max(4096), revision: z.number().int().positive(), selectorProfile: z.unknown() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Örnek bağlantıyı ve kaynak sürümünü kontrol edin.');
      if (input.data.revision !== source.revision) return error(409, 'REVISION_CONFLICT', 'Kaynak ayarları değişti; yeniden yükleyin.');
      const profile = selectorProfile(input.data.selectorProfile);
      const preview = await inspectSource(source, workspace.allowedArticleHosts, input.data.url, profile);
      return json(await saveSelectors(w, user.id, source.id, input.data.revision, profile, preview));
    }
    if (method === 'POST' && parts[4] === 'poll' && parts.length === 5) {
      if (device || !['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'RSS taramasını yalnız web yöneticisi başlatabilir.');
      if (!source.rssEnabled || source.state !== 'ACTIVE') return error(422, 'RSS_DISABLED', 'Önce bu kaynakta RSS izlemeyi açın.');
      const now = new Date();
      const result = await prisma.$transaction(async tx => {
        const changed = await tx.feed.updateMany({ where: {
          workspaceId: w, sourceId: source.id, active: true, verifiedAt: { not: null }, source: { rssEnabled: true, state: 'ACTIVE' },
          AND: [
            { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }] },
            { OR: [{ lastPollAt: null }, { lastPollAt: { lte: new Date(now.getTime() - 30_000) } }] },
            { OR: [{ failures: 0 }, { nextPollAt: null }, { nextPollAt: { lte: now } }] },
            { OR: [{ nextPollAt: null }, { nextPollAt: { gt: now } }] },
          ],
        }, data: { nextPollAt: now } });
        if (changed.count) await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'FEEDS_POLL_REQUESTED', entityType: 'Source', entityId: source.id, safeDetails: { count: changed.count }, correlationId: randomBytes(12).toString('hex') } });
        return changed.count;
      });
      if (!result) return error(409, 'POLL_UNAVAILABLE', 'RSS taraması zaten sırada veya kaynak yeniden deneme zamanını bekliyor.');
      return json({ feeds: result }, 202);
    }
    if (parts[4] === 'feeds' && parts.length === 5) {
      if (method === 'GET') return json(await prisma.feed.findMany({ where: { sourceId: source.id, workspaceId: w } }));
      if (method === 'POST') {
        if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'RSS kaynaklarını yalnızca yönetici değiştirebilir.');
        const input = z.object({ url: z.string().url().max(4096) }).strict().safeParse(await parse(req));
        if (!input.success) return error(400, 'VALIDATION', 'RSS bağlantısını kontrol edin.');
        let url: string;
        try { url = normalizeUrl(input.data.url); } catch { return error(422, 'URL_INVALID', 'RSS bağlantısı geçersiz.'); }
        if (!allowedHost(new URL(url).hostname, workspace.allowedArticleHosts)) return error(422, 'HOST_NOT_ALLOWED', 'Bu kaynağa izin verilmiyor.');
        let verifiedUrl: string;
        try {
          const response = await safeFetch(url, { allowedHosts: workspace.allowedArticleHosts, maxBytes: 5 * 1024 * 1024 });
          if (response.status !== 200) throw new Error('FEED_HTTP');
          if (!/(?:application|text)\/(?:rss\+xml|atom\+xml|xml)/i.test(String(response.headers['content-type'] ?? ''))) throw new Error('FEED_CONTENT_TYPE');
          parseFeed(response.body.toString('utf8'), response.url);
          verifiedUrl = response.url;
        } catch { return error(422, 'FEED_INVALID', 'RSS kaynağı doğrulanamadı. Adresi ve erişilebilirliği kontrol edin.'); }
        const feed = await prisma.$transaction(async tx => {
            const value = await tx.feed.upsert({ where: { sourceId_url: { sourceId: source.id, url: verifiedUrl } }, update: { verifiedAt: new Date() }, create: { workspaceId: w, sourceId: source.id, url: verifiedUrl, verifiedAt: new Date(), active: false } });
            await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'FEED_VERIFIED', entityType: 'Feed', entityId: value.id, safeDetails: {}, correlationId: randomBytes(12).toString('hex') } });
            return value;
          });
        return json(feed, 201);
      }
    }
  }
  if (method === 'PATCH' && parts[2] === 'feeds' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) {
    if (!['OWNER', 'ADMIN'].includes(membership.role)) return error(403, 'FORBIDDEN', 'RSS kaynaklarını yalnızca yönetici değiştirebilir.');
    const input = z.object({ active: z.boolean(), revision: z.number().int().positive() }).strict().safeParse(await parse(req));
    if (!input.success) return error(400, 'VALIDATION', 'RSS ayarlarını kontrol edin.');
    const feed = await prisma.feed.findFirst({ where: { id: parts[3]!, workspaceId: w } });
    if (!feed) return error(404, 'NOT_FOUND', 'RSS kaynağı bulunamadı.');
    if (input.data.active && !feed.verifiedAt) return error(422, 'FEED_UNVERIFIED', 'RSS kaynağı önce doğrulanmalıdır.');
    const updated = await prisma.$transaction(async tx => {
      const result = await tx.feed.updateMany({ where: { id: feed.id, workspaceId: w, revision: input.data.revision }, data: { active: input.data.active, revision: { increment: 1 }, ...(input.data.active ? { nextPollAt: new Date() } : {}) } });
      if (result.count) await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'FEED_UPDATED', entityType: 'Feed', entityId: feed.id, safeDetails: { active: input.data.active }, correlationId: randomBytes(12).toString('hex') } });
      return result;
    });
    if (!updated.count) return error(409, 'REVISION_CONFLICT', 'RSS kaynağı başka bir oturumda değişti.');
    return json(await prisma.feed.findUnique({ where: { id: feed.id } }));
  }
  if (method === 'GET' && parts[2] === 'assets' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) {
    const asset = await prisma.mediaAsset.findFirst({ where: { id: parts[3]!, workspaceId: w, OR: [{ kind: 'STORY_MP4', mime: 'video/mp4' }, { kind: 'FEED_JPEG', mime: 'image/jpeg' }, { kind: 'STORY_PNG', mime: 'image/png' }] } });
    if (!asset) return error(404, 'NOT_FOUND', 'Medya bulunamadı.');
    const bytes = await verifiedAssetBytes(asset);
    return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': asset.mime, 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (parts[2] === 'jobs' && parts[3] && z.string().uuid().safeParse(parts[3]).success && parts.length === 5) {
    if (method === 'GET' && parts[4] === 'edits') return json(await listDraftEdits(w, parts[3]));
    if (method === 'PATCH' && parts[4] === 'draft') {
      const input = z.object({ revision: z.number().int().positive(), caption: z.string().max(60000).optional(), runAt: z.string().datetime({ offset: true }).optional(), reason: z.string().trim().max(500).optional() }).strict().refine(value => value.caption !== undefined || value.runAt !== undefined).safeParse(await parse(req, 512 * 1024));
      if (!input.success) return error(400, 'VALIDATION', 'Taslak veya zamanlama bilgilerini kontrol edin.');
      return json(await updateDraft(w, user.id, parts[3], input.data));
    }
  }
  if (method === 'GET' && parts[2] === 'jobs' && parts.length === 6 && parts[4] === 'corrections' && z.string().uuid().safeParse(parts[3]).success && z.string().uuid().safeParse(parts[5]).success) return json(await correctionStatus(w, parts[3]!, parts[5]!));
  if (method === 'POST' && parts[2] === 'jobs' && parts[3] && z.string().uuid().safeParse(parts[3]).success) {
    const jobId = parts[3];
    if (parts.length === 5 && parts[4] === 'corrections') {
      const input = z.object({ revision: z.number().int().positive(), articleVersionId: z.string().uuid(), reason: z.string().trim().min(1).max(500), confirmed: z.literal(true), imageRightsConfirmed: z.boolean().optional(), contentRightsConfirmed: z.boolean().optional() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Düzeltme sürümünü, gerekçesini ve onayını kontrol edin.');
      return json(await requestCorrection(w, user.id, jobId, input.data), 202);
    }
    if (parts.length === 5 && ['cancel', 'retry', 'resolve'].includes(parts[4] ?? '')) {
      const reason = z.string().trim().min(1).max(500);
      const schema = parts[4] === 'cancel' ? z.object({ revision: z.number().int().positive(), reason }).strict()
        : parts[4] === 'retry' ? z.object({ revision: z.number().int().positive(), reason, correctable: z.literal(true) }).strict()
        : z.object({ revision: z.number().int().positive(), reason, evidence: z.string().trim().min(1).max(1000), confirmed: z.literal(true), resolution: z.enum(['PUBLISHED', 'NOT_PUBLISHED']), externalPostId: z.string().max(100).optional(), externalPermalink: z.string().url().max(1000).optional() }).strict();
      const input = schema.safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'İşlem bilgilerini kontrol edin.');
      const operation = { ...input.data, type: parts[4]!.toUpperCase() } as Parameters<typeof manageJob>[4];
      return json(await manageJob(w, user.id, membership.role, jobId, operation));
    }
    if (parts.length === 5 && parts[4] === 'approve') {
      const input = z.object({ revision: z.number().int().positive(), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/), decision: z.enum(['APPROVE', 'REJECT']), reason: z.string().trim().max(500).optional() }).strict().safeParse(await parse(req));
      if (!input.success) return error(400, 'VALIDATION', 'Onay bilgilerini kontrol edin.');
      return json(await approveJob(w, user.id, jobId, input.data));
    }
    if (parts.length === 6 && parts[4] === 'handoff' && parts[5] === 'open') return json(await openHandoff(w, user.id, jobId));
    if (parts.length === 6 && parts[4] === 'handoff' && parts[5] === 'confirm') {
      const key = req.headers.get('idempotency-key');
      const input = z.object({ published: z.boolean() }).strict().safeParse(await parse(req));
      if (!input.success || !key || key.length < 8 || key.length > 128) return error(400, 'VALIDATION', 'Onay ve işlem anahtarı gerekli.');
      return json(await confirmHandoff(w, user.id, jobId, key, input.data.published));
    }
  }
  if (method === 'GET' && endpoint === 'articles') {
    const cursor = req.nextUrl.searchParams.get('cursor');
    const limit = Math.min(Math.max(Math.trunc(Number(req.nextUrl.searchParams.get('limit'))) || 25, 1), 100);
    const summary = { id: true, title: true, category: true, qualityStatus: true, leadImageUrl: true } as const;
    const items = await prisma.article.findMany({ where: { workspaceId: w }, include: { versions: { select: summary, orderBy: { revision: 'desc' }, take: 1 } }, orderBy: [{ firstSeenAt: 'desc' }, { id: 'desc' }], take: limit + 1, ...(cursor && z.string().uuid().safeParse(cursor).success ? { cursor: { id: cursor }, skip: 1 } : {}) });
    const page = items.slice(0, limit);
    const previousIds = page.flatMap(article => article.currentVersionId && article.currentVersionId !== article.versions[0]?.id ? [article.currentVersionId] : []);
    const reverted = previousIds.length ? await prisma.articleVersion.findMany({ where: { workspaceId: w, id: { in: previousIds } }, select: { ...summary, articleId: true } }) : [];
    const currentById = new Map(reverted.map(value => [value.id, value]));
    const data = page.map(article => {
      const current = article.currentVersionId ? currentById.get(article.currentVersionId) : undefined;
      return current?.articleId === article.id ? { ...article, versions: [current] } : article;
    });
    return json(data, 200, { nextCursor: items.length > limit ? page[page.length - 1]?.id : null });
  }
  if (method === 'GET' && parts[2] === 'articles' && parts[4] === 'thumbnail' && parts.length === 5 && z.string().uuid().safeParse(parts[3]).success) {
    const article = await prisma.article.findFirst({ where: { id: parts[3]!, workspaceId: w }, select: { currentVersionId: true } });
    const version = article?.currentVersionId ? await prisma.articleVersion.findFirst({ where: { id: article.currentVersionId, articleId: parts[3]!, workspaceId: w }, select: { leadImageUrl: true } }) : null;
    if (!version?.leadImageUrl) return error(404, 'MEDIA_MISSING', 'Haber görseli bulunamadı.');
    try {
      const image = await safeFetch(version.leadImageUrl, { allowedHosts: [...workspace.allowedArticleHosts, ...workspace.allowedMediaHosts], maxBytes: 5 * 1024 * 1024, timeoutMs: 8000, headers: { accept: 'image/jpeg,image/png,image/webp' } });
      const b = image.body;
      const mime = b.length >= 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png' : b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
      if (image.status !== 200 || !mime || String(image.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() !== mime) throw new Error('INVALID_IMAGE');
      return new Response(new Uint8Array(b), { headers: { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch { return error(404, 'MEDIA_UNAVAILABLE', 'Haber görseli alınamadı.'); }
  }
  if (method === 'GET' && parts[2] === 'articles' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) {
    const item = await prisma.article.findFirst({ where: { workspaceId: w, id: parts[3]! }, include: { versions: { orderBy: { revision: 'desc' } }, jobs: { orderBy: { createdAt: 'desc' } }, aliases: true } });
    return item ? json(item) : error(404, 'NOT_FOUND', 'Haber bulunamadı.');
  }
  if (method === 'GET' && parts[2] === 'jobs' && parts.length === 4 && z.string().uuid().safeParse(parts[3]).success) {
    const item = await prisma.publishJob.findFirst({ where: { workspaceId: w, id: parts[3]! }, include: { attempts: { orderBy: { sequence: 'asc' } }, handoff: true, article: true, articleVersion: true, asset: true } });
    if (!item) return error(404, 'NOT_FOUND', 'İş bulunamadı.');
    const config = await prisma.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId: w, channel: item.channel } } });
    const eligible = correctionEligibility(item, config);
    const priorRequest = eligible ? await prisma.outbox.findUnique({ where: { eventKey: `correction:${w}:${item.articleId}:${item.channel}:${item.accountKey}:${eligible.articleVersionId}` } }) : null;
    const priorPayload = priorRequest?.payload as Record<string, unknown> | undefined;
    const correction = eligible ? { ...eligible, ...(priorRequest?.entityId === item.id && (priorPayload?.status === 'QUEUED' || priorPayload?.status === 'READY') ? { requestId: priorRequest.id } : {}) } : null;
    const { asset, article, articleVersion, ...data } = item;
    return json({ ...data, articleVersion, snapshotHash: jobSnapshotHash(item), ...(correction ? { correction } : {}), ...(asset ? { media: { url: `/api/v1/workspaces/${w}/assets/${asset.id}`, mime: asset.mime, sha256: asset.sha256, size: Number(asset.bytes) } } : {}) });
  }
  if (method === 'GET' && endpoint === 'jobs') {
    const cursor = req.nextUrl.searchParams.get('cursor'); const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get('limit')) || 25, 1), 100);
    const items = await prisma.publishJob.findMany({ where: { workspaceId: w }, include: { articleVersion: { select: { title: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1, ...(cursor && z.string().uuid().safeParse(cursor).success ? { cursor: { id: cursor }, skip: 1 } : {}) });
    const more = items.length > limit; const data = items.slice(0, limit); return json(data, 200, { nextCursor: more ? data[data.length - 1]?.id : null });
  }
  if (method === 'POST' && endpoint === 'articles/import') {
    const input = importSchema.safeParse(await parse(req));
    const key = req.headers.get('idempotency-key');
    if (!input.success || !key || key.length > 128 || key.length < 8) return error(400, 'VALIDATION', 'En fazla 20 geçerli URL ve Idempotency-Key gereklidir.');
    if (input.data.action === 'PREPARE' && !input.data.channels?.length) return error(422, 'PREPARATION_UNAVAILABLE', 'Hazırlanacak en az bir kanal seçin.');
    const source = await prisma.source.findFirst({ where: { workspaceId: w, manualEnabled: true } });
    if (!source) return error(422, 'MANUAL_DISABLED', 'Manuel haber kaynağı etkin değil.');
    let urls: string[];
    try { urls = [...new Set(input.data.urls.map(url => normalizeUrl(url)))]; } catch { return error(422, 'URL_INVALID', 'Haber bağlantılarından biri geçersiz.'); }
    if (urls.some(url => !allowedHost(new URL(url).hostname, workspace.allowedArticleHosts))) return error(422, 'HOST_NOT_ALLOWED', 'Bu haber kaynağına izin verilmiyor.');
    const sourceHost = new URL(source.siteBase).hostname.replace(/^www\./, '');
    const standingRights = hasSourceRights(workspace.settings, source.id) && urls.every(url => new URL(url).hostname.replace(/^www\./, '') === sourceHost);
    const payloadHash = digest(JSON.stringify({ ...input.data, urls }));
    const scope = { workspaceId: w, userId: user.id, endpoint, key };
    const existing = await prisma.idempotencyRecord.findUnique({ where: { workspaceId_userId_endpoint_key: scope } });
    if (existing) return existing.payloadHash === payloadHash ? json(existing.response, 202) : error(409, 'IDEMPOTENCY_CONFLICT', 'Bu işlem anahtarı farklı içerikle kullanılmış.');
    if (input.data.action === 'PREPARE') {
      const selectedChannels = (input.data.channels ?? []).filter((channel): channel is 'INSTAGRAM_FEED' | 'INSTAGRAM_STORY' | 'FACEBOOK' | 'X' => channel !== 'TELEGRAM');
      const configs = await prisma.channelConfig.findMany({ where: { workspaceId: w, channel: { in: selectedChannels }, enabled: true }, select: { channel: true, textOptions: true } });
      if (new Set(configs.map(config => config.channel)).size !== new Set(selectedChannels).size) return error(422, 'CHANNEL_DISABLED', 'Seçilen kanalları önce otomasyon ayarlarında etkinleştirin.');
      if (input.data.channels?.includes('TELEGRAM')) {
        const telegram = await prisma.secret.findFirst({ where: { workspaceId: w, kind: 'TELEGRAM_CHANNEL' }, orderBy: { updatedAt: 'desc' } });
        let enabled = false;
        try { if (telegram) enabled = JSON.parse(decryptSecret(telegram, `${w}:TELEGRAM_CHANNEL`)).enabled === true; } catch { /* invalid setup */ }
        if (!enabled) return error(422, 'CHANNEL_DISABLED', 'Telegram bağlantısını etkinleştirin.');
      }
      const isLink = (config: (typeof configs)[number]) => config.channel === 'FACEBOOK' && config.textOptions && typeof config.textOptions === 'object' && !Array.isArray(config.textOptions) && config.textOptions.postType === 'LINK';
      if (configs.some(isLink) && input.data.contentRightsConfirmed !== true && !standingRights) return error(422, 'CONTENT_RIGHTS_REQUIRED', 'Bağlantı kartı için haber metninin kullanım hakkını onaylayın.');
      if (configs.some(config => config.channel !== 'X' && !isLink(config)) && input.data.imageRightsConfirmed !== true && !standingRights) return error(422, 'IMAGE_RIGHTS_REQUIRED', 'Görselin kullanım hakkını onaylamanız gerekir.');
    }
    const receipt = { queued: urls.length, urls };
    try {
      await prisma.$transaction(async tx => {
        await tx.idempotencyRecord.create({ data: { ...scope, payloadHash, response: receipt, expiresAt: new Date(Date.now() + 24 * 60 * 60_000) } });
        const distribution = { action: input.data.action, channels: input.data.channels ?? [], imageRightsConfirmed: standingRights || input.data.imageRightsConfirmed === true, contentRightsConfirmed: standingRights || input.data.contentRightsConfirmed === true };
        for (const url of urls) await tx.outbox.create({ data: { workspaceId: w, eventKey: digest(`${w}:${user.id}:${key}:${url}`), topic: 'article.fetch', entityId: source.id, payload: { url, sourceId: source.id, ...distribution } } });
        await tx.auditEvent.create({ data: { workspaceId: w, actorId: user.id, actorType: 'USER', action: 'ARTICLE_IMPORT_REQUESTED', entityType: 'Source', entityId: source.id, safeDetails: { count: urls.length, ...distribution }, correlationId: randomBytes(12).toString('hex') } });
      });
    } catch (cause) {
      // Concurrent submissions with the same key must observe the committed receipt.
      const raced = await prisma.idempotencyRecord.findUnique({ where: { workspaceId_userId_endpoint_key: scope } });
      if (raced) return raced.payloadHash === payloadHash ? json(raced.response, 202) : error(409, 'IDEMPOTENCY_CONFLICT', 'Bu işlem anahtarı farklı içerikle kullanılmış.');
      throw cause;
    }
    return json(receipt, 202);
  }
  return error(404, 'NOT_FOUND', 'İstenen işlem bulunamadı.');
}
async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  try { return await route(req, (await ctx.params).path); }
  catch (cause) { if (cause instanceof MetaAppSettingsError || cause instanceof CaptionProviderSettingsError || cause instanceof SpellSettingsError || cause instanceof DeviceAuthError || cause instanceof JobActionError || cause instanceof JobManagementError || cause instanceof DraftError || cause instanceof RuleActionError || cause instanceof SourceInspectionError || cause instanceof MediaAssetError || cause instanceof MetaConnectionError || cause instanceof ReportingError || cause instanceof ActivationError || cause instanceof MemberError) return error(cause.status, cause.code, cause.message); console.error('API failure', cause instanceof Error ? cause.name : 'unknown'); return error(503, 'SERVICE_UNAVAILABLE', 'İşlem şu anda tamamlanamadı. Tekrar deneyin.'); }
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
