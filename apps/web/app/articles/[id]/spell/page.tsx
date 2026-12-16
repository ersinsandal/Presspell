'use client';
import Link from 'next/link';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { InboxDetailContent, verifiedFile } from '../../../inbox/[id]/InboxDetailContent';
import { SpellIcon } from '../../../spell-icon';

type Job = { id: string; revision: number; snapshotHash: string; channel: string; state: string; caption: string; url: string; account: string; automatic: boolean; approvable: boolean; error: string | null; media: { url: string; mime: string } | null };
type Preview = { canonicalUrl: string; title: string; articleVersionId: string; removed: boolean; paused: boolean; live: boolean; jobs: Job[] };
type Sharing = { telegramEnabled: boolean; telegramStatus: string | null; whatsappChannelUrl: string };
const names: Record<string, string> = { INSTAGRAM_FEED: 'Instagram gönderi', FACEBOOK: 'Facebook sayfası', INSTAGRAM_STORY: 'Instagram hikâye / WhatsApp durum', X: 'X' };
const states: Record<string, string> = { PUBLISHED: 'Gönderildi', MANUAL_CONFIRMED: 'Paylaştığınızı onayladınız', READY: 'Hazır', OPENED: 'Paylaşım durumu bilinmiyor', APPROVAL: 'Onayınızı bekliyor', REVIEW: 'İnceleme gerekli', SCHEDULED: 'Sırada / zamanı bekleniyor', PAUSED: 'Durduruldu', UNKNOWN: 'Sonuç doğrulanamadı', FAILED: 'Hata', NEW: 'Hazırlanıyor', PREPARING: 'Hazırlanıyor' };
export default function SpellPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [workspace, setWorkspace] = useState(''); const [role, setRole] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null); const [sharing, setSharing] = useState<Sharing | null>(null);
  const [selected, setSelected] = useState<string[]>([]); const [loaded, setLoaded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [openedJob, setOpenedJob] = useState<string | null>(null);
  const [shareFiles, setShareFiles] = useState<Record<string, { file: File; sha256: string; snapshotHash: string }>>({});
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const initial = useRef(true);
  const path = `/api/v1/workspaces/${workspace}/articles/${id}/spell`;
  useEffect(() => { const controller = new AbortController(); void fetch('/api/v1/me', { signal: controller.signal }).then(async r => { if (r.status === 401) { window.location.assign('/login'); return; } const b = await r.json(); if (!r.ok || !b.data?.workspaces?.[0]) throw new Error('Çalışma alanı alınamadı.'); setWorkspace(b.data.workspaces[0].id); setRole(b.data.workspaces[0].role); }).catch(e => { if (!controller.signal.aborted) setError(e.message); }); return () => controller.abort(); }, []);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!workspace) return;
    try {
      const r = await fetch(path, { cache: 'no-store', signal }); const b = await r.json(); if (!r.ok) throw new Error(b.error?.message || 'Önizleme alınamadı.');
      const data = b.data as Preview;
      if (initial.current) { setSelected(data.jobs.filter(j => j.approvable).map(j => j.id)); initial.current = false; }
      setPreview(data);
      const sr = await fetch(`/api/v1/workspaces/${workspace}/sharing?articleId=${id}`, { cache: 'no-store', signal });
      if (sr.ok) setSharing((await sr.json()).data);
    } catch (e) { if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Önizleme alınamadı.'); }
  }, [path, workspace, id]);
  useEffect(() => { const controller = new AbortController(); void refresh(controller.signal); const timer = setInterval(() => { if (!busy && document.visibilityState === 'visible') void refresh(controller.signal); }, 10000); return () => { controller.abort(); clearInterval(timer); }; }, [refresh, busy]);
  useEffect(() => {
    if (!workspace || !preview) return;
    let active = true;
    const candidates = preview.jobs.filter(j => j.media && !j.automatic && ['INSTAGRAM_STORY', 'INSTAGRAM_FEED'].includes(j.channel));
    for (const job of candidates) {
      const saved = shareFiles[job.id];
      if (saved?.snapshotHash === job.snapshotHash) continue;
      void (async () => {
        const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace)}/jobs/${encodeURIComponent(job.id)}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('MEDIA_UNAVAILABLE');
        const data = (await response.json()).data;
        if (!data.media || data.snapshotHash !== job.snapshotHash) throw new Error('SNAPSHOT_CHANGED');
        const file = await verifiedFile(data.media);
        if (active) setShareFiles(previous => ({ ...previous, [job.id]: { file, sha256: data.media.sha256, snapshotHash: job.snapshotHash } }));
      })().catch(() => {});
    }
    return () => { active = false; };
  }, [preview, workspace]);
  const chosen = preview?.jobs.filter(j => j.approvable && selected.includes(j.id)) ?? [];
  const mediaReady = chosen.every(j => !j.media || loaded.includes(`${j.id}:${j.snapshotHash}`));
  async function shareX(job: Job) {
    if (busy || !workspace || role === 'VIEWER') return;
    const target = window.open('about:blank', '_blank');
    if (!target) { setError('Paylaşım penceresi engellendi. Tarayıcıda açılır pencerelere izin verip tekrar deneyin.'); return; }
    target.opener = null;
    setBusy(true); setError(''); setNotice('');
    try {
      if (job.approvable) {
        const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true, jobs: [{ id: job.id, revision: job.revision, snapshotHash: job.snapshotHash }] }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || 'Paylaşım onaylanamadı.');
        const result = body.data?.results?.[0];
        if (!result?.ok) throw new Error(result?.message || 'Paylaşım onaylanamadı.');
        if (!['READY', 'OPENED'].includes(result.state)) throw new Error('Paylaşım henüz hazır değil; zamanlama veya yayın ayarlarını kontrol edin.');
      }
      const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace)}/jobs/${encodeURIComponent(job.id)}/handoff/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: '{}' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'X paylaşımı açılamadı.');
      const intent = new URL(body.data?.intentUrl);
      if (intent.protocol !== 'https:' || intent.hostname !== 'x.com' || intent.pathname !== '/intent/tweet' || intent.username || intent.password) throw new Error('X paylaşım bağlantısı doğrulanamadı.');
      target.location.replace(intent.href);
      setNotice('X paylaşım ekranı açıldı. Gönderiyi X’te tamamlayın.');
      await refresh();
    } catch (e) { target.close(); setError(e instanceof Error ? e.message : 'X paylaşımı açılamadı.'); }
    finally { setBusy(false); }
  }
  async function approveOne(job: Job): Promise<string> {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true, jobs: [{ id: job.id, revision: job.revision, snapshotHash: job.snapshotHash }] }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Paylaşım başlatılamadı.');
    const result = body.data?.results?.[0];
    if (!result?.ok) throw new Error(result?.message || 'Paylaşım başlatılamadı.');
    return result.state;
  }
  async function startAutomatic(job: Job) {
    if (busy || !job.approvable) return;
    setBusy(true); setError(''); setNotice('');
    try { const state = await approveOne(job); setNotice(state === 'PUBLISHED' ? 'Paylaşım yayımlandı.' : 'Paylaşım kuyruğa alındı; durum kartta güncellenir.'); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Paylaşım başlatılamadı.'); }
    finally { setBusy(false); }
  }
  async function shareFile(job: Job, target: 'story' | 'status' | 'feed') {
    const ready = shareFiles[job.id];
    if (busy || !ready || ready.snapshotHash !== job.snapshotHash) return;
    if (!navigator.canShare?.({ files: [ready.file] }) || !navigator.share) { setError('Bu cihaz dosya paylaşımını desteklemiyor. Ayrıntılardan görseli indirip paylaşın.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      if (job.approvable && !['READY', 'OPENED'].includes(await approveOne(job))) throw new Error('Paylaşım henüz hazır değil; zamanlama ayarlarını kontrol edin.');
      const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace)}/jobs/${encodeURIComponent(job.id)}/handoff/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: '{}' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Paylaşım açılamadı.');
      if (body.data?.media?.sha256 !== ready.sha256) throw new Error('Görsel değişti; sayfayı yenileyin.');
      const text = target === 'feed' ? body.data.caption : body.data.url;
      const share = navigator.share({ files: [ready.file] });
      const copied = navigator.clipboard?.writeText(text).then(() => true, () => false) ?? Promise.resolve(false);
      await share;
      setNotice(await copied ? 'Paylaşım menüsü açıldı; metin panoya kopyalandı.' : 'Paylaşım menüsü açıldı; bağlantı veya açıklamayı ayrıntılardan kopyalayın.');
      await refresh();
    } catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? `Paylaşım menüsü açılamadı: ${e.message}. Ayrıntılardan yeniden deneyin.` : 'Paylaşım menüsü açılamadı.'); }
    finally { setBusy(false); }
  }
  async function shareWhatsappChannel() {
    if (!sharing?.whatsappChannelUrl || !preview?.canonicalUrl) return;
    const channel = new URL(sharing.whatsappChannelUrl);
    if (channel.protocol !== 'https:' || !['whatsapp.com', 'www.whatsapp.com'].includes(channel.hostname) || !/^\/channel\/[A-Za-z0-9_-]+$/.test(channel.pathname) || channel.username || channel.password) { setError('WhatsApp kanal adresi geçersiz.'); return; }
    const target = window.open('about:blank', '_blank');
    if (!target) { setError('WhatsApp penceresi engellendi. Açılır pencerelere izin verip tekrar deneyin.'); return; }
    target.opener = null;
    try { await navigator.clipboard.writeText(preview.canonicalUrl); target.location.replace(channel.href); setNotice('Kanal açıldı; haber bağlantısı kopyalandı.'); }
    catch { target.location.replace(channel.href); setError('Kanal açıldı; bağlantı kopyalanamadı. İçerik ayrıntılarından kopyalayın.'); }
  }
  async function startTelegram() {
    if (!preview?.canonicalUrl || !sharing?.telegramEnabled || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace)}/articles/import`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ urls: [preview.canonicalUrl], action: 'PREPARE', channels: ['TELEGRAM'] }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Telegram işlemi başlatılamadı.');
      setNotice('Telegram için haber kuyruğa alınıyor; yayın izni ve bağlantı durumu uygulanır.'); await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Telegram işlemi başlatılamadı.'); }
    finally { setBusy(false); }
  }
  async function cast() {
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true, jobs: chosen.map(({ id, revision, snapshotHash }) => ({ id, revision, snapshotHash })) }) });
      const b = await r.json(); if (!r.ok) throw new Error(b.error?.message || 'Spell başlatılamadı.');
      const results = b.data.results as { id: string; ok: boolean; message?: string }[];
      setNotice(`${results.filter(x => x.ok).length} paylaşım onaylandı. Otomatik kanallar yayın izinleri ve zamanlamaya göre ilerler; diğerlerini uygulamada tamamlayın.`);
      const failed = results.filter(x => !x.ok); if (failed.length) setError(failed.map(x => `${names[preview?.jobs.find(j => j.id === x.id)?.channel ?? ''] ?? 'Paylaşım'}: ${x.message}`).join(' · '));
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'İşlem tamamlanamadı.'); } finally { setBusy(false); }
  }
  return <main className="content spell-page"><Link href={`/articles/${id}`}>← Habere dön</Link><header className="spell-hero"><SpellIcon className="spell-hero-icon" /><p className="eyebrow">PRESSPELL / SPELL MODU</p><h1>Bir haber, her yerde.</h1><p>Seç, Spell’e bas, paylaşım başlasın.</p></header>
    {error && <p role="alert" className="alert error">{error}</p>}{notice && <p role="status" className="alert success">{notice}</p>}
    {!preview && !error && <p role="status">Paylaşımlar yükleniyor…</p>}
    {preview && <><h2>{preview.title}</h2>{preview.removed && <p className="alert error">Haber kaldırılmış; yayın onaylanamaz.</p>}
      {(preview.paused || !preview.live) && <p className="spell-warning">{preview.paused ? 'Genel yayın durdurulmuş.' : 'Otomatik canlı yayın kapalı.'} Onay vermek bu ayarı değiştirmez. <Link href="/automations">Yayın ayarları ↗</Link></p>}
      {!preview.jobs.length && <section className="panel"><h2>Önce içerikleri hazırlayın</h2><p>Haber ekranında platformları birlikte seçin. Hazır içerikler burada tek onayla ilerler.</p><Link className="button primary" href={`/articles/${id}`}>Platformları seç ve hazırla</Link></section>}
      {chosen.length > 0 && role !== 'VIEWER' && <section className="spell-confirm panel"><button className="button primary spell-button" disabled={busy || !mediaReady || preview.removed} onClick={() => void cast()}><SpellIcon />{busy ? 'Spell işleniyor…' : `Spell — ${chosen.length} paylaşımı onayla`}</button>{!mediaReady && <p>Görseller yükleniyor…</p>}</section>}
      <div className="spell-grid">{preview.jobs.map(job => <section className="panel spell-card" key={`${job.id}:${job.snapshotHash}`}><header><h3>{names[job.channel] ?? job.channel}</h3><span className="badge">{states[job.state] ?? job.state}</span></header><p className="spell-account">{job.account} · {job.automatic ? 'Otomatik yayın' : 'Uygulamada paylaşılır'}</p>
        {job.media && (job.media.mime === 'video/mp4' ? <video controls src={job.media.url} className="spell-media" onLoadedData={() => setLoaded(v => [...v, `${job.id}:${job.snapshotHash}`])} onError={() => setError('Önizleme yüklenemedi; bu paylaşım onaylanamaz.')} /> : <img src={job.media.url} alt={`${names[job.channel]} önizlemesi`} className="spell-media" onLoad={() => setLoaded(v => [...v, `${job.id}:${job.snapshotHash}`])} onError={() => setError('Önizleme yüklenemedi; bu paylaşım onaylanamaz.')} />)}
        <details className="spell-details"><summary>İçeriği gör</summary>{job.caption && <div className="spell-caption">{job.caption}</div>}<p className="handoff-url">{job.url}</p></details>{job.error && <p className="alert error">{job.error}</p>}
        {job.approvable && role !== 'VIEWER' && <label><input type="checkbox" checked={selected.includes(job.id)} onChange={e => { setSelected(v => e.target.checked ? [...v, job.id] : v.filter(x => x !== job.id)); }} /> Spell onayına dahil et</label>}
        <div className="actions">{job.automatic && job.approvable && role !== 'VIEWER' && <button className="button primary" disabled={busy || Boolean(job.media && !loaded.includes(`${job.id}:${job.snapshotHash}`)) || preview.removed} onClick={() => void startAutomatic(job)}>Paylaşımı başlat</button>}{!job.automatic && job.media && ['INSTAGRAM_STORY', 'INSTAGRAM_FEED'].includes(job.channel) && (job.approvable || ['READY', 'OPENED'].includes(job.state)) && role !== 'VIEWER' && <><button className="button primary" disabled={busy || !shareFiles[job.id] || shareFiles[job.id]?.snapshotHash !== job.snapshotHash || preview.removed} onClick={() => void shareFile(job, job.channel === 'INSTAGRAM_STORY' ? 'story' : 'feed')}>{job.channel === 'INSTAGRAM_STORY' ? 'Hikâyeyi paylaş' : 'Gönderiyi paylaş'}</button>{job.channel === 'INSTAGRAM_STORY' && <button className="button" disabled={busy || !shareFiles[job.id] || shareFiles[job.id]?.snapshotHash !== job.snapshotHash || preview.removed} onClick={() => void shareFile(job, 'status')}>WhatsApp durum</button>}</>}{job.channel === 'X' && role !== 'VIEWER' && (job.approvable || ['READY', 'OPENED'].includes(job.state)) && <button className="button primary" disabled={busy || preview.removed} onClick={() => void shareX(job)}>X’te paylaş ↗</button>}<button className="button" aria-expanded={openedJob === job.id} onClick={() => setOpenedJob(current => current === job.id ? null : job.id)}>{openedJob === job.id ? 'Kapat' : job.channel === 'X' ? 'Düzenle / ayrıntı' : job.approvable ? 'Düzenle / ayrıntı' : job.automatic ? 'Yayın durumu' : 'Paylaşımı aç'}</button></div>
        {openedJob === job.id && <InboxDetailContent id={job.id} embedded />}
      </section>)}</div>
      <section className="panel"><h2>Diğer kanallar</h2><div className="actions">{sharing?.telegramEnabled && !sharing.telegramStatus && role !== 'VIEWER' && <button className="button primary" disabled={busy || preview.removed} onClick={() => void startTelegram()}>Telegram kanalına gönder</button>}{sharing?.telegramStatus && <span>Telegram: {({ SENT: 'Gönderildi', QUEUED: 'Sırada', SENDING: 'Gönderiliyor', FAILED: 'Gönderilemedi', UNKNOWN: 'Sonuç doğrulanamadı', REVIEW: 'İnceleme gerekli' } as Record<string, string>)[sharing.telegramStatus] || sharing.telegramStatus}</span>}{sharing?.whatsappChannelUrl && role !== 'VIEWER' && <button className="button" disabled={busy || preview.removed} onClick={() => void shareWhatsappChannel()}>WhatsApp kanalını aç</button>}{!sharing?.telegramEnabled && !sharing?.whatsappChannelUrl && <Link href="/connections">Kanal bağlantılarını ayarla</Link>}</div></section>
    </>}
  </main>;
}
