import { describe, it, expect, beforeEach } from 'vitest';
import { useTripStore, DEFAULT_LOCATIONS, DEFAULT_SETTINGS, DEFAULT_VEHICLE } from './tripStore';
import type { TripSummary, TripDay } from '../types';
import type { CanonicalTripTimeline } from '../lib/canonical-trip';

function makeDay(dayNumber: number): TripDay {
  return {
    dayNumber,
    date: `2026-07-0${dayNumber}`,
    dateFormatted: `Wed, Jul ${dayNumber}`,
    route: 'Winnipeg → Kenora',
    segments: [],
    segmentIndices: [],
    timezoneChanges: [],
    budget: { gasUsed: 0, hotelCost: 0, foodEstimate: 0, miscCost: 0, dayTotal: 0, bankRemaining: 500 },
    totals: { distanceKm: 200, driveTimeMinutes: 130, stopTimeMinutes: 0, departureTime: '', arrivalTime: '' },
    title: `Day ${dayNumber}`,
    notes: '',
    dayType: 'planned',
    plannedActivities: [],
  };
}

function seedTimeline(): CanonicalTripTimeline {
  const days = [makeDay(1), makeDay(2)];
  const summary = {
    totalDistanceKm: 400,
    totalDurationMinutes: 260,
    totalFuelLitres: 30,
    totalFuelCost: 45,
    gasStops: 0,
    costPerPerson: 22.5,
    drivingDays: 2,
    segments: [],
    fullGeometry: [],
    days,
  } as unknown as TripSummary;

  const timeline: CanonicalTripTimeline = {
    events: [],
    days: days.map(meta => ({ meta, events: [] })),
    summary,
    inputs: { locations: DEFAULT_LOCATIONS, vehicle: DEFAULT_VEHICLE, settings: DEFAULT_SETTINGS },
  };
  useTripStore.getState().setCanonicalTimeline(timeline);
  return timeline;
}

describe('tripStore canonicalTimeline sync across day mutations', () => {
  beforeEach(() => {
    useTripStore.setState({ summary: null, canonicalTimeline: null });
    seedTimeline();
  });

  it('keeps summary.days, canonicalTimeline.summary.days, and canonicalTimeline.days in lockstep', () => {
    const store = useTripStore.getState();

    store.updateDayTitle(1, 'Lakeside Run');
    store.updateDayNotes(1, 'Grab coffee in Falcon Lake');
    store.updateDayType(2, 'free');
    store.addDayActivity(1, { name: 'Stop at Husky', category: 'photo', durationMinutes: 20 });
    store.updateDayActivity(1, 0, { name: 'Stop at Husky the Muskie', category: 'photo', durationMinutes: 30 });
    store.updateDayOvernight(1, {
      location: { id: 'o-1', name: 'Kenora', lat: 49.76, lng: -94.49, type: 'waypoint' },
      hotelName: 'Lakeside Inn',
      cost: 180,
      roomsNeeded: 1,
    });

    const next = useTripStore.getState();
    const sDay1 = next.summary!.days![0];
    const cSumDay1 = next.canonicalTimeline!.summary.days![0];
    const cMetaDay1 = next.canonicalTimeline!.days[0].meta;
    const cMetaDay2 = next.canonicalTimeline!.days[1].meta;

    for (const day1 of [sDay1, cSumDay1, cMetaDay1]) {
      expect(day1.title).toBe('Lakeside Run');
      expect(day1.notes).toBe('Grab coffee in Falcon Lake');
      expect(day1.plannedActivities).toHaveLength(1);
      expect(day1.plannedActivities![0].name).toBe('Stop at Husky the Muskie');
      expect(day1.overnight?.hotelName).toBe('Lakeside Inn');
    }
    expect(cMetaDay2.dayType).toBe('free');

    store.removeDayActivity(1, 0);
    const afterRemove = useTripStore.getState();
    expect(afterRemove.summary!.days![0].plannedActivities).toHaveLength(0);
    expect(afterRemove.canonicalTimeline!.days[0].meta.plannedActivities).toHaveLength(0);
    expect(afterRemove.canonicalTimeline!.summary.days![0].plannedActivities).toHaveLength(0);
  });
});
