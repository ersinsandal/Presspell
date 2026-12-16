'use client';

import { useState, type FormEvent } from 'react';

type TrafficRow = { date: string; source: string; medium: string; content: string; sessions: number; users: number; clicks: number | null };
export type Traffic = { provenance: 'GA4_CSV'; rows: TrafficRow[]; more: boolean };
const integer = new Intl.NumberFormat('tr-TR');

export function TrafficReport({ data, importUrl, onImported }: { data: Traffic; importUrl?: string; onImported: () => void }) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !importUrl || busy) return;
    const form = event.currentTarget;
    setError('');
    setNotice('');
    if (file.size > 128 * 1024) { setError('CSV dosyası en fazla 128 KiB olabilir.'); return; }
    setBusy(true);
    try {
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const response = await fetch(importUrl, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv }) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error?.message || 'CSV içe aktarılamadı.');
      setNotice(`${value.data.rows} trafik satırı kaydedildi.`);
      form.reset();
      setFile(undefined);
      onImported();
    } catch (cause) {
      setError(cause instanceof TypeError ? 'Dosyanın UTF-8 kodlamasını veya ağ bağlantısını kontrol edin.' : cause instanceof Error ? cause.message : 'CSV içe aktarılamadı.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel">
    <h2>Site trafiği</h2>
    {data.rows.length > 0 ? <>
      <p>İçe aktarılan veri · GA4 CSV. Sayılar rapordaki gün, kaynak, aracı ve içerik boyutlarına aittir.</p>
      <div className="list">{data.rows.map(row => <article className="row" key={JSON.stringify([row.date, row.source, row.medium, row.content])}>
        <div><strong>{row.date} · {row.source} / {row.medium}</strong>{row.content && <p>{row.content}</p>}</div>
        <p>{integer.format(row.sessions)} oturum · {integer.format(row.users)} kullanıcı{row.clicks !== null && ` · ${integer.format(row.clicks)} tıklama`}</p>
      </article>)}</div>
      {data.more && <p>Seçili tarihlerdeki en yeni 100 satır gösteriliyor.</p>}
    </> : <p className="empty">Bu tarih aralığı için trafik verisi bağlı değil.</p>}
    {importUrl && <form onSubmit={upload}>
      <label htmlFor="traffic-file">GA4 CSV dosyası</label>
      <p className="muted">Sütunlar <code>date,source,medium,content,sessions,users</code> ve isteğe bağlı <code>clicks</code>. Aynı gün ve boyut için yeni dosya önceki sayıları günceller.</p>
      <div className="actions"><input id="traffic-file" type="file" accept=".csv,text/csv" required disabled={busy} onChange={event => setFile(event.target.files?.[0])} />
        <button className="button" type="submit" disabled={!file || busy}>{busy ? 'İçe aktarılıyor…' : 'CSV içe aktar'}</button></div>
    </form>}
    {error && <p role="alert" className="alert error">{error}</p>}
    {notice && <p role="status" className="alert success">{notice}</p>}
  </section>;
}
