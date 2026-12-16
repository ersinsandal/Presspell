'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

type Channel = 'INSTAGRAM_FEED' | 'INSTAGRAM_STORY' | 'FACEBOOK' | 'X';
type Predicate = { channels?: Channel[]; categories?: string[]; excludedCategories?: string[]; titleKeywords?: string[]; sourceId?: string; manual?: boolean; minAgeMinutes?: number; maxAgeMinutes?: number };
type Action = { skip?: true; delaySeconds?: number; requireApproval?: true; templateId?: string };
type Rule = { id: string; name: string; priority: number; enabled: boolean; predicate: Predicate; action: Action };
type Model = { revision: number; rules: Rule[] };
type Form = { name: string; priority: number; enabled: boolean; channels: Channel[]; categories: string; excluded: string; keywords: string; sourceId: string; manual: '' | 'manual' | 'rss'; minAge: string; maxAge: string; skip: boolean; delay: string; requireApproval: boolean; templateId: string };
const empty: Form = { name: '', priority: 100, enabled: true, channels: [], categories: '', excluded: '', keywords: '', sourceId: '', manual: '', minAge: '', maxAge: '', skip: false, delay: '', requireApproval: false, templateId: '' };
const names: Record<Channel, string> = { INSTAGRAM_FEED: 'Instagram Akış', INSTAGRAM_STORY: 'Instagram Hikâye', FACEBOOK: 'Facebook', X: 'X' };
const split = (value: string) => value.split(',').map(item => item.trim()).filter(Boolean);
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', cache: 'no-store', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
  const json = await response.json(); if (!response.ok) throw new Error(json.error?.message || 'İşlem tamamlanamadı.'); return json.data as T;
}
function editForm(rule: Rule): Form { return { name: rule.name, priority: rule.priority, enabled: rule.enabled, channels: rule.predicate.channels ?? [], categories: rule.predicate.categories?.join(', ') ?? '', excluded: rule.predicate.excludedCategories?.join(', ') ?? '', keywords: rule.predicate.titleKeywords?.join(', ') ?? '', sourceId: rule.predicate.sourceId ?? '', manual: rule.predicate.manual === undefined ? '' : rule.predicate.manual ? 'manual' : 'rss', minAge: rule.predicate.minAgeMinutes?.toString() ?? '', maxAge: rule.predicate.maxAgeMinutes?.toString() ?? '', skip: rule.action.skip === true, delay: rule.action.delaySeconds?.toString() ?? '', requireApproval: rule.action.requireApproval === true, templateId: rule.action.templateId ?? '' }; }
export function RuleEditor({ workspaceId, editable, workspaceRevision, onChanged }: { workspaceId: string; editable: boolean; workspaceRevision?: number; onChanged: () => Promise<void> }) {
  const [model, setModel] = useState<Model | null>(null); const [form, setForm] = useState<Form>(empty); const [editing, setEditing] = useState<string | null>(null);
  const [sources, setSources] = useState<{ id: string; name: string }[]>([]); const [templates, setTemplates] = useState<{ id: string; name: string; activeVersionId: string | null }[]>([]);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  const base = `/workspaces/${encodeURIComponent(workspaceId)}`;
  const refresh = useCallback(async () => { if (!workspaceId) return; try { setModel(await api<Model>(`${base}/rules`)); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Kurallar alınamadı.'); } }, [base, workspaceId]);
  useEffect(() => { void refresh(); }, [refresh, workspaceRevision]);
  useEffect(() => { if (!workspaceId) return; api<{ id: string; name: string }[]>(`${base}/sources`).then(setSources).catch(() => setSources([])); api<{ templates: { id: string; name: string; activeVersionId: string | null }[] }>(`${base}/studio`).then(result => setTemplates(result.templates.filter(item => item.activeVersionId))).catch(() => setTemplates([])); }, [base, workspaceId]);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm(current => ({ ...current, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!model || busy) return;
    const categories = split(form.categories), excludedCategories = split(form.excluded), titleKeywords = split(form.keywords);
    const predicate: Predicate = { ...(form.channels.length ? { channels: form.channels } : {}), ...(categories.length ? { categories } : {}), ...(excludedCategories.length ? { excludedCategories } : {}), ...(titleKeywords.length ? { titleKeywords } : {}), ...(form.sourceId ? { sourceId: form.sourceId } : {}), ...(form.manual ? { manual: form.manual === 'manual' } : {}), ...(form.minAge !== '' ? { minAgeMinutes: Number(form.minAge) } : {}), ...(form.maxAge !== '' ? { maxAgeMinutes: Number(form.maxAge) } : {}) };
    const action: Action = { ...(form.skip ? { skip: true as const } : {}), ...(form.delay !== '' ? { delaySeconds: Number(form.delay) } : {}), ...(form.requireApproval ? { requireApproval: true as const } : {}), ...(form.templateId ? { templateId: form.templateId } : {}) };
    if (!Object.keys(action).length) { setError('En az bir eylem seçin.'); return; }
    setBusy(true); setError(''); setNotice('');
    try { await api(`${base}/rules${editing ? `/${encodeURIComponent(editing)}` : ''}`, { method: editing ? 'PATCH' : 'POST', body: JSON.stringify({ revision: model.revision, name: form.name, priority: form.priority, enabled: form.enabled, predicate, action }) }); setForm(empty); setEditing(null); await refresh(); await onChanged(); setNotice('Kural kaydedildi; mevcut bekleyen işler değiştirilmedi.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Kural kaydedilemedi.'); } finally { setBusy(false); }
  }
  async function remove(rule: Rule) {
    if (!model || !window.confirm(`“${rule.name}” kuralı silinsin mi?`)) return;
    setBusy(true); setError(''); try { await api(`${base}/rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE', body: JSON.stringify({ revision: model.revision }) }); if (editing === rule.id) { setEditing(null); setForm(empty); } await refresh(); await onChanged(); setNotice('Kural silindi; mevcut iş geçmişi korundu.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Kural silinemedi.'); } finally { setBusy(false); }
  }
  return <section className="panel"><h2>Editoryal kurallar</h2><p>Kurallar yeni işlerde uygulanır; küçük öncelik numarası önce gelir. Kapalı kanal, acil durdurma, hak ve içerik güvenliği kurallardan önce gelir. Bir eylem için ilk eşleşme geçerlidir.</p>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!model ? <p>Kurallar yükleniyor…</p> : model.rules.length ? model.rules.map(rule => <div className="source" key={rule.id}><strong>{rule.name}</strong> · Öncelik {rule.priority} · {rule.enabled ? 'Açık' : 'Kapalı'}<p>{rule.predicate.channels?.map(channel => names[channel]).join(', ') || 'Tüm kanallar'} · {rule.action.skip ? 'Atla ' : ''}{rule.action.delaySeconds !== undefined ? `Gecikme ${rule.action.delaySeconds} sn ` : ''}{rule.action.requireApproval ? 'Editör onayı ' : ''}{rule.action.templateId ? 'Hikâye şablonu' : ''}</p>{editable && <div className="actions"><button type="button" className="button" disabled={busy} onClick={() => { setEditing(rule.id); setForm(editForm(rule)); }}>Düzenle</button><button type="button" className="button" disabled={busy} onClick={() => void remove(rule)}>Sil</button></div>}</div>) : <p>Henüz kayıtlı kural yok; açık kanal varsayılanları kullanılır.</p>}
    {editable && <form className="source rule-editor" onSubmit={event => void submit(event)}><h3>{editing ? 'Kuralı düzenle' : 'Yeni kural'}</h3><div className="rule-grid">
      <label>Ad <input required maxLength={100} value={form.name} onChange={event => set('name', event.target.value)} /></label>
      <label>Öncelik <input type="number" min={0} max={100000} value={form.priority} onChange={event => set('priority', Number(event.target.value))} /></label>
      <label className="choice"><input type="checkbox" checked={form.enabled} onChange={event => set('enabled', event.target.checked)} /> Etkin</label>
      <fieldset className="rule-channels"><legend>Kanallar (boşsa tümü)</legend>{(Object.keys(names) as Channel[]).map(channel => <label key={channel}><input type="checkbox" checked={form.channels.includes(channel)} onChange={event => set('channels', event.target.checked ? [...form.channels, channel] : form.channels.filter(item => item !== channel))} /> {names[channel]}</label>)}</fieldset>
      <label>Kategoriler (virgülle) <input value={form.categories} onChange={event => set('categories', event.target.value)} /></label>
      <label>Hariç kategoriler <input value={form.excluded} onChange={event => set('excluded', event.target.value)} /></label>
      <label>Başlıkta geçen sözcükler <input value={form.keywords} onChange={event => set('keywords', event.target.value)} /></label>
      <label>Kaynak <select value={form.sourceId} onChange={event => set('sourceId', event.target.value)}><option value="">Tüm kaynaklar</option>{sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</select></label>
      <label>Haberin gelişi <select value={form.manual} onChange={event => set('manual', event.target.value as Form['manual'])}><option value="">Hepsi</option><option value="manual">Manuel bağlantı</option><option value="rss">RSS</option></select></label>
      <label>En az yaş (dk) <input type="number" min={0} max={525600} value={form.minAge} onChange={event => set('minAge', event.target.value)} /></label>
      <label>En fazla yaş (dk) <input type="number" min={0} max={525600} value={form.maxAge} onChange={event => set('maxAge', event.target.value)} /></label>
    </div><h4>Eylemler</h4><div className="rule-grid">
      <label className="choice"><input type="checkbox" checked={form.skip} onChange={event => set('skip', event.target.checked)} /> Kanalı atla</label>
      <label>Gecikme (sn) <input type="number" min={0} max={3600} value={form.delay} onChange={event => set('delay', event.target.value)} /></label>
      <label className="choice"><input type="checkbox" checked={form.requireApproval} onChange={event => set('requireApproval', event.target.checked)} /> Editör onayı iste</label>
      <label>Hikâye şablonu <select value={form.templateId} onChange={event => set('templateId', event.target.value)}><option value="">Kanal varsayılanı</option>{templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}</select></label>
    </div><div className="actions"><button className="button primary" disabled={busy || !model}>Kaydet</button>{editing && <button className="button" type="button" onClick={() => { setEditing(null); setForm(empty); }}>Vazgeç</button>}</div></form>}
  </section>;
}
