import { randomUUID } from 'node:crypto';
import { hasSourceRights, spellSourceEnabled } from '../../../packages/core/src/source-authorization';
import { processSpellApprovals } from './auto-approval';
import { prisma, type Prisma } from '@presspell/db';
import { allowedHost, ArticleHttpError, classifyFeedEntries, fetchArticle, hash, normalizeUrl, parseFeed, safeFetch, parseSelectorProfile } from '@presspell/sources';
import { makeReadyStoryJobs, makeReadyXJobs, prepareXJob } from './jobs';
import { prepareStoryJob, processStoryOutbox } from './story';
import { preparePhotoJob, processPhotoOutbox } from './photo';
import { prepareFacebookLinkJob } from './link';
import { processCorrections } from './corrections';
import { processStudioPreviews } from './studio';
import { recoverExpiredMetaJobs } from './meta-runner';
import { processDuePhotoJobs } from './photo-publisher';
import { processTelegram, queueTelegram } from './telegram';
import { monitorWorker } from './heartbeat';
import { readRules, evaluateEditorialRules, recordRuleOutcome } from './editorial';
import { flagUpdatedArticle, observationHash, recordMissingArticle, scheduleArticleRechecks } from './source-updates';

const workerId = randomUUID();
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const failureDelay = (count: number) => [60, 120, 300, 600, 900][Math.min(Math.max(count - 1, 0), 4)] * 1000;
const delayWithJitter = (ms: number) => Math.round(ms * (1 + Math.random() * 0.1));
const message = (e: unknown) => e instanceof Error ? e.message.slice(0, 300) : 'UNKNOWN_ERROR';

