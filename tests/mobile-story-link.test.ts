import { describe, expect, it } from 'vitest';
import { storyJobFromUrl } from '../apps/mobile/src/story-link';

describe('story deep links', () => {
  it('accepts only a job UUID, without credentials or an operation', () => {
    expect(storyJobFromUrl('presspell://story/01234567-89ab-cdef-0123-456789abcdef')).toBe('01234567-89ab-cdef-0123-456789abcdef');
  });
  it.each([
    'presspell://story/01234567-89ab-cdef-0123-456789abcdef?token=secret',
    'presspell://story/01234567-89ab-cdef-0123-456789abcdef#confirm',
    'presspell://user@story/01234567-89ab-cdef-0123-456789abcdef',
    'presspell://story/01234567-89ab-cdef-0123-456789abcdef/confirm',
    'presspell://story/%30%31%32%33',
    'https://story/01234567-89ab-cdef-0123-456789abcdef',
    'presspell://story/not-a-uuid',
  ])('rejects malformed or action-bearing links: %s', value => expect(storyJobFromUrl(value)).toBeNull());
});
