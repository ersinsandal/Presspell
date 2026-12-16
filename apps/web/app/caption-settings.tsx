'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_GEMINI_MODEL, GEMINI_FREE_MODELS } from '../../../packages/core/src/gemini-models';

type Settings = { revision: number; provider: 'disabled' | 'ollama' | 'gemini_free'; model?: string; enabled: boolean; maxDaily: number };
type Provider = { provider: Settings['provider']; model?: string; storedKeyConfigured: boolean; configured: boolean; source: 'workspace' | 'environment' | 'none' };

export function CaptionSettings({ workspaceId }: { workspaceId: string }) {
  const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/settings/caption-selector`;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [maxDaily, setMaxDaily] = useState(10);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [provider, setProvider] = useState<Provider | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState<string>(DEFAULT_GEMINI_MODEL);
  const [freeConfirmed, setFreeConfirmed] = useState(false);
  const providerPath = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/settings/caption-provider`;

  async function refresh(signal?: AbortSignal) {
    const [response, providerResponse] = await Promise.all([fetch(path, { cache: 'no-store', signal }), fetch(providerPath, { cache: 'no-store', signal })]);
    const [result, providerResult] = await Promise.all([response.json(), providerResponse.json()]);
    if (!response.ok || !providerResponse.ok) throw new Error(result.error?.message || providerResult.error?.message || 'Metin ayarları alınamadı.');
    if (signal?.aborted) return;
    const saved: Settings = result.data;
    setSettings(saved); setEnabled(saved.enabled); setMaxDaily(saved.maxDaily); setAcknowledged(saved.enabled);
    const savedProvider: Provider = providerResult.data; setProvider(savedProvider);
    setModel(savedProvider.provider === 'gemini_free' && savedProvider.model ? savedProvider.model : DEFAULT_GEMINI_MODEL);
  }

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Metin seçimi ayarı alınamadı.'); });
    return () => controller.abort();
  }, [path]);

  async function changeProvider(remove = false) {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(providerPath, { method: remove ? 'DELETE' : 'POST', headers: { 'Content-Type': 'application/json' }, ...(!remove ? { body: JSON.stringify({ ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), model, freeTierConfirmed: freeConfirmed }) } : {}) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Gemini bağlantısı kaydedilemedi.');
      setApiKey(''); setFreeConfirmed(false); await refresh();
      setNotice(remove ? 'Kayıtlı Gemini anahtarı silindi ve otomatik metin işleme kapatıldı.' : 'Gemini anahtarı şifreli kaydedildi. Kullanmak için aşağıdan uzun metin işlemeyi açın.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Bağlantı güncellenemedi.'); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: settings.revision, enabled, maxDaily, acknowledged }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Ayar kaydedilemedi.');
      setSettings(result.data);
      setNotice('Metin seçimi ayarı kaydedildi.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Ayar kaydedilemedi.'); }
    finally { setBusy(false); }
  }

  async function testConnection() {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`${path}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Bağlantı doğrulanamadı.');
      setNotice('Sentetik metinle bağlantı doğrulandı.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Bağlantı doğrulanamadı.'); }
    finally { setBusy(false); }
  }

  return <section className="panel" aria-labelledby="caption-settings-title">
    <h2 id="caption-settings-title">Gemini ve Instagram açıklaması</h2>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {settings ? <>
      <form className="settings-fields" onSubmit={event => { event.preventDefault(); void changeProvider(); }}>
        <p><a href="https://aistudio.google.com/api-keys" target="_blank" rel="noopener noreferrer">Google AI Studio’dan anahtar alın ↗</a>. Anahtarı yalnızca buraya girin; şifreli saklanır ve kaydedildikten sonra gösterilmez.</p>
        <label htmlFor="gemini-api-key">Gemini API anahtarı {provider?.storedKeyConfigured && <span className="muted">· Kayıtlı, değiştirmek için yenisini girin</span>}</label>
        <input id="gemini-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={event => setApiKey(event.target.value)} required={!provider?.storedKeyConfigured} minLength={20} maxLength={256} placeholder={provider?.storedKeyConfigured ? 'Kayıtlı anahtarı korumak için boş bırakın' : 'Google AI Studio API anahtarı'} style={{ width: 'min(100%, 500px)' }} />
        <label htmlFor="gemini-model">Ücretsiz katmanı bulunan metin modeli</label>
        <select id="gemini-model" value={model} onChange={event => setModel(event.target.value)}>{GEMINI_FREE_MODELS.map(value => <option key={value} value={value}>{value}</option>)}</select>
        <label><input type="checkbox" checked={freeConfirmed} onChange={event => setFreeConfirmed(event.target.checked)} required /> Bu anahtarın projesinde faturalandırma kapalı; seçilen modelin ücretsiz kotasını kontrol ettim.</label>
        <p>Ücretsiz kota projeye ve modele göre değişir. Presspell Google hesabınızın faturalandırmasını doğrulayamaz. Kota biterse yerel cümle seçimi kullanılır; ücretli modele geçilmez. <a href="https://aistudio.google.com/docs/pricing" target="_blank" rel="noopener noreferrer">Güncel koşullar ↗</a></p>
        <div className="actions"><button className="button primary" disabled={busy || !freeConfirmed}>Gemini bağlantısını kaydet</button>{provider?.storedKeyConfigured && <button className="button" type="button" disabled={busy} onClick={() => void changeProvider(true)}>Kayıtlı anahtarı sil</button>}</div>
        {provider?.source === 'environment' && <p>Şu anda sunucudaki sağlayıcı ayarı kullanılıyor. Buraya kaydettiğiniz anahtar bu çalışma alanında öncelik kazanır.</p>}
      </form>
      <p>{settings.provider === 'disabled' ? 'Sunucuda isteğe bağlı bir sağlayıcı etkin değil. Yerel cümle seçimi kullanılıyor.' : `${settings.provider === 'ollama' ? 'Yerel Ollama' : 'Gemini ücretsiz katman'} · ${settings.model}`}</p>
      {settings.provider === 'gemini_free' && <p>Uzun, yayımlanmış haberlerin metni Google’a gönderilebilir. Ücretsiz katmanda Google bu içeriği ürünlerini geliştirmek için kullanabilir.</p>}
      <form className="settings-fields" onSubmit={save}>
        <label><input type="checkbox" checked={enabled} disabled={busy || (settings.provider === 'disabled' && !enabled)} onChange={event => setEnabled(event.target.checked)} /> Uzun Instagram metinlerinde sağlayıcıyı kullan</label>
        {enabled && <>
          <label><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} required /> Yayımlanmış haberlerin bu sağlayıcıyla işlenmesini onaylıyorum</label>
          <label>Günlük istek sınırı <input type="number" min={1} max={10} step={1} value={maxDaily} onChange={event => setMaxDaily(Number(event.target.value))} required /></label>
        </>}
        <div className="actions"><button className="button" disabled={busy || (enabled && (!acknowledged || settings.provider === 'disabled'))}>Metin seçimini kaydet</button>
          {settings.provider !== 'disabled' && <button type="button" className="button" onClick={() => void testConnection()} disabled={busy}>Sentetik metinle test et</button>}</div>
      </form>
    </> : !error && <p role="status">Ayarlar yükleniyor…</p>}
  </section>;
}