export async function pollFeeds(workspaceId?: string) {
  const now = new Date();
  const candidates = await prisma.feed.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), active: true, verifiedAt: { not: null }, source: { rssEnabled: true, state: 'ACTIVE' }, OR: [{ nextPollAt: null }, { nextPollAt: { lte: now } }], AND: [{ OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }] }] }, take: 10, orderBy: { nextPollAt: 'asc' }, include: { source: true, workspace: true } });
  for (const feed of candidates) {
    if (stopping) break;
    const claimed = await prisma.feed.updateMany({ where: { id: feed.id, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, data: { leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + 45000) } });
    if (!claimed.count) continue;
    try {
      const headers: Record<string, string> = {};
      if (feed.etag) headers['if-none-match'] = feed.etag;
      if (feed.lastModified) headers['if-modified-since'] = feed.lastModified;
      const response = await safeFetch(feed.url, { allowedHosts: feed.workspace.allowedArticleHosts, headers });
      const nextPollAt = new Date(Date.now() + delayWithJitter(Math.max(30, Math.min(600, feed.source.intervalSeconds)) * 1000));
      if (response.status === 304) {
        await prisma.feed.updateMany({ where: { id: feed.id, leaseOwner: workerId }, data: { lastPollAt: now, lastSuccessAt: now, lastHttpStatus: 304, failures: 0, nextPollAt, lastErrorCode: null, lastErrorSummary: null, leaseOwner: null, leaseExpiresAt: null } });
        continue;
      }
      if (response.status !== 200) {
        const err = new Error(`FEED_HTTP_${response.status}`) as Error & { retryAfter?: string };
        err.retryAfter = String(response.headers['retry-after'] ?? ''); throw err;
      }
      if (!/(xml|rss|atom)/i.test(String(response.headers['content-type'] ?? ''))) throw new Error('FEED_CONTENT_TYPE');
      const parsed = parseFeed(response.body.toString('utf8'), response.url);
      const items = parsed.filter(item => allowedHost(new URL(item.url).hostname, feed.workspace.allowedArticleHosts));
      const seen = await prisma.feedEntry.findMany({ where: { feedId: feed.id }, select: { entryKey: true, urlHash: true, articleId: true, observationHash: true, disposition: true, article: { select: { canonicalUrl: true } } } });
      const history = new Map(seen.map(entry => [entry.entryKey, entry]));
      const keyed = items.map(item => ({ ...item, id: hash(item.id) }));
      const classified = classifyFeedEntries(keyed, new Set(history.keys()), !feed.baselineAt, now);
      await prisma.$transaction(async tx => {
        for (const item of keyed) {
          const previous = history.get(item.id);
          if (!previous || previous.disposition === 'GUID_COLLISION') continue;
          if (previous.urlHash && previous.urlHash !== hash(item.url)) {
            await tx.feedEntry.updateMany({ where: { feedId: feed.id, entryKey: item.id }, data: { disposition: 'GUID_COLLISION' } });
            continue;
          }
          const observed = observationHash(item);
          if (previous.observationHash === observed) continue;
          const change = await tx.feedEntry.updateMany({ where: { feedId: feed.id, entryKey: item.id, observationHash: previous.observationHash, disposition: { not: 'GUID_COLLISION' } }, data: { observationHash: observed } });
          if (change.count && previous.observationHash && previous.articleId && previous.article) {
            await tx.outbox.createMany({ data: [{
              workspaceId: feed.workspaceId, topic: 'article.fetch', entityId: previous.articleId,
              eventKey: `feed-update:${feed.id}:${item.id}:${now.getTime()}:${observed}`,
              payload: { sourceId: feed.sourceId, url: previous.article.canonicalUrl, action: 'PREVIEW', origin: 'RSS', expectedArticleId: previous.articleId },
            }], skipDuplicates: true });
          }
        }
        for (const entry of classified) {
          const alias = await tx.articleAlias.findUnique({ where: { sourceId_aliasType_aliasHash: { sourceId: feed.sourceId, aliasType: 'URL', aliasHash: hash(entry.item.url) } } });
          const saved = await tx.feedEntry.createMany({ data: [{ feedId: feed.id, workspaceId: feed.workspaceId, entryKey: entry.item.id, guidHash: entry.item.id, urlHash: hash(entry.item.url), articleId: alias?.articleId, rawDate: entry.item.publishedAt?.toISOString(), observationHash: observationHash(entry.item), baselineFlag: entry.disposition === 'BASELINED', disposition: entry.disposition }], skipDuplicates: true });
          if (saved.count && entry.disposition !== 'BASELINED' && !alias) {
            await tx.outbox.create({ data: { workspaceId: feed.workspaceId, topic: 'article.fetch', entityId: feed.sourceId, eventKey: `feed:${feed.id}:${entry.item.id}`, payload: { sourceId: feed.sourceId, url: entry.item.url, action: entry.disposition === 'NEW' ? 'APPLY_RULES' : 'PREVIEW', origin: 'RSS', feedId: feed.id, entryKey: entry.item.id } } });
          }
        }
        await tx.feed.updateMany({ where: { id: feed.id, leaseOwner: workerId }, data: { baselineAt: feed.baselineAt ?? now, lastPollAt: now, lastSuccessAt: now, lastHttpStatus: 200, lastNewItemAt: classified.length && feed.baselineAt ? now : feed.lastNewItemAt, failures: 0, etag: typeof response.headers.etag === 'string' ? response.headers.etag : null, lastModified: typeof response.headers['last-modified'] === 'string' ? response.headers['last-modified'] : null, nextPollAt, lastErrorCode: null, lastErrorSummary: null, leaseOwner: null, leaseExpiresAt: null } });
      });
    } catch (error) {
      const retry = (error as Error & { retryAfter?: string }).retryAfter;
      const retryMs = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Math.max(0, Date.parse(retry) - Date.now()) : 0;
      await prisma.feed.updateMany({ where: { id: feed.id, leaseOwner: workerId }, data: { lastPollAt: now, failures: { increment: 1 }, lastErrorCode: message(error).split(':')[0], lastErrorSummary: message(error), nextPollAt: new Date(Date.now() + Math.max(retryMs || 0, delayWithJitter(failureDelay(feed.failures + 1)))), leaseOwner: null, leaseExpiresAt: null } });
    }
  }
}

