export type Session = { server: string; accessToken: string; refreshToken: string; workspaceId: string };
export type Media = { url: string; mime: string; sha256: string; size: number };
export type Job = { id: string; channel: string; state: string; revision: number; modeSnapshot?: string; runAt?: string; title?: string; article?: { title: string; canonicalUrl?: string }; articleVersion?: { title: string }; urlSnapshot?: string; captionSnapshot?: string; accountHint?: string; snapshotHash?: string; media?: Media };
export type Handoff = { media?: Media; url: string; caption?: string; intentUrl?: string; metaAppId?: string; accountHint?: string };
export type InboxNotification = { id: string; jobId: string | null; type: string; title: string; safeBody: string; createdAt: string; readAt: string | null };
export type Notifications = { items: InboxNotification[]; unread: number };
type Envelope<T> = { data: T; error?: { code: string; message: string } };
export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }

export async function raw<T>(server: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${server}/api/v1${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
  if (response.status === 204) return undefined as T;
  let result: Envelope<T>;
  try { result = await response.json() as Envelope<T>; } catch { throw new Error(`Sunucu yanıtı okunamadı (${response.status}).`); }
  if (!response.ok || result.error) throw new ApiError(result.error?.message ?? `Sunucu hatası (${response.status}).`, response.status);
  return result.data;
}
export async function request<T>(session: Session, path: string, init: RequestInit = {}): Promise<T> {
  return raw<T>(session.server, path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${session.accessToken}` } });
}
export function workspace(session: Session, path: string): string { return `/workspaces/${encodeURIComponent(session.workspaceId)}${path}`; }
export function mutation(body: unknown, key: string): RequestInit { return { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(body) }; }
export async function fetchNotifications(session: Session): Promise<Notifications> {
  const data = await request<Notifications>(session, workspace(session, '/notifications'));
  if (!data || !Array.isArray(data.items) || !Number.isSafeInteger(data.unread) || data.unread < 0 || data.items.some(item => !item || typeof item.id !== 'string' || !(item.jobId === null || typeof item.jobId === 'string') || typeof item.title !== 'string' || typeof item.safeBody !== 'string' || typeof item.createdAt !== 'string' || !(item.readAt === null || typeof item.readAt === 'string'))) throw new Error('Bildirim yanıtı okunamadı.');
  return data;
}
export async function markNotificationRead(session: Session, notificationId: string, key: string): Promise<void> {
  await request(session, workspace(session, `/notifications/${encodeURIComponent(notificationId)}/read`), mutation({}, key));
}
export async function markAllNotificationsRead(session: Session, key: string): Promise<void> {
  await request(session, workspace(session, '/notifications/read-all'), mutation({}, key));
}
