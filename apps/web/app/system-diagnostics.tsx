'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

type Health = {
  database: 'ONLINE';
  worker: { status: 'ONLINE' | 'STALE' | 'UNAVAILABLE'; checkedAt: string | null; lastCycleAt: string | null; ffmpegAvailable: boolean | null; pageCapture?: 'READY' | 'DISABLED' | 'UNAVAILABLE' };
  mediaDisk: { availableBytes: number; low: boolean } | null;
  latestFeedCheck: string | null;
  failingFeeds: number;
  mediaOriginConfigured: boolean;
  pageCaptureEnabled: boolean;
  aiProvider: 'DISABLED' | 'ollama' | 'gemini_free';
  connectedAccounts: number;
  accountsRequiringAttention: number;
};
const date = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
const size = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 });
const moment = (value: string | null) => value ? date.format(new Date(value)) : 'Henüz yok';

export function SystemDiagnostics({ workspaceId }: { workspaceId: string }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const endpoint = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/settings/diagnostics`;
    fetch(endpoint, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Sağlık verileri alınamadı.');
      setHealth(body.data);
      setError('');
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Sağlık verileri alınamadı.');
    });
    return () => controller.abort();
  }, [refresh, workspaceId]);

  const disk = health?.mediaDisk;
  const worker = health?.worker;
  return <section className="panel">
    <div className="panel-title"><h2>Sistem sağlığı</h2><button className="button" type="button" onClick={() => setRefresh(value => value + 1)}>Yenile</button></div>
    {error && <p className="alert error" role="alert">{error}</p>}
    {!health && !error && <p role="status">Durum alınıyor…</p>}
    {health && worker && <dl>
      <dt>PostgreSQL</dt><dd>{health.database === 'ONLINE' ? 'Bağlı' : 'Erişilemiyor'}</dd>
      <dt>Worker</dt><dd>{worker.status === 'ONLINE' ? 'Çalışıyor' : worker.status === 'STALE' ? 'Güncel işleri kontrol edin' : 'Sinyal alınamadı'} · Son sinyal {moment(worker.checkedAt)} · Son döngü {moment(worker.lastCycleAt)}</dd>
      <dt>FFmpeg</dt><dd>{worker.ffmpegAvailable === true ? 'Worker tarafından bulundu' : worker.ffmpegAvailable === false ? 'Worker tarafından bulunamadı' : 'Worker kontrolü bekleniyor'}</dd>
      <dt>Medya depolaması</dt><dd>{disk ? `${size.format(disk.availableBytes / 1024 ** 3)} GiB boş${disk.low ? ' · Boş alan 1 GiB altında' : ''}` : 'Boş alan ölçülemedi'}</dd>
      <dt>RSS</dt><dd>Son kontrol {moment(health.latestFeedCheck)} · Art arda hata veren kaynak {health.failingFeeds} · <Link href="/sources">Kaynaklar</Link></dd>
      <dt>Meta</dt><dd>{health.connectedAccounts} bağlı hesap · {health.accountsRequiringAttention} kontrol bekliyor · <Link href="/connections">Bağlantılar</Link></dd>
      <dt>Genel medya adresi</dt><dd>{health.mediaOriginConfigured ? 'HTTPS adresi yapılandırılmış · Gönderimden önce erişim kontrolü gerekir' : 'HTTPS adresi yapılandırılmamış'}</dd>
      <dt>Gerçek sayfa ekran görüntüsü</dt><dd>{health.pageCaptureEnabled ? 'İzole tarayıcı hazır' : worker.pageCapture === 'UNAVAILABLE' ? 'İzole tarayıcı sinyali alınamadı. Haber kartı kullanılıyor.' : 'Kapalı. Haber kartı kullanılıyor.'}</dd>
      <dt>Instagram metin seçimi</dt><dd>{health.aiProvider === 'ollama' ? 'Yerel Ollama' : health.aiProvider === 'gemini_free' ? 'Gemini ücretsiz katman' : 'Yerel cümle seçimi'}</dd>
    </dl>}
  </section>;
}
