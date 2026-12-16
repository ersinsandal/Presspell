'use client';

import { useState, type FormEvent } from 'react';

const cancellable = ['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY', 'RETRY', 'PAUSED'];
type Resolution = 'PUBLISHED' | 'NOT_PUBLISHED';
type Props = {
  workspaceId: string;
  role: string;
  job: { id: string; channel: string; state: string; revision: number; lastErrorSummary?: string | null };
  onChange: (result: { state: string; revision: number }, message: string) => void;
};

export function JobManagement({ workspaceId, role, job, onChange }: Props) {
  const canResolve = ['OWNER', 'ADMIN'].includes(role) && job.state === 'UNKNOWN' && job.channel !== 'X';
  const operation = canResolve ? 'resolve' : job.state === 'FAILED' ? 'retry' : cancellable.includes(job.state) ? 'cancel' : null;
  const [reason, setReason] = useState('');
  const [resolution, setResolution] = useState<Resolution>('NOT_PUBLISHED');
  const [evidence, setEvidence] = useState('');
  const [externalPostId, setExternalPostId] = useState('');
  const [externalPermalink, setExternalPermalink] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!operation || role === 'VIEWER') return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const body = { revision: job.revision, reason: reason.trim() };
    const details = operation === 'resolve' ? {
      resolution, evidence: evidence.trim(), confirmed,
      ...(resolution === 'PUBLISHED' && externalPostId.trim() ? { externalPostId: externalPostId.trim() } : {}),
      ...(resolution === 'PUBLISHED' && externalPermalink.trim() ? { externalPermalink: externalPermalink.trim() } : {}),
    } : operation === 'retry' ? { correctable: confirmed } : {};
    try {
      const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/jobs/${encodeURIComponent(job.id)}/${operation}`;
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, ...details }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Görev güncellenemedi.');
      const message = operation === 'cancel' ? 'Görev iptal edildi.' : operation === 'resolve' ? 'Doğrulanan sonuç kaydedildi.' : 'Görev yeniden incelemeye alındı.';
      onChange(result.data, message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Görev güncellenemedi.');
    } finally {
      setBusy(false);
    }
  }

  const title = operation === 'resolve' ? 'Sonucu doğrula' : operation === 'retry' ? 'Yeniden incelemeye al' : 'Görevi iptal et';
  const incomplete = !reason.trim() || (operation !== 'cancel' && !confirmed) ||
    (operation === 'resolve' && (!evidence.trim() || (resolution === 'PUBLISHED' && !externalPostId.trim() && !externalPermalink.trim())));
  return <details className="panel">
    <summary>{title}</summary>
    {job.lastErrorSummary && <p>{job.lastErrorSummary}</p>}
    <form className="handoff-actions" onSubmit={submit}>
      {error && <div role="alert" className="alert error">{error}</div>}
      {operation === 'resolve' && <>
        <p>Gönderinin gerçek sonucunu ilgili sosyal hesapta doğrulayın. Sonuç yayımlanmadıysa görev incelemeye döner.</p>
        <label htmlFor="job-resolution">Doğrulanan sonuç</label>
        <select id="job-resolution" value={resolution} onChange={event => setResolution(event.target.value as Resolution)}>
          <option value="NOT_PUBLISHED">Yayımlanmadı</option>
          <option value="PUBLISHED">Yayımlandı</option>
        </select>
        <label htmlFor="job-evidence">Kontrol ettiğiniz kanıt</label>
        <textarea id="job-evidence" value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={500} required />
        {resolution === 'PUBLISHED' && <>
          <label htmlFor="job-external-id">Platform gönderi kimliği</label>
          <input id="job-external-id" value={externalPostId} onChange={event => setExternalPostId(event.target.value)} maxLength={100} />
          <label htmlFor="job-external-url">Veya platformdaki gönderi bağlantısı</label>
          <input id="job-external-url" type="url" value={externalPermalink} onChange={event => setExternalPermalink(event.target.value)} maxLength={1000} />
        </>}
      </>}
      <label htmlFor="job-operation-reason">İşlem gerekçesi</label>
      <textarea id="job-operation-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required />
      {operation !== 'cancel' && <label>
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} required />
        {operation === 'resolve' ? ' Platformda sonucu doğruladım' : ' Başarısızlık nedeninin düzeltilebilir olduğunu kontrol ettim'}
      </label>}
      <button className="button" disabled={busy || incomplete}>{busy ? 'Kaydediliyor…' : title}</button>
    </form>
  </details>;
}
