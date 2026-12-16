import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@presspell/db', () => ({ prisma: { user: { count: vi.fn().mockResolvedValue(0) } } }));
vi.mock('../lib/device-auth', () => ({
  createPairCode: vi.fn(), pairDevice: vi.fn(), rotateDevice: vi.fn(), deviceIdentity: vi.fn(), revokeDevice: vi.fn(),
  secureDeviceRequest: vi.fn().mockReturnValue(false), DeviceAuthError: class extends Error {},
}));
import { GET, POST } from '../app/api/v1/[...path]/route';
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });
afterEach(() => vi.unstubAllEnvs());
describe('API boundary', () => {
  it('reports setup status without exposing user details', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
    const response = await GET(new NextRequest('http://localhost:3000/api/v1/setup/status'), context(['setup', 'status']));
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ data: { initialized: false } });
  });
  it('requires a session for workspace information', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
    const response = await GET(new NextRequest('http://localhost:3000/api/v1/me'), context(['me']));
    expect(response.status).toBe(401);
  });
  it('rejects cross-origin cookie mutations before reading their body', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
    const request = new NextRequest('http://localhost:3000/api/v1/auth/login', { method: 'POST', headers: { origin: 'https://other.example' }, body: '{}' });
    const response = await POST(request, context(['auth', 'login']));
    expect(response.status).toBe(403); expect((await response.json()).error.code).toBe('ORIGIN_INVALID');
  });
  it('rejects non-loopback HTTP even in development', async () => {
    vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('APP_BASE_URL', 'http://192.168.1.5:3000');
    const response = await GET(new NextRequest('http://192.168.1.5:3000/api/v1/setup/status'), context(['setup', 'status']));
    expect(response.status).toBe(503); expect((await response.json()).error.code).toBe('CONFIG_INVALID');
  });
  it('rejects production configuration without secrets', async () => {
    vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('APP_BASE_URL', 'https://presspell.example');
    for (const key of ['APP_SECRET', 'TOKEN_ENCRYPTION_KEY', 'MEDIA_SIGNING_KEY', 'BOOTSTRAP_TOKEN']) vi.stubEnv(key, '');
    const response = await GET(new NextRequest('https://presspell.example/api/v1/setup/status'), context(['setup', 'status']));
    expect(response.status).toBe(503);
  });
});
