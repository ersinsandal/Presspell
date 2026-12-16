'use client';
import { useState, type FormEvent } from 'react';

type DraftJob = { id: string; channel: string; state: string; revision: number; captionSnapshot: string; runAt: string; attemptCount: number; externalContainerId?: string | null; externalPostId?: string | null };
type Edit = { id: string; revision: number; previousCaption: string; newCaption: string; previousRunAt: string; newRunAt: string; reason: string | null; createdAt: string; actor: { displayName: string } };
function localInput(value: string): string {
  const date = new Date(value); if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function JobDraft({ workspaceId, role, job, onSaved }: { workspaceId: string; role: string; job: DraftJob; onSaved: () => Promise<void> }) {
  const [caption, setCaption] = useState(job.captionSnapshot); const [scheduled, setScheduled] = useState(localInput(job.runAt));
  const [timeTouched, setTimeTouched] = useState(false); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [history, setHistory] = useState<Edit[] | null>(null);
  const canEdit = role !== 'VIEWER' && ['REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY'].includes(job.state) && !job.attemptCount && !job.externalContainerId && !job.externalPostId;
  const canEditCaption = canEdit && ['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel);
  const changedCaption = canEditCaption && caption !== job.captionSnapshot;
  async function loadHistory() {
    try { const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/jobs/${encodeURIComponent(job.id)}/edits`, { cache: 'no-store', credentials: 'same-origin' }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Geçmiş alınamadı.'); setHistory(body.data as Edit[]); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Geçmiş alınamadı.'); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!canEdit || busy) return;
    let runAt: string | undefined;
    if (timeTouched) { const date = new Date(scheduled); if (!Number.isFinite(date.getTime())) { setError('Geçerli bir tarih ve saat seçin.'); return; } runAt = date.toISOString(); }
    if (!changedCaption && !runAt) { setError('Kaydedilecek değişiklik yok.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/jobs/${encodeURIComponent(job.id)}/draft`, { method: 'PATCH', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: job.revision, ...(changedCaption ? { caption } : {}), ...(runAt ? { runAt } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Taslak kaydedilemedi.');
      setNotice('Taslak kaydedildi; önceki onay geçersiz, yeniden inceleme gerekli.'); setTimeTouched(false); await onSaved(); await loadHistory();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Taslak kaydedilemedi.'); }
    finally { setBusy(false); }
  }
  return <section className="panel"><h2>Taslak ve zamanlama</h2>
    <p>Değişiklik yalnızca Presspell paylaşımını etkiler. Kaydetmek önceki onayı geçersiz kılar. Saat bu cihazın saat dilimindedir; zaman, işin oluşturulmasından sonraki 24 saat içinde olmalıdır.</p>
    {error && <div role="alert" className="alert error">{error}</div>}{notice && <div role="status" className="alert success">{notice}</div>}
    {canEdit ? <form className="handoff-actions" onSubmit={event => void save(event)}>
      {canEditCaption ? <><label htmlFor="draft-caption">Paylaşım metni</label><textarea id="draft-caption" className="handoff-reason" value={caption} maxLength={job.channel === 'INSTAGRAM_FEED' ? 2200 : 60000} onChange={event => setCaption(event.target.value)} /><p>{caption.length} / {job.channel === 'INSTAGRAM_FEED' ? 2200 : 60000} karakter. Kaynak ve görsel kredilerini koruyun; Facebook metni özgün haber gövdesini eksiksiz içermelidir.</p></> : <p>Bu kanalda başlık ve hazırlanmış görsel kaynakla aynı tutulur.</p>}
      <label htmlFor="draft-run-at">Planlanan tarih ve saat</label><input id="draft-run-at" type="datetime-local" value={scheduled} onChange={event => { setScheduled(event.target.value); setTimeTouched(true); }} />
      <label htmlFor="draft-reason">Değişiklik notu (isteğe bağlı)</label><textarea id="draft-reason" value={reason} maxLength={500} onChange={event => setReason(event.target.value)} />
      <button className="button" disabled={busy || (!changedCaption && !timeTouched)}>{busy ? 'Kaydediliyor…' : 'Taslağı kaydet'}</button>
    </form> : <p>Bu işin durumu veya başlamış bir platform işlemi nedeniyle taslak düzenlenemez.</p>}
    <details onToggle={event => { if (event.currentTarget.open && history === null) void loadHistory(); }}><summary>Değişiklik geçmişi</summary>{history === null ? <p>Yükleniyor…</p> : history.length ? history.map(edit => <article key={edit.id}><p>{new Date(edit.createdAt).toLocaleString('tr-TR')} · {edit.actor.displayName} · Sürüm {edit.revision}</p>{edit.reason && <p>{edit.reason}</p>}{edit.previousCaption !== edit.newCaption && <><p>Önceki metin</p><p className="handoff-text">{edit.previousCaption}</p><p>Yeni metin</p><p className="handoff-text">{edit.newCaption}</p></>}<p>Önce: {new Date(edit.previousRunAt).toLocaleString('tr-TR')} · Sonra: {new Date(edit.newRunAt).toLocaleString('tr-TR')}</p></article>) : <p>Henüz değişiklik yok.</p>}</details>
  </section>;
}
