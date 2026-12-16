'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

type Account = { id: string; name: string; accountType: string; externalId: string; health: string; verifiedAt: string | null };
type Page = { id: string; name: string; instagram: { id: string; username?: string } | null };
type Telegram = { configured: boolean; chatId: string; enabled: boolean; events: { articleId: string; status: string; createdAt: string }[] };
async function call<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', cache: 'no-store', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error?.message || 'İşlem tamamlanamadı.');
  return value.data as T;
}
export default function Connections() {
  const [workspace, setWorkspace] = useState('');
  const [role, setRole] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [pages, setPages] = useState<Page[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [telegram, setTelegram] = useState<Telegram | null>(null);
  const [telegramToken, setTelegramToken] = useState('');
  const [telegramChat, setTelegramChat] = useState('');
  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const prefix = `/workspaces/${encodeURIComponent(workspace)}/connections`;
  const refresh = useCallback(async () => {
    if (!workspace) return;
    try { setAccounts(await call<Account[]>(`/workspaces/${encodeURIComponent(workspace)}/connections`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Hesaplar alınamadı.'); }
  }, [workspace]);
  useEffect(() => { call<{ workspaces: { id: string; role: string }[] }>('/me').then(me => { const first = me.workspaces[0]; if (first) { setWorkspace(first.id); setRole(first.role); } else setError('Çalışma alanı bulunamadı.'); }).catch(() => { window.location.href = '/login'; }); }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const refreshTelegram = useCallback(async () => {
    if (!workspace || !['OWNER', 'ADMIN'].includes(role)) return;
    try {
      const result = await call<Telegram>(`/workspaces/${encodeURIComponent(workspace)}/connections/telegram`);
      setTelegram(result); setTelegramChat(result.chatId); setTelegramEnabled(result.enabled);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Telegram ayarları alınamadı.'); }
  }, [workspace, role]);
  useEffect(() => { void refreshTelegram(); }, [refreshTelegram]);
  async function saveTelegram(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      await call(`${prefix}/telegram`, { method: 'POST', body: JSON.stringify({ token: telegramToken.trim(), chatId: telegramChat.trim(), enabled: telegramEnabled }) });
      setTelegramToken(''); await refreshTelegram(); setNotice('Telegram ayarları kaydedildi.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Telegram ayarları kaydedilemedi.'); }
    finally { setBusy(false); }
  }
  async function disconnectTelegram() {
    setBusy(true); setError('');
    try { await call(`${prefix}/telegram`, { method: 'DELETE' }); await refreshTelegram(); setNotice('Telegram bağlantısı kaldırıldı.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Bağlantı kaldırılamadı.'); }
    finally { setBusy(false); }
  }
  async function start() {
    setBusy(true); setError('');
    try { const result = await call<{ url: string }>(`${prefix}/meta/start`, { method: 'POST' }); window.location.assign(result.url); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Meta bağlantısı başlatılamadı.'); setBusy(false); }
  }
  async function loadPages() { setBusy(true); setError(''); try { setPages(await call<Page[]>(`${prefix}/meta/pages`)); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Sayfalar alınamadı.'); } finally { setBusy(false); } }
  async function select(page: Page) {
    if (!window.confirm(`${page.name} sayfası Presspell'e eklensin mi? Kanal ayarları ayrıca seçilmelidir.`)) return;
    setBusy(true); setError('');
    try { await call(`${prefix}/meta/select`, { method: 'POST', body: JSON.stringify({ pageId: page.id }) }); setPages([]); setNotice('Hesap kaydedildi. Bu işlem paylaşım yapmadı.'); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Sayfa eklenemedi.'); } finally { setBusy(false); }
  }
  async function disconnect(account: Account) {
    if (!window.confirm(`${account.name} bağlantısı kesilsin mi? Bu hesaba bağlı etkin kanallar durdurulur.`)) return;
    setBusy(true); setError('');
    try { await call(`${prefix}/${encodeURIComponent(account.id)}`, { method: 'DELETE' }); setNotice('Hesap bağlantısı kesildi.'); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Bağlantı kesilemedi.'); } finally { setBusy(false); }
  }
  const canEdit = ['OWNER', 'ADMIN'].includes(role);
  return <main className="content"><p><Link href="/dashboard">← Ana sayfa</Link></p><div className="heading"><div><p className="eyebrow">HESAPLAR</p><h1>Bağlantılar</h1></div></div>
    {error && <div role="alert" className="alert error">{error}</div>}{notice && <div role="status" className="alert success">{notice}</div>}
    <section className="panel"><h2>Meta hesapları</h2><p>Facebook Sayfası ve ona bağlı profesyonel Instagram hesabı, resmî Meta yetkilendirmesiyle bağlanır. Meta uygulaması, izinler ve HTTPS geri dönüş adresi yöneticiniz tarafından yapılandırılmalıdır. Hesap bağlamak otomatik paylaşımı başlatmaz.</p>
      {canEdit && <div className="actions"><button className="button primary" onClick={() => void start()} disabled={busy || !workspace}>Meta ile bağlan</button><button className="button" onClick={() => void loadPages()} disabled={busy || !workspace}>Yetkili sayfaları getir</button></div>}
      {pages.map(page => <article className="row" key={page.id}><div><strong>{page.name}</strong><p>Sayfa: {page.id}{page.instagram ? ` · Instagram: ${page.instagram.username || page.instagram.id}` : ' · Bağlı Instagram hesabı bulunamadı'}</p></div><button className="button" onClick={() => void select(page)} disabled={busy}>Bu sayfayı seç</button></article>)}
      {accounts.length ? accounts.map(account => <article className="row" key={account.id}><div><strong>{account.name}</strong><p>{account.accountType === 'FB_PAGE' ? 'Facebook Sayfası' : 'Instagram profesyonel hesabı'} · {account.externalId} · {account.health}</p></div>{canEdit && account.health !== 'DISCONNECTED' && <button className="button" onClick={() => void disconnect(account)} disabled={busy}>Bağlantıyı kes</button>}</article>) : <p>Henüz bağlı hesap yok.</p>}
    </section>{canEdit && <section className="panel"><h2>Telegram haber kanalı</h2><p>BotFather ile oluşturulan botu kanala gönderi yetkili yönetici olarak ekleyin. Kanalın @kullanıcı adını veya sayısal kanal kimliğini girin.</p>
      {telegram?.configured && <p>{telegram.enabled ? 'Otomatik gönderim açık' : 'Otomatik gönderim kapalı'} · {telegram.chatId}</p>}
      <form onSubmit={event => void saveTelegram(event)}><label htmlFor="telegram-token">Bot anahtarı</label><input id="telegram-token" type="password" autoComplete="off" value={telegramToken} onChange={event => setTelegramToken(event.target.value)} required />
      <label htmlFor="telegram-chat">Kanal</label><input id="telegram-chat" value={telegramChat} onChange={event => setTelegramChat(event.target.value)} placeholder="@kanaladi" required />
      <label><input type="checkbox" checked={telegramEnabled} onChange={event => setTelegramEnabled(event.target.checked)} /> Telegram'a otomatik canlı gönderimi etkinleştir</label>
      <div className="actions"><button className="button primary" disabled={busy}>Telegram ayarlarını kaydet</button>{telegram?.configured && <button type="button" className="button" onClick={() => void disconnectTelegram()} disabled={busy}>Bağlantıyı kaldır</button>}</div></form>
      {telegram?.events.length ? <><h3>Son gönderimler</h3>{telegram.events.map(item => <p key={item.articleId + item.createdAt}>{new Date(item.createdAt).toLocaleString('tr-TR')} · {({ QUEUED: 'Bekliyor', SENDING: 'Gönderiliyor', SENT: 'Gönderildi', FAILED: 'Başarısız', UNKNOWN: 'Sonuç doğrulanamadı', REVIEW: 'İnceleme gerekli' } as Record<string,string>)[item.status] || item.status}</p>)}</> : null}
      <p>Gönderim için genel durdurma kaldırılmalı ve sunucuda canlı yayın izni açık olmalıdır. Telegram, Meta yayın anahtarından bağımsızdır. Otomasyon kural editörü ve günlük limit Telegram'a henüz uygulanmaz. Botun kanal yetkisi ilk gönderimde doğrulanır.</p></section>}<section className="panel"><h2>Instagram Hikâye ve X</h2><p>Bağlantılı hikâyede bağlantı etiketi Instagram'da elle eklenir. X paylaşımı, kullanıcının son gönderme düğmesine basmasını gerektirir.</p></section></main>;
}
