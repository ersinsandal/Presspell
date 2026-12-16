'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';

export function MemberAccess({ mode }: { mode: 'invite' | 'reset' }) {
  const invite = mode === 'invite';
  const [existing, setExisting] = useState(false);
  const [code, setCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const needPassword = !invite || !existing;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const path = invite ? '/api/v1/auth/invitations/accept' : '/api/v1/auth/password-reset/consume';
      const response = await fetch(path, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.trim(), ...(invite && !existing ? { displayName: displayName.trim() } : {}), ...(needPassword ? { password } : {}) }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Kod kullanılamadı.');
      setPassword(''); setCode('');
      setMessage(invite ? 'Davet kabul edildi. Çalışma alanını açmak için giriş yapın.' : 'Parola güncellendi. Yeni parolanızla giriş yapın.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Kod kullanılamadı.'); }
    finally { setBusy(false); }
  }

  return <main className="auth-wrap"><div className="auth-card">
    <div className="brand"><img className="brand-mark" src="/presspell-mark.png" alt="" /><span>presspell</span></div>
    <h1>{invite ? 'Çalışma alanı daveti' : 'Parolayı sıfırla'}</h1>
    {error && <div className="alert error" role="alert">{error}</div>}
    {message ? <p role="status">{message}</p> : <form onSubmit={submit}>
      {invite && <><label htmlFor="invite-account-type">Hesap</label><select id="invite-account-type" value={existing ? 'existing' : 'new'} onChange={event => { setExisting(event.target.value === 'existing'); setPassword(''); }}>
        <option value="new">Yeni Presspell hesabı</option><option value="existing">Mevcut Presspell hesabı</option>
      </select></>}
      {invite && existing && <p>Önce davetin gönderildiği e-postayla giriş yapın, sonra bu ekrana dönün.</p>}
      <label htmlFor="member-code">Tek kullanımlık kod</label>
      <input id="member-code" autoComplete="one-time-code" spellCheck={false} autoCapitalize="none" value={code} onChange={event => setCode(event.target.value)} required maxLength={150} />
      {invite && !existing && <><label htmlFor="member-name">Adınız</label><input id="member-name" autoComplete="name" value={displayName} onChange={event => setDisplayName(event.target.value)} required maxLength={100} /></>}
      {needPassword && <><label htmlFor="member-password">Yeni parola (en az 12 karakter)</label><input id="member-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} required minLength={12} maxLength={1024} /></>}
      <button className="button primary" disabled={busy || !code.trim()}>{busy ? 'Kaydediliyor…' : invite ? 'Daveti kabul et' : 'Parolayı güncelle'}</button>
    </form>}
    <p><Link href="/login">Giriş ekranı</Link></p>
  </div></main>;
}
