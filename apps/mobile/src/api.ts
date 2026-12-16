import * as SecureStore from 'expo-secure-store';
import { raw, type Session } from './http';
export * from './http';
const SESSION_KEY = 'presspell.session';

export function normalizeServer(input: string): string {
  const url = new URL(input.trim());
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Sunucu adresi yalnızca kök adres olmalı.');
  if (url.protocol !== 'https:') throw new Error('Cihaz eşleştirmesi için HTTPS sunucu adresi gerekli.');
  return url.origin;
}
export async function loadSession(): Promise<Session | null> {
  const value = await SecureStore.getItemAsync(SESSION_KEY);
  if (!value) return null;
  try { return JSON.parse(value) as Session; } catch { await SecureStore.deleteItemAsync(SESSION_KEY); return null; }
}
export async function saveSession(session: Session): Promise<void> { await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session)); }
export async function clearSession(): Promise<void> { await SecureStore.deleteItemAsync(SESSION_KEY); }

export async function pair(serverInput: string, code: string): Promise<Session> {
  const server = normalizeServer(serverInput);
  const credentials = await raw<{ accessToken: string; refreshToken: string; workspaceId: string }>(server, '/devices/pair', {
    method: 'POST', body: JSON.stringify({ code: code.trim(), label: 'Presspell mobil', platform: 'mobile' }),
  });
  if (!credentials?.accessToken || !credentials.refreshToken || !credentials.workspaceId) throw new Error('Eşleştirme yanıtı eksik.');
  const session = { server, ...credentials }; await saveSession(session); return session;
}
export async function refresh(session: Session): Promise<Session> {
  const tokens = await raw<{ accessToken: string; refreshToken: string }>(session.server, '/devices/refresh', {
    method: 'POST', body: JSON.stringify({ refreshToken: session.refreshToken }),
  });
  if (!tokens?.accessToken || !tokens.refreshToken) throw new Error('Oturum yenilenemedi.');
  return { ...session, ...tokens };
}
