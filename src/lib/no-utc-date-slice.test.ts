import { describe, it, expect } from 'vitest';
import { createEmptyDay } from './budget/day-builder';
import { formatLocalYMD } from './utils';

const UTC_SLICE_RE = /\.toISOString\(\)\.(?:split\(['"]T['"]\)\[0\]|slice\(0,\s*10\))/g;

const sourceFiles = import.meta.glob<string>(
  ['/src/**/*.ts', '/src/**/*.tsx', '!/src/**/*.test.ts', '!/src/**/*.test.tsx'],
  { query: '?raw', import: 'default', eager: true },
);

describe('local date formatting contract (no UTC ISO date slices)', () => {
  it('bans toISOString().split("T")[0] and .slice(0, 10) across non-test src/', () => {
    expect(Object.keys(sourceFiles).length).toBeGreaterThan(100);
    const offenders: string[] = [];
    for (const [file, content] of Object.entries(sourceFiles)) {
      content.split('\n').forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('*') || trimmed.startsWith('//')) return;
        if (UTC_SLICE_RE.test(line)) {
          offenders.push(`${file.replace(/^\//, '')}:${idx + 1}`);
        }
        UTC_SLICE_RE.lastIndex = 0;
      });
    }
    expect(offenders).toEqual([]);
  });

  it('positive control: matcher catches both UTC date-slicing forms', () => {
    expect(UTC_SLICE_RE.test("const d = new Date().toISOString().split('T')[0];")).toBe(true);
    UTC_SLICE_RE.lastIndex = 0;
    expect(UTC_SLICE_RE.test('const d = now.toISOString().slice(0, 10);')).toBe(true);
    UTC_SLICE_RE.lastIndex = 0;
    expect(UTC_SLICE_RE.test('const d = formatLocalYMD(now);')).toBe(false);
  });

  it('keeps day.date aligned with day.dateFormatted at 21:00 Winnipeg local time (UTC tomorrow)', () => {
    // vitest pins TZ=America/Winnipeg (UTC-5 in July): 21:00 local = 02:00 UTC next day.
    const evening = new Date('2026-07-01T21:00:00');
    expect(formatLocalYMD(evening)).toBe('2026-07-01');
    const day = createEmptyDay(1, evening);
    expect(day.date).toBe('2026-07-01');
    expect(day.dateFormatted).toContain('Jul 1');
  });
});
