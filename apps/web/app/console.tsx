'use client';

import Link from 'next/link';
import { activePublicationName, type PublicationSource } from './publication-name';
import { SpellSettings } from './spell-settings';
import { MetaAppSettings } from './meta-app-settings';
import { WhatsappSettings } from './whatsapp-settings';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { InboxNotifications } from './inbox-notifications';
import { SystemDiagnostics } from './system-diagnostics';
import { CaptionSettings } from './caption-settings';
import { MembersSettings } from './members-settings';

type Workspace = { id: string; slug: string; displayName: string; role: string };
type Me = { user: { id: string; displayName: string; email: string }; workspaces: Workspace[] };
type Dashboard = { detectedToday: number; apiPublishedToday: number; manualConfirmedToday: number; pending: number; errors: number; sourceCount: number; latestFeedCheck: string | null; worker?: { status: string; checkedAt: string | null }; liveEnabled?: boolean; masterPaused?: boolean };
type Article = { id: string; canonicalUrl: string; status: string; firstSeenAt: string; versions: { title: string; category: string | null; qualityStatus: string }[] };
type Source = { id: string; name: string; siteBase: string; rssEnabled: boolean; manualEnabled: boolean; intervalSeconds: number; revision: number; selectorProfile?: SelectorProfile; feeds: { id: string; url: string; active: boolean; revision: number; lastPollAt: string | null }[] };
type Job = { id: string; channel: string; state: string; runAt: string; title?: string; articleVersion?: { title: string } | null };
type Envelope<T> = { data: T; meta?: { nextCursor?: string | null }; error?: { message: string; code: string } };

const navigation = [['/dashboard', 'Haberler'], ['/settings', 'Ayarlar']] as const;
const status: Record<string, string> = {
  NEW: 'Yeni', REVIEW: 'İnceleme gerekli', APPROVAL: 'Onay bekliyor', OPENED: 'Paylaşım ekranı açıldı', MANUAL_CONFIRMED: 'Manuel olarak onaylandı', RETRY: 'Tekrar denenecek', FAILED: 'Başarısız',
  BASELINED: 'Başlangıç kaydı', DETECTED: 'Yeni haber', FETCHING: 'Alınıyor', READY: 'Hazır', NEEDS_REVIEW: 'İnceleme gerekli', RETRY_WAIT: 'Tekrar denenecek', SOURCE_UNAVAILABLE: 'Kaynağa ulaşılamıyor', REMOVED: 'Kaldırıldı', ARCHIVED: 'Arşivlendi', CREATED: 'Yeni', PREPARING: 'Hazırlanıyor', AWAITING_APPROVAL: 'Onay bekliyor', SCHEDULED: 'Planlandı', QUEUED: 'Kuyrukta', PUBLISHING: 'Yayımlanıyor', READY_HANDOFF: 'Paylaşıma hazır', HANDOFF_OPENED: 'Paylaşım ekranı açıldı', CONFIRMED_MANUAL: 'Manuel olarak onaylandı', PUBLISHED: 'API ile yayımlandı', PAUSED: 'Duraklatıldı', SKIPPED: 'Atlandı', CANCELLED: 'İptal edildi', FAILED_PERMANENT: 'Başarısız', UNKNOWN: 'Sonuç doğrulanamadı'
};
const formatDate = (value: string | null | undefined) => value ? new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Istanbul' }).format(new Date(value)) : 'Henüz yok';
async function api<T>(path: string, options: RequestInit = {}): Promise<Envelope<T>> {
  const response = await fetch(`/api/v1${path}`, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }, credentials: 'same-origin', cache: 'no-store' });
  const body = await response.json() as Envelope<T>;
  if (!response.ok) throw new Error(body.error?.message || `İşlem tamamlanamadı (${response.status}).`);
  return body;
}

