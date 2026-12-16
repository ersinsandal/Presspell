import { expect, it } from 'vitest';
import { isolatedIntegrationDatabase } from './integration-safety';
it('only permits explicitly enabled tests against isolated local databases', () => {
  expect(isolatedIntegrationDatabase(undefined, undefined)).toBe(false);
  expect(isolatedIntegrationDatabase('true', 'postgresql://test:test@localhost:55432/presspell_integration_worker')).toBe(true);
  expect(() => isolatedIntegrationDatabase('true', 'postgresql://test:test@production.example/presspell_integration_worker')).toThrow();
  expect(() => isolatedIntegrationDatabase('true', 'postgresql://test:test@localhost/presspell')).toThrow();
});
