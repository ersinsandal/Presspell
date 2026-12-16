'use client';

import Link from 'next/link';
import { ArticleActions } from '../../article-actions';
import { SpellIcon } from '../../spell-icon';
import { use, useEffect, useState } from 'react';

type Version = { id: string; revision: number; title: string; bodyText: string; category: string | null; author: string | null; credit: string | null; qualityStatus: string; qualityReasons: string[]; leadImageUrl: string | null };
type Article = { canonicalUrl: string; currentVersionId: string | null; status: string; versions: Version[]; jobs: { id: string; channel: string; state: string; articleVersionId: string }[] };
const channelNames: Record<string, string> = { FACEBOOK: 'Facebook', INSTAGRAM_FEED: 'Instagram Akış', INSTAGRAM_STORY: 'Instagram Hikâye', X: 'X', TELEGRAM: 'Telegram' };
const jobStates: Record<string, string> = { REVIEW: 'İnceleme gerekli', READY: 'Paylaşıma hazır', APPROVAL: 'Onay bekliyor', CANCELLED: 'İptal', PUBLISHED: 'API ile yayımlandı', MANUAL_CONFIRMED: 'Manuel onaylandı', SCHEDULED: 'Planlandı', UNKNOWN: 'Sonuç doğrulanamadı', FAILED: 'Başarısız', OPENED: 'Paylaşım ekranı açıldı' };

export default function ArticleDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [article, setArticle] = useState<Article | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [comparisonId, setComparisonId] = useState('');
  const [error, setError] = useState('');
  const [linkNotice, setLinkNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: 'no-store', signal: controller.signal } as const;

    setComparisonId('');
    setError('');
    async function load() {
      try {
        const me = await fetch('/api/v1/me', options).then(response => response.json());
        const workspace = me.data?.workspaces?.[0];
        if (!workspace) throw new Error('Oturum açmanız gerekiyor.');
        const response = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspace.id)}/articles/${encodeURIComponent(id)}`, options);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message || 'Haber alınamadı.');
        if (!controller.signal.aborted) setArticle(result.data);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Haber alınamadı.');
      }
    }
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 12000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [id, refresh]);

  const version = article?.versions.find(candidate => candidate.id === article.currentVersionId) ?? article?.versions[0];
  const history = article?.versions.filter(candidate => candidate.id !== version?.id) ?? [];
  const selected = history.find(candidate => candidate.id === comparisonId);
  const revisions = new Map(article?.versions.map(value => [value.id, value.revision]));

  return <main className="content">
    <p><Link href="/articles">← Haberlere dön</Link></p>
    {error && <div role="alert" className="alert error">{error}</div>}
    {!article && !error && <p role="status">Haber yükleniyor…</p>}
    {article && <>
      <div className="heading"><h1>{version?.title || 'Haber henüz alınmadı'}</h1><a className="button" href={article.canonicalUrl} target="_blank" rel="noreferrer">Kaynağı aç ↗</a></div>
      {version?.leadImageUrl && <img className="article-photo" src={version.leadImageUrl} alt={version.title} referrerPolicy="no-referrer" />}
      {article.status === 'REMOVED' && <p className="alert error">Haberin kaynaktan kaldırıldığı doğrulandı.</p>}
      {article.status !== 'REMOVED' && <><div className="spell-entry"><div><strong className="spell-title"><SpellIcon /> Spell modu</strong><p>Hazır paylaşımları birlikte incele, tek seferde onayla.</p></div><Link className="button primary" href={`/articles/${id}/spell`}>Spell’i aç</Link></div><ArticleActions articleId={id} url={article.canonicalUrl} jobs={article.jobs.filter(job => job.articleVersionId === article.currentVersionId)} onPrepared={() => setRefresh(v => v + 1)} /></>}
      <details className="panel"><summary>Haber metnini oku</summary><section>
        <h2>Güncel kayıtlı kaynak metni</h2>
        {version ? <>
          <p>{version.category || 'Kategori belirtilmedi'}{version.author && ` · ${version.author}`} · Sürüm {version.revision}</p>
          {version.qualityReasons.length > 0 && <p className="alert error">{version.qualityReasons.join(' · ')}</p>}
          <div className="article-body">{version.bodyText}</div>
          {version.credit && <p>Kaynak kredisi {version.credit}</p>}
        </> : <p>Haber içeriği henüz işlenmedi.</p>}
      </section>
      </details>
      {version && history.length > 0 && <details className="panel"><summary>Önceki sürümler</summary><section>
        <h2>Kaynak sürümlerini karşılaştır</h2>
        <label htmlFor="compare-version">Karşılaştırılacak sürüm </label>
        <select id="compare-version" value={comparisonId} onChange={event => setComparisonId(event.target.value)}>
          <option value="">Bir sürüm seçin</option>
          {history.map(item => <option key={item.id} value={item.id}>Sürüm {item.revision} · {item.title}</option>)}
        </select>
        {selected && <VersionComparison selected={selected} current={version} />}
      </section></details>}
      <details className="panel"><summary>Paylaşım geçmişi</summary><section>
        <h2>Dağıtım işleri</h2>
        {article.jobs.length === 0 && <p>Bu haber için dağıtım işi bulunmuyor.</p>}
        {article.jobs.map(job => <article className="row" key={job.id}>
          <div><Link href={`/inbox/${job.id}`}>{channelNames[job.channel] || job.channel}</Link><p>Haber sürümü {revisions.get(job.articleVersionId) ?? '—'}</p>
            {['PUBLISHED', 'MANUAL_CONFIRMED'].includes(job.state) && article.currentVersionId && job.articleVersionId !== article.currentVersionId && article.status !== 'REMOVED' && <p>Yayımdan sonra kaynak güncellendi.</p>}
          </div>
          <span className="badge">{jobStates[job.state] || job.state}</span>
        </article>)}
      </section></details>
    </>}
  </main>;
}

function VersionComparison({ selected, current }: { selected: Version; current: Version }) {
  const fields = { title: 'Başlık', category: 'Kategori', author: 'Yazar', credit: 'Kaynak kredisi', leadImageUrl: 'Öncü görsel adresi', bodyText: 'Haber gövdesi' } as const;
  const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter(key => selected[key] !== current[key]);
  return <div className="grid article-comparison">
    {[selected, current].map(version => <div key={version.id}>
      <h3>Sürüm {version.revision}{version.id === current.id && ' · Güncel kayıt'}</h3>
      <dl>{changed.map(key => <div key={key}><dt>{fields[key]}</dt><dd>{version[key] || '—'}</dd></div>)}</dl>
    </div>)}
    {!changed.length && <p>Gösterilen alanlar iki sürümde aynı.</p>}
  </div>;
}
