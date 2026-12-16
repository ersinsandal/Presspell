import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { prisma } from '@presspell/db';
import { loadCaptionProviderConfig } from '../../../packages/db/src/caption-config';
import { readWorkerHealth } from './worker-health';
import { captionSettings } from '../../../packages/core/src/caption-provider';

async function mediaDisk() {
  try {
    const location = resolve(/*turbopackIgnore: true*/ process.env.MEDIA_ROOT || './data/media');
    const fileSystem = await statfs(location);
    const availableBytes = fileSystem.bsize * fileSystem.bavail;
    return { availableBytes, low: availableBytes < 1024 ** 3 };
  } catch {
    return null;
  }
}

function mediaOriginConfigured() {
  try {
    const origin = new URL(process.env.PUBLIC_MEDIA_BASE_URL || '');
    return origin.protocol === 'https:' && origin.pathname === '/' && !origin.search && !origin.hash && !origin.username && !origin.password;
  } catch {
    return false;
  }
}

export async function workspaceDiagnostics(workspaceId: string) {
  const [worker, disk, latestFeed, failingFeeds, accounts, workspace] = await Promise.all([
    readWorkerHealth(),
    mediaDisk(),
    prisma.feed.findFirst({ where: { workspaceId, active: true, lastPollAt: { not: null } }, select: { lastPollAt: true }, orderBy: { lastPollAt: 'desc' } }),
    prisma.feed.count({ where: { workspaceId, active: true, source: { rssEnabled: true }, failures: { gte: 3 } } }),
    prisma.socialAccount.groupBy({ where: { workspaceId }, by: ['health'], _count: { _all: true } }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } }),
  ]);
  const aiConfig = await loadCaptionProviderConfig(workspaceId);
  return {
    database: 'ONLINE', worker, mediaDisk: disk, latestFeedCheck: latestFeed?.lastPollAt ?? null, failingFeeds,
    mediaOriginConfigured: mediaOriginConfigured(), pageCaptureEnabled: worker.status === 'ONLINE' && worker.pageCapture === 'READY',
    aiProvider: captionSettings(workspace?.settings).enabled && aiConfig.provider !== 'disabled' ? aiConfig.provider : 'DISABLED',
    connectedAccounts: accounts.find(row => row.health === 'CONNECTED')?._count._all ?? 0,
    accountsRequiringAttention: accounts.filter(row => row.health !== 'CONNECTED').reduce((total, row) => total + row._count._all, 0),
  };
}
