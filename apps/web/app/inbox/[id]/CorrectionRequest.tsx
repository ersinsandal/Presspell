'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';

export type CorrectionTerms = { articleVersionId: string; rights: 'IMAGE' | 'CONTENT' | 'NONE'; requestId?: string };
type CorrectionStatus = { requestId: string; status: 'QUEUED' | 'READY' | 'FAILED'; jobId?: string; error?: string };

export function CorrectionRequest({ workspaceId, jobId, articleId, revision, terms }: {
  workspaceId: string; jobId: string; articleId: string; revision: number; terms: CorrectionTerms;
}) {
  const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/jobs/${encodeURIComponent(jobId)}/corrections`;
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CorrectionStatus | null>(terms.requestId ? { requestId: terms.requestId, status: 'QUEUED' } : null);
  const requestId = result?.status === 'QUEUED' ? result.requestId : null;

  useEffect(() => {
    if (!requestId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const response = await fetch(`${path}/${encodeURIComponent(requestId!)}`, { cache: 'no-store', signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || 'Düzeltme durumu alınamadı.');
        if (controller.signal.aborted) return;
        setError('');
        setResult(body.data as CorrectionStatus);
        if (body.data.status !== 'QUEUED') return;
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'Düzeltme durumu alınamadı.');
      }
      timer = setTimeout(() => void check(), 3000);
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, requestId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError('');
    try {
      const response = await fetch(path, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision, reason: reason.trim(), confirmed, articleVersionId: terms.articleVersionId,
          ...(terms.rights === 'IMAGE' ? { imageRightsConfirmed: rightsConfirmed } : {}),
          ...(terms.rights === 'CONTENT' ? { contentRightsConfirmed: rightsConfirmed } : {}),
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Düzeltme hazırlığı başlatılamadı.');
      setResult(body.data as CorrectionStatus);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Düzeltme hazırlığı başlatılamadı.');
    } finally {
      setSending(false);
    }
  }

  return <section className="panel">
    <h2>Düzeltme gerekli</h2>
    <p>Yayımdan sonra haber değişti. <Link href={`/articles/${encodeURIComponent(articleId)}`}>Kaynak sürümlerini karşılaştır</Link></p>
    <p>Düzeltme ayrı bir iş olarak hazırlanır ve editör onayına gider.</p>
    {error && <p className="alert error" role="alert">{error}</p>}
    {result?.status === 'QUEUED' && <p role="status">Düzeltme işi hazırlanıyor…</p>}
    {result?.status === 'READY' && result.jobId && <Link className="button primary" href={`/inbox/${encodeURIComponent(result.jobId)}`}>Düzeltme işini aç</Link>}
    {result?.status === 'FAILED' && <p className="alert error" role="alert">{result.error || 'Düzeltme işi hazırlanamadı.'}</p>}
    {(!result || result.status === 'FAILED') && <form className="handoff-actions" onSubmit={submit}>
      <label htmlFor="correction-reason">Düzeltme gerekçesi</label>
      <textarea id="correction-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required />
      {terms.rights !== 'NONE' && <label><input type="checkbox" required checked={rightsConfirmed} onChange={event => setRightsConfirmed(event.target.checked)} /> {terms.rights === 'IMAGE' ? 'Görseli bu düzeltmede kullanma hakkımızı onaylıyorum' : 'Haber metnini bu düzeltmede kullanma hakkımızı onaylıyorum'}</label>}
      <label><input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> Güncel haber sürümünü inceledim ve yeni düzeltme işi istiyorum</label>
      <button className="button primary" disabled={sending || !reason.trim() || !confirmed || (terms.rights !== 'NONE' && !rightsConfirmed)}>{sending ? 'Kuyruğa ekleniyor…' : 'Düzeltme işini hazırla'}</button>
    </form>}
  </section>;
}
