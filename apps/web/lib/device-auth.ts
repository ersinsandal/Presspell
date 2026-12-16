import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '@presspell/db';

const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const accessExpiry = () => new Date(Date.now() + 15 * 60_000);
const refreshExpiry = () => new Date(Date.now() + 30 * 24 * 60 * 60_000);

export class DeviceAuthError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/** Forwarded protocol is accepted only when the operator explicitly trusts the proxy. */
export function secureDeviceRequest(url: string, forwardedProtocol: string | null): boolean {
  try {
    // Next's request URL can be derived from forwarded headers. Require an explicitly
    // trusted TLS terminator that strips client-supplied forwarding headers.
    return process.env.TRUST_PROXY === 'true' && new URL(process.env.APP_BASE_URL || '').protocol === 'https:' && forwardedProtocol?.split(',')[0]?.trim() === 'https' && !!new URL(url).host;
  } catch { return false; }
}

/** Called only after the cookie session and mutation Origin have been verified. */
export async function createPairCode(userId: string, workspaceId: string) {
  const code = secret(); const expiresAt = new Date(Date.now() + 5 * 60_000);
  const rateHash = hash(`device-code:${workspaceId}:${userId}`);
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${parseInt(rateHash.slice(0, 7), 16)})::text`;
    const membership = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, include: { user: true } });
    if (!membership || !membership.user.active || membership.role === 'VIEWER') return 'forbidden' as const;
    const attempts = await tx.loginAttempt.count({ where: { keyHash: rateHash, attemptedAt: { gte: new Date(Date.now() - 15 * 60_000) } } });
    if (attempts >= 10) return 'limited' as const;
    await tx.loginAttempt.create({ data: { keyHash: rateHash } });
    const pair = await tx.devicePairCode.create({ data: { userId, workspaceId, codeHash: hash(code), expiresAt } });
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'DEVICE_PAIR_CODE_CREATED', entityType: 'DevicePairCode', entityId: pair.id, correlationId: secret() } });
    return 'ok' as const;
  });
  if (result === 'forbidden') throw new DeviceAuthError(403, 'FORBIDDEN', 'Cihaz eşleştirme yetkiniz yok.');
  if (result === 'limited') throw new DeviceAuthError(429, 'RATE_LIMIT', 'Çok fazla kod oluşturuldu. Daha sonra tekrar deneyin.');
  return { code, expiresAt: expiresAt.toISOString() };
}

/** Code consumption and device creation share one transaction, so a code cannot be reused. */
export async function pairDevice(input: { code: string; label: string; platform: string }, address: string) {
  const codeHash = hash(input.code); const rateHash = hash(`device-pair:${address}`);
  const accessToken = secret(); const refreshToken = secret(); const now = new Date();
  const result = await prisma.$transaction(async tx => {
    // Serialize the per-address rate counter even when multiple requests arrive together.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${parseInt(rateHash.slice(0, 7), 16)})::text`;
    const attempts = await tx.loginAttempt.count({ where: { keyHash: rateHash, attemptedAt: { gte: new Date(now.getTime() - 15 * 60_000) } } });
    if (attempts >= 10) return { kind: 'limited' as const };
    await tx.loginAttempt.create({ data: { keyHash: rateHash } });
    const pair = await tx.devicePairCode.findUnique({ where: { codeHash } });
    if (!pair || pair.consumedAt || pair.expiresAt <= now) return { kind: 'invalid' as const };
    const membership = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: pair.workspaceId, userId: pair.userId } }, include: { user: true } });
    if (!membership || !membership.user.active || membership.role === 'VIEWER') return { kind: 'invalid' as const };
    const consumed = await tx.devicePairCode.updateMany({ where: { id: pair.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (consumed.count !== 1) return { kind: 'invalid' as const };
    const device = await tx.device.create({ data: { userId: pair.userId, workspaceId: pair.workspaceId, label: input.label, platform: input.platform, refreshHash: hash(refreshToken), refreshExpiresAt: refreshExpiry(), lastSeenAt: now } });
    await tx.deviceAccessToken.create({ data: { deviceId: device.id, tokenHash: hash(accessToken), expiresAt: accessExpiry() } });
    await tx.auditEvent.create({ data: { workspaceId: pair.workspaceId, actorId: pair.userId, actorType: 'USER', action: 'DEVICE_PAIRED', entityType: 'Device', entityId: device.id, correlationId: secret() } });
    return { kind: 'ok' as const, deviceId: device.id, workspaceId: pair.workspaceId };
  });
  if (result.kind === 'limited') throw new DeviceAuthError(429, 'RATE_LIMIT', 'Çok fazla eşleştirme denemesi. Daha sonra tekrar deneyin.');
  if (result.kind === 'invalid') throw new DeviceAuthError(401, 'PAIR_CODE_INVALID', 'Eşleştirme kodu geçersiz veya süresi dolmuş.');
  return { accessToken, refreshToken, deviceId: result.deviceId, workspaceId: result.workspaceId };
}

