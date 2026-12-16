import { expect, it } from 'vitest';
import { isSensitiveNews } from '../src/policy';
it('finds Turkish-sensitive keywords without ASCII-only word boundaries', () => {
  expect(isSensitiveNews('ÖLÜM haberi', null)).toBe(true);
  expect(isSensitiveNews('İlçede gelişme', 'ÇOCUK')).toBe(true);
  expect(isSensitiveNews('Alanya gündemi', null)).toBe(false);
});
