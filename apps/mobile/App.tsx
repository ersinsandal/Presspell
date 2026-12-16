import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Button, Image, Linking, Platform, SafeAreaView, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import { File } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { fetch as streamingFetch } from 'expo/fetch';
import { useVideoPlayer, VideoView } from 'expo-video';
import StoryShare from './modules/story-share';
import { storyJobFromUrl } from './src/story-link';
import { validateStoryMedia, validateStoryPng } from './src/story-media';
import { ApiError, clearSession, fetchNotifications, loadSession, markAllNotificationsRead, markNotificationRead, mutation, pair, refresh, request, saveSession, workspace, type Handoff, type InboxNotification, type Job, type Media, type Session } from './src/api';

type Pending = { jobId: string; published: boolean; key: string };
const pendingKey = 'presspell.pendingConfirmations';
const makeKey = () => Crypto.randomUUID();
const titleOf = (job: Job) => job.title || job.articleVersion?.title || job.article?.title || 'Başlık alınamadı';
const stateLabel: Record<string, string> = { APPROVAL: 'Onay bekliyor', AWAITING_APPROVAL: 'Onay bekliyor', READY: 'Paylaşıma hazır', READY_HANDOFF: 'Paylaşıma hazır', OPENED: 'Paylaşım ekranı açıldı', HANDOFF_OPENED: 'Paylaşım ekranı açıldı', MANUAL_CONFIRMED: 'Manuel olarak onaylandı', CONFIRMED_MANUAL: 'Manuel olarak onaylandı', REVIEW: 'İnceleme gerekli', SCHEDULED: 'Planlandı' };
const channelLabel = (channel: string) => channel === 'INSTAGRAM_STORY' ? 'Instagram Hikâye' : channel === 'X' ? 'X' : channel;

