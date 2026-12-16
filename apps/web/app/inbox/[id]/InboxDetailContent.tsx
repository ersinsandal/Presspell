'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { JobManagement } from './job-management';
import { JobDraft } from './JobDraft';
import { CorrectionRequest, type CorrectionTerms } from './CorrectionRequest';
import './handoff.css';

type Workspace = { id: string; role: string };
type Job = { id: string; articleId?: string; channel: string; state: string; revision: number; runAt: string; attemptCount: number; externalContainerId?: string | null; externalPostId?: string | null; snapshotHash: string; captionSnapshot: string; urlSnapshot: string; accountKey: string; modeSnapshot?: string; articleVersion: { title: string } | null; media?: Media; lastErrorSummary?: string | null; correction?: CorrectionTerms; policySnapshot?: { humanEdited?: boolean; postType?: 'LINK'; rightsConfirmed?: boolean; publicationLink?: string; fallback?: boolean; captureFallback?: boolean; capturePngId?: string; correction?: { ancestorJobId: string; generation: number; reason: string }; ruleDecision?: { delaySeconds: number; executionBlocked: string | null; matches: { field: string; ruleId: string; ruleName: string }[] } } };
type Media = { url: string; mime: string; sha256: string; size: number };
type Handoff = { url: string; caption?: string; intentUrl?: string; accountHint?: string; media?: Media };
type Envelope<T> = { data: T; error?: { message?: string } };
const status: Record<string, string> = { APPROVAL: 'Onay bekliyor', READY: 'Paylaşıma hazır', OPENED: 'Paylaşım durumu bilinmiyor', MANUAL_CONFIRMED: 'Manuel olarak onaylandı', REVIEW: 'İnceleme gerekli', SCHEDULED: 'Planlandı', PAUSED: 'Duraklatıldı', SKIPPED: 'Atlandı', CANCELLED: 'İptal edildi', UNKNOWN: 'Sonuç doğrulanamadı', FAILED: 'Başarısız', PUBLISHED: 'Yayımlandı' };

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { ...init, credentials: 'same-origin', cache: 'no-store', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } });
  const result = await response.json() as Envelope<T>;
  if (!response.ok) throw new Error(result.error?.message || `İşlem tamamlanamadı (${response.status}).`);
  return result.data;
}

function articleUrl(input: string): string {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Haber bağlantısı geçersiz.');
  return url.href;
}
function xIntent(input: string): string {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.hostname !== 'x.com' || url.pathname !== '/intent/tweet' || url.username || url.password) throw new Error('X paylaşım bağlantısı geçersiz.');
  return url.href;
}
export async function verifiedFile(media: Media): Promise<File> {
  const url = new URL(media.url, location.origin);
  if (url.origin !== location.origin || !/^[a-f0-9]{64}$/i.test(media.sha256) || !Number.isSafeInteger(media.size) || media.size < 1 || media.size > 50 * 1024 * 1024) throw new Error('Medya doğrulama bilgileri geçersiz.');
  const ext = media.mime === 'video/mp4' ? 'mp4' : media.mime === 'image/png' ? 'png' : media.mime === 'image/jpeg' ? 'jpg' : '';
  if (!ext) throw new Error('Medya biçimi desteklenmiyor.');
  const response = await fetch(url.href, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > media.size) throw new Error('Medya indirilemedi.');
  const bytes = new Uint8Array(media.size); const reader = response.body.getReader(); let size = 0;
  while (true) {
    const part = await reader.read(); if (part.done) break;
    if (size + part.value.byteLength > bytes.length) { await reader.cancel(); throw new Error('Medya boyutu doğrulanamadı.'); }
    bytes.set(part.value, size); size += part.value.byteLength;
  }
  if (size !== media.size || !crypto.subtle) throw new Error('Medya boyutu veya güvenli bağlantı doğrulanamadı.');
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
  if (digest !== media.sha256.toLowerCase()) throw new Error('Medya özeti doğrulanamadı.');
  return new File([bytes], `presspell-hikaye.${ext}`, { type: media.mime });
}

