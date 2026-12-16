'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { STUDIO_PRESETS, validateStudioSettings, type StudioSettings } from '../../../../packages/media/src/studio-settings';
import './studio.css';

type Template = { id: string; name: string; activeVersionId: string; versions: { id: string; revision: number; settings: StudioSettings }[] };
type Article = { articleVersionId: string; title: string };
type StudioData = { role: string; templates: Template[]; articles: Article[]; defaultTemplateId: string | null };
type Preview = { status: 'QUEUED' | 'RENDERING' | 'DONE' | 'FAILED'; errorCode?: string; media?: { url: string; mime: string; sha256: string; size: number } };
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { ...init, credentials: 'same-origin', cache: 'no-store', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } });
  const value = await response.json() as { data: T; error?: { message?: string } };
  if (!response.ok) throw new Error(value.error?.message || 'İşlem tamamlanamadı.');
  return value.data;
}
export default function StudioPage() {
  const [workspace, setWorkspace] = useState(''); const [data, setData] = useState<StudioData | null>(null);
  const [templateId, setTemplateId] = useState(''); const [versionId, setVersionId] = useState('');
  const [name, setName] = useState('Yeni haber kartı'); const [settings, setSettings] = useState<StudioSettings>(STUDIO_PRESETS[0]!.settings);
  const [dirty, setDirty] = useState(true); const [articleVersionId, setArticleVersionId] = useState(''); const [rights, setRights] = useState(false);
  const [previewId, setPreviewId] = useState(''); const [preview, setPreview] = useState<Preview | null>(null); const [guide, setGuide] = useState(true);
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState(''); const [error, setError] = useState('');
  const prefix = `/workspaces/${encodeURIComponent(workspace)}/studio`;
  const refresh = useCallback(async () => {
    if (!workspace) return;
    const loaded = await api<StudioData>(`/workspaces/${encodeURIComponent(workspace)}/studio`); setData(loaded);
    setArticleVersionId(current => current || loaded.articles[0]?.articleVersionId || '');
  }, [workspace]);
  useEffect(() => { let active = true; void api<{ workspaces: { id: string }[] }>('/me').then(me => { if (active && me.workspaces[0]) setWorkspace(me.workspaces[0].id); else if (active) setError('Çalışma alanı bulunamadı.'); }).catch(() => { if (active) setError('Oturum açmanız gerekiyor.'); }); return () => { active = false; }; }, []);
  useEffect(() => { void refresh().catch(e => setError(e instanceof Error ? e.message : 'Studio yüklenemedi.')); }, [refresh]);
  useEffect(() => {
    if (!previewId || !workspace) return;
    let active = true; let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const status = await api<Preview>(`${prefix}?previewId=${encodeURIComponent(previewId)}`);
        if (!active) return; setPreview(status);
        if (status.status === 'QUEUED' || status.status === 'RENDERING') timer = setTimeout(poll, 2500);
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Önizleme durumu alınamadı.'); }
    };
    void poll(); return () => { active = false; if (timer) clearTimeout(timer); };
  }, [previewId, workspace, prefix]);
  const editable = data?.role !== 'VIEWER'; const admin = data && ['OWNER', 'ADMIN'].includes(data.role);
  function selectTemplate(id: string) {
    const selected = data?.templates.find(t => t.id === id); const version = selected?.versions[0];
    if (!selected || !version) return;
    try { setSettings(validateStudioSettings(version.settings)); setName(selected.name); setTemplateId(id); setVersionId(version.id); setDirty(false); setPreviewId(''); setPreview(null); setError(''); }
    catch { setError('Bu şablonun ayarları okunamadı.'); }
  }
  function setField<K extends keyof StudioSettings>(key: K, value: StudioSettings[K]) { setSettings(current => ({ ...current, [key]: value })); setDirty(true); setPreviewId(''); setPreview(null); }
  async function submit(payload: object, success: string) {
    if (!workspace || busy) return;
    setBusy(true); setNotice(''); setError('');
    try { const result = await api<{ templateId?: string; versionId?: string; previewId?: string }>(prefix, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(payload) });
      if (result.templateId && result.versionId) { setTemplateId(result.templateId); setVersionId(result.versionId); setDirty(false); setPreviewId(''); setPreview(null); }
      if (result.previewId) { setPreviewId(result.previewId); setPreview({ status: 'QUEUED' }); }
      await refresh(); setNotice(success); return true;
    } catch (e) { setError(e instanceof Error ? e.message : 'İşlem tamamlanamadı.'); return false; }
    finally { setBusy(false); }
  }
  function save(create: boolean) {
    try { validateStudioSettings(settings); } catch { setError('Renk kontrastı veya ayar aralığı geçersiz. Metin ve vurgu, arka planda yeterince okunmalıdır.'); return; }
    void submit(create ? { action: 'create', name, settings } : { action: 'save', templateId, expectedVersionId: versionId, name, settings }, create ? 'Yeni şablon kaydedildi.' : 'Yeni şablon sürümü kaydedildi.');
  }
  const example = data?.articles.find(a => a.articleVersionId === articleVersionId);
  return <main className="content studio"><p><Link href="/dashboard">← Ana sayfa</Link></p><div className="heading"><div><p className="eyebrow">HİKÂYE TASARIMI</p><h1>Story Studio</h1></div></div>
    <p>Studio fotoğraflı haber kartı hazırlar. Link ve istenirse GIF etiketi Instagram’da elle eklenir; önizleme yayın yapmaz.</p>
    {error && <div className="alert error" role="alert">{error}</div>}{notice && <div className="alert success" role="status">{notice}</div>}
    <div className="studio-grid"><section className="panel"><h2>Şablonlar</h2><label htmlFor="template">Kayıtlı şablon</label><select id="template" value={templateId} onChange={e => selectTemplate(e.target.value)}><option value="">Yeni şablon</option>{data?.templates.map(t => <option key={t.id} value={t.id}>{t.name} · v{t.versions[0]?.revision}{t.id === data.defaultTemplateId ? ' · Varsayılan' : ''}</option>)}</select>
      <div className="studio-presets">{STUDIO_PRESETS.map(p => <button className="button" key={p.name} disabled={!editable || busy} onClick={() => { setSettings({ ...p.settings }); setDirty(true); setPreviewId(''); setPreview(null); }}>Sıfırla: {p.name}</button>)}</div>
      <label htmlFor="name">Şablon adı</label><input id="name" value={name} maxLength={80} disabled={!editable} onChange={e => { setName(e.target.value); setDirty(true); }} />
      <div className="studio-controls"><label>Arka plan <input type="color" value={settings.background} disabled={!editable} onChange={e => setField('background', e.target.value)} /></label><label>Metin rengi <input type="color" value={settings.textColor} disabled={!editable} onChange={e => setField('textColor', e.target.value)} /></label><label>Vurgu rengi <input type="color" value={settings.accent} disabled={!editable} onChange={e => setField('accent', e.target.value)} /></label>
        <label>Başlık boyutu <input type="number" min={44} max={72} value={settings.headlineSize} disabled={!editable} onChange={e => setField('headlineSize', Number(e.target.value))} /></label><label>Başlık üst konumu <input type="number" min={190} max={300} value={settings.headlineTop} disabled={!editable} onChange={e => setField('headlineTop', Number(e.target.value))} /></label>
        <label>Hizalama <select value={settings.align} disabled={!editable} onChange={e => setField('align', e.target.value as 'left' | 'center')}><option value="left">Sol</option><option value="center">Orta</option></select></label>
        <label>Çağrı metni <input value={settings.ctaText} maxLength={60} disabled={!editable} onChange={e => setField('ctaText', e.target.value)} /></label><label><input type="checkbox" checked={settings.showSource} disabled={!editable} onChange={e => setField('showSource', e.target.checked)} /> Kaynak adını göster</label>
      </div><p>Kontrast ve yerleşim sınırları kayıtta doğrulanır. Görsele hareket veya sahte bağlantı düğmesi eklenmez.</p>
      {editable && <div className="actions"><button className="button primary" disabled={busy || !name.trim()} onClick={() => save(!templateId)}>{templateId ? 'Yeni sürümü kaydet' : 'Şablonu kaydet'}</button>{templateId && <button className="button" disabled={busy || !name.trim()} onClick={() => save(true)}>Kopya oluştur</button>}{admin && templateId && <><button className="button" disabled={busy || dirty} onClick={() => void submit({ action: 'default', templateId }, 'Varsayılan şablon güncellendi; bekleyen işler değiştirilmez.')}>Varsayılan yap</button><button className="button" disabled={busy} onClick={() => { if (window.confirm('Şablon arşivlensin mi? Geçmiş sürümler korunur.')) void submit({ action: 'archive', templateId }, 'Şablon arşivlendi.').then(ok => { if (ok) { setTemplateId(''); setVersionId(''); setDirty(true); } }); }}>Arşivle</button></>}</div>}
    </section><section className="panel"><h2>Gerçek önizleme</h2><p>Son kaydedilen sürüm kullanılır. Önizleme PNG görseli olarak hazırlanır; görsel kullanım hakkını doğrulayın.</p><label htmlFor="article">Örnek haber</label><select id="article" value={articleVersionId} onChange={e => { setArticleVersionId(e.target.value); setPreviewId(''); setPreview(null); }}><option value="">Haber seçin</option>{data?.articles.map(a => <option value={a.articleVersionId} key={a.articleVersionId}>{a.title}</option>)}</select>
      <label className="studio-rights"><input type="checkbox" checked={rights} disabled={!editable} onChange={e => setRights(e.target.checked)} /> Bu görseli önizlemede kullanma hakkımız var</label>
      {editable && <button className="button primary" disabled={busy || dirty || !versionId || !articleVersionId || !rights} onClick={() => void submit({ action: 'preview', templateVersionId: versionId, articleVersionId, rightsConfirmed: true }, 'Önizleme kuyruğa alındı.')}>Gerçek önizleme oluştur</button>}
      {dirty && <p>Önce ayarları yeni sürüm olarak kaydedin.</p>}{!data?.articles.length && <p>Önizleme için görseli olan güncel bir haber gereklidir.</p>}
      {preview?.status === 'QUEUED' && <p role="status">Önizleme kuyrukta; worker açık olmalıdır.</p>}{preview?.status === 'RENDERING' && <p role="status">Görsel oluşturuluyor…</p>}{preview?.status === 'FAILED' && <p role="alert">Önizleme oluşturulamadı: {preview.errorCode}. Görsel kaynağını, hakkını ve worker kayıtlarını kontrol edin.</p>}
      {preview?.status === 'DONE' && preview.media && ['image/png', 'video/mp4'].includes(preview.media.mime) && <><label className="studio-rights"><input type="checkbox" checked={guide} onChange={e => setGuide(e.target.checked)} /> Etiket alanı kılavuzunu göster</label><div className="studio-video">{preview.media.mime === 'image/png' ? <img src={preview.media.url} alt="Gerçek hikâye önizlemesi" /> : <video src={preview.media.url} controls playsInline preload="metadata" aria-label="Gerçek hikâye önizlemesi" />}{guide && <div className="studio-guide" aria-hidden="true">Link etiketi alanı</div>}</div><p>Bu kesikli kılavuz yalnızca ekranda gösterilir; görsele eklenmez. Örnek: {example?.title}</p><a className="button" href={preview.media.url} download={preview.media.mime === 'image/png' ? 'presspell-onizleme.png' : 'presspell-onizleme.mp4'}>Önizlemeyi indir</a></>}
    </section></div>
  </main>;
}
