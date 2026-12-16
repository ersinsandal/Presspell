import { afterEach, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret } from '@presspell/auth';
afterEach(() => vi.unstubAllEnvs());
it('binds encrypted tokens to the key and tenant context', () => {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', '12'.repeat(32));
  const value = encryptSecret('private-token', 'workspace:a');
  expect(decryptSecret(value, 'workspace:a')).toBe('private-token');
  expect(() => decryptSecret(value, 'workspace:b')).toThrow();
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', '34'.repeat(32));
  expect(() => decryptSecret(value, 'workspace:a')).toThrow();
});
