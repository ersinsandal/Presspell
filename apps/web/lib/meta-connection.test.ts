import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ states: [] as Array<{ id: string; stateHash: string; userId: string; workspaceId: string; expiresAt: Date; consumedAt: Date | null }>, secrets: [] as Array<Record<string, unknown>> }));
vi.mock('@presspell/db', () => {
  const db = {
    $queryRaw: vi.fn(async () => []),
    membership: { findUnique: vi.fn(async () => ({ role: 'OWNER', user: { active: true } })) },
    oAuthState: {
      create: vi.fn(async ({ data }: { data: { stateHash: string; userId: string; workspaceId: string; expiresAt: Date } }) => { const record = { ...data, id: 'state-id', consumedAt: null }; store.states.push(record); return record; }),
      findUnique: vi.fn(async ({ where }: { where: { stateHash: string } }) => store.states.find(s => s.stateHash === where.stateHash) ?? null),
      updateMany: vi.fn(async ({ where }: { where: { id: string } }) => { const row = store.states.find(s => s.id === where.id && !s.consumedAt && s.expiresAt > new Date()); if (!row) return { count: 0 }; row.consumedAt = new Date(); return { count: 1 }; })
    },
    secret: {
      findFirst: vi.fn(async () => null),
      deleteMany: vi.fn(async () => { store.secrets = []; }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { store.secrets.push(data); return data; })
    },
    auditEvent: { create: vi.fn(async () => ({})) },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(db))
  };
  return { prisma: db };
});
import { completeMetaOAuth, startMetaOAuth } from './meta-connection';

beforeEach(() => {
  store.states = []; store.secrets = [];
  vi.stubEnv('META_APP_ID', '12345'); vi.stubEnv('META_APP_SECRET', 'test-secret');
  vi.stubEnv('META_GRAPH_API_VERSION', 'v27.0'); vi.stubEnv('APP_BASE_URL', 'https://presspell.example');
  vi.stubEnv('META_REDIRECT_URI', 'https://presspell.example/api/v1/oauth/meta/callback');
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', '12'.repeat(32));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it('consumes a state once and stores only encrypted token data', async () => {
  const mockFetch = vi.fn(async (input: URL | RequestInfo) => {
    const url = String(input);
    return Response.json(url.includes('/debug_token') ? { data: { app_id: '12345', is_valid: true } } : { access_token: 'not-a-real-token', expires_in: 3600 });
  });
  vi.stubGlobal('fetch', mockFetch);
  const { url } = await startMetaOAuth('user-1', 'workspace-1');
  const state = new URL(url).searchParams.get('state')!;
  await expect(completeMetaOAuth('different-user', state, 'code')).rejects.toMatchObject({ code: 'OAUTH_STATE_INVALID' });
  await expect(completeMetaOAuth('user-1', state, 'code')).resolves.toEqual({ workspaceId: 'workspace-1' });
  expect(store.secrets).toHaveLength(1);
  expect(Buffer.from(store.secrets[0]!.cipherText as Uint8Array).includes(Buffer.from('not-a-real-token'))).toBe(false);
  await expect(completeMetaOAuth('user-1', state, 'code')).rejects.toMatchObject({ code: 'OAUTH_STATE_INVALID' });
  expect(mockFetch).toHaveBeenCalledTimes(2);
});
it('rejects non-HTTPS or mismatched callback configuration', async () => {
  vi.stubEnv('META_REDIRECT_URI', 'http://localhost/api/v1/oauth/meta/callback');
  await expect(startMetaOAuth('user-1', 'workspace-1')).rejects.toMatchObject({ code: 'META_CONFIG' });
});
