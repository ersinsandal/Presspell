import { expect, it } from 'vitest';
import { configuredPublicOrigin } from './activation';
it('accepts only an HTTPS public hostname as a candidate, without claiming it is reachable', () => {
  expect(configuredPublicOrigin('https://presspell.example.com/')).toBe(true);
  for (const bad of ['', 'http://example.com/', 'https://localhost/', 'https://127.0.0.1/', 'https://2130706433/', 'https://foo.internal/', 'https://example.com/path', 'https://user:pass@example.com/', 'https://example.com/?key=x']) expect(configuredPublicOrigin(bad)).toBe(false);
});