/** Rotation is serialized on the device row. Reuse of a rotated token revokes the device. */
export async function rotateDevice(refreshToken: string) {
  const oldHash = hash(refreshToken); const nextRefresh = secret(); const nextAccess = secret(); const now = new Date();
  const result = await prisma.$transaction(async tx => {
    const current = await tx.device.findUnique({ where: { refreshHash: oldHash } });
    const history = current ? null : await tx.deviceRefreshHistory.findUnique({ where: { tokenHash: oldHash } });
    const id = current?.id ?? history?.deviceId;
    if (!id) return { kind: 'invalid' as const };
    await tx.$queryRaw`SELECT id FROM "Device" WHERE id = ${id}::uuid FOR UPDATE`;
    const device = await tx.device.findUnique({ where: { id }, include: { user: true } });
    if (!device || device.revokedAt) return { kind: 'invalid' as const };
    if (device.refreshHash !== oldHash) {
      await tx.device.update({ where: { id }, data: { revokedAt: now } });
      await tx.auditEvent.create({ data: { workspaceId: device.workspaceId, actorId: device.userId, actorType: 'DEVICE', action: 'DEVICE_REFRESH_REUSE_REVOKED', entityType: 'Device', entityId: id, correlationId: secret() } });
      return { kind: 'reuse' as const };
    }
    const membership = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: device.workspaceId, userId: device.userId } } });
    if (!device.user.active || !membership || membership.role === 'VIEWER' || device.refreshExpiresAt <= now) return { kind: 'invalid' as const };
    await tx.deviceRefreshHistory.create({ data: { tokenHash: oldHash, deviceId: id } });
    await tx.device.update({ where: { id }, data: { refreshHash: hash(nextRefresh), refreshExpiresAt: refreshExpiry(), lastSeenAt: now } });
    await tx.deviceAccessToken.deleteMany({ where: { deviceId: id, expiresAt: { lte: now } } });
    await tx.deviceAccessToken.create({ data: { deviceId: id, tokenHash: hash(nextAccess), expiresAt: accessExpiry() } });
    return { kind: 'ok' as const };
  });
  if (result.kind !== 'ok') throw new DeviceAuthError(401, result.kind === 'reuse' ? 'TOKEN_REUSE' : 'INVALID_TOKEN', 'Cihaz oturumu geçersiz; yeniden eşleştirin.');
  return { accessToken: nextAccess, refreshToken: nextRefresh };
}

/** Every bearer request rechecks expiry, device revocation, user and tenant membership. */
export async function deviceIdentity(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const record = await prisma.deviceAccessToken.findUnique({ where: { tokenHash: hash(token) }, include: { device: { include: { user: true } } } });
  const device = record?.device;
  if (!record || record.expiresAt <= new Date() || !device || device.revokedAt || !device.user.active || device.refreshExpiresAt <= new Date()) return null;
  const membership = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: device.workspaceId, userId: device.userId } } });
  if (!membership || membership.role === 'VIEWER') return null;
  return { user: device.user, deviceId: device.id, workspaceId: device.workspaceId };
}

export async function revokeDevice(actorId: string, workspaceId: string, deviceId: string) {
  const membership = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actorId } } });
  const device = await prisma.device.findFirst({ where: { id: deviceId, workspaceId } });
  if (!membership || !device || (device.userId !== actorId && !['OWNER', 'ADMIN'].includes(membership.role))) throw new DeviceAuthError(404, 'NOT_FOUND', 'Cihaz bulunamadı.');
  await prisma.$transaction(async tx => {
    await tx.device.update({ where: { id: device.id }, data: { revokedAt: new Date() } });
    await tx.auditEvent.create({ data: { workspaceId, actorId, actorType: 'USER', action: 'DEVICE_REVOKED', entityType: 'Device', entityId: deviceId, correlationId: secret() } });
  });
}
