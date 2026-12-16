import { createHash, randomUUID } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { prisma, Prisma } from '@presspell/db';
import { z } from 'zod';
import { ReportingError } from './reporting';

const provenance = 'GA4_CSV';
const eventType = 'TRAFFIC_DAILY_CSV';
const count = z.number().int().min(0).max(1_000_000_000);
const dimension = z.string().max(100).regex(/^[^\u0000-\u001f\u007f]*$/u);
const metricsSchema = z.object({ source: dimension.min(1), medium: dimension.min(1), content: dimension, sessions: count, users: count, clicks: count.nullable() }).strict();
type TrafficRow = z.infer<typeof metricsSchema> & { date: string };
const aliases = new Map([
  ['date', 'date'], ['source', 'source'], ['session source', 'source'], ['medium', 'medium'], ['session medium', 'medium'],
  ['content', 'content'], ['session manual ad content', 'content'], ['source / medium', 'source/medium'], ['source/medium', 'source/medium'],
  ['session source / medium', 'source/medium'], ['sessions', 'sessions'], ['users', 'users'], ['total users', 'users'], ['clicks', 'clicks'],
]);

function utcDate(value: string) {
  const date = value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return null;
  const asDate = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(asDate.getTime()) && asDate.toISOString().slice(0, 10) === date ? date : null;
}

function metric(value: string | undefined) {
  return value !== undefined && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
}

export function parseTrafficReport(csv: string): TrafficRow[] {
  if (Buffer.byteLength(csv, 'utf8') > 128 * 1024) throw new ReportingError(413, 'CSV_TOO_LARGE', 'CSV dosyası en fazla 128 KiB olabilir.');
  let input: string[][];
  try {
    input = parse(csv, { bom: true, comment: '#', comment_no_infix: true, trim: true, skip_empty_lines: true, max_record_size: 2048, to: 502 });
  } catch {
    throw new ReportingError(422, 'CSV_INVALID', 'CSV dosyasının UTF-8 kodlamasını, virgüllerini ve tırnaklarını kontrol edin.');
  }
  const [header, ...rows] = input;
  if (!header || !rows.length || rows.length > 500) throw new ReportingError(422, 'CSV_ROWS_INVALID', 'CSV dosyasında başlık ve 1–500 veri satırı olmalıdır.');
  const names = header.map(value => aliases.get(value.trim().toLowerCase()));
  const columns = new Set(names);
  const combined = columns.has('source/medium');
  if (columns.has(undefined) || columns.size !== names.length || !['date', 'content', 'sessions', 'users'].every(name => columns.has(name)) ||
      (combined ? columns.has('source') || columns.has('medium') : !columns.has('source') || !columns.has('medium'))) {
    throw new ReportingError(422, 'CSV_COLUMNS_INVALID', 'CSV sütunları date, source, medium, content, sessions, users ve isteğe bağlı clicks olmalıdır.');
  }
  const found = new Map<string, TrafficRow>();
  rows.forEach((row, index) => {
    const fields = Object.fromEntries(names.map((name, position) => [name!, row[position]!.trim()]));
    const date = utcDate(fields.date!);
    const pair = combined ? fields['source/medium']!.split(' / ') : [fields.source!, fields.medium!];
    const values = metricsSchema.safeParse({
      source: pair[0]?.toLowerCase(), medium: pair[1]?.toLowerCase(), content: fields.content,
      sessions: metric(fields.sessions), users: metric(fields.users), clicks: fields.clicks ? metric(fields.clicks) : null,
    });
    if (!date || pair.length !== 2 || !values.success) throw new ReportingError(422, 'CSV_ROW_INVALID', `Veri satırı ${index + 1} içinde tarih, kaynak veya sayaç geçersiz.`);
    const record = { date, ...values.data };
    const key = JSON.stringify([date, record.source, record.medium, record.content]);
    const existing = found.get(key);
    if (existing && JSON.stringify(existing) !== JSON.stringify(record)) throw new ReportingError(422, 'CSV_DUPLICATE_CONFLICT', `Veri satırı ${index + 1} aynı gün ve boyut için farklı bir sayaç içeriyor.`);
    found.set(key, record);
  });
  return [...found.values()];
}

function trafficId(workspaceId: string, row: TrafficRow) {
  const hash = createHash('sha256').update(JSON.stringify([provenance, workspaceId, row.date, row.source, row.medium, row.content])).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export async function importTrafficReport(workspaceId: string, userId: string, csv: string) {
  const rows = parseTrafficReport(csv);
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
    const values = rows.map(({ date, ...metrics }) => Prisma.sql`(${trafficId(workspaceId, { date, ...metrics })}::uuid, ${workspaceId}::uuid, ${eventType}, ${new Date(`${date}T00:00:00Z`)}, ${JSON.stringify(metrics)}::jsonb, ${provenance})`);
    await tx.$executeRaw`INSERT INTO "AnalyticsEvent" (id, "workspaceId", type, "recordedAt", metrics, provenance) VALUES ${Prisma.join(values)}
      ON CONFLICT (id) DO UPDATE SET metrics = EXCLUDED.metrics
      WHERE "AnalyticsEvent"."workspaceId" = EXCLUDED."workspaceId" AND "AnalyticsEvent".provenance = EXCLUDED.provenance`;
    await tx.auditEvent.create({ data: { workspaceId, actorId: userId, actorType: 'USER', action: 'TRAFFIC_CSV_IMPORTED', entityType: 'Workspace', entityId: workspaceId, safeDetails: { rows: rows.length, provenance }, correlationId: randomUUID() } });
  });
  return { rows: rows.length, provenance };
}

export async function listTrafficRows(workspaceId: string, from: Date, to: Date, timezone: string) {
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  function fullDay(at: Date) {
    const parts = Object.fromEntries(localDate.formatToParts(at).map(part => [part.type, part.value]));
    return new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  }
  const records = await prisma.analyticsEvent.findMany({
    where: { workspaceId, type: eventType, provenance, recordedAt: { gte: fullDay(from), lte: fullDay(new Date(to.getTime() - 1)) } },
    select: { recordedAt: true, metrics: true }, orderBy: [{ recordedAt: 'desc' }, { id: 'asc' }], take: 101,
  });
  const rows = records.slice(0, 100).flatMap(record => {
    const parsed = metricsSchema.safeParse(record.metrics);
    return parsed.success ? [{ date: record.recordedAt.toISOString().slice(0, 10), ...parsed.data }] : [];
  });
  return { provenance, rows, more: records.length > 100 };
}
