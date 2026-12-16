'use client';
import Link from 'next/link';
import { RuleEditor } from './RuleEditor';
import './automations.css';
import { useCallback, useEffect, useState } from 'react';

type FacebookPostType = 'PHOTO' | 'LINK';
type QuietHours = { enabled: boolean; weekdays: number[]; start: string; end: string; bypassBreaking: boolean };
type Channel = { channel: string; mode: string; enabled: boolean; delaySeconds: number; maxDaily: number | null; accountId?: string | null; textOptions?: { postType?: FacebookPostType } };
type State = { revision: number; timezone: string; quietHours: Record<string, QuietHours>; channels: Channel[] };
type Account = { id: string; name: string; accountType: string; health: string };
type Activation = {
  liveEnabled: boolean;
  masterPaused: boolean;
  hardSwitchEnabled: boolean;
  publicMediaOriginConfigured: boolean;
  signingKeyConfigured: boolean;
  pendingJobs: number;
  candidates: Array<{ id: string; revision: number; channel: string; format: 'PHOTO' | 'LINK'; articleVersion: { title: string } }>;
};
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', cache: 'no-store', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error?.message || 'İşlem tamamlanamadı.');
  return value.data as T;
}
const names: Record<string, string> = { X: 'X', INSTAGRAM_STORY: 'Instagram Hikâye', INSTAGRAM_FEED: 'Instagram Akış', FACEBOOK: 'Facebook Sayfası' };
const modes: Record<string, string> = { OFF: 'Kapalı', ASSISTED: 'Destekli paylaşım', ASSISTED_LINK: 'Bağlantılı hikâye', MANUAL_ASSISTED: 'Manuel hazırlama', APPROVAL: 'Editör onaylı API yayını', AUTO: 'API yayını' };
const isPhoto = (channel: string) => ['INSTAGRAM_FEED', 'FACEBOOK'].includes(channel);
export default function Automations() {
  const [workspace, setWorkspace] = useState(''); const [role, setRole] = useState('');
  const [state, setState] = useState<State | null>(null); const [paused, setPaused] = useState(true);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountError, setAccountError] = useState('');
  const [activation, setActivation] = useState<Activation | null>(null);
  const [activationJobId, setActivationJobId] = useState('');
  const activationJob = activation?.candidates.find(job => job.id === activationJobId);
  const activationReady = activationJob?.format === 'LINK' || (activation?.publicMediaOriginConfigured && activation.signingKeyConfigured);
  const [confirmed, setConfirmed] = useState(false);
  const prefix = `/workspaces/${encodeURIComponent(workspace)}`;
  const editable = ['OWNER','ADMIN'].includes(role);
  const hasPhotoChannels = state?.channels.some(channel => isPhoto(channel.channel)) ?? false;
  const refresh = useCallback(async () => {
    if (!workspace) return;
    try { const [channels, dashboard] = await Promise.all([api<State>(`/workspaces/${encodeURIComponent(workspace)}/channels`), api<{ masterPaused: boolean }>(`/workspaces/${encodeURIComponent(workspace)}/dashboard`)]); setState(channels); setPaused(dashboard.masterPaused); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Ayarlar alınamadı.'); }
  }, [workspace]);
  useEffect(() => { api<{ workspaces: { id: string; role: string }[] }>('/me').then(me => { const first = me.workspaces[0]; if (first) { setWorkspace(first.id); setRole(first.role); } else setError('Çalışma alanı bulunamadı.'); }).catch(() => { window.location.href = '/login'; }); }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!editable || !hasPhotoChannels || !workspace) return;
    api<Account[]>(`${prefix}/connections`).then(setAccounts).catch(cause => setAccountError(cause instanceof Error ? cause.message : 'Hesaplar alınamadı.'));
  }, [editable, hasPhotoChannels, prefix, workspace]);
  async function update(channel: Channel, enabled: boolean, delaySeconds: number, mode: string, accountId: string | null, postType: FacebookPostType, maxDaily: number | null, quietHours: QuietHours) {
    if (!state) return; setBusy(true); setError(''); setNotice('');
    try {
      await api(`${prefix}/channels`, { method: 'PATCH', body: JSON.stringify({ revision: state.revision, channel: channel.channel, enabled, delaySeconds, maxDaily, quietHours, ...(isPhoto(channel.channel) ? { mode, accountId } : {}), ...(channel.channel === 'FACEBOOK' ? { postType } : {}) }) });
      setActivation(null); await refresh(); setNotice('Kanal ayarı kaydedildi.');
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Ayar kaydedilemedi.'); } finally { setBusy(false); }
  }
  async function pause() {
    const reason = window.prompt('Durdurma nedeni:'); if (!reason?.trim()) return;
    setBusy(true); setError(''); try { await api(`${prefix}/automation/pause`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }); await refresh(); setNotice('Acil durdurma uygulandı. Başlatılmış haricî istekler geri alınamayabilir.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Durdurulamadı.'); } finally { setBusy(false); }
  }
  async function resume() {
    if (!window.confirm('Bekleyen işleri incelediniz mi? 24 saatten eski işler incelemeye alınır.')) return;
    setBusy(true); setError(''); try { await api(`${prefix}/automation/resume`, { method: 'POST', body: JSON.stringify({ confirmed: true }) }); await refresh(); setNotice('Durdurma kaldırıldı. Canlı API yayını ayrıca etkinleştirilmelidir.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Devam ettirilemedi.'); } finally { setBusy(false); }
  }
  async function checkActivation() {
    setBusy(true); setError(''); setConfirmed(false); setActivationJobId('');
    try { setActivation(await api<Activation>(`${prefix}/automation/activation-check`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Yayın koşulları alınamadı.'); }
    finally { setBusy(false); }
  }
  async function activate() {
    if (!activationJob || !activationReady || !confirmed || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api(`${prefix}/automation/activate`, { method: 'POST', body: JSON.stringify({ jobId: activationJob.id, revision: activationJob.revision, confirmed: true }) });
      setActivation(null); setConfirmed(false); await refresh();
      setNotice('Canlı yayın anahtarı açıldı. Bekleyen işleri kontrol ettikten sonra genel durdurmayı kaldırabilirsiniz.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Canlı yayın etkinleştirilemedi.'); }
    finally { setBusy(false); }
  }
  async function deactivate() {
    const reason = window.prompt('Canlı yayını kapatma gerekçesi');
    if (!reason?.trim()) return;
    setBusy(true); setError('');
    try {
      const result = await api<{ inFlight: number }>(`${prefix}/automation/deactivate`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      setActivation(null); await refresh(); setNotice(result.inFlight ? `Canlı yayın kapatıldı. Başlamış ${result.inFlight} istek var.` : 'Canlı yayın kapatıldı.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Canlı yayın kapatılamadı.'); }
    finally { setBusy(false); }
  }
  return <main className="content"><p><Link href="/dashboard">← Ana sayfa</Link></p><div className="heading"><h1>Otomasyon</h1></div>{error && <div className="alert error" role="alert">{error}</div>}{notice && <div className="alert success" role="status">{notice}</div>}
    <section className="panel"><h2>Genel durdurma</h2><p>Durum: <strong>{paused ? 'Duraklatıldı' : 'Durdurma kapalı'}</strong>. RSS izleme bu ayardan bağımsızdır. Devam eden bir platform isteği geri alınamayabilir.</p>{editable && (paused ? <button className="button" disabled={busy} onClick={() => void resume()}>Devam ettir</button> : <button className="button" disabled={busy} onClick={() => void pause()}>Acil durdur</button>)}</section>
    <section className="panel"><h2>Kanallar</h2><p>Hikâye ve X paylaşımını editör tamamlar. Instagram Akış ve Facebook API işleri bağlı hesap ve editör onayı gerektirir.</p>
      {accountError && <p role="alert">{accountError}</p>}
      {state?.channels.map(channel => <ChannelEditor key={`${channel.channel}:${state.revision}`} channel={channel} timezone={state.timezone} quietHours={state.quietHours?.[channel.channel]} accounts={accounts} disabled={busy || !editable} onSave={update} />)}
    </section>
    {workspace && <RuleEditor workspaceId={workspace} editable={editable} workspaceRevision={state?.revision} onChanged={refresh} />}
    {editable && <section className="panel"><h2>Canlı API yayını</h2>
      <button className="button" disabled={busy} onClick={() => void checkActivation()}>Yayın koşullarını denetle</button>
      {activation && <>
        <p>Canlı yayın {activation.liveEnabled ? 'açık' : 'kapalı'}. Bekleyen iş: {activation.pendingJobs}.</p>
        <ul>
          <li>Sunucu anahtarı {activation.hardSwitchEnabled ? 'açık' : 'kapalı'}</li>
          <li>HTTPS medya adresi {activation.publicMediaOriginConfigured ? 'yapılandırılmış' : 'eksik'}</li>
          <li>Medya imza anahtarı {activation.signingKeyConfigured ? 'yapılandırılmış' : 'eksik'}</li>
        </ul>
        {activation.liveEnabled ? <button className="button" disabled={busy} onClick={() => void deactivate()}>Canlı yayını kapat</button> :
          activation.hardSwitchEnabled && (activation.candidates.length ? <div className="handoff-actions">
            <label htmlFor="activation-job">Erişimini doğrulayacağınız onaylı yayın işi</label>
            <select id="activation-job" value={activationJobId} onChange={event => setActivationJobId(event.target.value)}>
              <option value="">İş seçin</option>
              {activation.candidates.map(job => <option key={job.id} value={job.id}>{names[job.channel]} · {job.format === 'LINK' ? 'Bağlantı kartı' : 'Fotoğraf'} · {job.articleVersion.title}</option>)}
            </select>
            <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> Bekleyen işleri inceledim ve canlı yayın anahtarını açmayı onaylıyorum</label>
            <button className="button primary" disabled={busy || !confirmed || !activationJobId || !activationReady} onClick={() => void activate()}>Erişimi doğrula ve etkinleştir</button>
          </div> : <p>Yayın açılmadan önce güncel ve onaylı bir iş hazırlayın.</p>)}
      </>}
    </section>}
  </main>;
}
function ChannelEditor({ channel, timezone, quietHours, accounts, disabled, onSave }: {
  channel: Channel; timezone: string; quietHours?: QuietHours; accounts: Account[]; disabled: boolean;
  onSave: (channel: Channel, enabled: boolean, delay: number, mode: string, accountId: string | null, postType: FacebookPostType, maxDaily: number | null, quietHours: QuietHours) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(channel.enabled);
  const [delay, setDelay] = useState(channel.delaySeconds);
  const [postType, setPostType] = useState<FacebookPostType>(channel.textOptions?.postType === 'LINK' ? 'LINK' : 'PHOTO');
  const [mode, setMode] = useState(channel.enabled ? channel.mode : channel.channel === 'INSTAGRAM_FEED' ? 'ASSISTED' : channel.textOptions?.postType === 'LINK' ? 'APPROVAL' : 'MANUAL_ASSISTED');
  const [accountId, setAccountId] = useState(channel.accountId ?? '');
  const [maxDaily, setMaxDaily] = useState(channel.maxDaily === null ? '' : String(channel.maxDaily));
  const [quiet, setQuiet] = useState<QuietHours>(quietHours ?? { enabled: false, weekdays: [0, 1, 2, 3, 4, 5, 6], start: '23:00', end: '07:00', bypassBreaking: false });
  const photo = isPhoto(channel.channel);
  const suitableAccounts = accounts.filter(account => account.health === 'CONNECTED' &&
    (channel.channel === 'FACEBOOK' ? account.accountType === 'FB_PAGE' : ['IG_BUSINESS', 'IG_CREATOR'].includes(account.accountType)));
  return <form className="source" onSubmit={event => { event.preventDefault(); if (!quiet.weekdays.length || quiet.start === quiet.end) return; void onSave(channel, enabled, delay, mode, accountId || null, postType, maxDaily === '' ? null : Number(maxDaily), quiet); }}>
    <div className="panel-title"><div><h3>{names[channel.channel] || channel.channel}</h3><p>{modes[channel.mode] || channel.mode}</p></div><span className="badge">{channel.enabled ? 'Açık' : 'Kapalı'}</span></div>
    <div className="actions channel-controls">
      <label className="choice"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} disabled={disabled} /> Etkin</label>
      <label>Gecikme (saniye) <input type="number" min={0} max={3600} value={delay} onChange={event => setDelay(Number(event.target.value))} disabled={disabled} /></label>
      <label>Günlük üst sınır <input type="number" min={1} max={1000} value={maxDaily} placeholder="Sınırsız" onChange={event => setMaxDaily(event.target.value)} disabled={disabled} /></label>
      {channel.channel === 'FACEBOOK' && <label>Gönderi biçimi <select value={postType} disabled={disabled} onChange={event => {
        const next = event.target.value === 'LINK' ? 'LINK' : 'PHOTO';
        setPostType(next);
        if (next === 'LINK' && mode === 'MANUAL_ASSISTED') setMode('APPROVAL');
      }}><option value="PHOTO">Fotoğraf</option><option value="LINK">Bağlantı kartı</option></select></label>}
      {photo && <>
        <label>Mod <select value={mode} disabled={disabled} onChange={event => setMode(event.target.value)}>
          {(channel.channel === 'FACEBOOK' && postType === 'LINK' ? ['APPROVAL', 'AUTO'] : channel.channel === 'INSTAGRAM_FEED' ? ['ASSISTED', 'MANUAL_ASSISTED', 'APPROVAL', 'AUTO'] : ['MANUAL_ASSISTED', 'APPROVAL', 'AUTO']).map(value => <option key={value} value={value}>{modes[value]}</option>)}
        </select></label>
        {!['MANUAL_ASSISTED', 'ASSISTED'].includes(mode) && <label>Hesap <select value={accountId} disabled={disabled} required={enabled} onChange={event => setAccountId(event.target.value)}>
          <option value="">Hesap seçin</option>
          {suitableAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select></label>}
      </>}
      <button className="button" disabled={disabled}>Kaydet</button>
    </div>
    <fieldset className="quiet-hours" disabled={disabled}><legend>Sessiz saatler · {timezone}</legend>
      <p>Günlük sınır yerel takvim gününe göredir. Hazır veya açılmış destekli paylaşım işleri kotada yer ayırır. Instagram API için ayrıca en fazla 50 yayınlık son 24 saat sınırı uygulanır.</p>
      <label><input type="checkbox" checked={quiet.enabled} onChange={event => setQuiet({ ...quiet, enabled: event.target.checked })} /> Sessiz saatleri uygula</label>
      <div className="actions">{['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'].map((day, index) => <label key={day}><input type="checkbox" checked={quiet.weekdays.includes(index)} onChange={event => setQuiet({ ...quiet, weekdays: event.target.checked ? [...quiet.weekdays, index].sort() : quiet.weekdays.filter(value => value !== index) })} /> {day}</label>)}</div>
      <div className="actions"><label>Başlangıç <input type="time" required value={quiet.start} onChange={event => setQuiet({ ...quiet, start: event.target.value })} /></label><label>Bitiş <input type="time" required value={quiet.end} onChange={event => setQuiet({ ...quiet, end: event.target.value })} /></label></div>
      <label><input type="checkbox" checked={quiet.bypassBreaking} onChange={event => setQuiet({ ...quiet, bypassBreaking: event.target.checked })} /> Kaynak tarafından açıkça son dakika işaretlenmiş haberleri muaf tut</label>
      <p>Geceyi aşan aralık seçilebilir. Mevcut kaynak ayrıştırıcısı henüz son dakika işareti sağlamaz; bu nedenle muafiyet ancak böyle bir işaret mevcutsa uygulanır.</p>
      {(!quiet.weekdays.length || quiet.start === quiet.end) && <p role="alert">En az bir gün seçin; başlangıç ve bitiş farklı olmalı.</p>}
    </fieldset>
  </form>;
}
