import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();

async function seed() {
  await db.$transaction(async (tx) => {
    const workspace = await tx.workspace.upsert({
      where: { slug: 'manset-alanya' },
      update: {},
      create: {
        slug: 'manset-alanya', displayName: 'Manşet Alanya',
        allowedArticleHosts: ['www.mansetalanya.com', 'mansetalanya.com'],
        allowedMediaHosts: [],
        settings: {
          ai: { provider: 'disabled', fallback: 'EXTRACTIVE', externalFreeTierConfirmed: false, maxRequestsPerDay: 10, paidFallback: false },
          tracking: { utmEnabled: true, campaign: 'presspell', redirectTracking: false },
          media: { store: 'local', maxStorageGiB: 10, terminalRetentionDays: 30, storyWidth: 1080, storyHeight: 1920, storyFps: 30 },
        },
      },
    });
    const source = await tx.source.findFirst({ where: { workspaceId: workspace.id, siteBase: 'https://www.mansetalanya.com' } });
    if (!source) await tx.source.create({ data: {
      workspaceId: workspace.id, name: 'Manşet Alanya', adapterType: 'tebilisim',
      siteBase: 'https://www.mansetalanya.com', rssEnabled: false, manualEnabled: true,
    }});
    const configs = [
      { channel: 'INSTAGRAM_FEED', mode: 'AUTO', textOptions: { maxCaptionCharacters: 2200, includeHeadline: false, includeLink: false, shortening: 'EXTRACTIVE' } },
      { channel: 'INSTAGRAM_STORY', mode: 'ASSISTED_LINK', textOptions: { template: 'classic-screenshot', animation: 'pointer', durationSeconds: 8, allowLinklessApi: false } },
      { channel: 'FACEBOOK', mode: 'AUTO', textOptions: { postType: 'PHOTO', includeHeadline: false, includeLink: true, body: 'ORIGINAL_FULL' } },
      { channel: 'X', mode: 'ASSISTED', textOptions: { body: 'HEADLINE_AND_LINK', uploadImage: false } },
    ] as const;
    for (const config of configs) await tx.channelConfig.upsert({
      where: { workspaceId_channel: { workspaceId: workspace.id, channel: config.channel } },
      update: {}, create: { workspaceId: workspace.id, ...config, enabled: false, delaySeconds: 60 },
    });
  });
}
seed().finally(() => db.$disconnect()).catch((error: unknown) => { console.error(error); process.exitCode = 1; });
