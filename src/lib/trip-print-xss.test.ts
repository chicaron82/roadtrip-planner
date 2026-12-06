import { describe, it, expect } from 'vitest';
import { buildCoverPageHTML } from './trip-print-cover';
import { buildDayHTML } from './trip-print-day';
import { buildHotelHTML } from './trip-print-hotel';
import { buildEventHTML } from './trip-print-event';
import { buildJournalHTML } from './trip-print-journal';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE } from '../stores/tripStore';
import type { TripDay, JournalEntry } from '../types';
import type { FeasibilityResult } from './feasibility/types';
import type { TimedEvent } from './trip-timeline-types';

const PAYLOAD = '<img src=x onerror=alert(1)>';

describe('trip print HTML escaping (XSS defense)', () => {
  const day: TripDay = {
    dayNumber: 1,
    date: '2026-07-01',
    dateFormatted: 'Wed, Jul 1',
    route: `Winnipeg → ${PAYLOAD}`,
    segments: [],
    segmentIndices: [],
    timezoneChanges: [{ afterSegmentIndex: 0, fromTimezone: 'CDT', toTimezone: 'MDT', offset: -1, message: `Shift ${PAYLOAD}` }],
    budget: { gasUsed: 0, hotelCost: 150, foodEstimate: 50, miscCost: 0, dayTotal: 200, bankRemaining: 800 },
    totals: { distanceKm: 200, driveTimeMinutes: 120, stopTimeMinutes: 0, departureTime: '', arrivalTime: '' },
    title: `Title ${PAYLOAD}`,
    notes: `Note ${PAYLOAD}`,
    dayType: 'planned',
    overnight: {
      location: { id: 'o1', name: PAYLOAD, lat: 49.9, lng: -97.1, type: 'waypoint' },
      hotelName: `Hotel ${PAYLOAD}`,
      address: `123 ${PAYLOAD}`,
      cost: 150,
      roomsNeeded: 1,
      amenities: [`Pool ${PAYLOAD}`],
      notes: `Late check-in ${PAYLOAD}`,
    },
  };

  it('escapes user/route strings across cover, day, hotel, and event builders', () => {
    const feasibility: FeasibilityResult = {
      status: 'tight',
      warnings: [{ category: 'timing', severity: 'warning', message: `Warn ${PAYLOAD}`, suggestion: `Fix ${PAYLOAD}` }],
      summary: { totalBudgetUsed: 200, totalBudgetAvailable: 1000, budgetUtilization: 0.2, longestDriveDay: 2, maxDriveLimit: 8, perPersonCost: 100, totalDays: 1 },
    };
    const cover = buildCoverPageHTML(
      `Trip ${PAYLOAD}`,
      { totalDistanceKm: 200, totalDurationMinutes: 120, days: [day] },
      { ...DEFAULT_SETTINGS, numDrivers: 2, driverNames: [`Driver ${PAYLOAD}`, 'Bob'] },
      feasibility,
      null,
      { ...DEFAULT_VEHICLE, make: `Make ${PAYLOAD}` },
      undefined,
      `Sub ${PAYLOAD}`,
      `Read ${PAYLOAD}`,
    );
    const dayHtml = buildDayHTML(day, DEFAULT_SETTINGS, null, 'metric', []);
    const hotelHtml = buildHotelHTML(day);
    const ev: TimedEvent = {
      id: 'e1',
      type: 'departure',
      arrivalTime: new Date('2026-07-01T09:00:00'),
      departureTime: new Date('2026-07-01T09:00:00'),
      durationMinutes: 0,
      distanceFromOriginKm: 0,
      locationHint: `Hint ${PAYLOAD}`,
      timezone: 'America/Winnipeg',
      stops: [],
    };
    const eventHtml = buildEventHTML(ev, 'metric', true, `Swap ${PAYLOAD}`, `Init ${PAYLOAD}`);

    for (const html of [cover, dayHtml, hotelHtml, eventHtml]) {
      expect(html).not.toContain(PAYLOAD);
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    }
  });

  it('rejects non-image dataUrl payloads in journal photos', () => {
    const entries: JournalEntry[] = [{
      id: 'j1',
      stopId: 's1',
      segmentIndex: 0,
      status: 'visited',
      isHighlight: false,
      notes: `Notes ${PAYLOAD}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      photos: [
        { id: 'p1', dataUrl: '" onerror="alert(1)', caption: `Cap ${PAYLOAD}`, timestamp: new Date() },
        { id: 'p2', dataUrl: 'javascript:alert(1)', caption: 'bad', timestamp: new Date() },
        { id: 'p3', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', caption: 'good', timestamp: new Date() },
      ],
    }];
    const html = buildJournalHTML(entries);
    expect(html).not.toContain('onerror="alert(1)');
    expect(html).not.toContain('javascript:alert(1)');
    expect(html).not.toContain(PAYLOAD);
    expect(html).toContain('data:image/png;base64,iVBORw0KGgo=');
  });
});
