import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { prisma } from '@presspell/db';
import { completeMetaOAuth, disconnectMetaAccount, listMetaPages, selectMetaPage, startMetaOAuth } from './meta-connection';

const enabled = process.env.PRESSPELL_META_INTEGRATION === '1';
if (enabled) {
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/presspell_integration_[a-z0-9_]+$/.test(url.pathname)) throw new Error('Integration tests require an isolated local presspell_integration_* database');
}
const workspaceId = randomUUID(); const userId = randomUUID();
beforeAll(async () => {
  if (!enabled) return;
  vi.stubEnv('META_APP_ID', '12345'); vi.stubEnv('META_APP_SECRET', 'fixture-secret');
  vi.stubEnv('META_GRAPH_API_VERSION', 'v27.0'); vi.stubEnv('APP_BASE_URL', 'https://presspell.example');
  vi.stubEnv('META_REDIRECT_URI', 'https://presspell.example/api/v1/oauth/meta/callback');
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));
  await prisma.workspace.create({ data: { id: workspaceId, slug: `integration-${workspaceId}`, displayName: 'Synthetic workspace', allowedArticleHosts: ['example.test'], allowedMediaHosts: [] } });
  await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, displayName: 'Synthetic editor', passwordHash: 'fixture-unused' } });
  await prisma.membership.create({ data: { workspaceId, userId, role: 'OWNER' } });
  vi.stubGlobal('fetch', vi.fn(async (input: URL | RequestInfo) => {
    const url = String(input);
    if (url.includes('/oauth/access_token')) return Response.json({ access_token: 'fixture-user-token', expires_in: 3600 });
    if (url.includes('/debug_token')) return Response.json({ data: { is_valid: true, app_id: '12345' } });
    if (url.includes('/me/accounts')) return Response.json({ data: [{ id: '555', name: 'Synthetic page', access_token: 'fixture-page-token', instagram_business_account: { id: '777', username: 'synthetic' } }] });
    if (url.includes('/me/permissions')) return Response.json({ data: [{ permission: 'pages_manage_posts', status: 'granted' }] });
    throw new Error('Unexpected network call');
  }));
});
afterAll(async () => {
  if (enabled) {
    await prisma.auditEvent.deleteMany({ where: { workspaceId } });
    await prisma.oAuthState.deleteMany({ where: { workspaceId } });
    await prisma.socialAccount.deleteMany({ where: { workspaceId } });
    await prisma.secret.deleteMany({ where: { workspaceId } });
    await prisma.membership.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
it.skipIf(!enabled)('persists one-use OAuth state and encrypted selected page tokens in PostgreSQL', async () => {
  const { url } = await startMetaOAuth(userId, workspaceId);
  const state = new URL(url).searchParams.get('state')!;
  await completeMetaOAuth(userId, state, 'fixture-code');
  await expect(completeMetaOAuth(userId, state, 'fixture-code')).rejects.toMatchObject({ code: 'OAUTH_STATE_INVALID' });
  const pages = await listMetaPages(userId, workspaceId);
  expect(pages).toEqual([{ id: '555', name: 'Synthetic page', instagram: { id: '777', username: 'synthetic' } }]);
  expect(JSON.stringify(pages)).not.toContain('fixture-page-token');
  const accounts = await selectMetaPage(userId, workspaceId, '555');
  expect(accounts).toHaveLength(2);
  const secrets = await prisma.secret.findMany({ where: { workspaceId } });
  expect(secrets).toHaveLength(3);
  expect(secrets.every(s => !Buffer.from(s.cipherText).includes(Buffer.from('fixture')))).toBe(true);
  await disconnectMetaAccount(userId, workspaceId, accounts[0]!.id);
  expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: accounts[0]!.id } })).health).toBe('DISCONNECTED');
}, 30000);
