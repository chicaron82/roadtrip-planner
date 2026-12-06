import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { findOptimalOutboundDeparture } from './outbound-departure-optimizer';
import { clearHubCache, cacheDiscoveredHub } from './hub-cache';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE } from '../stores/tripStore';
import type { RouteSegment, TripSettings, Vehicle } from '../types';

// Real corridor: Winnipeg -> Dryden (~340 km) -> Thunder Bay (~700 km)
const WINNIPEG = { id: 'wpg', name: 'Winnipeg, MB', lat: 49.8951, lng: -97.1384, type: 'origin' as const };
const DRYDEN_POS: [number, number] = [49.783, -92.838];
const THUNDER_BAY = { id: 'tb', name: 'Thunder Bay, ON', lat: 48.3809, lng: -89.2477, type: 'destination' as const };

// Multi-point geometry along the corridor so interpolateRoutePosition hits Dryden around ~310-350 km
const CORRIDOR_GEOMETRY: number[][] = [
  [WINNIPEG.lat, WINNIPEG.lng],
  DRYDEN_POS,
  [THUNDER_BAY.lat, THUNDER_BAY.lng],
];

function makeCorridorSegments(overrides: Partial<RouteSegment> = {}): RouteSegment[] {
  return [
    {
      from: WINNIPEG,
      to: THUNDER_BAY,
      distanceKm: 660,
      durationMinutes: 460, // ~86 km/h -> 4h = ~344 km (right near Dryden)
      fuelNeededLitres: 55,
      fuelCost: 85,
      ...overrides,
    },
  ];
}

const METRIC_VEHICLE: Vehicle = {
  ...DEFAULT_VEHICLE,
  tankSize: 65,          // 65 L / 9 L/100km = 722 km range; balanced 20% buffer -> safeRange 578 km
  fuelEconomyHwy: 9,     // comboFuelMin = 202 km, comboFuelMax = 462 km
};

const DRYDEN_HUB = {
  name: 'Dryden, ON',
  lat: DRYDEN_POS[0],
  lng: DRYDEN_POS[1],
  radius: 30,
  poiCount: 12,
  discoveredAt: '2026-01-01T00:00:00.000Z',
  source: 'seed' as const,
};

const METRIC_SETTINGS: TripSettings = {
  ...DEFAULT_SETTINGS,
  units: 'metric',
  stopFrequency: 'balanced',
};

describe('outbound-departure-optimizer', () => {
  beforeEach(() => {
    clearHubCache();
  });

  afterEach(() => {
    clearHubCache();
  });

  it('returns null when outbound segments or route geometry are insufficient', () => {
    const dep = new Date(2026, 6, 15, 6, 0);
    expect(findOptimalOutboundDeparture([], dep, CORRIDOR_GEOMETRY, METRIC_VEHICLE, METRIC_SETTINGS)).toBeNull();
    expect(findOptimalOutboundDeparture(makeCorridorSegments(), dep, [[49.89, -97.13]], METRIC_VEHICLE, METRIC_SETTINGS)).toBeNull();
  });

  it('suggests a later departure landing a Fuel + Lunch combo at Dryden when departing at 6:00 AM', () => {
    const dep = new Date(2026, 6, 15, 6, 0);

    // Positive control: with no hubs cached along the corridor, no combo suggestion is possible
    expect(
      findOptimalOutboundDeparture(makeCorridorSegments(), dep, CORRIDOR_GEOMETRY, METRIC_VEHICLE, METRIC_SETTINGS),
    ).toBeNull();

    // Cache Dryden, ON along the route
    cacheDiscoveredHub(DRYDEN_HUB);

    const suggestion = findOptimalOutboundDeparture(
      makeCorridorSegments(),
      dep,
      CORRIDOR_GEOMETRY,
      METRIC_VEHICLE,
      METRIC_SETTINGS,
    );

    expect(suggestion).not.toBeNull();
    expect(suggestion!.hubName).toBe('Dryden, ON');
    expect(suggestion!.minutesDelta).toBeGreaterThanOrEqual(15);
    expect(suggestion!.arrivalTime).toBe('12:00');
    // Prefers 8:00-9:00 AM departure window for noon arrival
    expect(suggestion!.suggestedTime).toMatch(/^0[89]:\d{2}$/);
    expect(suggestion!.comboKm).toBeGreaterThan(200);
    expect(suggestion!.comboKm).toBeLessThan(465);
  });

  it('returns null when already departing at or after the optimal 8-9 AM window', () => {
    cacheDiscoveredHub(DRYDEN_HUB);
    const alreadyOptimal = new Date(2026, 6, 15, 9, 0);

    // Best candidate is 08:00 (minutesDelta = -60 < 15), so optimizer does not suggest departing later
    const suggestion = findOptimalOutboundDeparture(
      makeCorridorSegments(),
      alreadyOptimal,
      CORRIDOR_GEOMETRY,
      METRIC_VEHICLE,
      METRIC_SETTINGS,
    );
    expect(suggestion).toBeNull();
  });

  it('skips hubs matching the destination name (never suggests a mid-route combo at destination)', () => {
    cacheDiscoveredHub(DRYDEN_HUB);
    const segsToDryden = makeCorridorSegments({
      to: { id: 'dry', name: 'Dryden, ON', lat: DRYDEN_POS[0], lng: DRYDEN_POS[1], type: 'destination' },
    });
    const dep = new Date(2026, 6, 15, 6, 0);

    expect(
      findOptimalOutboundDeparture(segsToDryden, dep, CORRIDOR_GEOMETRY, METRIC_VEHICLE, METRIC_SETTINGS),
    ).toBeNull();
  });

  it('rejects combos that exceed 80% of total outbound distance or fall outside fuel range', () => {
    cacheDiscoveredHub(DRYDEN_HUB);
    const dep = new Date(2026, 6, 15, 6, 0);

    // Short trip (280 km / 200 min): minimum 3h (180 min) drive lands at 252 km (> 80% = 224 km of route)
    const shortSegs = makeCorridorSegments({ distanceKm: 280, durationMinutes: 200 });
    expect(
      findOptimalOutboundDeparture(shortSegs, dep, CORRIDOR_GEOMETRY, METRIC_VEHICLE, METRIC_SETTINGS),
    ).toBeNull();

    // Tiny tank (20 L -> safeRange ~177 km, comboFuelMax ~142 km): Dryden at ~310 km is way past safe fuel range
    const tinyTankVehicle: Vehicle = { ...METRIC_VEHICLE, tankSize: 20 };
    expect(
      findOptimalOutboundDeparture(makeCorridorSegments(), dep, CORRIDOR_GEOMETRY, tinyTankVehicle, METRIC_SETTINGS),
    ).toBeNull();
  });
});
