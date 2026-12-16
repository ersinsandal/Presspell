import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { verify } from 'argon2';
import { prisma } from '@presspell/db';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/v1/[...path]/route';
import { acceptInvitation, changeMember, consumeReset, inviteMember, issueReset, listMembers, MemberError, revokeInvitation, transferOwnership } from '../lib/members';

const enabled = process.env.PRESSPELL_INTEGRATION_DB === '1';
if (enabled) {
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/presspell_integration_20261208') throw new Error('Tests require the isolated local presspell_integration_20261208 database.');
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const errCode = async (promise: Promise<unknown>) => promise.then(() => 'OK', error => error instanceof MemberError ? error.code : Promise.reject(error));

describe.skipIf(!enabled)('workspace membership and one-time access codes', () => {
  const workspaceId = randomUUID(); const otherWorkspaceId = randomUUID();
  const ownerId = randomUUID(), adminId = randomUUID(), editorId = randomUUID();
  const initialUsers = [ownerId, adminId, editorId]; const unique = randomUUID();
  let invitedId = '', apiInvitedId = '';
  beforeAll(async () => {
    await prisma.workspace.createMany({ data: [workspaceId, otherWorkspaceId].map(id => ({ id, slug: `members-${id}`, displayName: 'Sentetik çalışma alanı', allowedArticleHosts: [], allowedMediaHosts: [] })) });
    await prisma.user.createMany({ data: initialUsers.map(id => ({ id, email: `${id}@example.invalid`, displayName: 'Sentetik kullanıcı', passwordHash: 'test-placeholder' })) });
    await prisma.membership.createMany({ data: [{ workspaceId, userId: ownerId, role: 'OWNER' }, { workspaceId, userId: adminId, role: 'ADMIN' }, { workspaceId, userId: editorId, role: 'EDITOR' }] });
  });
  afterAll(async () => {
    const users = [...initialUsers, ...(invitedId ? [invitedId] : []), ...(apiInvitedId ? [apiInvitedId] : [])];
    await prisma.auditEvent.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.membershipToken.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.devicePairCode.deleteMany({ where: { userId: { in: users } } });
    await prisma.device.deleteMany({ where: { userId: { in: users } } });
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.membership.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.$disconnect();
  });
  it('enforces role boundaries and the last active owner', async () => {
    expect((await listMembers(workspaceId, ownerId)).members).toHaveLength(3);
    expect(await errCode(listMembers(workspaceId, editorId))).toBe('FORBIDDEN');
    expect(await errCode(inviteMember(workspaceId, adminId, { email: `invite-${unique}@example.invalid`, role: 'EDITOR' }))).toBe('FORBIDDEN');
    expect(await errCode(changeMember(workspaceId, adminId, ownerId, 'VIEWER'))).toBe('FORBIDDEN');
    expect(await errCode(changeMember(workspaceId, adminId, editorId, 'ADMIN'))).toBe('FORBIDDEN');
    expect(await errCode(changeMember(workspaceId, ownerId, ownerId, 'EDITOR'))).toBe('LAST_OWNER');
    expect((await changeMember(workspaceId, adminId, editorId, 'VIEWER')).changed).toBe(true);
    expect((await changeMember(workspaceId, adminId, editorId, 'EDITOR')).changed).toBe(true);
  });
  it('enforces session and origin boundaries on the real API and accepts a new invitation', async () => {
    process.env.APP_BASE_URL = 'http://localhost:3000';
    const session = randomUUID();
    await prisma.session.create({ data: { userId: ownerId, tokenHash: digest(session), expiresAt: new Date(Date.now() + 60000) } });
    const call = (path: string[], method: 'GET' | 'POST', body?: unknown, withOrigin = true, authenticated = true) => {
      const req = new NextRequest(`http://localhost:3000/api/v1/${path.join('/')}`, { method, headers: { ...(withOrigin ? { origin: 'http://localhost:3000' } : {}), ...(authenticated ? { cookie: `presspell_session=${session}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return (method === 'GET' ? GET : POST)(req, { params: Promise.resolve({ path }) });
    };
    const invitePath = ['workspaces', workspaceId, 'invitations'];
    const address = `api-${unique}@example.invalid`;
    expect((await call(invitePath, 'POST', { email: address, role: 'EDITOR' }, false)).status).toBe(403);
    expect((await call(invitePath, 'POST', { email: address, role: 'EDITOR' }, true, false)).status).toBe(401);
    const response = await call(invitePath, 'POST', { email: address, role: 'EDITOR' });
    expect(response.status).toBe(201); expect(response.headers.get('cache-control')).toContain('no-store');
    const code = (await response.json()).data.code;
    const acceptPath = ['auth', 'invitations', 'accept'];
    const input = { code, displayName: 'API davetli', password: 'sentetik parola en az 12' };
    expect((await call(acceptPath, 'POST', input, true, false)).status).toBe(200);
    apiInvitedId = (await prisma.user.findUniqueOrThrow({ where: { email: address } })).id;
    expect((await call(acceptPath, 'POST', input, true, false)).status).toBe(401);
    const listPath = ['workspaces', workspaceId, 'members'];
    const list = await call(listPath, 'GET'); expect(list.status).toBe(200);
    expect((await list.json()).data.members).toContainEqual(expect.objectContaining({ userId: apiInvitedId, role: 'EDITOR' }));
    const resetPath = ['workspaces', workspaceId, 'members', apiInvitedId, 'reset'];
    expect((await call(resetPath, 'POST', { confirmed: false })).status).toBe(400);
    const reset = await call(resetPath, 'POST', { confirmed: true }); expect(reset.status).toBe(201);
    const resetInput = { code: (await reset.json()).data.code, password: 'başka sentetik parola 123' };
    const consumePath = ['auth', 'password-reset', 'consume'];
    expect((await call(consumePath, 'POST', resetInput, true, false)).status).toBe(200);
    expect((await call(consumePath, 'POST', resetInput, true, false)).status).toBe(401);
  });
  it('stores only hashes, consumes invitations once atomically and can revoke or expire them', async () => {
    const address = `invite-${unique}@example.invalid`;
    const invitation = await inviteMember(workspaceId, ownerId, { email: address, role: 'EDITOR' });
    const stored = await prisma.membershipToken.findUniqueOrThrow({ where: { tokenHash: digest(invitation.code) } });
    expect(stored.tokenHash).not.toContain(invitation.code);
    const input = { code: invitation.code, displayName: 'Davetli', password: 'sentetik parola en az 12' };
    const outcomes = await Promise.all([errCode(acceptInvitation(input, null, null)), errCode(acceptInvitation(input, null, null))]);
    expect(outcomes.sort()).toEqual(['CODE_INVALID', 'OK']);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: address } }); invitedId = user.id;
    expect(await verify(user.passwordHash, input.password)).toBe(true);
    expect((await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId: user.id } } })).role).toBe('EDITOR');
    const cancelled = await inviteMember(workspaceId, ownerId, { email: `cancel-${unique}@example.invalid`, role: 'VIEWER' });
    const cancelRow = await prisma.membershipToken.findUniqueOrThrow({ where: { tokenHash: digest(cancelled.code) } });
    await revokeInvitation(workspaceId, ownerId, cancelRow.id);
    expect(await errCode(acceptInvitation({ ...input, code: cancelled.code }, null, null))).toBe('CODE_INVALID');
    const expired = await inviteMember(workspaceId, ownerId, { email: `expired-${unique}@example.invalid`, role: 'VIEWER' });
    await prisma.membershipToken.update({ where: { tokenHash: digest(expired.code) }, data: { expiresAt: new Date(0) } });
    expect(await errCode(acceptInvitation({ ...input, code: expired.code }, null, null))).toBe('CODE_INVALID');
  });
  it('requires existing account authentication and blocks reset across tenant memberships', async () => {
    await prisma.membership.create({ data: { workspaceId: otherWorkspaceId, userId: ownerId, role: 'OWNER' } });
    const existing = await prisma.user.findUniqueOrThrow({ where: { id: invitedId } });
    const invitation = await inviteMember(otherWorkspaceId, ownerId, { email: existing.email, role: 'VIEWER' });
    expect(await errCode(acceptInvitation({ code: invitation.code, displayName: 'Yeni', password: 'sentetik parola en az 12' }, null, null))).toBe('SIGN_IN_REQUIRED');
    const rawSession = randomUUID();
    await prisma.session.create({ data: { userId: invitedId, tokenHash: digest(rawSession), expiresAt: new Date(Date.now() + 60000) } });
    expect((await acceptInvitation({ code: invitation.code }, invitedId, rawSession)).accepted).toBe(true);
    expect(await errCode(issueReset(workspaceId, ownerId, invitedId))).toBe('SHARED_ACCOUNT');
    await prisma.membership.delete({ where: { workspaceId_userId: { workspaceId: otherWorkspaceId, userId: invitedId } } });
  });
  it('resets once, revokes all sessions/devices and does not permit admin issuance', async () => {
    const rawSession = randomUUID();
    const session = await prisma.session.create({ data: { userId: invitedId, tokenHash: digest(rawSession), expiresAt: new Date(Date.now() + 60000) } });
    const device = await prisma.device.create({ data: { userId: invitedId, workspaceId, label: 'sentetik', platform: 'test', refreshHash: digest(randomUUID()) } });
    expect(await errCode(issueReset(workspaceId, adminId, invitedId))).toBe('FORBIDDEN');
    const reset = await issueReset(workspaceId, ownerId, invitedId);
    expect((await consumeReset({ code: reset.code, password: 'yeni sentetik parola 123' })).reset).toBe(true);
    expect(await errCode(consumeReset({ code: reset.code, password: 'yeni sentetik parola 123' }))).toBe('CODE_INVALID');
    expect((await prisma.session.findUniqueOrThrow({ where: { id: session.id } })).revokedAt).toBeInstanceOf(Date);
    expect((await prisma.device.findUniqueOrThrow({ where: { id: device.id } })).revokedAt).toBeInstanceOf(Date);
    expect(await verify((await prisma.user.findUniqueOrThrow({ where: { id: invitedId } })).passwordHash, 'yeni sentetik parola 123')).toBe(true);
  });
  it('transfers ownership atomically with both session sets revoked', async () => {
    const oldInvite = await inviteMember(workspaceId, ownerId, { email: `stale-${unique}@example.invalid`, role: 'VIEWER' });
    const prior = await prisma.session.create({ data: { userId: ownerId, tokenHash: digest(randomUUID()), expiresAt: new Date(Date.now() + 60000) } });
    const target = await prisma.session.create({ data: { userId: editorId, tokenHash: digest(randomUUID()), expiresAt: new Date(Date.now() + 60000) } });
    expect((await transferOwnership(workspaceId, ownerId, editorId)).transferred).toBe(true);
    expect((await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId: ownerId } } })).role).toBe('ADMIN');
    expect((await prisma.membership.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId: editorId } } })).role).toBe('OWNER');
    expect((await prisma.session.findUniqueOrThrow({ where: { id: prior.id } })).revokedAt).toBeInstanceOf(Date);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: target.id } })).revokedAt).toBeInstanceOf(Date);
    await transferOwnership(workspaceId, editorId, ownerId);
    expect(await errCode(acceptInvitation({ code: oldInvite.code, displayName: 'Eski davet', password: 'sentetik parola en az 12' }, null, null))).toBe('CODE_INVALID');
  });
  it('serializes concurrent owner removal and retains at least one active owner', async () => {
    await changeMember(workspaceId, ownerId, adminId, 'OWNER');
    const outcomes = await Promise.all([errCode(changeMember(workspaceId, ownerId, adminId, null)), errCode(changeMember(workspaceId, adminId, ownerId, null))]);
    expect(outcomes.filter(value => value === 'OK')).toHaveLength(1);
    expect(await prisma.membership.count({ where: { workspaceId, role: 'OWNER', user: { active: true } } })).toBe(1);
  });
});
