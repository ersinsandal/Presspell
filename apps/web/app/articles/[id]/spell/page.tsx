'use client';
import Link from 'next/link';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { InboxDetailContent } from '../../../inbox/[id]/InboxDetailContent';
import { SpellIcon } from '../../../spell-icon';

type Job = { id: string; revision: number; snapshotHash: string; channel: string; state: string; caption: string; url: string; account: string; automatic: boolean; approvable: boolean; error: string | null; media: { url: string; mime: string } | null };
type Preview = { title: string; articleVersionId: string; removed: boolean; paused: boolean; live: boolean; jobs: Job[] };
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
  const chosen = preview?.jobs.filter(j => j.approvable && selected.includes(j.id)) ?? [];
  const mediaReady = chosen.every(j => !j.media || loaded.includes(`${j.id}:${j.snapshotHash}`));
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
        <div className="actions"><button className="button" aria-expanded={openedJob === job.id} onClick={() => setOpenedJob(current => current === job.id ? null : job.id)}>{openedJob === job.id ? 'Kapat' : job.approvable ? 'Düzenle / ayrıntı' : job.automatic ? 'Yayın durumu' : 'Paylaşımı aç'}</button></div>
        {openedJob === job.id && <InboxDetailContent id={job.id} embedded />}
      </section>)}</div>
      <section className="panel"><h2>Diğer kanallar</h2><p>Telegram: {sharing?.telegramEnabled ? ({ SENT: 'Gönderildi', QUEUED: 'Gönderim sırasında / yayın izni bekleniyor', FAILED: 'Gönderilemedi', UNKNOWN: 'Sonuç doğrulanamadı' } as Record<string, string>)[sharing.telegramStatus ?? ''] ?? 'Bağlı; haber ekranından toplu işleme dahil edin.' : 'Bot bağlantısı gerekli.'}</p><p>WhatsApp kanalında son gönderim, Instagram hikâyesinde bağlantı etiketi ve X’te son paylaşım uygulamada tamamlanır.</p><div className="actions"><Link className="button" href={`/articles/${id}`}>Hazır uygulama paylaşımlarını aç</Link><Link className="button" href="/connections">Hesap bağlantıları</Link></div></section>
    </>}
  </main>;
}
