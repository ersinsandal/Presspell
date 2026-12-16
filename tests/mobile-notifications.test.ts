import { afterEach, expect, it, vi } from 'vitest';
import { fetchNotifications, markAllNotificationsRead, markNotificationRead } from '../apps/mobile/src/http';

const session = { server: 'https://presspell.example', accessToken: 'device-access', refreshToken: 'device-refresh', workspaceId: 'workspace-id' };
afterEach(() => vi.unstubAllGlobals());

it('loads the server-backed count and sends read actions to the scoped authenticated endpoints', async () => {
  const mock = vi.fn().mockResolvedValueOnce(Response.json({ data: { unread: 1, items: [{ id: 'notice-id', jobId: 'job-id', type: 'X_READY', title: 'Hazır', safeBody: 'Haber', createdAt: '2026-12-09T12:00:00Z', readAt: null }] } })).mockImplementation(async () => Response.json({ data: { read: true } }));
  vi.stubGlobal('fetch', mock);
  const result = await fetchNotifications(session);
  expect(result.unread).toBe(1); expect(result.items[0]?.jobId).toBe('job-id');
  await markNotificationRead(session, 'notice-id', 'operation-key'); await markAllNotificationsRead(session, 'other-key');
  expect(mock.mock.calls.map(call => call[0])).toEqual([
    'https://presspell.example/api/v1/workspaces/workspace-id/notifications',
    'https://presspell.example/api/v1/workspaces/workspace-id/notifications/notice-id/read',
    'https://presspell.example/api/v1/workspaces/workspace-id/notifications/read-all',
  ]);
  expect(mock.mock.calls[1]![1].headers.Authorization).toBe('Bearer device-access');
  expect(mock.mock.calls[1]![1].headers['Idempotency-Key']).toBe('operation-key');
});
it('rejects a malformed notification count instead of showing invented state', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: { unread: -1, items: [] } })));
  await expect(fetchNotifications(session)).rejects.toThrow('Bildirim yanıtı okunamadı.');
});