export function InboxDetailContent({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [reviewFile, setReviewFile] = useState<File | null>(null);
  const [reviewUrl, setReviewUrl] = useState('');
  const [fileUrl, setFileUrl] = useState('');
  const [linkCopied, setLinkCopied] = useState(false);
  const [clipboardFailed, setClipboardFailed] = useState(false);
  const [android, setAndroid] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const me = await api<{ workspaces: Workspace[] }>('/me');
        const found = me.workspaces[0]; if (!found) throw new Error('Erişilebilir çalışma alanı bulunamadı.');
        const item = await api<Job>(`/workspaces/${encodeURIComponent(found.id)}/jobs/${encodeURIComponent(id)}`);
        if (active) { setWorkspace(found); setJob(item); }
        if ((item.channel === 'INSTAGRAM_STORY' && ['APPROVAL', 'READY', 'OPENED', 'READY_HANDOFF', 'HANDOFF_OPENED'].includes(item.state)) || (['INSTAGRAM_FEED', 'FACEBOOK'].includes(item.channel) && item.media)) {
          if (!item.media) throw new Error('Onaylanacak hikâye medyası bulunamadı.');
          const verified = await verifiedFile(item.media);
          if (active) setReviewFile(verified);
        }
        if (embedded && found.role !== 'VIEWER' && ['READY', 'OPENED', 'READY_HANDOFF', 'HANDOFF_OPENED'].includes(item.state)) {
          const data = await api<Handoff>(`/workspaces/${encodeURIComponent(found.id)}/jobs/${encodeURIComponent(item.id)}/handoff/open`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: '{}' });
          articleUrl(data.url);
          if (data.intentUrl) xIntent(data.intentUrl);
          if (item.channel === 'INSTAGRAM_STORY' && !data.media) throw new Error('Hikâye görseli bulunamadı.');
          const verified = data.media ? await verifiedFile(data.media) : null;
          if (active) { setFile(verified); setHandoff(data); }
        }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Görev alınamadı.'); }
    }
    void load(); return () => { active = false; };
  }, [id, embedded]);
  useEffect(() => { setAndroid(/Android/i.test(navigator.userAgent)); }, []);
  useEffect(() => { if (!reviewFile) { setReviewUrl(''); return; } const url = URL.createObjectURL(reviewFile); setReviewUrl(url); return () => URL.revokeObjectURL(url); }, [reviewFile]);
  useEffect(() => { if (!file) { setFileUrl(''); return; } const url = URL.createObjectURL(file); setFileUrl(url); return () => URL.revokeObjectURL(url); }, [file]);
  async function open() {
    if (!workspace || !job || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const data = await api<Handoff>(`/workspaces/${encodeURIComponent(workspace.id)}/jobs/${encodeURIComponent(job.id)}/handoff/open`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: '{}' });
      articleUrl(data.url);
      if (data.intentUrl) xIntent(data.intentUrl);
      if (job.channel === 'INSTAGRAM_STORY' && !data.media) throw new Error('Hikâye görseli bulunamadı.');
      const verified = data.media ? await verifiedFile(data.media) : null;
      setFile(verified); setHandoff(data); setLinkCopied(false); setClipboardFailed(false);
    } catch (e) { setError(e instanceof Error ? e.message : 'Paylaşım hazırlanamadı.'); }
    finally { setBusy(false); }
  }
  async function copy(value: string, storyLink = false) {
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(value); if (storyLink) { setLinkCopied(true); setClipboardFailed(false); } setNotice('Kopyalandı.'); setError('');
    } catch { if (storyLink) setClipboardFailed(true); setError('Kopyalanamadı. Aşağıdaki metni seçerek kopyalayın.'); }
  }
  async function confirm() {
    if (!workspace || !job || busy) return;
    setBusy(true); setError('');
    try {
      const storageKey = `presspell-confirm:${workspace.id}:${job.id}`;
      const key = sessionStorage.getItem(storageKey) || crypto.randomUUID();
      sessionStorage.setItem(storageKey, key);
      await api(`/workspaces/${encodeURIComponent(workspace.id)}/jobs/${encodeURIComponent(job.id)}/handoff/confirm`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ published: true }) });
      sessionStorage.removeItem(storageKey);
      setNotice('Manuel paylaşım onayınız kaydedildi.'); setHandoff(null); setJob({ ...job, state: 'MANUAL_CONFIRMED' });
    } catch (e) { setError(e instanceof TypeError ? 'Sunucuya ulaşılamadı; onay kaydedilmemiş olabilir. Aynı işlemi yeniden deneyin.' : e instanceof Error ? e.message : 'Onay kaydedilemedi.'); }
    finally { setBusy(false); }
  }
  async function decide(decision: 'APPROVE' | 'REJECT') {
    if (!workspace || !job || busy) return;
    if (decision === 'APPROVE' && !canApproveContent) { setError('Önce paylaşım içeriğini doğrulayın.'); return; }
    if (decision === 'REJECT' && !reason.trim()) { setError('Ret gerekçesi girin.'); return; }
    setBusy(true); setError('');
    try {
      const result = await api<{ state: string; revision: number }>(`/workspaces/${encodeURIComponent(workspace.id)}/jobs/${encodeURIComponent(job.id)}/approve`, { method: 'POST', body: JSON.stringify({ revision: job.revision, snapshotHash: job.snapshotHash, decision, ...(decision === 'REJECT' ? { reason: reason.trim() } : {}) }) });
      setJob({ ...job, ...result }); setNotice(decision === 'APPROVE' ? 'Görev onaylandı.' : 'Görev incelemeye geri gönderildi.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Karar kaydedilemedi.'); }
    finally { setBusy(false); }
  }
  const canShareFile = file && typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] });
  const canAct = workspace && workspace.role !== 'VIEWER' && job && ['READY', 'OPENED', 'READY_HANDOFF', 'HANDOFF_OPENED'].includes(job.state);
  const photoJob = job && ['FACEBOOK', 'INSTAGRAM_FEED'].includes(job.channel);
  const linkCard = job?.channel === 'FACEBOOK' && job.policySnapshot?.postType === 'LINK';
  const publicationLink = linkCard ? job.policySnapshot?.publicationLink : undefined;
  const linkApproval = linkCard && job.state === 'REVIEW' && ['AUTO', 'APPROVAL'].includes(job.modeSnapshot ?? '');
  const canApproveContent = job?.channel === 'X' || Boolean(linkCard ? job.policySnapshot?.rightsConfirmed : reviewFile);
  const photoApproval = photoJob && Boolean(job.media) && job.state === 'REVIEW' && ['AUTO', 'APPROVAL', ...(job.channel === 'INSTAGRAM_FEED' ? ['ASSISTED'] : [])].includes(job.modeSnapshot ?? '');
  const storyApproval = job?.channel === 'INSTAGRAM_STORY' && job.state === 'APPROVAL';
  const xApproval = job?.channel === 'X' && job.state === 'APPROVAL';
  const nativeStoryUrl = android && job?.channel === 'INSTAGRAM_STORY' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(job.id) ? `presspell://story/${job.id}` : null;
  return <main className="handoff-page">{!embedded && <><Link href="/dashboard">← Haberlere dön</Link><header><p className="eyebrow">PAYLAŞIM</p><h1>{job?.articleVersion?.title || 'Görev ayrıntısı'}</h1></header></>}
    {error && <div role="alert" className="alert error">{error}</div>}{notice && <div role="status" className="alert success">{notice}</div>}
    {!job && !error && <p role="status">Görev yükleniyor…</p>}
    {job && <section className="panel"><p>{job.channel === 'X' ? 'X' : job.channel === 'INSTAGRAM_STORY' ? 'Instagram Hikâye' : job.channel} · {status[job.state] || job.state}</p>
      <p className="muted">{job.channel === 'X' ? 'Gönderiyi X üzerinde kendiniz paylaşmanız gerekir.' : job.channel === 'INSTAGRAM_STORY' ? 'Bağlantı etiketi Instagram’da elle eklenir.' : linkCard ? 'Facebook bağlantı kartını haber sayfasının bilgileriyle oluşturur. Bağlantıyı ve varsa metni kontrol edin.' : 'Yayın hesabını, fotoğrafı ve metni birlikte kontrol edin. API yayını için onay ve canlı yayın ayarı gerekir.'}</p>
      {job.policySnapshot?.humanEdited && <p>Bu paylaşım metni editör tarafından düzenlendi.</p>}
      {job.channel === 'INSTAGRAM_STORY' && job.media?.mime === 'video/mp4' && workspace && job.policySnapshot?.fallback === false && job.policySnapshot.capturePngId && <p><a href={`/api/v1/workspaces/${encodeURIComponent(workspace.id)}/assets/${encodeURIComponent(job.policySnapshot.capturePngId)}`} download="presspell-haber-sayfasi.png">Sayfa görüntüsünü PNG indir</a></p>}
      {job.policySnapshot?.correction && <div className="handoff-actions"><p>Düzeltme gerekçesi</p><p>{job.policySnapshot.correction.reason}</p><Link href={`/inbox/${encodeURIComponent(job.policySnapshot.correction.ancestorJobId)}`}>Önceki gönderi işini aç</Link></div>}
      {(!handoff || job.channel !== 'INSTAGRAM_STORY') && <><p className="handoff-text" tabIndex={0}>{job.captionSnapshot}</p><p className="handoff-url" tabIndex={0}>{job.urlSnapshot}</p></>}
      {publicationLink && <div className="handoff-actions"><strong>Facebook’a gönderilecek bağlantı</strong><p className="handoff-url" tabIndex={0}>{publicationLink}</p><button className="button" onClick={() => void copy(publicationLink)}>Bağlantıyı kopyala</button></div>}
      {['INSTAGRAM_FEED', 'FACEBOOK'].includes(job.channel) && reviewUrl && <div className="handoff-actions"><img className="handoff-preview" src={reviewUrl} alt="Doğrulanmış fotoğraf önizlemesi" /><a className="button" href={reviewUrl} download="presspell-fotograf.jpg">Fotoğrafı indir</a><button className="button" onClick={() => void copy(job.captionSnapshot)}>Metni kopyala</button></div>}
      {job.policySnapshot?.ruleDecision && <div className="handoff-actions"><h2>Uygulanan kural kararı</h2><p>İş oluşturulurken seçilen gecikme: {job.policySnapshot.ruleDecision.delaySeconds} saniye.</p>{job.policySnapshot.ruleDecision.executionBlocked && <p>İş oluşturulduğundaki güvenlik durumu: {job.policySnapshot.ruleDecision.executionBlocked}. Güncel kanal ve durdurma kontrolleri paylaşım öncesi tekrar yapılır.</p>}{job.policySnapshot.ruleDecision.matches.length ? <ul>{job.policySnapshot.ruleDecision.matches.map(item => <li key={`${item.ruleId}:${item.field}`}>{item.ruleName} · {({ skip: 'kanalı atla', delaySeconds: 'gecikme', requireApproval: 'editör onayı', templateId: 'hikâye şablonu' } as Record<string,string>)[item.field] || item.field}</li>)}</ul> : <p>Kanal varsayılanları kullanıldı.</p>}</div>}
      {job.channel === 'INSTAGRAM_STORY' && reviewUrl && !handoff && <div className="handoff-actions"><p>{storyApproval ? 'Onaylanacak hikâye' : 'Instagram’da paylaşmaya hazır görsel'}</p>{reviewFile?.type === 'video/mp4' ? <video className="handoff-preview" src={reviewUrl} controls playsInline preload="metadata" aria-label="Onaylanacak hikâye" /> : <img className="handoff-preview" src={reviewUrl} alt={storyApproval ? 'Onaylanacak hikâye' : 'Hikâye önizlemesi'} />}</div>}
      {workspace?.role !== 'VIEWER' && (storyApproval || photoApproval || xApproval || linkApproval) && <div className="handoff-actions"><p>Onay, bu paylaşım taslağının sürümüne bağlıdır.</p>
        {linkApproval && !job.policySnapshot?.rightsConfirmed && <p>Metin kullanım hakkını onaylayarak haberi yeniden hazırlayın.</p>}
        {job.channel === 'INSTAGRAM_STORY' && <p>{job.policySnapshot?.fallback === false ? job.media?.mime === 'image/png' ? 'Hikâye görseli, haberin telefon görünümünden alındı.' : 'Hikâye, izole tarayıcıda yakalanan haber sayfasını kullanıyor.' : job.policySnapshot?.captureFallback ? 'Telefon görünümü alınamadı. Hikâye, kaynak görseliyle hazırlanan haber kartını kullanıyor.' : 'Bu hikâye kaynak görseliyle hazırlanan haber kartını kullanıyor.'}</p>}
        <button className="button primary" disabled={busy || !canApproveContent} onClick={() => void decide('APPROVE')}>Onayla</button><label htmlFor="reason">Ret gerekçesi</label><textarea id="reason" className="handoff-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /><button className="button" disabled={busy} onClick={() => void decide('REJECT')}>Reddet</button>
      </div>}
      {canAct && !handoff && <button className="button primary" disabled={busy} onClick={() => void open()}>{busy ? 'Hazırlanıyor…' : 'Paylaşımı hazırla'}</button>}
      {handoff && <div className="handoff-actions"><p>Hesap: {handoff.accountHint || (job.accountKey === 'handoff' ? 'Seçimi paylaşım ekranında kontrol edin' : job.accountKey)}</p>{job.channel !== 'INSTAGRAM_STORY' && <p className="handoff-text" tabIndex={0}>{handoff.caption}</p>}<p className="handoff-url" tabIndex={0}>{handoff.url}</p>
        <button className="button" onClick={() => void copy(handoff.url, job.channel === 'INSTAGRAM_STORY')}>{linkCopied && job.channel === 'INSTAGRAM_STORY' ? 'Bağlantı kopyalandı' : 'Bağlantıyı kopyala'}</button>
        {job.channel === 'X' && <><button className="button" onClick={() => void copy(`${handoff.caption || job.articleVersion?.title || ''}\n${handoff.url}`)}>Başlık ve bağlantıyı kopyala</button>{handoff.intentUrl && <a className="button primary" href={xIntent(handoff.intentUrl)} target="_blank" rel="noopener noreferrer">X’te paylaş</a>}</>}
        {job.channel === 'INSTAGRAM_STORY' && handoff.media && file && fileUrl && <>
          <p><strong>Instagram’da paylaşmaya hazır.</strong> {linkCopied ? 'Bağlantıyı Instagram’daki Bağlantı etiketine yapıştırın.' : 'Önce haber bağlantısını kopyalayın.'}</p>
          {handoff.media.mime === 'video/mp4' ? <video className="handoff-preview" src={fileUrl} controls playsInline preload="metadata" aria-label="Hikâye önizlemesi" /> : <img className="handoff-preview" src={fileUrl} alt="Hikâye önizlemesi" />}
          {clipboardFailed && <button className="button" onClick={() => { setLinkCopied(true); setError(''); }}>Bağlantıyı elle kopyaladım</button>}
          {nativeStoryUrl && (linkCopied ? <a className="button primary" href={nativeStoryUrl}>Şimdi hikâyeyi paylaş</a> : <button className="button primary" disabled>Şimdi hikâyeyi paylaş</button>)}
          {nativeStoryUrl && <p>Android’de eşleştirilmiş Presspell uygulaması açılır; Instagram’a geçişi oradan başlatırsınız. Uygulama kurulu değilse aşağıdaki seçenekleri kullanın.</p>}
          {canShareFile && <><button className={`button${nativeStoryUrl ? '' : ' primary'}`} disabled={!linkCopied} onClick={() => void navigator.share({ files: [file], title: job.articleVersion?.title }).catch(() => setError('Paylaşım menüsü açılamadı. Dosyayı indirip Instagram’da içe aktarın.'))}>{nativeStoryUrl ? 'Cihazın paylaşım menüsünü aç' : 'Şimdi hikâyeyi paylaş'}</button>{!nativeStoryUrl && <p>Cihazınızın paylaşım menüsü açılır; Instagram seçeneği tarayıcı ve cihaza göre değişir.</p>}</>}
          <a className="button" href={fileUrl} download={file.name}>Hikâyeyi indir</a>
          <a className="button" href="https://www.instagram.com/" target="_blank" rel="noopener noreferrer">Instagram’ı aç</a>
          <ol><li>Instagram’da hikâyeye görseli ekleyin.</li><li>Etiket simgesinden Bağlantı’yı seçip kopyalanan adresi yapıştırın; metni “Habere tıkla” yapın.</li><li>İsterseniz Instagram’ın GIF etiketlerinden birini kendiniz ekleyin.</li><li>Hikâyeyi kendiniz paylaşın. iPhone’da gerekirse önce dosyayı Fotoğraflar’a kaydedin.</li></ol>
        </>}
        <p>Paylaşım ekranını açmak yayınlandığını doğrulamaz. Yalnızca gerçekten paylaştıysanız onaylayın.</p><button className="button primary" disabled={busy} onClick={() => void confirm()}>Evet, paylaştım</button><Link className="button" href="/inbox">Hayır, sonra</Link>
      </div>}
    </section>}
    {job?.correction && job.articleId && workspace && workspace.role !== 'VIEWER' && <CorrectionRequest key={`${job.id}:${job.correction.articleVersionId}`} workspaceId={workspace.id} jobId={job.id} articleId={job.articleId} revision={job.revision} terms={job.correction} />}
    {job && workspace && <details className="panel"><summary>Metni ve taslağı düzenle</summary><JobDraft key={`draft-${job.revision}`} workspaceId={workspace.id} role={workspace.role} job={job} onSaved={async () => { const updated = await api<Job>(`/workspaces/${encodeURIComponent(workspace.id)}/jobs/${encodeURIComponent(job.id)}`); setJob(updated); setHandoff(null); setNotice('Taslak kaydedildi; yeniden inceleme veya onay gerekli.'); }} /></details>}
    {job && workspace && <details className="panel"><summary>Planlama ve işlem seçenekleri</summary><JobManagement key={`management-${job.revision}`} workspaceId={workspace.id} role={workspace.role} job={job} onChange={(result, message) => { setJob({ ...job, ...result }); setHandoff(null); setNotice(message); }} /></details>}
  </main>;
}

