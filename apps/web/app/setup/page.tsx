'use client';
import { useState, type FormEvent } from 'react';

export default function Setup() {
  const [bootstrapToken, setToken] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [displayName, setName] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    try { const response = await fetch('/api/v1/setup', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({bootstrapToken,email,password,displayName}) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Kurulum tamamlanamadı.'); window.location.href='/login'; }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Kurulum tamamlanamadı.'); } finally { setBusy(false); }
  }
  return <main className="auth-wrap"><div className="auth-card"><div className="brand"><img className="brand-mark" src="/presspell-mark.png" alt="" /><span>presspell<small>TEK HABER. TÜM PLATFORMLAR.</small></span></div><h1>İlk kurulum</h1><p>Yönetici hesabını oluşturun. Canlı yayın başlangıçta kapalıdır.</p>{error && <div className="alert error" role="alert">{error}</div>}<form onSubmit={submit}><label htmlFor="token">Kurulum anahtarı</label><input id="token" type="password" value={bootstrapToken} onChange={e=>setToken(e.target.value)} required /><label htmlFor="name">Adınız</label><input id="name" value={displayName} onChange={e=>setName(e.target.value)} required /><label htmlFor="email">E-posta</label><input id="email" type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required /><label htmlFor="password">Parola (en az 12 karakter)</label><input id="password" type="password" autoComplete="new-password" minLength={12} value={password} onChange={e=>setPassword(e.target.value)} required /><button className="button primary" disabled={busy}>{busy ? 'Kuruluyor…' : 'Hesabı oluştur'}</button></form></div></main>;
}