export function Console({ section }: { section: string }) {
  const [me, setMe] = useState<Me | null>(null);
  const [publication, setPublication] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Dashboard | Article[] | Source[] | Job[] | null>(null);
  const [notice, setNotice] = useState('');
  const [urls, setUrls] = useState('');
  const [applyRules, setApplyRules] = useState(false);
  const [prepareX, setPrepareX] = useState(false);
  const [prepareStory, setPrepareStory] = useState(false);
  const [prepareFeed, setPrepareFeed] = useState(false);
  const [prepareFacebook, setPrepareFacebook] = useState(false);
  const [prepareTelegram, setPrepareTelegram] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [contentRightsConfirmed, setContentRightsConfirmed] = useState(false);
  const [facebookLink, setFacebookLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const workspace = me?.workspaces[0];
  const canImport = workspace && ['OWNER', 'ADMIN', 'EDITOR'].includes(workspace.role);
  const needsImageRights = prepareStory || prepareFeed || (prepareFacebook && !facebookLink);

  useEffect(() => {
    if (!workspace?.id) return;
    let active = true;
    setPublication(null);
    void api<PublicationSource[]>(`/workspaces/${encodeURIComponent(workspace.id)}/sources`).then(({ data }) => { if (active) setPublication(activePublicationName(data)); }).catch(() => {});
    return () => { active = false; };
  }, [workspace?.id]);

  useEffect(() => { api<Me>('/me').then(({ data }) => setMe(data)).catch(() => { window.location.href = '/login'; }); }, []);
  useEffect(() => {
    if (!workspace || section !== 'articles') return;
    const controller = new AbortController();
    void api<{ channels: { channel: string; textOptions?: { postType?: string } }[] }>(`/workspaces/${encodeURIComponent(workspace.id)}/channels`, { signal: controller.signal })
      .then(({ data }) => setFacebookLink(data.channels.some(channel => channel.channel === 'FACEBOOK' && channel.textOptions?.postType === 'LINK'))).catch(() => {});
    return () => controller.abort();
  }, [section, workspace]);
  const load = useCallback(async (background = false) => {
    if (!workspace) return;
    if (!background) { setLoading(true); setError(''); }
    const path: Record<string, string> = { dashboard: 'dashboard', articles: 'articles', sources: 'sources', queue: 'jobs', inbox: 'inbox' };
    if (!path[section]) { setLoading(false); setData(null); return; }
    try { const result = await api<Dashboard | Article[] | Source[] | Job[]>(`/workspaces/${encodeURIComponent(workspace.id)}/${path[section]}`); setData(result.data); if (background) setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Veriler alınamadı.'); }
    finally { if (!background) setLoading(false); }
  }, [section, workspace]);
  useEffect(() => {
    void load();
    if (!['queue', 'inbox'].includes(section)) return;
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(true); };
    const timer = setInterval(refreshVisible, 12_000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refreshVisible); };
  }, [load, section]);

  async function importArticle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!workspace) return;
    const list = urls.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (!list.length || list.length > 20) { setError('Bir ile 20 arasında haber bağlantısı girin.'); return; }
    if (!applyRules && needsImageRights && !rightsConfirmed) { setError('Fotoğraf veya hikâye hazırlamak için görsel kullanım hakkını onaylayın.'); return; }
    if (!applyRules && prepareFacebook && facebookLink && !contentRightsConfirmed) { setError('Bağlantı paylaşımı için haberin kullanım hakkını onaylayın.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const channels = [...(prepareX ? ['X'] : []), ...(prepareStory ? ['INSTAGRAM_STORY'] : []), ...(prepareFeed ? ['INSTAGRAM_FEED'] : []), ...(prepareFacebook ? ['FACEBOOK'] : []), ...(prepareTelegram ? ['TELEGRAM'] : [])];
      const action = applyRules ? 'APPLY_RULES' : channels.length ? 'PREPARE' : 'PREVIEW';
      await api(`/workspaces/${encodeURIComponent(workspace.id)}/articles/import`, {
        method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ urls: list, action, ...(channels.length ? { channels } : {}), ...(action === 'PREVIEW' ? {} : { imageRightsConfirmed: rightsConfirmed, contentRightsConfirmed }) }),
      });
      setUrls(''); setRightsConfirmed(false); setContentRightsConfirmed(false); setNotice('Bağlantılar alınmak üzere kuyruğa eklendi. Sonuçları haberler ve paylaşım kutusundan izleyebilirsiniz.'); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Haber eklenemedi.'); }
    finally { setBusy(false); }
  }
  async function logout() { try { await api('/auth/logout', { method: 'POST' }); window.location.href = '/login'; } catch (cause) { setError(cause instanceof Error ? cause.message : 'Çıkış yapılamadı.'); } }
  async function switchWorkspace(workspaceId: string) {
    setBusy(true); setError('');
    try { await api('/me/workspace', { method: 'POST', body: JSON.stringify({ workspaceId }) }); window.location.assign('/dashboard'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Çalışma alanı değiştirilemedi.'); setBusy(false); }
  }
  const titles: Record<string, string> = { dashboard: 'Ana sayfa', articles: 'Haberler', inbox: 'Paylaşım', queue: 'Kuyruk', sources: 'Kaynaklar', settings: 'Ayarlar' };
  return <div className="shell">
    <aside className="sidebar"><Link className="brand" href="/dashboard"><img className="brand-mark" src="/presspell-mark.png" alt="" /><span>presspell</span></Link><div className="sidebar-caption">ÇALIŞMA ALANI</div><div className="sidebar-publication"><span className="publication-indicator" aria-hidden="true" /><div><strong>{publication || workspace?.displayName || 'Yükleniyor…'}</strong><small>Haber merkezi</small></div></div><div className="sidebar-caption nav-caption">MENÜ</div><nav aria-label="Ana menü">{navigation.map(([href, label]) => <Link className={href === `/${section}` ? 'nav-link active' : 'nav-link'} href={href} key={href}><svg className="nav-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">{href === '/dashboard' ? <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 9h4v5H7zM14 9h3M14 12h3M7 17h10"/></> : <><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l1.4-1.1-1.4-2.4-1.7.6a7.3 7.3 0 0 0-2-1.2L15 5h-3l-.4 1.7a7 7 0 0 0-2 1.2l-1.7-.6-1.4 2.4 1.4 1.1a7 7 0 0 0 0 2.4l-1.4 1.1 1.4 2.4 1.7-.6a7 7 0 0 0 2 1.2L12 19h3l.4-1.7a7.3 7.3 0 0 0 2-1.2l1.7.6 1.4-2.4-1.4-1.1c.1-.4.1-.8.1-1.2z"/></>}</svg>{label}</Link>)}</nav><div className="sidebar-foot"><span>Bir haber. Her yerde.</span><button className="link-button" onClick={logout}>Çıkış yap</button></div></aside>
    <main className="main"><header className="topbar">{(me?.workspaces.length ?? 0) > 1 ? <select className="workspace-select" aria-label="Çalışma alanını değiştir" value={workspace?.id} disabled={busy} onChange={event => void switchWorkspace(event.target.value)}>{me?.workspaces.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}</select> : <div className="topbar-publication"><span>HABER MERKEZİ</span><strong>{publication || workspace?.displayName || 'Presspell'}</strong></div>}<div className="topbar-user"><span className="user-avatar" aria-hidden="true">{me?.user?.displayName?.trim().charAt(0).toLocaleUpperCase('tr-TR') || 'P'}</span><span>{me?.user?.displayName}</span></div></header><div className="content"><div className="heading"><div><p className="eyebrow">HABER MERKEZİ</p><h1>{titles[section] || 'Sayfa bulunamadı'}</h1></div>{canImport && <Link className="button primary" href="/articles#haber-ekle">+ Haber ekle</Link>}</div>
      {error && <div role="alert" className="alert error">{error}</div>}{notice && <div role="status" className="alert success">{notice}</div>}
      {section === 'articles' && canImport && <section id="haber-ekle" className="panel import">
        <div><h2>Haber bağlantısı ekle</h2><p>RSS izleme kapalıyken de yayımlanmış haber bağlantısını buradan ekleyebilirsiniz.</p></div>
        <form onSubmit={importArticle}>
          <label htmlFor="urls">Haber bağlantıları <span className="muted">· Her satıra bir bağlantı, en fazla 20</span></label>
          <textarea id="urls" value={urls} onChange={e => { setUrls(e.target.value); setRightsConfirmed(false); setContentRightsConfirmed(false); }} placeholder="https://www.mansetalanya.com/..." rows={2} required />
          <label><input type="checkbox" checked={applyRules} onChange={e => setApplyRules(e.target.checked)} /> Otomasyon kurallarını uygula</label>
          {applyRules && <p className="muted">Kanal seçmezseniz çalışma alanındaki tüm açık kanallar değerlendirilir.</p>}
          <label><input type="checkbox" checked={prepareX} onChange={e => setPrepareX(e.target.checked)} /> X</label>
          <label><input type="checkbox" checked={prepareStory} onChange={e => setPrepareStory(e.target.checked)} /> Instagram Hikâye</label>
          <label><input type="checkbox" checked={prepareFeed} onChange={e => setPrepareFeed(e.target.checked)} /> Instagram Akış fotoğrafı</label>
          <label><input type="checkbox" checked={prepareFacebook} onChange={e => setPrepareFacebook(e.target.checked)} /> {facebookLink ? 'Facebook bağlantı kartı' : 'Facebook fotoğrafı'}</label>
          <label><input type="checkbox" checked={prepareTelegram} onChange={e => setPrepareTelegram(e.target.checked)} /> Telegram haber kanalı</label>
          {(applyRules || needsImageRights) && <label><input type="checkbox" checked={rightsConfirmed} onChange={e => setRightsConfirmed(e.target.checked)} required={!applyRules} /> Haberin görselini bu amaçla kullanma hakkımızı onaylıyorum</label>}
          {facebookLink && (applyRules || prepareFacebook) && <label><input type="checkbox" checked={contentRightsConfirmed} onChange={e => setContentRightsConfirmed(e.target.checked)} required={!applyRules} /> Haber içeriğinin paylaşım hakkını onaylıyorum</label>}
          <button className="button primary" disabled={busy}>{busy ? 'Ekleniyor…' : applyRules ? 'Getir ve kuralları uygula' : prepareX || prepareStory || prepareFeed || prepareFacebook || prepareTelegram ? 'Getir ve hazırla' : 'Haberi getir'}</button>
        </form>
      </section>}
      {loading && workspace && <p className="muted" role="status">Veriler yükleniyor…</p>}
      {!loading && section === 'dashboard' && data && !Array.isArray(data) && <DashboardView value={data} />}
      {!loading && section === 'articles' && Array.isArray(data) && <ArticleList articles={data as Article[]} />}
      {!loading && section === 'sources' && Array.isArray(data) && workspace && <SourceList sources={data as Source[]} workspace={workspace} refresh={() => load(true)} report={setError} />}
      {!loading && section === 'queue' && Array.isArray(data) && <JobList jobs={data as Job[]} />}
      {!loading && section === 'inbox' && Array.isArray(data) && <JobList jobs={data as Job[]} />}
      {section === 'inbox' && workspace && <InboxNotifications key={workspace.id} workspaceId={workspace.id} canMark={workspace.role !== 'VIEWER'} />}
      {section === 'inbox' && <section className="panel"><h2>Telefona ekleyin</h2><p>HTTPS üzerinden Android Chrome menüsündeki “Uygulamayı yükle” veya iPhone Safari paylaş menüsündeki “Ana Ekrana Ekle” seçeneğini kullanabilirsiniz. Seçenekler tarayıcıya göre değişir.</p></section>}
      {section === 'settings' && <><p className="lead">Bir kez ayarlayın, günlük işinizde yalnızca haberleri paylaşın.</p><div className="settings-links">{[
['/sources', 'Otomatik haber alımı', 'Haber siteniz ve RSS kaynakları.'],
['/connections', 'Sosyal medya hesapları', 'Instagram, Facebook ve Telegram.'],
['/automations', 'Paylaşım tercihleri', 'Kanallar, otomatik yayın ve durdurma.'],
['/studio', 'Hikâye görünümü', '9:16 ekran görüntüsü ve görsel ayarları.'],
['/inbox', 'Bekleyen paylaşımlar', 'Hazırlanan içerikler ve onaylar.'],
['/queue', 'İşlem geçmişi', 'Bekleyen veya tamamlanamayan işlemler.'],
['/analytics', 'İstatistikler', 'Paylaşım ve trafik raporları.'],
['/activity', 'Etkinlik kaydı', 'Ekip işlemleri ve değişiklikler.']
].map(([href, title, description]) => <Link className="settings-tile" href={href!} key={href}><strong>{title}<span className="tile-arrow" aria-hidden="true">↗</span></strong><span>{description}</span></Link>)}</div></>}
      {section === 'settings' && workspace && ['OWNER','ADMIN'].includes(workspace.role) && <><SpellSettings workspaceId={workspace.id} /><MetaAppSettings workspaceId={workspace.id} /><WhatsappSettings workspaceId={workspace.id} /></>}
      {!loading && section === 'settings' && workspace && <details className="panel settings-disclosure"><summary>Telefon ve medya ayarları</summary><DeviceSettings workspace={workspace} report={setError} /><MediaHostSettings workspace={workspace} report={setError} /></details>}
      {section === 'settings' && workspace && <p><Link href="/help">Yardım ve sorun giderme</Link></p>}
      {section === 'settings' && workspace && ['OWNER', 'ADMIN'].includes(workspace.role) && <details className="panel settings-disclosure"><summary>Sistem durumu</summary><SystemDiagnostics key={workspace.id} workspaceId={workspace.id} /></details>}
      {section === 'settings' && workspace && me && (workspace.role === 'OWNER' || workspace.role === 'ADMIN') && <>
        <details className="panel settings-disclosure"><summary>Ekip ve erişim</summary><MembersSettings key={`members-${workspace.id}`} workspaceId={workspace.id} userId={me.user.id} role={workspace.role} /></details>
        <details className="panel settings-disclosure"><summary>Açıklama ve yapay zekâ</summary><CaptionSettings key={`captions-${workspace.id}`} workspaceId={workspace.id} /></details>
      </>}
      {!titles[section] && <p>Bu adres bulunamadı. <Link href="/dashboard">Ana sayfaya dön</Link></p>}
    <footer className="console-footer"><span><strong>presspell</strong> · Haber merkeziniz</span><Link href="/help">Yardım merkezi →</Link></footer></div></main><nav className="mobile-nav" aria-label="Mobil menü">{navigation.filter(([href]) => ['/dashboard','/articles','/inbox','/settings'].includes(href)).map(([href,label]) => <Link key={href} className={href === `/${section}` ? 'selected' : ''} href={href}>{label}</Link>)}</nav>
  </div>;
}
function DashboardView({ value }: { value: Dashboard }) {
  const cards = [['Bugün algılanan', value.detectedToday], ['API ile yayımlanan', value.apiPublishedToday], ['Manuel onaylanan', value.manualConfirmedToday], ['İşlem bekleyen', value.pending], ['Hata', value.errors]] as const;
  return <>
    <p className="lead">Haber akışı ve paylaşımların güncel durumu.</p>
    <div className="stats">{cards.map(([label, count]) => <div className="stat" key={label}><span>{label}</span><strong>{count}</strong></div>)}</div>
    <div className="grid">
      <section className="panel">
        <h2>Kaynak durumu</h2>
        <p>{value.sourceCount} kaynak yapılandırılmış. RSS son kontrol: {formatDate(value.latestFeedCheck)}.</p>
        <p>Worker {value.worker?.status === 'ONLINE' ? 'çalışıyor' : value.worker?.status === 'STALE' ? 'yanıt vermiyor' : 'henüz sinyal vermedi'}.
          {value.worker?.checkedAt && ` Son sinyal: ${formatDate(value.worker.checkedAt)}.`}
        </p>
        <Link href="/sources">Kaynakları görüntüle →</Link>
      </section>
      <section className="panel">
        <h2>Yayın durumu</h2>
        <p>{value.liveEnabled ? 'Canlı API anahtarı açık.' : 'Canlı API yayını kapalı.'} {value.masterPaused && 'Genel durdurma etkin.'}</p>
        <Link href="/inbox">Paylaşım kutusuna git →</Link>
      </section>
    </div>
  </>;
}
function ArticleList({ articles }: { articles: Article[] }) { return <section className="panel"><div className="panel-title"><h2>Son haberler</h2><span className="muted">{articles.length} kayıt</span></div>{articles.length ? <div className="list">{articles.map(article => <article className="row" key={article.id}><div><Link href={`/articles/${article.id}`}>{article.versions[0]?.title || 'Haber alınıyor'}</Link><p>{article.versions[0]?.category || 'Kategori belirtilmedi'} · {formatDate(article.firstSeenAt)}</p></div><span className="badge">{status[article.status] || article.status}</span></article>)}</div> : <p className="empty">Henüz haber yok. Bir bağlantı ekleyerek başlayabilirsiniz.</p>}</section>; }
function SourceList({ sources, workspace, refresh, report }: { sources: Source[]; workspace: Workspace; refresh: () => Promise<void>; report: (error: string) => void }) {
  const [feedUrl, setFeedUrl] = useState(''); const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<{url:string;verified:boolean}[]>([]);
  const canEdit = ['OWNER', 'ADMIN'].includes(workspace.role);
  async function change(path: string, method: 'POST' | 'PATCH', body: object) { setBusy(true); report(''); try { await api(`/workspaces/${workspace.id}/${path}`, { method, body: JSON.stringify(body) }); setFeedUrl(''); await refresh(); } catch (cause) { report(cause instanceof Error ? cause.message : 'Kaynak güncellenemedi.'); } finally { setBusy(false); } }
  async function discover(sourceId: string) { setBusy(true); report(''); setCandidates([]); try { const result = await api<{candidates:{url:string;verified:boolean}[]}>(`/workspaces/${workspace.id}/sources/${sourceId}/discover`, {method:'POST',body:'{}'}); setCandidates(result.data.candidates); if (!result.data.candidates.length) report('Doğrulanmış RSS kaynağı bulunamadı; bağlantıyı elle girebilirsiniz.'); } catch (cause) { report(cause instanceof Error ? cause.message : 'RSS keşfi yapılamadı.'); } finally { setBusy(false); } }
  return <section className="panel"><h2>Haber kaynakları</h2><p>RSS ve manuel bağlantı birbirinden bağımsız çalışır. Yeni RSS kaynağının ilk taramasında geçmiş haberler yayımlanmaz.</p>{sources.length ? sources.map(source => <article className="source" key={source.id}><div className="panel-title"><div><h3>{source.name}</h3><p>{source.siteBase}</p></div><span className="badge">{source.rssEnabled ? 'RSS açık' : 'RSS kapalı'}</span></div><p>Manuel bağlantı: {source.manualEnabled ? 'Açık' : 'Kapalı'} · Tarama aralığı: {source.intervalSeconds} saniye</p>{canEdit && <div className="actions"><button className="button" disabled={busy} onClick={() => void change(`sources/${source.id}`, 'PATCH', { revision: source.revision, rssEnabled: !source.rssEnabled })}>{source.rssEnabled ? 'RSS izlemeyi durdur' : 'RSS izlemeyi aç'}</button><button className="button" disabled={busy} onClick={() => void change(`sources/${source.id}`, 'PATCH', { revision: source.revision, manualEnabled: !source.manualEnabled })}>Manuel bağlantıyı {source.manualEnabled ? 'kapat' : 'aç'}</button><button className="button" disabled={busy} onClick={() => void discover(source.id)}>RSS kaynaklarını keşfet</button></div>}{candidates.map(candidate => <div className="feed" key={candidate.url}><span>{candidate.url}</span><span>Doğrulandı; henüz eklenmedi</span><button className="link-button" type="button" onClick={() => setFeedUrl(candidate.url)}>Seç</button></div>)}{source.feeds.map(feed => <div className="feed" key={feed.id}><span>{feed.url}</span><span>{feed.active ? 'Etkin' : 'Pasif'} · Son kontrol: {formatDate(feed.lastPollAt)}</span>{canEdit && <button className="link-button" disabled={busy} onClick={() => void change(`feeds/${feed.id}`, 'PATCH', { revision: feed.revision, active: !feed.active })}>{feed.active ? 'Devre dışı bırak' : 'Etkinleştir'}</button>}</div>)}{canEdit && <form className="feed-form" onSubmit={e => { e.preventDefault(); void change(`sources/${source.id}/feeds`, 'POST', { url: feedUrl }); }}><label htmlFor={`feed-${source.id}`}>RSS veya Atom bağlantısını doğrula</label><div className="actions"><input id={`feed-${source.id}`} type="url" value={feedUrl} onChange={e=>setFeedUrl(e.target.value)} required placeholder="https://..."/><button className="button" disabled={busy}>Doğrula ve ekle</button></div><p>Kaynak doğrulandıktan sonra ayrıca etkinleştirilir.</p></form>}{canEdit && <SourceTools key={source.id} workspaceId={workspace.id} source={source} refresh={refresh} />}</article>) : <p className="empty">Henüz kaynak eklenmemiş.</p>}</section>;
}
type SelectorProfile = { title?: string; body?: string; image?: string; category?: string };
type SourceInspection = { title: string; canonicalUrl: string; characters: number; excerpt: string; category: string | null; credit: string | null; leadImageUrl: string | null; imageCredit: string | null; selector: string | null; selectorChecks: { field: string; selector: string; matches: number; valueFound: boolean }[]; quality: string; reasons: string[] };

function SourceTools({ workspaceId, source, refresh }: { workspaceId: string; source: Source; refresh: () => Promise<void> }) {
  const [url, setUrl] = useState('');
  const [inspection, setInspection] = useState<SourceInspection | null>(null);
  const [selectors, setSelectors] = useState<SelectorProfile>(() => source.selectorProfile ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const base = `/workspaces/${encodeURIComponent(workspaceId)}/sources/${encodeURIComponent(source.id)}`;
  const field = `sample-${source.id}`;

  async function testArticle(event: FormEvent) {
    event.preventDefault();
    setError('');
    setInspection(null);
    setBusy(true);
    try {
      const result = await api<SourceInspection>(`${base}/test`, { method: 'POST', body: JSON.stringify({ url, selectorProfile: selectors }) });
      setInspection(result.data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Haber ayrıştırılamadı.');
    } finally { setBusy(false); }
  }

  async function saveSelectors() {
    if (!inspection) return;
    setError(''); setNotice(''); setBusy(true);
    try {
      const result = await api<{ revision: number; preview: SourceInspection }>(`${base}/selectors`, { method: 'PATCH', body: JSON.stringify({ revision: source.revision, url, selectorProfile: selectors }) });
      setInspection(result.data.preview); await refresh(); setNotice('Seçiciler örnek haberde yeniden doğrulanıp kaydedildi. Önceki yayımlar değiştirilmedi.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Seçiciler kaydedilemedi.'); }
    finally { setBusy(false); }
  }

  async function pollNow() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<{ feeds: number }>(`${base}/poll`, { method: 'POST', body: '{}' });
      setNotice(`${result.data.feeds} RSS adresi sıradaki taramaya alındı.`);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'RSS taraması başlatılamadı.');
    } finally { setBusy(false); }
  }

  return <div className="source-tools">
    <div className="actions">{source.rssEnabled && <button type="button" className="button" disabled={busy} onClick={() => void pollNow()}>Şimdi RSS tara</button>}</div>
    <details><summary>Haber ayrıştırmasını test et</summary>
      <form className="feed-form" onSubmit={testArticle}>
        <label htmlFor={field}>Örnek haber bağlantısı</label>
        <div className="actions"><input id={field} type="url" required value={url} onChange={event => { setUrl(event.target.value); setInspection(null); }} /><button type="submit" className="button" disabled={busy}>Kaynağı test et</button></div>
        <p className="muted">İsteğe bağlı basit CSS seçicileri: etiket, .sınıf, #kimlik, [özellik=değer], boşluk ve &gt;. Boş alanlar varsayılan ayrıştırmayı kullanır. Karmaşık veya çalıştırılabilir ifadeler kabul edilmez.</p>
        <div className="actions">{([['title', 'Başlık'], ['body', 'Haber gövdesi'], ['image', 'Öncü görsel'], ['category', 'Kategori']] as const).map(([key, label]) => <label key={key}>{label} <input maxLength={160} value={selectors[key] ?? ''} onChange={event => { setSelectors(current => ({ ...current, [key]: event.target.value })); setInspection(null); }} placeholder={key === 'body' ? 'article .content' : ''} /></label>)}</div>
      </form>
      {inspection && <div className="source">
        <h4>{inspection.title || 'Başlık bulunamadı'}</h4>
        <p>{inspection.quality === 'READY' ? 'Ayrıştırma hazır' : 'Ayrıştırma incelenmeli'} · {inspection.characters} karakter{inspection.category && ` · ${inspection.category}`}</p>
        <p className="article-body">{inspection.excerpt}</p>
        {inspection.selector && <p>İçerik seçicisi <code>{inspection.selector}</code></p>}
        {inspection.selectorChecks?.map(check => <p key={check.field}><code>{check.selector}</code> · {check.matches} eşleşme · {check.valueFound ? 'değer bulundu' : 'değer bulunamadı'}</p>)}
        <button type="button" className="button" disabled={busy || inspection.selectorChecks?.some(check => !check.matches || !check.valueFound) || Boolean(selectors.body && inspection.characters < 100) || inspection.reasons.includes('TITLE_MISMATCH')} onClick={() => void saveSelectors()}>Bu seçicileri kaydet</button>
        {inspection.credit && <p>Kaynak kredisi {inspection.credit}</p>}
        {inspection.imageCredit && <p>Görsel kredisi {inspection.imageCredit}</p>}
        {inspection.leadImageUrl && <p className="feed">Öncü görsel {inspection.leadImageUrl}</p>}
        {inspection.reasons.length > 0 && <p>{inspection.reasons.join(' · ')}</p>}
        <p className="feed">Kanonik adres {inspection.canonicalUrl}</p>
      </div>}
    </details>
    {notice && <p role="status" className="alert success">{notice}</p>}
    {error && <p role="alert" className="alert error">{error}</p>}
  </div>;
}

