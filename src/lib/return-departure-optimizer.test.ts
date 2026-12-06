import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { findOptimalReturnDeparture } from './return-departure-optimizer';
import { clearHubCache, cacheDiscoveredHub } from './hub-cache';
import { haversineDistance } from './geo-utils';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE } from '../stores/tripStore';
import type { RouteSegment, TripSettings, Vehicle } from '../types';

const WINNIPEG = { id: 'wpg', name: 'Winnipeg, MB', lat: 49.8951, lng: -97.1384, type: 'destination' as const };
const DRYDEN_POS: [number, number] = [49.783, -92.838];
const THUNDER_BAY = { id: 'tb', name: 'Thunder Bay, ON', lat: 48.3809, lng: -89.2477, type: 'origin' as const };

// Full round-trip geometry: Winnipeg -> Dryden -> Thunder Bay -> Dryden -> Winnipeg
const ROUND_TRIP_GEOMETRY: number[][] = [
  [WINNIPEG.lat, WINNIPEG.lng],
  DRYDEN_POS,
  [THUNDER_BAY.lat, THUNDER_BAY.lng],
  DRYDEN_POS,
  [WINNIPEG.lat, WINNIPEG.lng],
];

const OUTBOUND_H_KM =
  haversineDistance(WINNIPEG.lat, WINNIPEG.lng, DRYDEN_POS[0], DRYDEN_POS[1]) +
  haversineDistance(DRYDEN_POS[0], DRYDEN_POS[1], THUNDER_BAY.lat, THUNDER_BAY.lng);

const DRYDEN_HUB = {
  name: 'Dryden, ON',
  lat: DRYDEN_POS[0],
  lng: DRYDEN_POS[1],
  radius: 30,
  poiCount: 12,
  discoveredAt: '2026-01-01T00:00:00.000Z',
  source: 'seed' as const,
};

function makeReturnSegments(overrides: Partial<RouteSegment> = {}): RouteSegment[] {
  return [
    {
      from: THUNDER_BAY,
      to: WINNIPEG,
      distanceKm: 660,
      durationMinutes: 460, // ~86 km/h -> 4h = ~344 km (right near Dryden on return)
      fuelNeededLitres: 55,
      fuelCost: 85,
      ...overrides,
    },
  ];
}

const METRIC_VEHICLE: Vehicle = {
  ...DEFAULT_VEHICLE,
  tankSize: 65,      // safeRange ~578 km -> [231 km, 607 km]
  fuelEconomyHwy: 9,
};

const METRIC_SETTINGS: TripSettings = {
  ...DEFAULT_SETTINGS,
  units: 'metric',
  stopFrequency: 'balanced',
};

describe('return-departure-optimizer', () => {
  beforeEach(() => {
    clearHubCache();
  });

  afterEach(() => {
    clearHubCache();
  });

  it('returns null when return segments or geometry are insufficient', () => {
    const dep = new Date(2026, 6, 18, 6, 0);
    expect(findOptimalReturnDeparture([], dep, ROUND_TRIP_GEOMETRY, OUTBOUND_H_KM, METRIC_VEHICLE, METRIC_SETTINGS)).toBeNull();
    expect(findOptimalReturnDeparture(makeReturnSegments(), dep, [[48.38, -89.25]], OUTBOUND_H_KM, METRIC_VEHICLE, METRIC_SETTINGS)).toBeNull();
  });

  it('suggests the smallest departure shift that aligns a return Fuel + Lunch combo at Dryden', () => {
    // 6:00 AM return departure -> arrives Dryden ~10:00 AM (too early for 11:00-13:30 lunch window)
    const dep = new Date(2026, 6, 18, 6, 0);

    // Positive control: empty hub cache yields no combo suggestion
    expect(
      findOptimalReturnDeparture(makeReturnSegments(), dep, ROUND_TRIP_GEOMETRY, OUTBOUND_H_KM, METRIC_VEHICLE, METRIC_SETTINGS),
    ).toBeNull();

    cacheDiscoveredHub(DRYDEN_HUB);

    const suggestion = findOptimalReturnDeparture(
      makeReturnSegments(),
      dep,
      ROUND_TRIP_GEOMETRY,
      OUTBOUND_H_KM,
      METRIC_VEHICLE,
      METRIC_SETTINGS,
    );

    expect(suggestion).not.toBeNull();
    expect(suggestion!.hubName).toBe('Dryden, ON');
    expect(suggestion!.timeSavedMinutes).toBe(30);
    expect(suggestion!.minutesDelta).not.toBe(0);
    expect(Math.abs(suggestion!.minutesDelta)).toBeLessThanOrEqual(120);
    // Sanity window: between 05:00 and 10:59
    const sugHour = parseInt(suggestion!.suggestedTime.split(':')[0], 10);
    expect(sugHour).toBeGreaterThanOrEqual(5);
    expect(sugHour).toBeLessThan(11);
  });

  it('returns null when current departure already hits the hub inside the meal window (delta = 0)', () => {
    cacheDiscoveredHub(DRYDEN_HUB);
    // 8:00 AM departure -> arrives Dryden ~12:00 PM (already dead center in meal window)
    const alreadyOptimal = new Date(2026, 6, 18, 8, 0);

    expect(
      findOptimalReturnDeparture(
        makeReturnSegments(),
        alreadyOptimal,
        ROUND_TRIP_GEOMETRY,
        OUTBOUND_H_KM,
        METRIC_VEHICLE,
        METRIC_SETTINGS,
      ),
    ).toBeNull();
  });

  it('skips hubs matching the return origin or destination name', () => {
    cacheDiscoveredHub(DRYDEN_HUB);
    const dep = new Date(2026, 6, 18, 6, 0);
    const segsFromDryden = makeReturnSegments({
      from: { id: 'dry', name: 'Dryden, ON', lat: DRYDEN_POS[0], lng: DRYDEN_POS[1], type: 'origin' },
    });

    expect(
      findOptimalReturnDeparture(
        segsFromDryden,
        dep,
        ROUND_TRIP_GEOMETRY,
        OUTBOUND_H_KM,
        METRIC_VEHICLE,
        METRIC_SETTINGS,
      ),
    ).toBeNull();
  });

  it('returns null when fuel range does not reach the hub or departure would exceed the 11 AM ceiling', () => {
    cacheDiscoveredHub(DRYDEN_HUB);

    // Tiny tank: safeRange ~177 km -> comboFuelMax ~186 km, cannot reach Dryden (~309 km)
    const tinyTank: Vehicle = { ...METRIC_VEHICLE, tankSize: 20 };
    expect(
      findOptimalReturnDeparture(
        makeReturnSegments(),
        new Date(2026, 6, 18, 6, 0),
        ROUND_TRIP_GEOMETRY,
        OUTBOUND_H_KM,
        tinyTank,
        METRIC_SETTINGS,
      ),
    ).toBeNull();

    // Very late return departure (1:00 PM): even -2h is 11:00 AM, which fails the sugH < 11 guard
    expect(
      findOptimalReturnDeparture(
        makeReturnSegments(),
        new Date(2026, 6, 18, 13, 0),
        ROUND_TRIP_GEOMETRY,
        OUTBOUND_H_KM,
        METRIC_VEHICLE,
        METRIC_SETTINGS,
      ),
    ).toBeNull();
  });
});
