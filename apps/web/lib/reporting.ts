import { prisma } from '@presspell/db';
import type { Prisma } from '@prisma/client';

export class ReportingError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const pendingStates = ['NEW', 'PREPARING', 'REVIEW', 'APPROVAL', 'SCHEDULED', 'QUEUED', 'PUBLISHING', 'READY', 'OPENED', 'RETRY', 'PAUSED'] as const;
const autoModes = ['AUTO', 'APPROVAL', 'AUTO_LINKLESS_API', 'APPROVAL_LINKLESS_API'] as const;
type TrendRow = { day: string; published: bigint; manual: bigint; failed: bigint; unknown: bigint };
type TimingRow = { kind: 'preparation' | 'processing'; samples: bigint; averageSeconds: number | null };
type DailyChannelRow = { day: string; channel: string; count: bigint };

function csvRows(rows: (number | string)[][]): string {
  function cell(value: string | number) {
    if (typeof value === 'number') return String(value);
    const guarded = /^[\t\r]|^\s*[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${guarded.replaceAll('"', '""')}"`;
  }
  return `\uFEFF${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** These are internal job outcomes, not external impressions, reach or traffic. */
export async function getAnalytics(workspaceId: string, timezone: string, from: Date, to: Date) {
  const window = { gte: from, lt: to };
  const [articlesDetected, apiPublished, manualConfirmed, failed, unknown, pending, autoPublished, autoFailures, grouped, rows, timings, dailyChannels] = await Promise.all([
    prisma.article.count({ where: { workspaceId, firstSeenAt: window } }),
    prisma.publishJob.count({ where: { workspaceId, state: 'PUBLISHED', updatedAt: window } }),
    prisma.publishJob.count({ where: { workspaceId, state: 'MANUAL_CONFIRMED', updatedAt: window } }),
    prisma.publishJob.count({ where: { workspaceId, state: 'FAILED', updatedAt: window } }),
    prisma.publishJob.count({ where: { workspaceId, state: 'UNKNOWN', updatedAt: window } }),
    prisma.publishJob.count({ where: { workspaceId, state: { in: [...pendingStates] } } }),
    prisma.publishJob.count({ where: { workspaceId, state: 'PUBLISHED', modeSnapshot: { in: [...autoModes] }, updatedAt: window } }),
    prisma.publishJob.count({ where: { workspaceId, state: 'FAILED', modeSnapshot: { in: [...autoModes] }, updatedAt: window, attempts: { some: { outcome: 'FAILED' } } } }),
    prisma.publishJob.groupBy({ by: ['channel', 'state'], where: { workspaceId, createdAt: window }, _count: { _all: true }, orderBy: [{ channel: 'asc' }, { state: 'asc' }] }),
    prisma.$queryRaw<TrendRow[]>`SELECT to_char(timezone(${timezone}::text, "updatedAt"), 'YYYY-MM-DD') AS day,
      COUNT(*) FILTER (WHERE state = 'PUBLISHED') AS published,
      COUNT(*) FILTER (WHERE state = 'MANUAL_CONFIRMED') AS manual,
      COUNT(*) FILTER (WHERE state = 'FAILED') AS failed,
      COUNT(*) FILTER (WHERE state = 'UNKNOWN') AS unknown
      FROM "PublishJob" WHERE "workspaceId" = ${workspaceId}::uuid AND "updatedAt" >= ${from} AND "updatedAt" < ${to}
      AND state IN ('PUBLISHED', 'MANUAL_CONFIRMED', 'FAILED', 'UNKNOWN')
      GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<TimingRow[]>`
      WITH prepared AS (
        SELECT "entityId", min("createdAt") AS "preparedAt"
        FROM "AuditEvent"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "entityType" = 'PublishJob'
          AND action IN ('FEED_PHOTO_PREPARED', 'STORY_FALLBACK_RENDERED', 'STORY_PAGE_RENDERED') AND "createdAt" < ${to}
        GROUP BY "entityId"
      )
      SELECT 'preparation' AS kind, count(*) AS samples,
        avg(extract(epoch FROM p."preparedAt" - j."createdAt"))::float8 AS "averageSeconds"
      FROM prepared p JOIN "PublishJob" j ON j."workspaceId" = ${workspaceId}::uuid AND j.id::text = p."entityId"
      WHERE p."preparedAt" >= ${from} AND p."preparedAt" >= j."createdAt"
      UNION ALL
      SELECT 'processing' AS kind, count(*) AS samples,
        avg(extract(epoch FROM a."finishedAt" - a."startedAt"))::float8 AS "averageSeconds"
      FROM "PublishAttempt" a JOIN "PublishJob" j ON j.id = a."jobId"
      WHERE j."workspaceId" = ${workspaceId}::uuid AND a.outcome = 'PUBLISHED'
        AND a."finishedAt" >= ${from} AND a."finishedAt" < ${to} AND a."finishedAt" >= a."startedAt"`,
    prisma.$queryRaw<DailyChannelRow[]>`
      SELECT to_char(timezone(${timezone}::text, "createdAt"), 'YYYY-MM-DD') AS day, channel::text, count(*)
      FROM "PublishJob" WHERE "workspaceId" = ${workspaceId}::uuid AND "createdAt" >= ${from} AND "createdAt" < ${to}
      GROUP BY 1, 2 ORDER BY 1, 2`,
  ]);
  const denominator = autoPublished + autoFailures;
  const latency = (kind: TimingRow['kind']) => {
    const row = timings.find(sample => sample.kind === kind);
    return { samples: Number(row?.samples ?? 0), averageSeconds: row?.averageSeconds ?? null };
  };
  return {
    from: from.toISOString(), to: to.toISOString(), timezone,
    totals: { articlesDetected, jobsCreated: grouped.reduce((total, row) => total + row._count._all, 0), apiPublished, manualConfirmed, pending, failed, unknown },
    apiSuccessRatio: denominator ? autoPublished / denominator : null,
    apiSuccessDenominator: denominator,
    channels: grouped.map(row => ({ channel: row.channel, state: row.state, count: row._count._all })),
    dailyChannels: dailyChannels.map(row => ({ day: row.day, channel: row.channel, count: Number(row.count) })),
    latency: { preparation: latency('preparation'), processing: latency('processing') },
    trend: rows.map(row => ({ day: row.day, apiPublished: Number(row.published), manualConfirmed: Number(row.manual), failed: Number(row.failed), unknown: Number(row.unknown) })),
    provenance: 'internal' as const,
    trafficAvailable: false,
    methodology: 'Outcomes use current job state and last update in [from,to); pending is the current queue. Daily channel counts use job creation time. Preparation uses the first recorded photo or Story render, and processing uses successful API attempts.',
  };
}

