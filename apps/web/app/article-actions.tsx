'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

type Job = { id: string; channel: string; state: string };
type Settings = { sourceRights?: boolean; spellEnabled?: boolean; channels: { channel: string; mode: string; enabled: boolean }[]; whatsappChannelUrl: string; telegramEnabled: boolean; telegramStatus: string | null; paused: boolean; live: boolean; role: string };
const platforms = [['INSTAGRAM_STORY', 'Instagram hikâye', '◎'], ['WHATSAPP_STATUS', 'WhatsApp durum', '◉'], ['INSTAGRAM_FEED', 'Instagram gönderi', '▧'], ['TELEGRAM', 'Telegram kanalı', '➤'], ['X', 'X', '𝕏'], ['FACEBOOK', 'Facebook sayfası', 'f'], ['WHATSAPP_CHANNEL', 'WhatsApp kanalı', '◉']] as const;
const states: Record<string, string> = { READY: 'Hazır · aç', OPENED: 'Hazır · devam et', READY_HANDOFF: 'Hazır · aç', HANDOFF_OPENED: 'Hazır · devam et', APPROVAL: 'Önizleme ve onay', REVIEW: 'İnceleme gerekli', NEEDS_REVIEW: 'İnceleme gerekli', PUBLISHED: 'Gönderildi', MANUAL_CONFIRMED: 'Paylaştığınızı onayladınız', CONFIRMED_MANUAL: 'Paylaştığınızı onayladınız', PAUSED: 'Durduruldu', FAILED: 'Hata · incele', UNKNOWN: 'Sonuç doğrulanamadı', SCHEDULED: 'Zamanı bekleniyor', QUEUED: 'Sırada', PREPARING: 'Hazırlanıyor', CANCELLED: 'İptal edildi' };
export function ArticleActions({ url, articleId, jobs, onPrepared }: { url: string; articleId: string; jobs: Job[]; onPrepared: () => void }) {
  const [selected, setSelected] = useState<string[]>(platforms.map(p => p[0]));
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [requested, setRequested] = useState<string[]>([]);
  const [waReady, setWaReady] = useState(false);
  const mapped = (channel: string) => channel === 'WHATSAPP_STATUS' ? 'INSTAGRAM_STORY' : channel;
  const jobFor = (channel: string) => jobs.find(j => j.channel === mapped(channel) && !['CANCELLED', 'SKIPPED'].includes(j.state));
  useEffect(() => { let active = true; void fetch('/api/v1/me').then(r => r.json()).then(b => { if (active) setWorkspace(b.data?.workspaces?.[0]?.id || ''); }).catch(() => setError('Oturum bilgisi alınamadı.')); return () => { active = false; }; }, []);
  useEffect(() => {
    if (!workspace) return;
    let active = true;
    async function load() { try { const r = await fetch(`/api/v1/workspaces/${workspace}/sharing?articleId=${encodeURIComponent(articleId)}`, { cache: 'no-store' }); const b = await r.json(); if (!r.ok) throw new Error(b.error?.message); if (active) setSettings(b.data); } catch { if (active) setError('Paylaşım ayarları alınamadı. Sayfayı yenileyin.'); } }
    void load(); const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 12000);
    return () => { active = false; clearInterval(timer); };
  }, [workspace, articleId]);
  const available = (channel: string) => channel === 'WHATSAPP_CHANNEL' ? Boolean(settings?.whatsappChannelUrl) : channel === 'TELEGRAM' ? settings?.telegramEnabled : settings?.channels.some(c => c.channel === mapped(channel) && c.enabled && c.mode !== 'OFF');
  async function prepare() {
    if (!settings) return;
    setBusy(true); setMessage(''); setError('');
    const pending = [...new Set(selected.filter(c => c !== 'WHATSAPP_CHANNEL' && available(c) && !jobFor(c) && !(c === 'TELEGRAM' && settings.telegramStatus)).map(mapped))];
    try {
      if (pending.length) {
        const response = await fetch(`/api/v1/workspaces/${workspace}/articles/import`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ urls: [url], action: 'APPLY_RULES', channels: pending, imageRightsConfirmed: rights, contentRightsConfirmed: rights }) });
        const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Paylaşım başlatılamadı.');
      }
      setRequested(previous => [...new Set([...previous, ...pending])]);
      setWaReady(selected.includes('WHATSAPP_CHANNEL') && Boolean(settings.whatsappChannelUrl));
      const missing = platforms.filter(([c]) => selected.includes(c) && !available(c) && !jobFor(c)).map(p => p[1]);
      setMessage(`${pending.length ? 'Seçili platformlar için işlem başlatıldı. Durumlar aşağıda güncellenir.' : 'Mevcut hazır paylaşımları aşağıdan açabilirsiniz.'}${missing.length ? ` Kurulum gerekenler: ${missing.join(', ')}.` : ''}`); onPrepared();
    } catch (e) { setError(e instanceof Error ? e.message : 'Başlatılamadı.'); } finally { setBusy(false); }
  }
  const needsRights = !settings?.sourceRights && selected.some(c => ['INSTAGRAM_STORY', 'WHATSAPP_STATUS', 'INSTAGRAM_FEED', 'FACEBOOK'].includes(c) && available(c) && !jobFor(c));
  async function openWhatsapp() {
    if (!settings?.whatsappChannelUrl) return;
    // Open during the click gesture; clipboard permission must not suppress navigation.
    window.open(settings.whatsappChannelUrl, '_blank', 'noopener,noreferrer');
    try { await navigator.clipboard.writeText(url); setMessage('Haber bağlantısı kopyalandı. WhatsApp kanalınızda yapıştırıp gönderin.'); }
    catch { setError(`Kanal açıldı ancak bağlantı kopyalanamadı. Elle kopyalayın: ${url}`); }
  }
  return <section className="share-panel"><h2>Bir haber, tek tıkla, her yerde!</h2><p className="muted">Platformları seçin ve tek seferde başlatın. Otomatik kanallar kayıtlı kurallara göre gönderir; uygulamada tamamlanacak paylaşımlar hazır olarak görünür.</p>
    <div className="batch-toolbar"><label><input type="checkbox" checked={selected.length === platforms.length} onChange={e => setSelected(e.target.checked ? platforms.map(p => p[0]) : [])} /> Tüm platformları seç</label><Link href="/settings">Hesapları ve kanalları ayarla ↗</Link></div>
    <div className="share-buttons">{platforms.map(([channel, title, icon]) => {
      const job = jobFor(channel); const config = settings?.channels.find(c => c.channel === mapped(channel));
      const telegram = channel === 'TELEGRAM' ? settings?.telegramStatus : null;
      const label = job ? states[job.state] || 'İşlem sürüyor · incele' : telegram ? ({ SENT: 'Gönderildi', FAILED: 'Gönderilemedi', UNKNOWN: 'Sonuç doğrulanamadı', REVIEW: 'İnceleme gerekli', QUEUED: settings?.paused || !settings?.live ? 'Sırada · yayın izni bekliyor' : 'Gönderim sırasında', SENDING: 'Gönderiliyor' } as Record<string,string>)[telegram] || 'İşlem sürüyor' : !settings ? 'Ayarlar yükleniyor…' : !available(channel) ? 'Kurulum gerekli' : channel === 'WHATSAPP_CHANNEL' ? waReady ? 'Hazır · kanalı aç' : 'Bağlantı kopyalanır, kanal açılır' : requested.includes(mapped(channel)) ? 'İşleniyor · sonuç bekleniyor' : config?.mode === 'AUTO' || channel === 'TELEGRAM' ? 'Otomatik · yayın izinlerine bağlı' : 'Uygulamada tamamlanır';
      return <div className="share-choice batch-choice" key={channel}><label><input aria-label={title} type="checkbox" checked={selected.includes(channel)} onChange={e => setSelected(v => e.target.checked ? [...v, channel] : v.filter(c => c !== channel))} /><span className="platform-symbol" aria-hidden="true">{icon}</span><span><strong>{title}</strong><small>{label}</small></span></label>{job ? <Link className="button" href={`/inbox/${job.id}`}>Aç ↗</Link> : channel === 'WHATSAPP_CHANNEL' && available(channel) ? <button className="button" onClick={() => void openWhatsapp()}>Kanalı aç ↗</button> : settings && !available(channel) ? <Link href="/settings">Ayarla</Link> : null}</div>;
    })}</div>
    {needsRights && <label className="batch-rights"><input type="checkbox" checked={rights} onChange={e => setRights(e.target.checked)} /> Seçili platformlarda haber ve görselini paylaşma hakkımız var.</label>}
    <button className="button primary batch-submit" disabled={busy || !settings || settings.role === 'VIEWER' || !selected.length || (needsRights && !rights)} onClick={() => void prepare()}>{busy ? 'Başlatılıyor…' : 'Seçili platformlarda paylaş →'}</button>
    {settings?.paused && <p className="muted">Genel yayın durdurulmuş. Hazırlanan içerik gönderilmez; <Link href="/automations">yayın tercihlerini</Link> kontrol edin.</p>}
    {message && <p role="status" className="alert success">{message}</p>}{error && <p role="alert" className="alert error">{error}</p>}
  </section>;
}
