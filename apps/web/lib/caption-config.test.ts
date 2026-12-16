import { afterEach, expect, it, vi } from 'vitest';
import { encryptSecret } from '@presspell/auth';
import { storedCaptionProvider, captionProviderSummary } from '../../../packages/db/src/caption-config';
afterEach(() => vi.unstubAllEnvs());
it('keeps workspace key encrypted, rejects another workspace, never returns it in summary', () => {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', '12'.repeat(32));
  const secret = encryptSecret(JSON.stringify({ apiKey: 'synthetic-key-123456789012345', model: 'gemini-2.5-flash-lite', freeTierConfirmed: true }), 'w:CAPTION_GEMINI_FREE');
  const config = storedCaptionProvider(secret, 'w');
  expect(config.provider).toBe('gemini_free');
  expect(captionProviderSummary(config)).not.toHaveProperty('key');
  expect(storedCaptionProvider(secret, 'other')).toEqual({ provider: 'disabled' });
});
