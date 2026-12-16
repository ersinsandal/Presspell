'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { TrafficReport, type Traffic } from './traffic-report';

const metrics = {
  articlesDetected: 'Algılanan haber', jobsCreated: 'Oluşturulan iş', apiPublished: 'API ile yayımlanan',
  manualConfirmed: 'Manuel onaylanan', pending: 'Şu an bekleyen', failed: 'Başarısız', unknown: 'Sonucu belirsiz',
} as const;
const labels: Record<string, string> = {
  INSTAGRAM_FEED: 'Instagram Akış', INSTAGRAM_STORY: 'Instagram Hikâye', FACEBOOK: 'Facebook', X: 'X',
  PUBLISHED: 'API ile yayımlandı', MANUAL_CONFIRMED: 'Manuel onaylandı', FAILED: 'Başarısız', UNKNOWN: 'Sonuç doğrulanamadı',
  READY: 'Paylaşıma hazır', REVIEW: 'İnceleme gerekli', APPROVAL: 'Onay bekliyor', SCHEDULED: 'Planlandı', QUEUED: 'Kuyrukta', PAUSED: 'Duraklatıldı',
};
type Analytics = {
  from: string;
  to: string;
  timezone: string;
  totals: Record<keyof typeof metrics, number>;
  apiSuccessRatio: number | null;
  apiSuccessDenominator: number;
  channels: { channel: string; state: string; count: number }[];
  dailyChannels: { day: string; channel: string; count: number }[];
  latency: Record<'preparation' | 'processing', { samples: number; averageSeconds: number | null }>;
  trend: { day: string; apiPublished: number; manualConfirmed: number; failed: number; unknown: number }[];
  traffic: Traffic;
};
const formatNumber = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });

export default function AnalyticsPage() {
  const [result, setResult] = useState<{ endpoint: string; data: Analytics; canImport: boolean } | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [manualMinutes, setManualMinutes] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: 'no-store', signal: controller.signal } as const;
    async function load() {
      try {
        const me = await fetch('/api/v1/me', options).then(response => response.json());
        const workspace = me.data?.workspaces?.[0];
        if (!workspace) throw new Error('Oturum veya çalışma alanı bulunamadı.');
        const endpoint = `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/analytics`;
        const response = await fetch(endpoint, options);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || 'Analiz alınamadı.');
        setResult({ endpoint, data: body.data, canImport: ['OWNER', 'ADMIN'].includes(workspace.role) });
        setError('');
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Analiz alınamadı.');
      }
    }
    void load();
    return () => controller.abort();
  }, [reload]);

  const data = result?.data;
  const estimateMinutes = Number(manualMinutes);
  const dailyJobs = new Map<string, Analytics['dailyChannels']>();
  for (const row of data?.dailyChannels ?? []) dailyJobs.set(row.day, [...(dailyJobs.get(row.day) ?? []), row]);
  const csvUrl = result ? `${result.endpoint}/export?${new URLSearchParams({ from: result.data.from, to: result.data.to })}` : null;
  return <main className="content">
    <p><Link href="/dashboard">← Ana sayfa</Link></p>
    <div className="heading"><h1>Analiz</h1>{csvUrl && <a className="button" href={csvUrl} download>İç işlem verilerini CSV indir</a>}</div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {!data && !error && <p role="status">Veriler yükleniyor…</p>}
    {data && <>
      <p className="lead">Son 30 gündeki dahili işlem sonuçları · {data.timezone}.</p>
      <div className="stats">{(Object.keys(metrics) as (keyof typeof metrics)[]).map(metric => <div className="stat" key={metric}>
        <span>{metrics[metric]}</span><strong>{data.totals[metric]}</strong>
      </div>)}</div>
      <section className="panel"><h2>API sonucu</h2>
        <p>{data.apiSuccessRatio === null ? 'Hesaplanabilir API sonucu yok.' : `%${(data.apiSuccessRatio * 100).toFixed(1)} başarı · ${data.apiSuccessDenominator} tamamlanmış API işi`}</p>
        <p>Oran, yayımlanan ve API denemesi başarısız olan işler üzerinden hesaplanır. Bekleyen sayısı güncel kuyruğu gösterir.</p>
      </section>
      <section className="panel"><h2>İşlem süreleri</h2>
        {([['preparation', 'İşin açılmasından ilk fotoğraf veya hikâye çıktısına'], ['processing', 'Başarılı API yayın denemesi']] as const).map(([kind, label]) => {
          const timing = data.latency[kind];
          return <div className="row" key={kind}><span>{label}</span><strong>{timing.averageSeconds === null ? 'Ölçüm yok' : `${formatNumber.format(timing.averageSeconds)} sn · ${timing.samples} ölçüm`}</strong></div>;
        })}
        <label>Manuel yayın başına tahmini süre (dk)
          <input type="number" min="0.5" max="120" step="0.5" value={manualMinutes} onChange={event => setManualMinutes(event.target.value)} />
        </label>
        <p>Girilen süre, API ile yayımlanan iş sayısıyla çarpılır.</p>
        {estimateMinutes >= 0.5 && estimateMinutes <= 120 && <p role="status"><strong>Tahmini kazanılan süre {formatNumber.format(estimateMinutes * data.totals.apiPublished)} dk</strong></p>}
      </section>
      <section className="panel"><h2>Kanal ve durum</h2>
        {data.channels.length ? data.channels.map(row => <div className="row" key={`${row.channel}:${row.state}`}>
          <span>{labels[row.channel] || row.channel} · {labels[row.state] || row.state}</span><strong>{row.count}</strong>
        </div>) : <p className="empty">Bu aralıkta iş yok.</p>}
      </section>
      <section className="panel"><h2>Günlük sonuçlar</h2>
        {data.trend.length ? data.trend.map(row => <div className="row" key={row.day}>
          <strong>{row.day}</strong><span>API {row.apiPublished} · Manuel {row.manualConfirmed} · Hata {row.failed} · Belirsiz {row.unknown}</span>
        </div>) : <p className="empty">Bu aralıkta sonuç yok.</p>}
      </section>
      <section className="panel"><h2>Kanal başına günlük iş</h2>
        {dailyJobs.size ? [...dailyJobs].reverse().map(([day, rows]) => <div className="row" key={day}>
          <strong>{day}</strong><span>{rows.map(row => `${labels[row.channel] || row.channel} ${row.count}`).join(' · ')}</span>
        </div>) : <p className="empty">Bu aralıkta iş yok.</p>}
      </section>
      {result && <TrafficReport data={data.traffic} importUrl={result.canImport ? `${result.endpoint}/import` : undefined} onImported={() => setReload(value => value + 1)} />}
    </>}
  </main>;
}
