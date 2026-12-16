import { describe, expect, it } from 'vitest';
import { activePublicationName } from './publication-name';
describe('active RSS publication name', () => {
  const source = { name: ' Örnek Gazetesi ', state: 'ACTIVE', rssEnabled: true, feeds: [{ active: true }] };
  it('uses the one active source name', () => expect(activePublicationName([source])).toBe('Örnek Gazetesi'));
  it('falls back when sources are absent, inactive, unnamed, or ambiguous', () => {
    expect(activePublicationName([])).toBeNull();
    expect(activePublicationName([{ ...source, rssEnabled: false }])).toBeNull();
    expect(activePublicationName([{ ...source, state: 'DISABLED' }])).toBeNull();
    expect(activePublicationName([{ ...source, name: '' }])).toBeNull();
    expect(activePublicationName([source, { ...source, name: 'Başka gazete' }])).toBeNull();
  });
});
