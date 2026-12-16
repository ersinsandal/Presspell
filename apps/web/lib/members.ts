import { createHash, randomBytes } from 'node:crypto';
import { argon2id, hash as passwordHash } from 'argon2';
import { prisma, type Prisma } from '@presspell/db';

type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
export class MemberError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const forbidden = () => new MemberError(403, 'FORBIDDEN', 'Bu işlem için yetkiniz yok.');
const invalid = () => new MemberError(401, 'CODE_INVALID', 'Kod geçersiz, kullanılmış veya süresi dolmuş.');
async function lockWorkspace(tx: Prisma.TransactionClient, workspaceId: string) { await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`; }
async function actorRole(tx: Prisma.TransactionClient, workspaceId: string, actorId: string) {
  return tx.membership.findFirst({ where: { workspaceId, userId: actorId, user: { active: true } } });
}
async function audit(tx: Prisma.TransactionClient, workspaceId: string, actorId: string | null, action: string, entityId: string, safeDetails: Prisma.InputJsonObject = {}) {
  await tx.auditEvent.create({ data: { workspaceId, actorId, actorType: 'USER', action, entityType: 'Membership', entityId, safeDetails, correlationId: secret() } });
}
async function revokeAccess(tx: Prisma.TransactionClient, userId: string, workspaceId?: string) {
  const now = new Date();
  await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
  await tx.device.updateMany({ where: { userId, ...(workspaceId ? { workspaceId } : {}), revokedAt: null }, data: { revokedAt: now } });
  await tx.devicePairCode.updateMany({ where: { userId, ...(workspaceId ? { workspaceId } : {}), consumedAt: null }, data: { consumedAt: now } });
}
/** Independent committed rate increment; rejected attempts cannot roll it back. */
export async function limitMemberCode(address: string) {
  const key = hash(`member-code:${address}`); const now = new Date();
  const allowed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${parseInt(key.slice(0, 7), 16)})::text`;
    if (await tx.loginAttempt.count({ where: { keyHash: key, attemptedAt: { gte: new Date(now.getTime() - 15 * 60_000) } } }) >= 20) return false;
    await tx.loginAttempt.create({ data: { keyHash: key } }); return true;
  });
  if (!allowed) throw new MemberError(429, 'RATE_LIMIT', 'Çok fazla deneme yapıldı; daha sonra tekrar deneyin.');
}
export async function listMembers(workspaceId: string, actorId: string) {
  const actor = await prisma.membership.findFirst({ where: { workspaceId, userId: actorId, user: { active: true } } });
  if (!actor || !['OWNER', 'ADMIN'].includes(actor.role)) throw forbidden();
  const [members, invitations] = await Promise.all([
    prisma.membership.findMany({ where: { workspaceId }, include: { user: { select: { id: true, email: true, displayName: true, active: true } } }, orderBy: { user: { email: 'asc' } } }),
    prisma.membershipToken.findMany({ where: { workspaceId, purpose: 'INVITE', consumedAt: null, expiresAt: { gt: new Date() } }, select: { id: true, email: true, role: true, expiresAt: true }, orderBy: { createdAt: 'desc' } }),
  ]);
  return { members: members.map(m => ({ userId: m.user.id, email: m.user.email, displayName: m.user.displayName, active: m.user.active, role: m.role })), invitations };
}
export async function inviteMember(workspaceId: string, actorId: string, input: { email: string; role: 'ADMIN' | 'EDITOR' | 'VIEWER' }) {
  const code = secret(), expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
  await prisma.$transaction(async tx => {
    await lockWorkspace(tx, workspaceId);
    if ((await actorRole(tx, workspaceId, actorId))?.role !== 'OWNER') throw forbidden();
    const existing = await tx.membership.findFirst({ where: { workspaceId, user: { email: input.email } } });
    if (existing) throw new MemberError(409, 'ALREADY_MEMBER', 'Bu kişi zaten çalışma alanında.');
    await tx.membershipToken.updateMany({ where: { workspaceId, purpose: 'INVITE', email: input.email, consumedAt: null }, data: { consumedAt: new Date() } });
    const token = await tx.membershipToken.create({ data: { workspaceId, issuerId: actorId, purpose: 'INVITE', email: input.email, role: input.role, tokenHash: hash(code), expiresAt } });
    await audit(tx, workspaceId, actorId, 'MEMBER_INVITED', token.id, { role: input.role });
  });
  return { code, expiresAt: expiresAt.toISOString() };
}
export async function revokeInvitation(workspaceId: string, actorId: string, tokenId: string) {
  return prisma.$transaction(async tx => {
    await lockWorkspace(tx, workspaceId);
    if ((await actorRole(tx, workspaceId, actorId))?.role !== 'OWNER') throw forbidden();
    const changed = await tx.membershipToken.updateMany({ where: { id: tokenId, workspaceId, purpose: 'INVITE', consumedAt: null }, data: { consumedAt: new Date() } });
    if (!changed.count) throw new MemberError(404, 'NOT_FOUND', 'Davet bulunamadı.');
    await audit(tx, workspaceId, actorId, 'MEMBER_INVITATION_REVOKED', tokenId); return { revoked: true };
  });
}
export async function changeMember(workspaceId: string, actorId: string, targetId: string, role: Role | null) {
  return prisma.$transaction(async tx => {
    await lockWorkspace(tx, workspaceId);
    const actor = await actorRole(tx, workspaceId, actorId);
    const target = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: targetId } }, include: { user: true } });
    if (!actor || !target) throw new MemberError(404, 'NOT_FOUND', 'Üye bulunamadı.');
    if (actor.role !== 'OWNER' && !(actor.role === 'ADMIN' && ['EDITOR', 'VIEWER'].includes(target.role) && (role === null || ['EDITOR', 'VIEWER'].includes(role)))) throw forbidden();
    if (target.role === 'OWNER' && role !== 'OWNER' && target.user.active) {
      const owners = await tx.membership.count({ where: { workspaceId, role: 'OWNER', user: { active: true } } });
      if (owners <= 1) throw new MemberError(409, 'LAST_OWNER', 'Son etkin sahip kaldırılamaz veya rolü değiştirilemez.');
    }
    if (role === target.role) return { changed: false };
    if (target.role === 'OWNER' && role !== 'OWNER') await tx.membershipToken.updateMany({ where: { workspaceId, issuerId: targetId, consumedAt: null }, data: { consumedAt: new Date() } });
    if (role === null) await tx.membership.delete({ where: { workspaceId_userId: { workspaceId, userId: targetId } } });
    else await tx.membership.update({ where: { workspaceId_userId: { workspaceId, userId: targetId } }, data: { role } });
    await revokeAccess(tx, targetId, workspaceId);
    await audit(tx, workspaceId, actorId, role === null ? 'MEMBER_REMOVED' : 'MEMBER_ROLE_CHANGED', targetId, { oldRole: target.role, newRole: role });
    return { changed: true };
  });
}
export async function transferOwnership(workspaceId: string, actorId: string, targetId: string) {
  return prisma.$transaction(async tx => {
    await lockWorkspace(tx, workspaceId);
    if ((await actorRole(tx, workspaceId, actorId))?.role !== 'OWNER') throw forbidden();
    if (targetId === actorId) throw new MemberError(422, 'TRANSFER_INVALID', 'Sahipliği başka bir etkin üyeye devredin.');
    const target = await tx.membership.findFirst({ where: { workspaceId, userId: targetId, user: { active: true } } });
    if (!target) throw new MemberError(404, 'NOT_FOUND', 'Etkin üye bulunamadı.');
    await tx.membership.update({ where: { workspaceId_userId: { workspaceId, userId: targetId } }, data: { role: 'OWNER' } });
    await tx.membership.update({ where: { workspaceId_userId: { workspaceId, userId: actorId } }, data: { role: 'ADMIN' } });
    await tx.membershipToken.updateMany({ where: { workspaceId, issuerId: actorId, consumedAt: null }, data: { consumedAt: new Date() } });
    await revokeAccess(tx, targetId, workspaceId);
    await revokeAccess(tx, actorId, workspaceId);
    await audit(tx, workspaceId, actorId, 'OWNERSHIP_TRANSFERRED', targetId, { previousTargetRole: target.role });
    return { transferred: true };
  });
}
export async function issueReset(workspaceId: string, actorId: string, targetId: string) {
  const code = secret(), expiresAt = new Date(Date.now() + 30 * 60_000);
  await prisma.$transaction(async tx => {
    await lockWorkspace(tx, workspaceId);
    if ((await actorRole(tx, workspaceId, actorId))?.role !== 'OWNER') throw forbidden();
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${targetId}::uuid FOR UPDATE`;
    const target = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: targetId } }, include: { user: true } });
    if (!target || !target.user.active) throw new MemberError(404, 'NOT_FOUND', 'Üye bulunamadı.');
    if (await tx.membership.count({ where: { userId: targetId, workspaceId: { not: workspaceId } } })) throw new MemberError(409, 'SHARED_ACCOUNT', 'Başka çalışma alanlarına da bağlı hesap için parola sıfırlaması yapılamaz.');
    await tx.membershipToken.updateMany({ where: { targetUserId: targetId, purpose: 'RESET', consumedAt: null }, data: { consumedAt: new Date() } });
    const token = await tx.membershipToken.create({ data: { workspaceId, issuerId: actorId, targetUserId: targetId, purpose: 'RESET', email: target.user.email, tokenHash: hash(code), expiresAt } });
    await audit(tx, workspaceId, actorId, 'MEMBER_PASSWORD_RESET_ISSUED', targetId, { tokenId: token.id });
  });
  return { code, expiresAt: expiresAt.toISOString() };
}

export async function acceptInvitation(input: { code: string; displayName?: string; password?: string }, actorId: string | null, sessionToken: string | null) {
  const candidate = await prisma.membershipToken.findUnique({ where: { tokenHash: hash(input.code) } });
  if (!candidate || candidate.purpose !== 'INVITE') throw invalid();
  const hashed = input.password ? await passwordHash(input.password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }) : null;
  await prisma.$transaction(async tx => {
    await lockWorkspace(tx, candidate.workspaceId);
    await tx.$queryRaw`SELECT id FROM "MembershipToken" WHERE id = ${candidate.id}::uuid FOR UPDATE`;
    const token = await tx.membershipToken.findUnique({ where: { id: candidate.id } });
    const now = new Date();
    if (!token || token.purpose !== 'INVITE' || token.consumedAt || token.expiresAt <= now || !token.role || token.role === 'OWNER' || (await actorRole(tx, token.workspaceId, token.issuerId))?.role !== 'OWNER') throw invalid();
    const emailLock = parseInt(hash(`membership-email:${token.email}`).slice(0, 7), 16);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${emailLock})::text`;
    let user = await tx.user.findUnique({ where: { email: token.email } });
    if (user) {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id}::uuid FOR UPDATE`;
      const session = sessionToken ? await tx.session.findUnique({ where: { tokenHash: hash(sessionToken) } }) : null;
      if (!user.active || user.id !== actorId || !session || session.userId !== user.id || session.revokedAt || session.expiresAt <= now) throw new MemberError(401, 'SIGN_IN_REQUIRED', 'Bu e-posta için mevcut hesabınızla giriş yapıp daveti tekrar kullanın.');
    } else {
      if (actorId) throw new MemberError(409, 'SIGN_OUT_REQUIRED', 'Yeni hesap davetini kabul etmeden önce mevcut oturumdan çıkın.');
      if (!hashed || !input.displayName?.trim()) throw new MemberError(422, 'ACCOUNT_DETAILS_REQUIRED', 'Yeni hesap için ad ve en az 12 karakterli parola girin.');
      user = await tx.user.create({ data: { email: token.email, displayName: input.displayName.trim(), passwordHash: hashed } });
    }
    if (await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: token.workspaceId, userId: user.id } } })) throw new MemberError(409, 'ALREADY_MEMBER', 'Bu kişi zaten çalışma alanında.');
    const used = await tx.membershipToken.updateMany({ where: { id: token.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (!used.count) throw invalid();
    await tx.membership.create({ data: { workspaceId: token.workspaceId, userId: user.id, role: token.role } });
    if (actorId === user.id) await revokeAccess(tx, user.id, token.workspaceId);
    await audit(tx, token.workspaceId, user.id, 'MEMBER_INVITATION_ACCEPTED', user.id, { role: token.role });
  });
  return { accepted: true };
}

export async function consumeReset(input: { code: string; password: string }) {
  const candidate = await prisma.membershipToken.findUnique({ where: { tokenHash: hash(input.code) } });
  if (!candidate || candidate.purpose !== 'RESET' || !candidate.targetUserId) throw invalid();
  const hashed = await passwordHash(input.password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await prisma.$transaction(async tx => {
    await lockWorkspace(tx, candidate.workspaceId);
    await tx.$queryRaw`SELECT id FROM "MembershipToken" WHERE id = ${candidate.id}::uuid FOR UPDATE`;
    const token = await tx.membershipToken.findUnique({ where: { id: candidate.id } });
    const now = new Date();
    if (!token || token.purpose !== 'RESET' || token.consumedAt || token.expiresAt <= now || !token.targetUserId || (await actorRole(tx, token.workspaceId, token.issuerId))?.role !== 'OWNER') throw invalid();
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${token.targetUserId}::uuid FOR UPDATE`;
    const target = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: token.workspaceId, userId: token.targetUserId } }, include: { user: true } });
    if (!target || !target.user.active || target.user.email !== token.email || await tx.membership.count({ where: { userId: token.targetUserId, workspaceId: { not: token.workspaceId } } })) throw invalid();
    const used = await tx.membershipToken.updateMany({ where: { id: token.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (!used.count) throw invalid();
    await tx.user.update({ where: { id: token.targetUserId }, data: { passwordHash: hashed } });
    await revokeAccess(tx, token.targetUserId);
    await tx.membershipToken.updateMany({ where: { targetUserId: token.targetUserId, purpose: 'RESET', consumedAt: null }, data: { consumedAt: now } });
    await audit(tx, token.workspaceId, token.targetUserId, 'MEMBER_PASSWORD_RESET_COMPLETED', token.targetUserId);
  });
  return { reset: true };
}
