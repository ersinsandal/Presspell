'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';

export default function Login() {
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { fetch('/api/v1/setup/status', { cache: 'no-store' }).then(r => r.json()).then(result => setInitialized(result.data.initialized)).catch(() => setError('Sunucuya ulaşılamadı. Lütfen bağlantıyı kontrol edin.')); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    try { const response = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Giriş yapılamadı.'); window.location.href = '/dashboard'; }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Giriş yapılamadı.'); } finally { setBusy(false); }
  }
  return <main className="auth-wrap"><div className="auth-card"><div className="brand"><img className="brand-mark" src="/presspell-mark.png" alt="" /><span>presspell<small>TEK HABER. TÜM PLATFORMLAR.</small></span></div><h1>Tekrar hoş geldiniz</h1><p>Haber merkezinize giriş yapın.</p>{error && <div role="alert" className="alert error">{error}</div>}{initialized === false ? <p>İlk kullanım için <Link href="/setup">kurulumu başlatın</Link>.</p> : <form onSubmit={submit}><label htmlFor="email">E-posta</label><input id="email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /><label htmlFor="password">Parola</label><input id="password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /><button className="button primary" disabled={busy || initialized === null}>{busy ? 'Giriş yapılıyor…' : 'Giriş yap'}</button></form>}
    {initialized && <div className="actions"><Link href="/invite">Davet kodunu kullan</Link><Link href="/password-reset">Parola sıfırlama kodunu kullan</Link></div>}
  </div></main>;
}