function JobList({ jobs }: { jobs: Job[] }) { return <section className="panel"><h2>İşler</h2>{jobs.length ? jobs.map(job => <article className="row" key={job.id}><div><Link href={`/inbox/${encodeURIComponent(job.id)}`}>{job.articleVersion?.title || job.title || 'Haber'}</Link><p>{job.channel} · {formatDate(job.runAt)}</p></div><span className="badge">{status[job.state] || job.state}</span></article>) : <p className="empty">Gösterilecek iş yok.</p>}</section>; }
function DeviceSettings({ workspace, report }: { workspace: Workspace; report: (error: string) => void }) {
  type Device = { id: string; label: string; platform: string; lastSeenAt: string | null; revokedAt: string | null };
  const [devices, setDevices] = useState<Device[]>([]); const [code, setCode] = useState<{code:string;expiresAt:string}|null>(null); const [busy,setBusy] = useState(false);
  const refresh = useCallback(async () => { try { const result = await api<Device[]>(`/devices?workspaceId=${encodeURIComponent(workspace.id)}`); setDevices(result.data); } catch (cause) { report(cause instanceof Error ? cause.message : 'Cihazlar alınamadı.'); } }, [workspace.id, report]);
  useEffect(() => { void refresh(); }, [refresh]);
  async function create() { setBusy(true); report(''); try { const result = await api<{code:string;expiresAt:string}>('/devices/pair-codes', {method:'POST',body:JSON.stringify({workspaceId:workspace.id})}); setCode(result.data); } catch (cause) { report(cause instanceof Error ? cause.message : 'Kod oluşturulamadı.'); } finally { setBusy(false); } }
  async function revoke(id: string) { if (!window.confirm('Bu cihazın erişimi iptal edilsin mi?')) return; setBusy(true); try { await api(`/devices/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspace.id)}`, {method:'DELETE'}); await refresh(); } catch (cause) { report(cause instanceof Error ? cause.message : 'Cihaz iptal edilemedi.'); } finally { setBusy(false); } }
  return <><section className="panel"><h2>Mobil cihazlar</h2><p>Mobil uygulamada sunucu adresini ve tek kullanımlık kodu girin. Mobil bağlantı HTTPS gerektirir; kod beş dakika geçerlidir.</p><button className="button primary" disabled={busy} onClick={() => void create()}>Eşleştirme kodu oluştur</button>{code && <div className="alert success" role="status"><strong>{code.code}</strong><br/>Son geçerlilik: {formatDate(code.expiresAt)}</div>}{devices.length ? devices.map(device => <article className="row" key={device.id}><div><strong>{device.label}</strong><p>{device.platform} · Son kullanım: {formatDate(device.lastSeenAt)}{device.revokedAt ? ' · Erişim iptal edildi' : ''}</p></div>{!device.revokedAt && <button className="button" disabled={busy} onClick={() => void revoke(device.id)}>Erişimi iptal et</button>}</article>) : <p className="muted">Kayıtlı cihaz yok.</p>}</section><section className="panel"><h2>Diğer ayarlar</h2><div className="actions"><Link className="button" href="/automations">Otomasyon</Link><Link className="button" href="/connections">Hesap bağlantıları</Link></div></section></>;
}
function MediaHostSettings({ workspace, report }: { workspace: Workspace; report: (error: string) => void }) {
  const [revision, setRevision] = useState<number | null>(null); const [hosts, setHosts] = useState(''); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState('');
  const path = `/workspaces/${encodeURIComponent(workspace.id)}/settings/media-hosts`;
  useEffect(() => { api<{revision:number;hosts:string[]}>(path).then(result => { setRevision(result.data.revision); setHosts(result.data.hosts.join('\n')); }).catch(cause => report(cause instanceof Error ? cause.message : 'Görsel kaynakları alınamadı.')); }, [path, report]);
  async function save(event: FormEvent<HTMLFormElement>) { event.preventDefault(); if (revision === null) return; setBusy(true); setNotice(''); report(''); try { const result = await api<{revision:number;hosts:string[]}>(path, {method:'PATCH',body:JSON.stringify({revision,hosts:hosts.split(/\r?\n/).map(value => value.trim()).filter(Boolean)})}); setRevision(result.data.revision); setHosts(result.data.hosts.join('\n')); setNotice('Görsel kaynakları kaydedildi.'); } catch (cause) { report(cause instanceof Error ? cause.message : 'Görsel kaynakları kaydedilemedi.'); } finally { setBusy(false); } }
  return <section className="panel"><h2>İzin verilen görsel alan adları</h2><p>Yalnız kullanımına izin verdiğiniz görsel CDN alan adlarını ekleyin. Her satıra tam bir alan adı girin; joker karakter ve IP adresi kabul edilmez. Haber sitesinin alan adları ayrıca kullanılabilir.</p>{notice && <div role="status" className="alert success">{notice}</div>}<form className="feed-form" onSubmit={save}><label htmlFor="media-hosts">Görsel sunucuları</label><div className="actions"><textarea id="media-hosts" rows={3} value={hosts} onChange={e=>setHosts(e.target.value)} disabled={busy || !['OWNER','ADMIN'].includes(workspace.role)} /></div>{['OWNER','ADMIN'].includes(workspace.role) && <button className="button" disabled={busy || revision === null}>Kaydet</button>}</form></section>;
}
