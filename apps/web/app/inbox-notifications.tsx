'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

type Notification = {
  id: string;
  jobId: string | null;
  type: string;
  title: string;
  safeBody: string;
  readAt: string | null;
  createdAt: string;
};
type Inbox = { items: Notification[]; unread: number; nextCursor: string | null };
const formatDate = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });

export function InboxNotifications({ workspaceId, canMark }: { workspaceId: string; canMark: boolean }) {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const endpoint = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/notifications`;

  const load = useCallback(async (signal?: AbortSignal, cursor?: string) => {
    try {
      const response = await fetch(cursor ? `${endpoint}?${new URLSearchParams({ cursor })}` : endpoint, { cache: 'no-store', signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Bildirimler alınamadı.');
      if (!signal?.aborted) {
        const page = body.data as Inbox;
        setInbox(previous => {
          if (!previous) return page;
          if (cursor) {
            const known = new Set(previous.items.map(item => item.id));
            return { ...page, items: [...previous.items, ...page.items.filter(item => !known.has(item.id))] };
          }
          if (previous.items.length <= 30) return page;
          const fresh = new Set(page.items.map(item => item.id));
          // If every visible item is new, restart pagination so the gap cannot be skipped.
          if (!previous.items.some(item => fresh.has(item.id))) return page;
          return { ...page, items: [...page.items, ...previous.items.filter(item => !fresh.has(item.id))], nextCursor: previous.nextCursor };
        });
        setError('');
      }
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Bildirimler alınamadı.');
    }
  }, [endpoint]);

  useEffect(() => {
    const controller = new AbortController();
    const poll = () => {
      if (document.visibilityState === 'visible') void load(controller.signal);
    };
    poll();
    const timer = setInterval(poll, 20_000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [load]);

  async function markRead(id?: string) {
    setBusy(true);
    setError('');
    try {
      const tail = id ? `${encodeURIComponent(id)}/read` : 'read-all';
      const response = await fetch(`${endpoint}/${tail}`, { method: 'POST', cache: 'no-store' });
      if (!response.ok) throw new Error((await response.json()).error?.message || 'Bildirim güncellenemedi.');
      const readAt = new Date().toISOString();
      setInbox(previous => previous ? { ...previous, items: previous.items.map(item => !item.readAt && (!id || item.id === id) ? { ...item, readAt } : item) } : previous);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Bildirim güncellenemedi.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel" aria-labelledby="notifications-heading">
    <div className="panel-title">
      <h2 id="notifications-heading">Bildirimler</h2>
      {inbox && <span className="muted" role="status">{inbox.unread} okunmamış</span>}
    </div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {canMark && Boolean(inbox?.unread) && <button type="button" className="button" disabled={busy} onClick={() => void markRead()}>Tümünü okundu işaretle</button>}
    {Boolean(inbox?.items.length) && <p className="muted">En yeni bildirimler önce gösterilir.</p>}
    {inbox?.items.length === 0 && <p className="empty">Henüz bildirim yok.</p>}
    {inbox?.items.map(item => <article className="row" key={item.id}>
      <div>
        {item.jobId ? <Link href={`/inbox/${encodeURIComponent(item.jobId)}`}>{item.title}</Link> : <Link href="/sources">{item.title}</Link>}
        <p>{item.safeBody}</p>
        <time className="muted" dateTime={item.createdAt}>{formatDate.format(new Date(item.createdAt))}</time>
      </div>
      {item.readAt ? <span className="muted">Okundu</span> : canMark && <button type="button" className="link-button" disabled={busy} onClick={() => void markRead(item.id)}>Okundu işaretle</button>}
    </article>)}
    {inbox?.nextCursor && <button type="button" className="button" disabled={busy} onClick={() => { setBusy(true); void load(undefined, inbox.nextCursor!).finally(() => setBusy(false)); }}>Daha fazla göster</button>}
  </section>;
}
