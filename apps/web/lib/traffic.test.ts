import { describe, expect, it } from 'vitest';
import { parseTrafficReport } from './traffic';

describe('manual traffic import', () => {
  it('accepts GA4 source/medium, comments, BOM, and a quoted content dimension', () => {
    const csv = '\uFEFF# GA4 property export\r\nDate,Session source / medium,Session manual ad content,Sessions,Total users,Clicks\r\n20261208,Instagram / Social,"haber, hikâye",12,5,0\r\n';
    expect(parseTrafficReport(csv)).toEqual([{ date: '2026-12-08', source: 'instagram', medium: 'social', content: 'haber, hikâye', sessions: 12, users: 5, clicks: 0 }]);
  });
  it('rejects impossible dates and negative metrics', () => {
    const head = 'date,source,medium,content,sessions,users\n';
    expect(() => parseTrafficReport(`${head}2026-02-30,x,social,post,1,1\n`)).toThrow(/tarih/);
    expect(() => parseTrafficReport(`${head}2026-12-08,x,social,post,-1,1\n`)).toThrow(/sayaç/);
  });
  it('rejects a contradictory duplicate so no count in the file can be imported', () => {
    const head = 'date,source,medium,content,sessions,users\n';
    expect(() => parseTrafficReport(`${head}2026-12-08,x,social,post,1,1\n2026-12-08,x,social,post,2,1\n`)).toThrow(/farklı bir sayaç/);
  });
});
