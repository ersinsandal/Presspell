import { describe, expect, it } from 'vitest';
import { localDayBounds, quietHoursFor, quietHoursSchema, quietUntil } from '../src/schedule';

describe('local channel scheduling', () => {
  const hours = { enabled: true, weekdays: [1], start: '23:00', end: '07:00', bypassBreaking: false };
  it('applies overnight windows to the start day and ends at the next local morning', () => {
    expect(quietUntil(new Date('2026-12-07T21:00:00Z'), 'Europe/Istanbul', hours)?.toISOString()).toBe('2026-12-08T04:00:00.000Z');
    expect(quietUntil(new Date('2026-12-08T05:00:00Z'), 'Europe/Istanbul', hours)).toBeNull();
    expect(quietUntil(new Date('2026-12-09T00:00:00Z'), 'Europe/Istanbul', hours)).toBeNull();
  });
  it('handles DST gaps and repeated local hours without fixed offsets', () => {
    expect(quietUntil(new Date('2026-03-08T06:30:00Z'), 'America/New_York', { ...hours, weekdays: [0], start: '01:00', end: '03:30' })?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(quietUntil(new Date('2026-11-01T05:30:00Z'), 'America/New_York', { ...hours, weekdays: [0], start: '01:00', end: '02:00' })?.toISOString()).toBe('2026-11-01T07:00:00.000Z');
    const day = localDayBounds(new Date('2026-03-08T12:00:00Z'), 'America/New_York');
    expect(day.start.toISOString()).toBe('2026-03-08T05:00:00.000Z'); expect(day.end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });
  it('requires explicit breaking bypass and rejects malformed persisted configuration', () => {
    const now = new Date('2026-12-07T21:00:00Z');
    expect(quietUntil(now, 'Europe/Istanbul', hours, true)).not.toBeNull();
    expect(quietUntil(now, 'Europe/Istanbul', { ...hours, bypassBreaking: true }, true)).toBeNull();
    expect(quietHoursSchema.safeParse({ ...hours, start: hours.end }).success).toBe(false);
    expect(() => quietHoursFor({ quietHours: { X: { enabled: true } } }, 'X')).toThrow('QUIET_HOURS_INVALID');
  });
});