async function verifiedMedia(session: Session, media: Media): Promise<string> {
  const { url, extension } = validateStoryMedia(session, media);
  if (!FileSystem.cacheDirectory) throw new Error('Cihaz önbelleği kullanılamıyor.');
  const directory = `${FileSystem.cacheDirectory}story/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  const filename = `${directory}${media.sha256}.${extension}`;
  let total = 0;
  for (const name of await FileSystem.readDirectoryAsync(directory)) {
    const path = directory + name; const existing = await FileSystem.getInfoAsync(path);
    if (!existing.exists) continue;
    if (existing.modificationTime && Date.now() / 1000 - existing.modificationTime > 86400) await FileSystem.deleteAsync(path, { idempotent: true });
    else if (path !== filename) total += existing.size;
  }
  if (total + media.size > 200 * 1024 * 1024) throw new Error('Medya önbelleği dolu; eski dosyaların süresinin dolmasını bekleyin.');
  const response = await streamingFetch(url.toString(), { headers: { Authorization: `Bearer ${session.accessToken}` }, redirect: 'error' });
  if (!response.ok || Number(response.headers.get('content-length')) > media.size) throw new Error('Medya indirilemedi veya boyutu beklenenden büyük.');
  if (!response.body) throw new Error('Medya akışı kullanılamıyor.');
  const reader = response.body.getReader(); const bytes = new Uint8Array(media.size); let offset = 0;
  while (true) {
    const chunk = await reader.read(); if (chunk.done) break;
    if (offset + chunk.value.length > bytes.length) { await reader.cancel(); throw new Error('Medya boyutu beklenenden büyük.'); }
    bytes.set(chunk.value, offset); offset += chunk.value.length;
  }
  if (offset !== media.size) throw new Error('Medya boyutu doğrulanamadı.');
  if (media.mime === 'image/png') validateStoryPng(bytes);
  new File(filename).write(bytes);
  if ((await StoryShare.sha256(filename)).toLowerCase() !== media.sha256.toLowerCase()) {
    await FileSystem.deleteAsync(filename, { idempotent: true }); throw new Error('Medya özeti doğrulanamadı.');
  }
  return filename;
}

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, p => { p.loop = false; p.muted = true; });
  return <VideoView player={player} style={styles.video} nativeControls accessibilityLabel="Hikâye video önizlemesi" />;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [notifications, setNotifications] = useState<InboxNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [notificationError, setNotificationError] = useState('');
  const [filter, setFilter] = useState('Tümü');
  const [timeZone, setTimeZone] = useState('Europe/Istanbul');
  const [selected, setSelected] = useState<Job | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [localMedia, setLocalMedia] = useState('');
  const [importUrl, setImportUrl] = useState('');
  const [importResult, setImportResult] = useState('');
  const [prepareX, setPrepareX] = useState(true);
  const [prepareStory, setPrepareStory] = useState(false);
  const [applyAllChannels, setApplyAllChannels] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [pendingStoryId, setPendingStoryId] = useState<string | null>(null);
  const [view, setView] = useState<'inbox' | 'notifications' | 'import' | 'settings'>('inbox');
  const running = useRef(false);
  const rotating = useRef<Promise<Session> | null>(null);
  const lastRotation = useRef(0);
  const sessionGeneration = useRef(0);
  const externalShareOpened = useRef(false);
  const externalShareLeft = useRef(false);
  const button = (label: string, action: () => void) => <View style={styles.button}><Button title={label} onPress={action} disabled={busy} /></View>;

  useEffect(() => { void loadSession().then(setSession).catch(() => setError('Güvenli oturum okunamadı.')).finally(() => setLoading(false)); }, []);
  useEffect(() => {
    let mounted = true;
    const receive = (url: string) => {
      const id = storyJobFromUrl(url);
      if (id) { setPendingStoryId(id); setError(''); }
      else setError('Hikâye bağlantısı geçersiz.');
    };
    void Linking.getInitialURL().then(url => { if (mounted && url) receive(url); });
    const listener = Linking.addEventListener('url', event => receive(event.url));
    return () => { mounted = false; listener.remove(); };
  }, []);
  const run = async (fn: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'İşlem tamamlanamadı. Bağlantınızı kontrol edin.'); }
    finally { running.current = false; setBusy(false); }
  };
  const rotate = useCallback(async (current: Session) => {
    if (rotating.current) return rotating.current;
    const generation = sessionGeneration.current;
    const operation = refresh(current);
    rotating.current = operation;
    try {
      const next = await operation;
      if (generation === sessionGeneration.current) {
        await saveSession(next);
        if (generation === sessionGeneration.current) { lastRotation.current = Date.now(); setSession(next); }
        else await clearSession();
      }
      return next;
    } finally { rotating.current = null; }
  }, []);
  const reload = useCallback(async () => {
    if (!session) return;
    const generation = sessionGeneration.current;
    const result = await request<Job[] | { items: Job[] }>(session, workspace(session, '/inbox'));
    if (generation !== sessionGeneration.current) return;
    const items = Array.isArray(result) ? result : result.items;
    if (!Array.isArray(items)) throw new Error('Gelen kutusu yanıtı beklenen biçimde değil.');
    setJobs(items);
    const saved = await SecureStore.getItemAsync(pendingKey);
    if (generation !== sessionGeneration.current) return;
    if (saved) {
      const pending = JSON.parse(saved) as Pending[];
      const remaining: Pending[] = [];
      for (const item of pending) {
        if (generation !== sessionGeneration.current) return;
        try { await request(session, workspace(session, `/jobs/${encodeURIComponent(item.jobId)}/handoff/confirm`), mutation({ published: item.published }, item.key)); }
        catch { remaining.push(item); }
      }
      if (generation === sessionGeneration.current) await SecureStore.setItemAsync(pendingKey, JSON.stringify(remaining));
    }
  }, [session]);
  const reloadNotifications = useCallback(async () => {
    if (!session) return;
    const generation = sessionGeneration.current;
    const data = await fetchNotifications(session);
    if (generation === sessionGeneration.current) { setNotifications(data.items); setUnread(data.unread); setNotificationError(''); }
  }, [session]);
  useEffect(() => {
    if (!session) return;
    const generation = sessionGeneration.current;
    void reload().catch(e => { if (generation === sessionGeneration.current) setError(e instanceof Error ? e.message : 'Gelen kutusu yüklenemedi.'); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void reload().catch(() => { if (generation === sessionGeneration.current) setError('Bağlantı yok; yenilemeyi deneyin.'); }); }, 25000);
    return () => clearInterval(timer);
  }, [reload, session]);
  useEffect(() => {
    if (!session) return;
    const generation = sessionGeneration.current;
    const update = () => { void reloadNotifications().catch(() => { if (generation === sessionGeneration.current) setNotificationError('Bildirimler alınamadı; bağlantıyı kontrol edip yeniden deneyin.'); }); };
    update();
    const timer = setInterval(() => { if (AppState.currentState === 'active') update(); }, 25000);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') update(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [reloadNotifications, session]);
  useEffect(() => {
    if (!session) return;
    let active = true;
    void request<{ workspaces: { id: string; timezone?: string }[] }>(session, '/me').then(data => {
      const configured = data.workspaces.find(w => w.id === session.workspaceId)?.timezone;
      if (active && configured) { try { new Intl.DateTimeFormat('tr-TR', { timeZone: configured }); setTimeZone(configured); } catch { /* Keep the initial workspace default until a valid zone is configured. */ } }
    }).catch(() => { /* The inbox reports connection errors independently. */ });
    return () => { active = false; };
  }, [session]);
  useEffect(() => {
    if (!session) return;
    const renew = () => { if (Date.now() - lastRotation.current > 10 * 60 * 1000) void rotate(session).catch(() => setError('Oturum yenilenemedi; bağlantıyı kontrol edin.')); };
    renew();
    const timer = setInterval(() => { if (AppState.currentState === 'active') renew(); }, 60 * 1000);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') renew(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [session, rotate]);
  const signOut = () => void run(async () => {
    sessionGeneration.current += 1;
    if (session) { try { await request(session, '/auth/logout', mutation({}, makeKey())); } catch { /* Local logout still protects this device. */ } }
    await clearSession(); await SecureStore.deleteItemAsync(pendingKey);
    if (FileSystem.cacheDirectory) await FileSystem.deleteAsync(`${FileSystem.cacheDirectory}story`, { idempotent: true });
    setSession(null); setJobs([]); setNotifications([]); setUnread(0); setNotificationError(''); setTimeZone('Europe/Istanbul'); setSelected(null); setHandoff(null);
  });
  const prepareHandoff = async () => {
    if (!session || !selected) throw new Error('Önce bir görev seçin.');
    const data = await request<Handoff>(session, workspace(session, `/jobs/${encodeURIComponent(selected.id)}/handoff/open`), mutation({}, makeKey()));
    let articleUrl: URL;
    try { articleUrl = new URL(data.url); } catch { throw new Error('Haber bağlantısı geçersiz.'); }
    if (!['https:', 'http:'].includes(articleUrl.protocol) || articleUrl.username || articleUrl.password) throw new Error('Haber bağlantısı güvenli bir web adresi değil.');
    const path = data.media ? await verifiedMedia(session, data.media) : '';
    setLocalMedia(path);
    setHandoff(data);
    return { data, path };
  };
  const openHandoff = () => void run(async () => { await prepareHandoff(); });
  const loadJob = async (jobId: string, storyOnly = false) => {
    if (!session) return;
    const generation = sessionGeneration.current;
    const detail = await request<Job>(session, workspace(session, `/jobs/${encodeURIComponent(jobId)}`));
    if (generation !== sessionGeneration.current) return;
    if (storyOnly && detail.channel !== 'INSTAGRAM_STORY') throw new Error('Bağlantı bir hikâye görevine ait değil.');
    setHandoff(null); setLocalMedia(''); setRejectionReason('');
    if ((detail.channel === 'INSTAGRAM_STORY' && detail.state === 'APPROVAL') ||
        (detail.channel === 'INSTAGRAM_FEED' && detail.modeSnapshot === 'ASSISTED' && detail.state === 'REVIEW' && detail.media)) {
      if (!detail.media) throw new Error('Onaylanacak medya bulunamadı.');
      const path = await verifiedMedia(session, detail.media);
      if (generation !== sessionGeneration.current) return;
      setLocalMedia(path);
    }
    setSelected(detail); setView('inbox');
  };
  useEffect(() => {
    if (!session || !pendingStoryId || busy || running.current) return;
    const id = pendingStoryId;
    setPendingStoryId(null);
    void run(() => loadJob(id, true));
  }, [session, pendingStoryId, busy]);
  const selectJob = (item: Job) => void run(() => loadJob(item.id));
  const openNotification = (item: InboxNotification) => void run(async () => {
    if (!session) return;
    if (!item.readAt) {
      await markNotificationRead(session, item.id, makeKey());
      await reloadNotifications();
    }
    if (item.jobId) await loadJob(item.jobId);
  });
  const readAllNotifications = () => void run(async () => {
    if (!session) return;
    await markAllNotificationsRead(session, makeKey());
    await reloadNotifications();
  });
  const decide = (decision: 'APPROVE' | 'REJECT') => void run(async () => {
    if (!session || !selected) return;
    if (!selected.snapshotHash) throw new Error('Onay için güncel sürüm özeti bulunamadı.');
    if (decision === 'REJECT' && !rejectionReason.trim()) throw new Error('Ret gerekçesi girin.');
    await request(session, workspace(session, `/jobs/${encodeURIComponent(selected.id)}/approve`), mutation({ revision: selected.revision, snapshotHash: selected.snapshotHash, decision, ...(decision === 'REJECT' ? { reason: rejectionReason.trim() } : {}) }, makeKey()));
    setSelected(null); setLocalMedia(''); await reload();
  });
  const confirm = (published: boolean) => void run(async () => {
    if (!session || !selected) return;
    const item = { jobId: selected.id, published, key: makeKey() };
    try { await request(session, workspace(session, `/jobs/${encodeURIComponent(selected.id)}/handoff/confirm`), mutation({ published }, item.key)); }
    catch (e) {
      if (e instanceof ApiError || !(e instanceof TypeError)) throw e;
      // Persist only an explicit confirmation intent after a network failure; the server remains authoritative.
      const saved = await SecureStore.getItemAsync(pendingKey); const pending = saved ? JSON.parse(saved) as Pending[] : [];
      pending.push(item); await SecureStore.setItemAsync(pendingKey, JSON.stringify(pending));
      throw new Error(`Onay sunucuya ulaşmadı; bağlantı sağlandığında tekrar denenecek. ${e instanceof Error ? e.message : ''}`);
    }
    setSelected(null); setHandoff(null); setLocalMedia(''); await reload();
  });
  const openStory = () => void run(async () => {
    const prepared = handoff ? { data: handoff, path: localMedia } : await prepareHandoff();
    if (!prepared.path || !prepared.data.media) throw new Error('Hikâye medyası bulunamadı.');
    if (!prepared.data.metaAppId?.match(/^[0-9]+$/)) throw new Error('Instagram aktarımı için yöneticinin Meta App ID tanımlaması gerekir.');
    if (!await Clipboard.setStringAsync(prepared.data.url)) throw new Error('Haber bağlantısı kopyalanamadı.');
    externalShareOpened.current = true;
    externalShareLeft.current = false;
    let result;
    try { result = await StoryShare.shareStory(prepared.path, prepared.data.media.mime, prepared.data.metaAppId, prepared.data.url); }
    catch (error) { externalShareOpened.current = false; throw error; }
    if (result !== 'OPENED') { externalShareOpened.current = false; throw new Error(`Instagram hikâyesi açılamadı (${result}). Paylaşım menüsünü kullanın veya bağlantıyı kopyalayın.`); }
  });
  const openWhatsAppStatus = () => void run(async () => {
    const prepared = handoff ? { data: handoff, path: localMedia } : await prepareHandoff();
    if (!prepared.path || !prepared.data.media) throw new Error('Hikâye görseli bulunamadı.');
    if (!await Clipboard.setStringAsync(prepared.data.url)) throw new Error('Haber bağlantısı kopyalanamadı.');
    const result = await StoryShare.shareMedia(prepared.path, prepared.data.media.mime);
    if (result !== 'OPENED') throw new Error(`Paylaşım menüsü açılamadı (${result}).`);
  });
  const openInstagramFeed = () => void run(async () => {
    if (!selected || selected.channel !== 'INSTAGRAM_FEED' || selected.modeSnapshot !== 'ASSISTED') throw new Error('Bu gönderi manuel paylaşım için hazır değil.');
    const prepared = handoff ? { data: handoff, path: localMedia } : await prepareHandoff();
    const caption = prepared.data.caption?.trim();
    if (!prepared.path || prepared.data.media?.mime !== 'image/jpeg' || !caption || Array.from(caption).length > 2200) throw new Error('Gönderi fotoğrafı veya açıklaması doğrulanamadı.');
    if (!await Clipboard.setStringAsync(caption)) throw new Error('Açıklama kopyalanamadı.');
    const result = await StoryShare.shareInstagramFeed(prepared.path, prepared.data.media.mime);
    if (result !== 'OPENED') throw new Error(`Instagram paylaşımı açılamadı (${result}).`);
  });
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active' && externalShareOpened.current) externalShareLeft.current = true;
      else if (state === 'active' && externalShareOpened.current && externalShareLeft.current && selected && handoff) {
        externalShareOpened.current = false;
        externalShareLeft.current = false;
        Alert.alert('Paylaştınız mı?', 'Paylaşım ekranını açmak, gönderinin yayımlandığını doğrulamaz.', [
          { text: 'Hayır, sonra', style: 'cancel' }, { text: 'Sorun oldu', onPress: () => setError('Paylaşım beklemede. Yeniden deneyebilir veya daha sonra tamamlayabilirsiniz.') },
          { text: 'Evet, paylaştım', onPress: () => confirm(true) },
        ]);
      }
    });
    return () => subscription.remove();
  }, [selected, handoff, session]);
  if (loading) return <SafeAreaView style={styles.center}><ActivityIndicator /></SafeAreaView>;
  if (!session) return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
    <View style={styles.brandRow}><Image source={require('./assets/presspell-mark.png')} style={styles.brandImage} accessibilityIgnoresInvertColors /><Text style={styles.brand}>presspell</Text></View><Text style={styles.heading}>Cihazı eşleştir</Text>
    {!!pendingStoryId && <Text>Hikâye bağlantısını açmak için önce cihazı eşleştirin.</Text>}
    <Text>Yöneticinin verdiği HTTPS sunucu adresini ve beş dakika geçerli eşleştirme kodunu girin.</Text>
    <TextInput style={styles.input} value={server} onChangeText={setServer} placeholder="https://sunucu.example" autoCapitalize="none" keyboardType="url" accessibilityLabel="Sunucu adresi" />
    <TextInput style={styles.input} value={code} onChangeText={setCode} placeholder="Eşleştirme kodu" autoCapitalize="none" accessibilityLabel="Eşleştirme kodu" />
    {button('Eşleştir', () => void run(async () => { const next = await pair(server, code); lastRotation.current = Date.now(); setSession(next); }))}
    {!!error && <Text style={styles.error}>{error}</Text>}{busy && <ActivityIndicator />}
  </ScrollView></SafeAreaView>;
  const localDate = (value: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
  const visibleJobs = jobs.filter(j => filter === 'Tümü' || (filter === 'Bugün' ? !!j.runAt && Number.isFinite(Date.parse(j.runAt)) && localDate(new Date(j.runAt)) === localDate(new Date()) : filter === 'Hikâyeler' ? j.channel === 'INSTAGRAM_STORY' : filter === 'X' ? j.channel === 'X' : ['AWAITING_APPROVAL', 'APPROVAL'].includes(j.state)));
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
    <View style={styles.brandRow}><Image source={require('./assets/presspell-mark.png')} style={styles.brandImage} accessibilityIgnoresInvertColors /><Text style={styles.brand}>presspell</Text></View><Text style={styles.muted}>Bildirimler uygulama açıkken güncellenir.</Text>
    <View style={styles.row}>{button('Gelen kutusu', () => { setView('inbox'); setSelected(null); })}{button(`Bildirimler${unread ? ` (${unread})` : ''}`, () => { setView('notifications'); setSelected(null); })}{button('+ Haber ekle', () => setView('import'))}{button('Ayarlar', () => setView('settings'))}</View>
    {!!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}{busy && <ActivityIndicator />}
    {view === 'settings' && <><Text style={styles.heading}>Ayarlar</Text><Text>Sunucu: {session.server}</Text><Text>Bildirimler isteğe bağlıdır; arka planda teslim garantisi yoktur.</Text>{button('Oturumu yenile', () => void run(async () => { await rotate(session); }))}{button('Çıkış yap', signOut)}</>}
    {view === 'notifications' && <><Text style={styles.heading}>Bildirimler</Text><Text>{unread} okunmamış bildirim. Okunmamışlar öncelikli en fazla 30 kayıt gösterilir; liste uygulama açıkken güncellenir.</Text>
      {!!notificationError && <Text style={styles.error} accessibilityRole="alert">{notificationError}</Text>}
      {button('Bildirimleri yenile', () => void run(reloadNotifications))}{unread > 0 && button('Tümünü okundu işaretle', readAllNotifications)}
      {!notifications.length && !notificationError && <Text>Bildirim bulunmuyor.</Text>}
      {notifications.map(item => <View key={item.id} style={styles.card}><Text style={styles.cardTitle}>{item.title}</Text><Text>{item.safeBody}</Text><Text style={styles.muted}>{item.readAt ? 'Okundu' : 'Okunmadı'} · {Number.isFinite(Date.parse(item.createdAt)) ? new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(item.createdAt)) : ''}</Text>{(item.jobId || !item.readAt) && button(item.jobId ? 'Görevi aç' : 'Okundu işaretle', () => openNotification(item))}</View>)}
    </>}
    {view === 'import' && <><Text style={styles.heading}>Haber ekle</Text><Text>RSS kapalı olsa da izin verilen kaynaklardan bağlantı getirilebilir.</Text><TextInput style={styles.input} value={importUrl} onChangeText={value => { setImportUrl(value); setRightsConfirmed(false); setImportResult(''); }} placeholder="Haber bağlantısı" autoCapitalize="none" keyboardType="url" accessibilityLabel="Haber bağlantısı" />
      {button('Haberi getir', () => void run(async () => { const data = await request<{ queued: number }>(session, workspace(session, '/articles/import'), mutation({ urls: [importUrl], action: 'PREVIEW' }, makeKey())); setImportResult(`${data.queued} haber bağlantısı alınmak üzere kuyruğa eklendi.`); }))}
      <Text>Hazırlanacak kanallar</Text><View style={styles.toggle}><Text>X</Text><Switch value={prepareX} onValueChange={setPrepareX} accessibilityLabel="X için hazırla" /></View>
      <View style={styles.toggle}><Text>Instagram Hikâye</Text><Switch value={prepareStory} onValueChange={setPrepareStory} accessibilityLabel="Hikâye için hazırla" /></View>
      <View style={styles.toggle}><Text style={styles.toggleText}>Kuralları tüm açık kanallara uygula</Text><Switch value={applyAllChannels} onValueChange={setApplyAllChannels} accessibilityLabel="Kuralları tüm açık kanallara uygula" /></View>
      {(prepareStory || applyAllChannels) && <View style={styles.toggle}><Text style={styles.toggleText}>Haber görselini kullanma hakkımız var</Text><Switch value={rightsConfirmed} onValueChange={setRightsConfirmed} accessibilityLabel="Görsel kullanım hakkını onayla" /></View>}
      {button('Seçilenler için hazırla', () => void run(async () => { const channels = [...(prepareX ? ['X'] : []), ...(prepareStory ? ['INSTAGRAM_STORY'] : [])]; if (!channels.length) throw new Error('En az bir kanal seçin.'); if (prepareStory && !rightsConfirmed) throw new Error('Hikâye görseli için kullanım hakkını onaylayın.'); const data = await request<{ queued: number }>(session, workspace(session, '/articles/import'), mutation({ urls: [importUrl], action: 'PREPARE', channels, imageRightsConfirmed: rightsConfirmed }, makeKey())); setRightsConfirmed(false); setImportResult(`${data.queued} haber bağlantısı hazırlanmak üzere kuyruğa eklendi.`); }))}
      <Text>Hazırlama paylaşım yapmaz. Hikâye taslağı editör onayı gerektirir.</Text>
      {button('Yayın kurallarını uygula', () => {
        const channels = [...(prepareX ? ['X'] : []), ...(prepareStory ? ['INSTAGRAM_STORY'] : [])];
        if (!applyAllChannels && !channels.length) { setError('Kanal seçin veya tüm açık kanalları seçin.'); return; }
        const selection = applyAllChannels ? 'tüm açık kanallar' : channels.map(channelLabel).join(' ve ');
        Alert.alert('Yayın kuralları uygulansın mı?', `${selection} için kayıtlı kurallar uygulanır. Canlı yayın etkinse otomatik platform gönderileri oluşabilir. Görsel hakkı onaylanmadıysa görsel içeren işler incelemeye alınır.`, [
          { text: 'Vazgeç', style: 'cancel' },
          { text: 'Kuralları uygula', onPress: () => void run(async () => { const data = await request<{ queued: number }>(session, workspace(session, '/articles/import'), mutation({ urls: [importUrl], action: 'APPLY_RULES', ...(!applyAllChannels ? { channels } : {}), imageRightsConfirmed: rightsConfirmed }, makeKey())); setRightsConfirmed(false); setImportResult(`${data.queued} haber bağlantısı kurallar uygulanmak üzere kuyruğa eklendi.`); }) },
        ]);
      })}
      {!!importResult && <Text selectable>{importResult}</Text>}</>}
    {view === 'inbox' && !selected && <><Text style={styles.heading}>Gelen kutusu</Text><View style={styles.row}>{['Tümü', 'Bugün', 'Hikâyeler', 'X', 'Onaylar'].map(f => <View key={f}>{button(f, () => setFilter(f))}</View>)}</View>
      {button('Yenile', () => void run(reload))}{visibleJobs.length === 0 && <Text>Gösterilecek görev yok.</Text>}
      {visibleJobs.map(job => <View style={styles.card} key={job.id}><Text style={styles.cardTitle}>{titleOf(job)}</Text><Text>{channelLabel(job.channel)} · {stateLabel[job.state] || job.state}</Text>{button('Ayrıntıları aç', () => selectJob(job))}</View>)}</>}
    {view === 'inbox' && selected && <><Text style={styles.heading}>{titleOf(selected)}</Text><Text>{channelLabel(selected.channel)} · {stateLabel[selected.state] || selected.state}</Text><Text selectable>{selected.urlSnapshot || selected.article?.canonicalUrl}</Text><Text selectable>{selected.captionSnapshot}</Text><Text>Hesap: {selected.accountHint || 'Seçimi paylaşım ekranında kontrol edin'}</Text>
      {!handoff && selected.channel === 'INSTAGRAM_STORY' && !!(selected.urlSnapshot || selected.article?.canonicalUrl) && button('Bağlantıyı kopyala', () => void run(async () => { const value = selected.urlSnapshot || selected.article?.canonicalUrl || ''; const url = new URL(value); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Haber bağlantısı geçersiz.'); if (!await Clipboard.setStringAsync(url.toString())) throw new Error('Bağlantı kopyalanamadı.'); Alert.alert('Bağlantı kopyalandı'); }))}
      {(['AWAITING_APPROVAL', 'APPROVAL'].includes(selected.state) || (selected.channel === 'INSTAGRAM_FEED' && selected.modeSnapshot === 'ASSISTED' && selected.state === 'REVIEW')) && <>{selected.channel === 'INSTAGRAM_STORY' && <Text>Hikâye taslağını onaylamadan önce inceleyin.</Text>}{localMedia && selected.media?.mime === 'video/mp4' ? <Video uri={localMedia} /> : localMedia && selected.media?.mime.startsWith('image/') ? <Image source={{ uri: localMedia }} style={styles.video} resizeMode="contain" accessibilityLabel="Onaylanacak görsel" /> : null}{button('Onayla', () => decide('APPROVE'))}<TextInput style={styles.input} value={rejectionReason} onChangeText={setRejectionReason} placeholder="Ret gerekçesi" accessibilityLabel="Ret gerekçesi" />{button('Reddet', () => decide('REJECT'))}</>}
      {selected.channel === 'INSTAGRAM_FEED' && selected.modeSnapshot === 'ASSISTED' && !!selected.captionSnapshot && <><Text>Açıklama</Text><Text selectable>{selected.captionSnapshot}</Text>{button('Açıklamayı kopyala', () => void run(async () => { if (!await Clipboard.setStringAsync(selected.captionSnapshot!)) throw new Error('Açıklama kopyalanamadı.'); Alert.alert('Açıklama kopyalandı'); }))}</>}
      {['READY_HANDOFF', 'HANDOFF_OPENED', 'READY', 'OPENED'].includes(selected.state) && !handoff && <>{selected.channel === 'INSTAGRAM_STORY' && <><Text>Bağlantı etiketini ve isterseniz GIF veya çıkartmaları Instagram'da elle ekleyin.</Text>{button('Şimdi hikâyeyi paylaş', openStory)}<Text>WhatsApp durumunda paylaşmak için paylaşım menüsünde WhatsApp'ı ve Durum'u seçin. Kopyalanan bağlantıyı açıklamaya yapıştırın.</Text>{button('WhatsApp durumunda paylaş', openWhatsAppStatus)}</>}{selected.channel === 'INSTAGRAM_FEED' && selected.modeSnapshot === 'ASSISTED' && <><Text>Instagram'da gönderi seçip kopyalanan açıklamayı yapıştırın.</Text>{button('Şimdi gönderiyi paylaş', openInstagramFeed)}</>}{button('Paylaşımı hazırla', openHandoff)}</>}
      {handoff && <><Text selectable>{handoff.url}</Text>{!!handoff.accountHint && <Text>Hesap: {handoff.accountHint}</Text>}{localMedia && handoff.media?.mime === 'video/mp4' ? <Video uri={localMedia} /> : localMedia && handoff.media?.mime.startsWith('image/') ? <Image source={{ uri: localMedia }} style={styles.video} resizeMode="contain" accessibilityLabel="Hikâye görseli" /> : null}
        {button('Bağlantıyı kopyala', () => void run(async () => { if (!await Clipboard.setStringAsync(handoff.url)) throw new Error('Kopyalanamadı. Bağlantıyı seçerek kopyalayın.'); Alert.alert('Bağlantı kopyalandı'); }))}
        {localMedia && handoff.media && button('Paylaşım menüsünü aç', () => void run(async () => { const result = await StoryShare.shareMedia(localMedia, handoff.media!.mime); if (result !== 'OPENED') throw new Error(`Paylaşım menüsü açılamadı (${result}).`); }))}
        {selected.channel === 'INSTAGRAM_STORY' && <><Text>Instagram’da Bağlantı etiketini elle ekleyip kopyaladığınız adresi yapıştırın. GIF ve çıkartmaları da Instagram’da ekleyebilirsiniz. Paylaşımı Instagram’da kendiniz tamamlayın.</Text>{Platform.OS === 'ios' && <Text>iOS hikâye aktarımı panoyu değiştirebilir; gerekirse bağlantıyı tekrar kopyalayın.</Text>}{button('Şimdi hikâyeyi paylaş', openStory)}<Text>WhatsApp için paylaşım menüsünde WhatsApp'ı ve Durum'u seçin. Bağlantıyı açıklamaya yapıştırın.</Text>{button('WhatsApp durumunda paylaş', openWhatsAppStatus)}</>}
        {selected.channel === 'INSTAGRAM_FEED' && selected.modeSnapshot === 'ASSISTED' && <><Text>Instagram'da gönderi seçip açıklamayı yapıştırın.</Text>{button('Şimdi gönderiyi paylaş', openInstagramFeed)}</>}
        {selected.channel === 'X' && <>{button('Başlık ve bağlantıyı kopyala', () => void run(async () => { if (!await Clipboard.setStringAsync(`${handoff.caption || titleOf(selected)}\n${handoff.url}`)) throw new Error('Kopyalanamadı. Metni seçerek kopyalayın.'); Alert.alert('Kopyalandı'); }))}{button('X’te paylaş', () => void run(async () => { const url = handoff.intentUrl ? new URL(handoff.intentUrl) : new URL('https://x.com/intent/tweet'); if (url.protocol !== 'https:' || url.hostname !== 'x.com' || url.pathname !== '/intent/tweet' || url.username || url.password) throw new Error('X bağlantısı geçersiz.'); if (!handoff.intentUrl) { url.searchParams.set('text', handoff.caption || titleOf(selected)); url.searchParams.set('url', handoff.url); } await Linking.openURL(url.toString()); }))}<Text>Gönderiyi X üzerinde kendiniz paylaşmalısınız.</Text></>}
        <Text>Paylaştınız mı? Ekranı açmak paylaşım olarak kaydedilmez.</Text>{button('Evet, paylaştım', () => confirm(true))}{button('Hayır, sonra', () => { setSelected(null); setHandoff(null); })}</>}
      {button('Geri', () => { setSelected(null); setHandoff(null); })}</>}
  </ScrollView></SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f8fafc' }, center: { flex: 1, justifyContent: 'center' },
  page: { padding: 20, gap: 12, paddingBottom: 60 }, brandRow: { flexDirection: 'row', alignItems: 'center', gap: 9 }, brandImage: { width: 38, height: 38, resizeMode: 'contain' }, brand: { color: '#4f46e5', fontSize: 24, fontWeight: '800' },
  heading: { fontSize: 24, fontWeight: '700', color: '#0f172a' }, muted: { color: '#475569' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#cbd5e1', backgroundColor: 'white', borderRadius: 10, padding: 12 },
  button: { minHeight: 48, marginVertical: 3 }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  toggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, gap: 12 }, toggleText: { flex: 1 },
  card: { backgroundColor: 'white', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, padding: 16, gap: 6 }, cardTitle: { fontWeight: '700', fontSize: 17 },
  error: { color: '#b91c1c' }, video: { width: '100%', height: 400, backgroundColor: 'black' },
});
