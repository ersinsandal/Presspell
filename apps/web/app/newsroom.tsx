'use client';
import Link from 'next/link';
import { activePublicationName, type PublicationSource } from './publication-name';
import { useEffect, useRef, useState, type FormEvent } from 'react';

type Article = { id: string; canonicalUrl: string; status: string; firstSeenAt: string; versions: { title: string; id?: string; leadImageUrl?: string | null }[] };
export function Newsroom() {
  const [workspace, setWorkspace] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [articles, setArticles] = useState<Article[]>([]);
  const expanded = useRef(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [spellSources, setSpellSources] = useState<{ id: string; siteBase: string }[]>([]);
  const [rss, setRss] = useState<boolean | null>(null);
  async function call(path: string, options: RequestInit = {}) {
    const response = await fetch(`/api/v1${path}`, { ...options, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...options.headers } });
    if (response.status === 401) { window.location.assign('/login'); throw new Error('Oturum açmanız gerekiyor.'); }
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'İşlem tamamlanamadı.');
    return body;
  }
  useEffect(() => { let active = true; void call('/me').then(({ data }) => {
    if (!active) return;
    const w = data.workspaces[0];
    if (!w) throw new Error('Çalışma alanı bulunamadı.');
    setWorkspace(w.id); setName(w.displayName); setRole(w.role);
  }).catch(e => { if (active) { setError(e.message); setLoading(false); } }); return () => { active = false; }; }, []);
  useEffect(() => {
    if (!workspace) return;
    let active = true;
    async function refresh() {
      try {
        const result = await call(`/workspaces/${workspace}/articles`);
        if (active) { setArticles(previous => expanded.current ? [...result.data, ...previous.filter(a => !result.data.some((b: Article) => b.id === a.id))] : result.data); if (!expanded.current) setCursor(result.meta?.nextCursor ?? null); }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Haberler alınamadı.'); }
      finally { if (active) setLoading(false); }
    }
    void refresh();
    void call(`/workspaces/${workspace}/settings/spell`).then(({ data }) => { if (active) setSpellSources(data.enabled ? data.sources.filter((s: { id: string }) => data.sourceRights.includes(s.id)) : []); }).catch(() => {});
    void call(`/workspaces/${workspace}/sources`).then(({ data }: { data: PublicationSource[] }) => { if (active) { setRss(data.some(s => s.rssEnabled && s.feeds.some(f => f.active))); const publication = activePublicationName(data); if (publication) setName(publication); } }).catch(() => {});
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 15000);
    return () => { active = false; clearInterval(timer); };
  }, [workspace]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      await call(`/workspaces/${workspace}/articles/import`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ urls: [url.trim()], action: spellSources.some(s => { try { return new URL(s.siteBase).hostname.replace(/^www\./, '') === new URL(url.trim()).hostname.replace(/^www\./, ''); } catch { return false; } }) ? 'APPLY_RULES' : 'PREVIEW' }) });
      setUrl(''); setNotice('Haber alınıyor. Hazır olduğunda aşağıdaki listede görünecek.');
      const result = await call(`/workspaces/${workspace}/articles`); setArticles(result.data); setCursor(result.meta?.nextCursor ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Haber alınamadı.'); } finally { setBusy(false); }
  }
  async function more() {
    setBusy(true); expanded.current = true;
    try { const result = await call(`/workspaces/${workspace}/articles?cursor=${encodeURIComponent(cursor!)}`); setArticles(items => [...items, ...result.data.filter((a: Article) => !items.some(i => i.id === a.id))]); setCursor(result.meta?.nextCursor ?? null); }
    catch (e) { setError(e instanceof Error ? e.message : 'Haberler alınamadı.'); } finally { setBusy(false); }
  }
  return <div className="newsroom">
    <header className="news-header"><Link href="/dashboard" className="brand"><img className="brand-mark" src="/presspell-mark.png" alt="" />presspell</Link><span className="news-publication"><small>HABER MERKEZİ</small><strong>{name}</strong></span><nav aria-label="Ana menü"><Link href="/settings">Ayarlar</Link></nav></header>
    <main className="news-main">
      <section className="news-intro"><p className="eyebrow">HABERİNİZ HAZIR. SIRA PAYLAŞMAKTA.</p><h1>Bir haber, tek tıkla, her yerde!</h1><p>Bağlantıyı yapıştırın. Haberi seçin. Paylaşın.</p></section>
      {error && <p role="alert" className="alert error">{error}</p>}
      {['OWNER', 'ADMIN', 'EDITOR'].includes(role) && <form id="haber-ekle" className="news-import" onSubmit={submit}><label htmlFor="news-url">Haber bağlantısı</label><div><input id="news-url" type="url" required value={url} onChange={e => setUrl(e.target.value)} placeholder="Haber bağlantısını buraya yapıştırın…" /><button className="button primary" disabled={busy || !workspace}>{busy ? 'Alınıyor…' : 'Haberi getir →'}</button></div><p>Haber sitenizde yayımlanmış bir bağlantı ekleyin.</p></form>}
      {notice && <p role="status" className="alert success">{notice}</p>}
      <section className="news-list"><div className="news-list-heading"><h2>Haberleriniz</h2><Link className="rss-status" href="/sources">{rss === null ? 'Otomatik haber ayarları' : rss ? '● Otomatik haber alımı açık' : 'Otomatik haber alımını ayarla'}</Link></div>
        {loading ? <p role="status" className="empty">Haberler yükleniyor…</p> : articles.length ? articles.map(a => <Link className="news-item" key={a.id} href={`/articles/${a.id}`}><span className="news-thumbnail" aria-hidden="true">{a.versions[0]?.leadImageUrl && <img src={`/api/v1/workspaces/${encodeURIComponent(workspace)}/articles/${encodeURIComponent(a.id)}/thumbnail?v=${encodeURIComponent(a.versions[0].id || '')}`} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} />}</span><div><h3>{a.versions[0]?.title || 'Haber alınıyor…'}</h3><p>{new Date(a.firstSeenAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' })} · {a.status === 'READY' ? 'Paylaşıma hazırlanabilir' : ['DETECTED', 'FETCHING'].includes(a.status) ? 'İşleniyor' : 'Haberi incele'}</p></div><span className="news-open">Haberi aç <span aria-hidden="true">→</span></span></Link>) : <div className="news-empty"><h3>İlk haberinizi ekleyin</h3><p>Yukarıya bir bağlantı yapıştırın veya otomatik haber alımını ayarlayın.<br/>Haberleriniz burada toplanacak.</p></div>}
        {cursor && <button className="button" disabled={busy} onClick={() => void more()}>Daha fazla haber</button>}
      </section><footer className="news-footer"><div><strong>presspell</strong><span>Bir haber, tek tıkla, her yerde.</span></div><Link href="/help">Yardım merkezi <span aria-hidden="true">→</span></Link></footer>
    </main>
  </div>;
}
