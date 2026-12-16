import { afterEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({
  deviceAccessToken: { findUnique: vi.fn() },
  membership: { findUnique: vi.fn() },
}));
vi.mock('@presspell/db', () => ({ prisma: database }));
import { deviceIdentity, secureDeviceRequest } from './device-auth';

afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe('device security boundary', () => {
  it('requires HTTPS and trusts forwarded protocol only for a configured proxy', () => {
    vi.stubEnv('TRUST_PROXY', 'false'); vi.stubEnv('APP_BASE_URL', 'https://presspell.example');
    expect(secureDeviceRequest('http://presspell.example/api', 'https')).toBe(false);
    // Next may derive its URL from untrusted forwarding headers, so even an
    // apparent HTTPS URL needs the explicitly configured trusted terminator.
    expect(secureDeviceRequest('https://presspell.example/api', null)).toBe(false);
    vi.stubEnv('TRUST_PROXY', 'true');
    expect(secureDeviceRequest('http://internal/api', 'https')).toBe(true);
    expect(secureDeviceRequest('http://internal/api', 'http')).toBe(false);
    vi.stubEnv('APP_BASE_URL', 'http://presspell.example');
    expect(secureDeviceRequest('http://internal/api', 'https')).toBe(false);
  });

  it('rejects malformed, expired, revoked and cross-workspace device sessions', async () => {
    expect(await deviceIdentity('invalid')).toBeNull();
    expect(database.deviceAccessToken.findUnique).not.toHaveBeenCalled();
    const now = Date.now();
    const user = { id: 'u', active: true };
    const device = { id: 'd', userId: 'u', workspaceId: 'w', user, revokedAt: null, refreshExpiresAt: new Date(now + 60_000) };
    database.deviceAccessToken.findUnique.mockResolvedValue({ expiresAt: new Date(now - 1), device });
    expect(await deviceIdentity('a'.repeat(43))).toBeNull();
    database.deviceAccessToken.findUnique.mockResolvedValue({ expiresAt: new Date(now + 60_000), device: { ...device, revokedAt: new Date() } });
    expect(await deviceIdentity('a'.repeat(43))).toBeNull();
    database.deviceAccessToken.findUnique.mockResolvedValue({ expiresAt: new Date(now + 60_000), device });
    database.membership.findUnique.mockResolvedValue(null);
    expect(await deviceIdentity('a'.repeat(43))).toBeNull();
    expect(database.membership.findUnique).toHaveBeenCalledWith({ where: { workspaceId_userId: { workspaceId: 'w', userId: 'u' } } });
    database.membership.findUnique.mockResolvedValue({ role: 'EDITOR' });
    expect(await deviceIdentity('a'.repeat(43))).toEqual({ user, deviceId: 'd', workspaceId: 'w' });
  });
});