export async function processOutbox(workspaceId?: string) {
  const now = new Date();
  const candidates = await prisma.outbox.findMany({ where: { ...(workspaceId ? { workspaceId } : {}), topic: 'article.fetch', processedAt: null, availableAt: { lte: now }, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }] }, take: 10, orderBy: { availableAt: 'asc' } });
  for (const event of candidates) {
    if (stopping) break;
    const claim = await prisma.outbox.updateMany({ where: { id: event.id, processedAt: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: new Date() } }] }, data: { leaseOwner: workerId, leaseExpiresAt: new Date(Date.now() + 45000) } });
    if (!claim.count) continue;
    const payload = event.payload as Record<string, unknown>;
    try {
      if (typeof payload.url !== 'string' || typeof payload.sourceId !== 'string') throw new Error('INVALID_FETCH_EVENT');
      if (!['PREVIEW', 'PREPARE', 'APPLY_RULES'].includes(String(payload.action))) throw new Error('UNSUPPORTED_FETCH_ACTION');
      const source = await prisma.source.findFirst({ where: { id: payload.sourceId, workspaceId: event.workspaceId }, include: { workspace: true } });
      if (!source || (!['RSS', 'VERIFY', 'WEBHOOK'].includes(String(payload.origin)) && !source.manualEnabled)) throw new Error('SOURCE_UNAVAILABLE');
      if (payload.origin === 'WEBHOOK' && (source.state !== 'ACTIVE' || !spellSourceEnabled(source.workspace.settings, source.id))) throw new Error('SPELL_WEBHOOK_DISABLED');
      const inputUrl = normalizeUrl(payload.url);
      const profile = parseSelectorProfile(source.selectorProfile);
      const extracted = await fetchArticle(inputUrl, source.workspace.allowedArticleHosts, profile);
      await prisma.$transaction(async tx => {
        if (payload.action === 'APPLY_RULES' || payload.action === 'PREPARE') await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${event.workspaceId}::uuid FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM "Source" WHERE id = ${source.id}::uuid AND "workspaceId" = ${event.workspaceId}::uuid FOR SHARE`;
        if (!await tx.source.findFirst({ where: { id: source.id, workspaceId: event.workspaceId, revision: source.revision }, select: { id: true } })) throw new Error('SOURCE_CONFIGURATION_CHANGED');
        let article = await tx.article.findUnique({ where: { workspaceId_canonicalUrlHash: { workspaceId: event.workspaceId, canonicalUrlHash: hash(extracted.canonicalUrl) } } });
        if (typeof payload.expectedArticleId === 'string' && article?.id !== payload.expectedArticleId) throw new Error('CANONICAL_ARTICLE_CHANGED');
        if (!article) article = await tx.article.create({ data: { workspaceId: event.workspaceId, sourceId: source.id, canonicalUrl: extracted.canonicalUrl, canonicalUrlHash: hash(extracted.canonicalUrl), status: 'REVIEW', discoveryMode: payload.origin === 'RSS' ? 'RSS' : 'MANUAL', publishedAt: extracted.publishedAt, lastVerifiedAt: now } });
        const existing = await tx.articleVersion.findUnique({ where: { articleId_contentHash: { articleId: article.id, contentHash: extracted.contentHash } } });
        if (!existing) {
          const last = await tx.articleVersion.findFirst({ where: { articleId: article.id }, orderBy: { revision: 'desc' } });
          const version = await tx.articleVersion.create({ data: { articleId: article.id, workspaceId: event.workspaceId, revision: (last?.revision ?? 0) + 1, title: extracted.title, spot: extracted.spot, bodyText: extracted.bodyText, bodySanitizedHtml: extracted.bodySanitizedHtml, category: extracted.category, author: extracted.author, credit: extracted.credit, sourceName: extracted.sourceName, leadImageUrl: extracted.leadImageUrl, imageCredit: extracted.imageCredit, contentHash: extracted.contentHash, modifiedAt: extracted.modifiedAt, qualityStatus: extracted.quality, qualityReasons: extracted.qualityReasons, metadata: { selector: extracted.selector, selectorProfile: JSON.parse(JSON.stringify(profile)) as Prisma.InputJsonObject, sourceRevision: source.revision } } });
          await tx.article.update({ where: { id: article.id }, data: { currentVersionId: version.id, status: 'REVIEW', publishedAt: extracted.publishedAt ?? article.publishedAt, lastSeenAt: now, lastVerifiedAt: now } });
          if (last) await flagUpdatedArticle(tx, article, version.id);
        } else if (article.currentVersionId !== existing.id) {
          await tx.article.update({ where: { id: article.id }, data: { currentVersionId: existing.id, status: 'REVIEW', publishedAt: extracted.publishedAt ?? article.publishedAt, lastSeenAt: now, lastVerifiedAt: now } });
          await flagUpdatedArticle(tx, article, existing.id);
        } else {
          await tx.article.update({ where: { id: article.id }, data: { publishedAt: extracted.publishedAt ?? article.publishedAt, ...(article.status === 'REMOVED' ? { status: 'REVIEW' } : {}), lastSeenAt: now, lastVerifiedAt: now } });
        }
        for (const value of new Set([inputUrl, extracted.canonicalUrl])) await tx.articleAlias.upsert({ where: { sourceId_aliasType_aliasHash: { sourceId: source.id, aliasType: 'URL', aliasHash: hash(value) } }, create: { workspaceId: event.workspaceId, sourceId: source.id, articleId: article.id, aliasType: 'URL', aliasHash: hash(value), value }, update: {} });
        if (typeof payload.feedId === 'string' && typeof payload.entryKey === 'string') await tx.feedEntry.updateMany({ where: { feedId: payload.feedId, entryKey: payload.entryKey, workspaceId: event.workspaceId }, data: { articleId: article.id } });
        const current = await tx.article.findUnique({ where: { id: article.id }, select: { currentVersionId: true, publishedAt: true, canonicalUrl: true } });
        const selected = Array.isArray(payload.channels) ? payload.channels : [];
        const permissionWorkspace = await tx.workspace.findUniqueOrThrow({ where: { id: event.workspaceId } });
        const sameSourceHost = new URL(extracted.canonicalUrl).hostname.replace(/^www\./, '') === new URL(source.siteBase).hostname.replace(/^www\./, '');
        const standingRights = sameSourceHost && hasSourceRights(permissionWorkspace.settings, source.id);
        if (payload.origin === 'WEBHOOK' && (!sameSourceHost || !spellSourceEnabled(permissionWorkspace.settings, source.id))) throw new Error('SPELL_WEBHOOK_DISABLED');
        const imageRights = standingRights || (payload.origin !== 'RSS' && payload.origin !== 'WEBHOOK' && payload.imageRightsConfirmed === true);
        const contentRights = standingRights || (payload.origin !== 'RSS' && payload.origin !== 'WEBHOOK' && payload.contentRightsConfirmed === true);
        if (current?.currentVersionId && payload.action === 'PREPARE') {
          if (selected.includes('TELEGRAM')) await queueTelegram(tx, event.workspaceId, article.id, current.currentVersionId);
          if (selected.includes('X')) await prepareXJob(tx, event.workspaceId, article.id, current.currentVersionId, now);
          if (selected.includes('INSTAGRAM_STORY') && imageRights) await prepareStoryJob(tx, event.workspaceId, article.id, current.currentVersionId, now, true);
          for (const channel of ['INSTAGRAM_FEED', 'FACEBOOK'] as const) if (selected.includes(channel)) await preparePhotoJob(tx, event.workspaceId, article.id, current.currentVersionId, channel, now, imageRights);
          if (selected.includes('FACEBOOK')) await prepareFacebookLinkJob(tx, event.workspaceId, article.id, current.currentVersionId, now, contentRights);
        }
        if (current?.currentVersionId && payload.action === 'APPLY_RULES') {
          if (!selected.length || selected.includes('TELEGRAM')) await queueTelegram(tx, event.workspaceId, article.id, current.currentVersionId);
          const [workspace, rules, configs, version] = await Promise.all([
            tx.workspace.findUniqueOrThrow({ where: { id: event.workspaceId } }), readRules(tx, event.workspaceId),
            tx.channelConfig.findMany({ where: { workspaceId: event.workspaceId } }),
            tx.articleVersion.findUniqueOrThrow({ where: { id: current.currentVersionId } }),
          ]);
          const selectedChannels = selected.length ? new Set(selected) : null;
          for (const config of configs) {
            if (selectedChannels && !selectedChannels.has(config.channel)) continue;
            const decision = evaluateEditorialRules(rules, { channel: config.channel, category: version.category, title: version.title, sourceId: source.id, manual: payload.origin !== 'RSS', publishedAt: current.publishedAt, now, enabled: config.enabled, mode: config.mode, masterPaused: workspace.masterPaused, liveEnabled: workspace.liveEnabled }, config.delaySeconds);
            if (decision.executionBlocked === 'CHANNEL_OFF') continue;
            const common = { workspaceId: event.workspaceId, articleId: article.id, versionId: current.currentVersionId, title: version.title, url: current.canonicalUrl, channel: config.channel, config, decision, now };
            if (decision.skip) { await recordRuleOutcome(tx, { ...common, reason: 'RULE_SKIPPED' }); continue; }
            const rights = imageRights;
            if (config.channel === 'X') await prepareXJob(tx, event.workspaceId, article.id, current.currentVersionId, now, decision);
            else if (config.channel === 'INSTAGRAM_STORY') {
              if (rights) await prepareStoryJob(tx, event.workspaceId, article.id, current.currentVersionId, now, true, decision);
              else await recordRuleOutcome(tx, { ...common, reason: 'IMAGE_RIGHTS_NOT_CONFIRMED' });
            } else {
              await preparePhotoJob(tx, event.workspaceId, article.id, current.currentVersionId, config.channel, now, rights, decision);
              if (config.channel === 'FACEBOOK') await prepareFacebookLinkJob(tx, event.workspaceId, article.id, current.currentVersionId, now, contentRights, decision);
            }
          }
        }
        await tx.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId }, data: { processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null } });
      });
    } catch (error) {
      console.error(JSON.stringify({ event: 'article_fetch_failed', id: event.id, error: message(error) }));
      if (payload.origin === 'WEBHOOK' && error instanceof Error && ['SPELL_WEBHOOK_DISABLED', 'SOURCE_UNAVAILABLE'].includes(error.message)) {
        await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId }, data: { processedAt: new Date(), leaseOwner: null, leaseExpiresAt: null, payload: { ...payload, skippedReason: error.message } as Prisma.InputJsonObject } });
      } else if (error instanceof ArticleHttpError && (error.status === 404 || error.status === 410)) {
        await recordMissingArticle({ id: event.id, workspaceId: event.workspaceId, payload }, workerId);
      } else {
        const nextPayload = { ...payload } as Prisma.InputJsonObject;
        const { firstNotFoundAt, ...rest } = nextPayload;
        await prisma.outbox.updateMany({ where: { id: event.id, leaseOwner: workerId }, data: { ...(firstNotFoundAt ? { payload: rest } : {}), attempts: { increment: 1 }, availableAt: new Date(Date.now() + delayWithJitter(failureDelay(event.attempts + 1))), leaseOwner: null, leaseExpiresAt: null } });
      }
    }
  }
}

async function main() {
  const heartbeat = monitorWorker(workerId);
  try {
    while (!stopping) {
      try {
        await recoverExpiredMetaJobs();
        await pollFeeds();
        await scheduleArticleRechecks();
        await processOutbox();
        await processCorrections(workerId);
        await makeReadyXJobs();
        await makeReadyStoryJobs();
        await processStoryOutbox(workerId);
        await processStudioPreviews(workerId);
        await processPhotoOutbox(workerId);
        await processSpellApprovals(workerId);
        await processDuePhotoJobs();
        await processTelegram(workerId);
        heartbeat.completedCycle();
      } catch (error) { console.error(JSON.stringify({ event: 'worker_error', error: message(error) })); }
      if (!stopping) await wait(5000);
    }
  } finally {
    await heartbeat.stop();
    await prisma.$disconnect();
  }
}
if (process.env.PRESSPELL_WORKER_NO_AUTOSTART !== 'true') main().catch(error => { console.error(JSON.stringify({ event: 'worker_fatal', error: message(error) })); process.exitCode = 1; });

