'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';

const names = { OWNER: 'Sahip', ADMIN: 'Yönetici', EDITOR: 'Editör', VIEWER: 'İzleyici' } as const;
type Role = keyof typeof names;
type Member = { userId: string; email: string; displayName: string; active: boolean; role: Role };
type Invitation = { id: string; email: string; role: Role; expiresAt: string };
type Receipt = { code: string; expiresAt: string; kind: 'invite' | 'password-reset' };
type Members = { members: Member[]; invitations: Invitation[] };
const localTime = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

async function request<T>(path: string, method = 'GET', body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { method, cache: 'no-store', signal, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'Üyelik işlemi tamamlanamadı.');
  return result.data as T;
}

export function MembersSettings({ workspaceId, userId, role }: { workspaceId: string; userId: string; role: Role }) {
  const root = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;
  const owner = role === 'OWNER';
  const [data, setData] = useState<Members | null>(null);
  const [email, setEmail] = useState('');
  const [invitedRole, setInvitedRole] = useState<Exclude<Role, 'OWNER'>>('EDITOR');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void request<Members>(`${root}/members`, 'GET', undefined, controller.signal).then(setData).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Üyeler alınamadı.');
    });
    return () => controller.abort();
  }, [root]);

  async function change(action: () => Promise<void>, message: string) {
    setBusy(true); setError(''); setNotice(''); setReceipt(null);
    try {
      await action();
      setNotice(message);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'İşlem tamamlanamadı.'); }
    finally { setBusy(false); }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await change(async () => {
      const result = await request<Omit<Receipt, 'kind'>>(`${root}/invitations`, 'POST', { email, role: invitedRole });
      setReceipt({ ...result, kind: 'invite' });
      setEmail('');
      setData(await request<Members>(`${root}/members`));
    }, 'Davet kodu oluşturuldu.');
  }

  async function updateMember(member: Member, next: Exclude<Role, 'OWNER'> | 'REMOVE' | 'RESET' | 'TRANSFER') {
    const path = `${root}/members/${encodeURIComponent(member.userId)}`;
    const removed = next === 'REMOVE';
    const reset = next === 'RESET';
    const transfer = next === 'TRANSFER';
    const message = removed ? `${member.displayName} çalışma alanından çıkarılsın mı?`
      : reset ? `${member.displayName} için tek kullanımlık parola sıfırlama kodu oluşturulsun mu?`
      : transfer ? `Sahiplik ${member.displayName} adlı üyeye aktarılsın mı? Oturumunuz kapanacak ve yönetici rolüne geçeceksiniz.`
      : `${member.displayName} üyesinin rolü ${names[next]} olarak değiştirilsin mi?`;
    if (!window.confirm(message)) return;
    await change(async () => {
      if (reset) {
        setReceipt({ ...await request<Omit<Receipt, 'kind'>>(`${path}/reset`, 'POST', { confirmed: true }), kind: 'password-reset' });
        return;
      }
      if (transfer) {
        await request(`${root}/ownership/transfer`, 'POST', { userId: member.userId, confirmed: true });
        window.location.assign('/login');
        return;
      }
      await request(path, removed ? 'DELETE' : 'PATCH', { confirmed: true, ...(removed ? {} : { role: next }) });
      setData(await request<Members>(`${root}/members`));
    }, reset ? 'Parola sıfırlama kodu oluşturuldu.' : 'Üyelik ayarı güncellendi.');
  }

  return <section className="panel" aria-labelledby="members-title">
    <h2 id="members-title">Çalışma alanı üyeleri</h2>
    {error && <p className="alert error" role="alert">{error}</p>}
    {notice && <p className="alert success" role="status">{notice}</p>}
    {receipt && <div className="settings-code">
      <p>Kodun süresi {localTime.format(new Date(receipt.expiresAt))} tarihinde dolacak. Kodu yalnız ilgili kişiye güvenli bir kanaldan iletin.</p>
      <label htmlFor="issued-member-code">Tek kullanımlık kod</label>
      <input id="issued-member-code" readOnly spellCheck={false} value={receipt.code} onFocus={event => event.target.select()} />
      <Link href={receipt.kind === 'invite' ? '/invite' : '/password-reset'} target="_blank">{receipt.kind === 'invite' ? 'Davet kabul ekranını aç' : 'Parola sıfırlama ekranını aç'}</Link>
    </div>}
    {!data && !error && <p role="status">Üyeler yükleniyor…</p>}
    {data?.members.map(member => {
      const editable = member.userId !== userId && member.role !== 'OWNER' && (owner || member.role === 'EDITOR' || member.role === 'VIEWER');
      const roleOptions: Exclude<Role, 'OWNER'>[] = owner ? ['ADMIN', 'EDITOR', 'VIEWER'] : ['EDITOR', 'VIEWER'];
      return <article key={member.userId} className="source member-row">
        <div><strong>{member.displayName}</strong> <span className="badge">{names[member.role]}</span><p>{member.email}{!member.active && ' · Pasif'}</p></div>
        {editable && <div className="actions">
          <label htmlFor={`member-role-${member.userId}`}>Rol</label>
          <select id={`member-role-${member.userId}`} value={member.role} disabled={busy} onChange={event => void updateMember(member, event.target.value as Exclude<Role, 'OWNER'>)}>
            {roleOptions.map(option => <option key={option} value={option}>{names[option]}</option>)}
          </select>
          {owner && member.active && <><button type="button" className="button" disabled={busy} onClick={() => void updateMember(member, 'RESET')}>Parola kodu</button>
            <button type="button" className="button" disabled={busy} onClick={() => void updateMember(member, 'TRANSFER')}>Sahipliği devret</button></>}
          <button type="button" className="button" disabled={busy} onClick={() => void updateMember(member, 'REMOVE')}>Çalışma alanından çıkar</button>
        </div>}
      </article>;
    })}
    {owner && data && <>
      <h3>Yeni üye davet et</h3>
      <form className="settings-fields" onSubmit={invite}>
        <label htmlFor="invite-email">E-posta</label><input id="invite-email" type="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} />
        <label htmlFor="invite-role">Davet rolü</label><select id="invite-role" value={invitedRole} onChange={event => setInvitedRole(event.target.value as Exclude<Role, 'OWNER'>)}>
          {(['ADMIN', 'EDITOR', 'VIEWER'] as const).map(option => <option key={option} value={option}>{names[option]}</option>)}
        </select>
        <button className="button" disabled={busy || !email.trim()}>Davet kodu oluştur</button>
      </form>
      {data.invitations.length > 0 && <><h3>Bekleyen davetler</h3>{data.invitations.map(invitation => <div key={invitation.id} className="row member-row">
        <div>{invitation.email}<p>{names[invitation.role]} · {localTime.format(new Date(invitation.expiresAt))}</p></div>
        <button type="button" className="button" disabled={busy} onClick={() => { if (window.confirm(`${invitation.email} için davet iptal edilsin mi?`)) void change(async () => {
          await request(`${root}/invitations/${encodeURIComponent(invitation.id)}`, 'DELETE');
          setData(await request<Members>(`${root}/members`));
        }, 'Davet iptal edildi.'); }}>Daveti iptal et</button>
      </div>)}</>}
    </>}
  </section>;
}
