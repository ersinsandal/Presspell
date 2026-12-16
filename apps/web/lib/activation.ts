import { isIP } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { prisma, type Prisma } from '@presspell/db';
import { allowedHost, safeFetch } from '@presspell/sources';
import { createPublicMediaUrl } from '@presspell/media/signing';
import { isFacebookPublicationLink } from '@presspell/publishing';
import { metaApprovalProblems } from './meta-approval';

export class ActivationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const liveSwitch = () => process.env.ALLOW_LIVE_PUBLISHING === 'true' && process.env.DEMO_MODE !== 'true';
const signingKeyConfigured = () => /^[a-f0-9]{64}$/i.test(process.env.MEDIA_SIGNING_KEY || '');
/** A configured public origin is not proof of reachability; activation must probe actual media. */
export function configuredPublicOrigin(input: string): boolean {
  try {
    const url = new URL(input); const host = url.hostname.toLowerCase().replace(/\.$/, '');
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/' && host.includes('.') && !isIP(host.replace(/^\[|\]$/g, '')) && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host);
  } catch { return false; }
}
export async function activationChecklist(workspaceId: string) {
  const [workspace, channels, pending, approvedPhoto, candidates] = await Promise.all([
    prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { liveEnabled: true, masterPaused: true } }),
    prisma.channelConfig.findMany({ where: { workspaceId, channel: { in: ['INSTAGRAM_FEED', 'FACEBOOK'] }, enabled: true, mode: { in: ['AUTO', 'APPROVAL'] } }, select: { channel: true, mode: true, accountId: true, account: { select: { id: true, health: true, verifiedAt: true, tokenExpiresAt: true, encryptedTokenRef: true, scopes: true, accountType: true } } } }),
    prisma.publishJob.count({ where: { workspaceId, state: { in: ['REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'READY', 'RETRY'] } } }),
    prisma.publishJob.count({ where: { workspaceId, channel: { in: ['INSTAGRAM_FEED', 'FACEBOOK'] }, state: 'SCHEDULED', approvedAt: { not: null }, asset: { is: { kind: 'FEED_JPEG', mime: 'image/jpeg' } } } }),
    prisma.publishJob.findMany({
      where: { workspaceId, channel: { in: ['INSTAGRAM_FEED', 'FACEBOOK'] }, modeSnapshot: { in: ['AUTO', 'APPROVAL'] }, state: 'SCHEDULED', approvedAt: { not: null }, createdAt: { gte: new Date(Date.now() - 86_400_000) }, OR: [
        { asset: { is: { kind: 'FEED_JPEG', mime: 'image/jpeg' } } },
        { channel: 'FACEBOOK', assetId: null, policySnapshot: { path: ['postType'], equals: 'LINK' } },
      ] },
      select: { id: true, revision: true, channel: true, assetId: true, articleVersion: { select: { title: true } } },
      orderBy: { createdAt: 'desc' }, take: 25,
    }),
  ]);
  return {
    liveEnabled: workspace.liveEnabled, masterPaused: workspace.masterPaused,
    hardSwitchEnabled: liveSwitch(),
    publicMediaOriginConfigured: configuredPublicOrigin(process.env.PUBLIC_MEDIA_BASE_URL || ''),
    publicMediaReachability: 'NOT_TESTED' as const,
    signingKeyConfigured: signingKeyConfigured(),
    pendingJobs: pending, approvedPhotoJobs: approvedPhoto,
    candidates: candidates.map(({ assetId, ...job }) => ({ ...job, format: assetId ? 'PHOTO' as const : 'LINK' as const })),
    channels: channels.map(({ channel, mode, accountId, account }) => ({ channel, mode, accountId, accountConnected: Boolean(account && account.health === 'CONNECTED' && account.verifiedAt && account.encryptedTokenRef && (!account.tokenExpiresAt || account.tokenExpiresAt > new Date())) })),
  };
}

async function approvedJob(tx: Prisma.TransactionClient, workspaceId: string, jobId: string, revision: number) {
  const job = await tx.publishJob.findFirst({
    where: { id: jobId, workspaceId },
    include: { workspace: true, article: true, articleVersion: true, asset: true, approvals: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!job || job.state !== 'SCHEDULED' || job.revision !== revision || !job.approvedAt || !job.approvedBy ||
      Date.now() - job.createdAt.getTime() > 86_400_000) throw new ActivationError(409, 'JOB_CHANGED', 'Güncel ve onaylanmış bir yayın işi seçin.');
  const config = await tx.channelConfig.findUnique({ where: { workspaceId_channel: { workspaceId, channel: job.channel } }, include: { account: true } });
  const account = config?.account ?? null;
  const secretPresent = Boolean(account?.encryptedTokenRef && await tx.secret.findFirst({ where: { id: account.encryptedTokenRef, workspaceId } }));
  const approval = job.approvals[0];
  const approvalMatches = approval?.decision === 'APPROVE' && approval.actorId === job.approvedBy && approval.articleVersionId === job.articleVersionId &&
    approval.assetFingerprint === (job.asset?.sha256 ?? null) && approval.captionHash === createHash('sha256').update(job.captionSnapshot).digest('hex');
  if (!approvalMatches || metaApprovalProblems({ job, article: job.article, version: job.articleVersion, asset: job.asset, config, account, secretPresent, now: new Date() }).length) {
    throw new ActivationError(409, 'APPROVAL_CHANGED', 'İçerik, onay veya yayın hesabı değişti. Yayın işini yeniden inceleyin.');
  }
  const settingsVersion = job.workspace.settingsVersion;
  if (job.asset) return { format: 'PHOTO' as const, settingsVersion, asset: job.asset };
  const policy = job.policySnapshot as Record<string, unknown>;
  const link = policy.publicationLink;
  const hosts = job.workspace.allowedArticleHosts;
  if (!isFacebookPublicationLink(job.article.canonicalUrl, link) || !allowedHost(new URL(link).hostname, hosts)) throw new ActivationError(422, 'LINK_UNAVAILABLE', 'Kartın bağlantısı izin verilen bir haber adresi olmalıdır.');
  return { format: 'LINK' as const, settingsVersion, link, hosts };
}

export async function activateLive(workspaceId: string, userId: string, jobId: string, revision: number) {
  if (!liveSwitch()) throw new ActivationError(409, 'LIVE_SWITCH_DISABLED', 'Sunucuda canlı yayın anahtarı kapalı veya demo modu açık.');
  const origin = process.env.PUBLIC_MEDIA_BASE_URL || '';
  const initial = await approvedJob(prisma, workspaceId, jobId, revision);
  if (initial.format === 'PHOTO') {
    if (!configuredPublicOrigin(origin) || !signingKeyConfigured()) throw new ActivationError(422, 'PUBLIC_MEDIA_CONFIG', 'Herkese açık HTTPS medya adresini ve imza anahtarını yapılandırın.');
    try {
      const url = createPublicMediaUrl(initial.asset, origin, Math.floor(Date.now() / 1000) + 300);
      const response = await safeFetch(url, { allowedHosts: [new URL(url).hostname], maxBytes: 8 * 1024 * 1024 });
      if (response.status !== 200 || !/^image\/jpeg(?:;|$)/i.test(String(response.headers['content-type'] || '')) ||
          BigInt(response.body.length) !== initial.asset.bytes || createHash('sha256').update(response.body).digest('hex') !== initial.asset.sha256) throw new Error('MEDIA_MISMATCH');
    } catch {
      throw new ActivationError(422, 'PUBLIC_MEDIA_UNVERIFIED', 'İmzalı JPEG dış HTTPS adresinden doğrulanamadı. Medya adresini ve dosyayı kontrol edin.');
    }
  } else {
    try {
      const response = await safeFetch(initial.link, { allowedHosts: initial.hosts, maxBytes: 4 * 1024 * 1024, timeoutMs: 8000 });
      if (response.status !== 200 || !/^text\/html(?:;|$)/i.test(String(response.headers['content-type'] || ''))) throw new Error('LINK_UNAVAILABLE');
    } catch {
      throw new ActivationError(422, 'PUBLIC_LINK_UNVERIFIED', 'Bağlantı kartı için haber sayfasına HTTPS üzerinden ulaşılamadı.');
    }
  }
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    const current = await approvedJob(tx, workspaceId, jobId, revision);
    const snapshotMatches = initial.format === 'PHOTO'
      ? current.format === 'PHOTO' && initial.asset.id === current.asset.id && initial.asset.sha256 === current.asset.sha256
      : current.format === 'LINK' && initial.link === current.link;
    if (!liveSwitch() || initial.settingsVersion !== current.settingsVersion || !snapshotMatches) {
      throw new ActivationError(409, 'ACTIVATION_CHANGED', 'Yayın ayarları değişti. Kontrolleri yeniden yapın.');
    }
    await tx.workspace.update({ where: { id: workspaceId }, data: { liveEnabled: true, masterPaused: true, settingsVersion: { increment: 1 } } });
    await tx.auditEvent.create({
      data: { workspaceId, actorId: userId, actorType: 'USER', action: 'LIVE_ACTIVATED', entityType: 'Workspace', entityId: workspaceId,
        safeDetails: { verifiedJobId: jobId, format: initial.format, masterPaused: true }, correlationId: randomUUID() },
    });
    return { liveEnabled: true, masterPaused: true, publicMediaReachability: initial.format === 'PHOTO' ? 'VERIFIED' as const : 'NOT_APPLICABLE' as const, publicLinkReachability: initial.format === 'LINK' ? 'VERIFIED' as const : 'NOT_APPLICABLE' as const };
  });
}