export function analyticsCsv(report: Awaited<ReturnType<typeof getAnalytics>>): string {
  const rows: (number | string)[][] = [
    ['Veri kaynağı', 'Başlangıç', 'Bitiş (hariç)', 'Zaman dilimi', 'Bölüm', 'Ölçüt', 'Kanal', 'Değer'],
  ];
  const scope = ['Presspell iç verileri', report.from, report.to, report.timezone];
  const metrics = {
    articlesDetected: 'Algılanan haber', jobsCreated: 'Oluşturulan iş', apiPublished: 'API ile yayımlanan',
    manualConfirmed: 'Manuel onaylanan', failed: 'Başarısız', unknown: 'Sonucu belirsiz', pending: 'Şu an bekleyen',
  };
  for (const metric of Object.keys(metrics) as (keyof typeof metrics)[]) {
    rows.push([...scope, 'Toplamlar', metrics[metric], '', report.totals[metric]]);
  }
  for (const row of report.channels) rows.push([...scope, 'Kanallar', row.state, row.channel, row.count]);
  for (const row of report.dailyChannels) rows.push([...scope, row.day, 'Oluşturulan kanal işi', row.channel, row.count]);
  for (const [kind, label] of [['preparation', 'Medya hazırlama'], ['processing', 'Başarılı API işlemi']] as const) {
    const sample = report.latency[kind];
    rows.push([...scope, 'Süreler', `${label} örnek sayısı`, '', sample.samples]);
    rows.push([...scope, 'Süreler', `${label} ortalaması (saniye)`, '', sample.averageSeconds ?? '']);
  }
  for (const row of report.trend) {
    for (const metric of ['apiPublished', 'manualConfirmed', 'failed', 'unknown'] as const) {
      rows.push([...scope, row.day, metrics[metric], '', row[metric]]);
    }
  }
  return csvRows(rows);
}

export async function getAudit(workspaceId: string, limit: number, cursor?: string, action?: string) {
  if (cursor && !await prisma.auditEvent.findFirst({ where: { id: cursor, workspaceId }, select: { id: true } })) throw new ReportingError(400, 'INVALID_CURSOR', 'Sayfalama işareti geçersiz.');
  const where: Prisma.AuditEventWhereInput = { workspaceId, ...(action ? { action } : {}) };
  const rows = await prisma.auditEvent.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true, actorId: true, actorType: true, action: true, entityType: true, entityId: true, safeDetails: true, createdAt: true, correlationId: true } });
  const data = rows.slice(0, limit);
  return { data, nextCursor: rows.length > limit ? data[data.length - 1]?.id ?? null : null };
}

export async function auditCsv(workspaceId: string, since: Date, until: Date, action?: string) {
  const rows = await prisma.auditEvent.findMany({
    where: { workspaceId, createdAt: { gte: since, lt: until }, ...(action ? { action } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 2500,
    select: { createdAt: true, actorType: true, actorId: true, action: true, entityType: true, entityId: true, correlationId: true },
  });
  return csvRows([
    ['Tarih (UTC)', 'Aktör türü', 'Aktör kimliği', 'İşlem', 'Kayıt türü', 'Kayıt kimliği', 'Referans'],
    ...rows.map(row => [row.createdAt.toISOString(), row.actorType, row.actorId ?? '', row.action, row.entityType, row.entityId, row.correlationId]),
  ]);
}
