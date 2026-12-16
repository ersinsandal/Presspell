import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@presspell/db';
import { preparePhotoJob } from '../src/photo';

function fixture(channel: 'INSTAGRAM_FEED' | 'FACEBOOK', body = 'Gerçek gövde.\n\nİkinci paragraf.') {
  const writes: Record<string, unknown>[] = []; const events: Record<string, unknown>[] = [];
  const tx = {
    article: { findFirst: vi.fn(async () => ({ id:'article', currentVersionId:'version', canonicalUrl:'https://example.com/news' })) },
    articleVersion: { findFirst: vi.fn(async () => ({ id:'version', articleId:'article', title:'Başlık', category:'Gündem', bodyText:body, credit:null, imageCredit:null, leadImageUrl:'https://example.com/photo.jpg', contentHash:'hash', qualityReasons:[] })) },
    channelConfig: { findUnique: vi.fn(async () => ({ enabled:true, mode:'MANUAL_ASSISTED', accountId:null, delaySeconds:60, textOptions: channel === 'FACEBOOK' ? {postType:'PHOTO',includeLink:true} : {} })) },
    publishJob: { createMany: vi.fn(async ({data}:{data:Record<string,unknown>[]}) => { writes.push(...data); return {count:1}; }) },
    outbox: { create: vi.fn(async ({data}:{data:Record<string,unknown>}) => { events.push(data); return {}; }) },
  } as unknown as Prisma.TransactionClient;
  return { tx, writes, events };
}
describe('photo job preparation', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('retains a short Instagram body and queues only preparation', async () => {
    const {tx,writes,events} = fixture('INSTAGRAM_FEED');
    await preparePhotoJob(tx,'workspace','article','version','INSTAGRAM_FEED',new Date(),true);
    expect(writes[0]).toMatchObject({ channel:'INSTAGRAM_FEED', state:'PREPARING', captionSnapshot:'Gerçek gövde.\n\nİkinci paragraf.' });
    expect(events[0]).toMatchObject({topic:'photo.render'});
  });
  it('keeps the complete Facebook body and defaults to a tagged share URL', async () => {
    vi.stubEnv('TRAFFIC_UTM_ENABLED', undefined);
    const {tx,writes} = fixture('FACEBOOK');
    await preparePhotoJob(tx,'workspace','article','version','FACEBOOK',new Date(),true);
    expect(writes[0]).toMatchObject({ urlSnapshot: 'https://example.com/news', captionSnapshot: 'Gerçek gövde.\n\nİkinci paragraf.\n\nhttps://example.com/news?utm_source=facebook&utm_medium=social&utm_campaign=presspell&utm_content=photo' });
    vi.stubEnv('TRAFFIC_UTM_ENABLED', 'false');
    await preparePhotoJob(tx,'workspace','article','version','FACEBOOK',new Date(),true);
    expect(writes[1]).toMatchObject({ captionSnapshot: 'Gerçek gövde.\n\nİkinci paragraf.\n\nhttps://example.com/news' });
  });
  it('does not render a photo without confirmed rights', async () => {
    const {tx,writes,events} = fixture('INSTAGRAM_FEED');
    await preparePhotoJob(tx,'workspace','article','version','INSTAGRAM_FEED',new Date(),false);
    expect(writes[0]).toMatchObject({state:'REVIEW',lastErrorCode:'IMAGE_RIGHTS_NOT_CONFIRMED'}); expect(events).toHaveLength(0);
  });
});
