import { describe, expect, it } from 'vitest';
import { validateStoryMedia, validateStoryPng } from '../apps/mobile/src/story-media';
const session = { server: 'https://presspell.example', accessToken: 'secret', refreshToken: 'refresh', workspaceId: '01234567-89ab-cdef-0123-456789abcdef' };
const media = { url: `/api/v1/workspaces/${session.workspaceId}/assets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`, mime: 'image/png', sha256: 'a'.repeat(64), size: 1024 };
describe('story media policy', () => {
  it('accepts a bounded PNG in the paired workspace', () => expect(validateStoryMedia(session, media).extension).toBe('png'));
  it.each(['https://other.example/a', 'https://user@presspell.example/a', `${media.url}?token=x`, `${media.url}#fragment`, '/api/v1/workspaces/other/assets/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'])('rejects a foreign or malformed authenticated URL %s', url => expect(() => validateStoryMedia(session, { ...media, url })).toThrow());
  it('rejects excessive sizes, bad digests and unsupported MIME', () => {
    for (const changes of [{ size: 51 * 1024 * 1024 }, { size: 0 }, { sha256: 'bad' }, { mime: 'image/svg+xml' }]) expect(() => validateStoryMedia(session, { ...media, ...changes })).toThrow();
  });
});

it('checks the PNG signature and minimum and maximum Story dimensions', () => {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13); view.setUint32(12, 0x49484452);
  view.setUint32(16, 1080); view.setUint32(20, 1920);
  expect(() => validateStoryPng(bytes)).not.toThrow();
  view.setUint32(16, 100); expect(() => validateStoryPng(bytes)).toThrow();
  view.setUint32(16, 1080); bytes[0] = 0; expect(() => validateStoryPng(bytes)).toThrow();
});
