import { z } from 'zod';

export const quietHoursSchema = z.object({
  enabled: z.boolean(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(days => new Set(days).size === days.length),
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  bypassBreaking: z.boolean(),
}).strict().refine(value => value.start !== value.end);
export type QuietHours = z.infer<typeof quietHoursSchema>;

export function quietHoursFor(settings: unknown, channel: string): QuietHours | null {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const schedule = (settings as Record<string, unknown>).quietHours;
  if (schedule === undefined) return null;
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) throw new Error('QUIET_HOURS_INVALID');
  const value = (schedule as Record<string, unknown>)[channel];
  if (value === undefined) return null;
  const result = quietHoursSchema.safeParse(value);
  if (!result.success) throw new Error('QUIET_HOURS_INVALID');
  return result.data;
}

function clock(zone: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
function parts(format: Intl.DateTimeFormat, date: Date) {
  const values = Object.fromEntries(format.formatToParts(date).map(part => [part.type, part.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday ?? '');
  if (weekday < 0) throw new Error('TIMEZONE_INVALID');
  return { weekday, minute: Number(values.hour) * 60 + Number(values.minute), day: `${values.year}-${values.month}-${values.day}` };
}
function minutes(time: string) { const [hour, minute] = time.split(':').map(Number); return hour! * 60 + minute!; }
function quietAt(format: Intl.DateTimeFormat, hours: QuietHours, date: Date) {
  const value = parts(format, date); const start = minutes(hours.start); const end = minutes(hours.end);
  if (start < end) return hours.weekdays.includes(value.weekday) && value.minute >= start && value.minute < end;
  return (value.minute >= start && hours.weekdays.includes(value.weekday)) || (value.minute < end && hours.weekdays.includes((value.weekday + 6) % 7));
}

/** UTC instant at which the local quiet window ends, including DST gaps/repeated hours. */
export function quietUntil(now: Date, zone: string, hours: QuietHours | null, breaking = false): Date | null {
  if (!hours?.enabled || (breaking && hours.bypassBreaking)) return null;
  const format = clock(zone);
  if (!quietAt(format, hours, now)) return null;
  let time = Math.floor(now.getTime() / 60_000) * 60_000 + 60_000;
  for (let i = 0; i < 3 * 24 * 60; i++, time += 60_000) if (!quietAt(format, hours, new Date(time))) return new Date(time);
  throw new Error('QUIET_HOURS_INVALID');
}

/** Local calendar-day UTC boundaries; avoids fixed offsets and handles DST transitions. */
export function localDayBounds(now: Date, zone: string): { start: Date; end: Date } {
  const format = clock(zone); const today = parts(format, now).day;
  const boundary = (low: number, high: number, after: boolean) => {
    while (high - low > 1) { const middle = Math.floor((low + high) / 2); const day = parts(format, new Date(middle)).day; if (after ? day <= today : day < today) low = middle; else high = middle; }
    return new Date(high);
  };
  const time = now.getTime();
  return { start: boundary(time - 48 * 3_600_000, time, false), end: boundary(time, time + 48 * 3_600_000, true) };
}
