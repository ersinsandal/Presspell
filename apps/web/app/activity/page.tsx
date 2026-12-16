'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

type AuditEvent = { id: string; actorType: string; action: string; entityType: string; createdAt: string; correlationId: string };
const date = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });

export default function ActivityPage() {
  const [workspace, setWorkspace] = useState('');
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);

  const load = useCallback(async (id: string, actionName: string, after?: string, signal?: AbortSignal) => {
    setBusy(true);
    setError('');
    try {
      const query = new URLSearchParams({ limit: '25', ...(after ? { cursor: after } : {}), ...(actionName ? { action: actionName } : {}) });
      const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(id)}/audit?${query}`, { cache: 'no-store', signal });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error?.message || 'Etkinlik alınamadı.');
      setEvents(previous => after ? [...previous, ...value.data] : value.data);
      setCursor(value.meta?.nextCursor || null);
      setAction(actionName);
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Etkinlik alınamadı.');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/me', { cache: 'no-store', signal: controller.signal }).then(response => response.json()).then(me => {
      const current = me.data?.workspaces?.[0];
      if (!current) throw new Error('Oturum veya çalışma alanı bulunamadı.');
      if (!['OWNER', 'ADMIN'].includes(current.role)) throw new Error('Denetim geçmişini yalnızca yönetici görebilir.');
      setWorkspace(current.id);
      void load(current.id, '', undefined, controller.signal);
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Etkinlik alınamadı.');
        setBusy(false);
      }
    });
    return () => controller.abort();
  }, [load]);

  function applyFilter(event: FormEvent) {
    event.preventDefault();
    void load(workspace, filter.trim());
  }
  const exportQuery = action ? `?${new URLSearchParams({ action })}` : '';

  return <main className="content">
    <p><Link href="/dashboard">← Ana sayfa</Link></p>
    <div className="heading"><h1>Etkinlik</h1></div>
    {error && <div className="alert error" role="alert">{error}</div>}
    <section className="panel">
      <div className="panel-title"><h2>İşlem geçmişi</h2>
        {workspace && <a className="button" href={`/api/v1/workspaces/${encodeURIComponent(workspace)}/audit/export${exportQuery}`} download>Denetim CSV indir</a>}
      </div>
      {workspace && <>
        <p className="muted">CSV son 30 gündeki en yeni 2.500 kaydı içerir.</p>
        <form className="actions" onSubmit={applyFilter}>
          <label>İşlem kodu <input value={filter} onChange={event => setFilter(event.target.value)} maxLength={100} placeholder="Örn. JOB_APPROVED" /></label>
          <button className="button" disabled={busy}>Filtrele</button>
        </form>
      </>}
      {events.map(event => <article className="row" key={event.id}><div>
        <strong>{event.action}</strong><p>{event.actorType} · {event.entityType} · {date.format(new Date(event.createdAt))}</p><p>Referans {event.correlationId}</p>
      </div></article>)}
      {!busy && !error && !events.length && <p className="empty">Etkinlik kaydı yok.</p>}
      {busy && <p role="status">Yükleniyor…</p>}
      {cursor && <button className="button" disabled={busy} onClick={() => void load(workspace, action, cursor)}>Daha fazla göster</button>}
    </section>
  </main>;
}
