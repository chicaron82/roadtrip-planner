import { describe, it, expect } from 'vitest';
import {
  getLocalTod,
  MAX_CORRIDOR_KM,
  calculateCategoryMatchScore,
  calculateDetourCostScore,
  calculateTimingFitScore,
  calculateWeatherFitScore,
  calculateFatigueScore,
  calculateHungerScore,
  checkLateArrivalRisk,
} from './poi-scoring';
import type { POISuggestion, RouteSegment } from '../types';
import type { JourneyContextSegment } from './trip-orchestrator/journey-context';

function makePoi(overrides: Partial<POISuggestion> = {}): POISuggestion {
  return {
    id: 'poi-1',
    name: 'Test Spot',
    category: 'viewpoint',
    bucket: 'along-way',
    lat: 49.8951,
    lng: -97.1384,
    distanceFromRoute: 3,
    detourTimeMinutes: 8,
    rankingScore: 50,
    categoryMatchScore: 50,
    popularityScore: 60,
    timingFitScore: 50,
    actionState: 'suggested',
    segmentIndex: 0,
    ...overrides,
  };
}

function makeSegment(overrides: Partial<RouteSegment> = {}): RouteSegment {
  return {
    from: { id: 'a', name: 'Winnipeg', lat: 49.8951, lng: -97.1384, type: 'origin' },
    to: { id: 'b', name: 'Dryden', lat: 49.7801, lng: -92.837, type: 'waypoint' },
    distanceKm: 350,
    durationMinutes: 240,
    fuelNeededLitres: 30,
    fuelCost: 45,
    ...overrides,
  };
}

function makeJourneySeg(overrides: Partial<JourneyContextSegment> = {}): JourneyContextSegment {
  return {
    segmentIndex: 0,
    cumulativeDriveMinutesBefore: 60,
    fatigueBucket: 'fresh',
    isMealWindowLunch: false,
    isMealWindowDinner: false,
    ...overrides,
  } as JourneyContextSegment;
}

describe('poi-scoring', () => {
  describe('getLocalTod', () => {
    it('converts the same UTC instant into different fractional hours per IANA timezone', () => {
      // 2026-07-15T18:30:00Z = 13:30 in America/Winnipeg (CDT, UTC-5), 14:30 in America/Toronto (EDT, UTC-4)
      const instant = new Date('2026-07-15T18:30:00Z');
      expect(getLocalTod(instant, 'America/Winnipeg')).toBeCloseTo(13.5, 5);
      expect(getLocalTod(instant, 'America/Toronto')).toBeCloseTo(14.5, 5);
      // Positive control: timezone parameter actually changes output
      expect(getLocalTod(instant, 'America/Toronto')).toBeGreaterThan(
        getLocalTod(instant, 'America/Winnipeg'),
      );
    });

    it('falls back to local clock when no timezone is supplied', () => {
      const local = new Date(2026, 6, 15, 9, 45);
      expect(getLocalTod(local)).toBeCloseTo(9.75, 5);
    });
  });

  describe('calculateCategoryMatchScore', () => {
    it('returns neutral 50 when tripPreferences is empty', () => {
      expect(calculateCategoryMatchScore('gas', [])).toBe(50);
      expect(calculateCategoryMatchScore('waterfall', [])).toBe(50);
    });

    it('boosts matching preferences and discovery categories while penalizing utilitarian stops', () => {
      const scenicWaterfall = calculateCategoryMatchScore('waterfall', ['scenic']);
      const scenicGas = calculateCategoryMatchScore('gas', ['scenic']);
      const foodieRestaurant = calculateCategoryMatchScore('restaurant', ['foodie']);
      const scenicRestaurant = calculateCategoryMatchScore('restaurant', ['scenic']);

      // waterfall: base 30 + 20 (scenic) + 12 (universal) = 62
      expect(scenicWaterfall).toBe(62);
      // gas: base 30 - 15 (penalty) = 15
      expect(scenicGas).toBe(15);
      // foodie restaurant: base 30 + 20 - 5 = 45 vs non-foodie 25
      expect(foodieRestaurant).toBe(45);
      expect(foodieRestaurant).toBeGreaterThan(scenicRestaurant);
    });

    it('clamps score at 100 when multiple preferences stack', () => {
      const stacked = calculateCategoryMatchScore('landmark', ['scenic', 'family', 'budget', 'foodie']);
      expect(stacked).toBe(100);
    });
  });

  describe('calculateDetourCostScore', () => {
    it('exports MAX_CORRIDOR_KM as 20 and applies tiered distance + time penalties', () => {
      expect(MAX_CORRIDOR_KM).toBe(20);
      expect(calculateDetourCostScore(4, 8)).toBe(100);      // quick + short
      expect(calculateDetourCostScore(6, 12)).toBe(75);      // -15 dist, -10 time
      expect(calculateDetourCostScore(15, 25)).toBe(50);     // -30 dist, -20 time
      expect(calculateDetourCostScore(25, 35)).toBe(20);     // -50 dist, -30 time
    });
  });

  describe('calculateTimingFitScore', () => {
    it('returns neutral 50 when segmentIndex is missing or out of bounds', () => {
      const segs = [makeSegment()];
      expect(calculateTimingFitScore(makePoi({ segmentIndex: undefined }), segs)).toBe(50);
      expect(calculateTimingFitScore(makePoi({ segmentIndex: 5 }), segs)).toBe(50);
    });

    it('boosts POIs matching the segment stopType', () => {
      const mealSeg = [makeSegment({ stopType: 'meal' })];
      const fuelSeg = [makeSegment({ stopType: 'fuel' })];
      const overnightSeg = [makeSegment({ stopType: 'overnight' })];

      expect(calculateTimingFitScore(makePoi({ category: 'restaurant' }), mealSeg)).toBe(80);
      expect(calculateTimingFitScore(makePoi({ category: 'gas' }), fuelSeg)).toBe(70);
      expect(calculateTimingFitScore(makePoi({ category: 'hotel' }), overnightSeg)).toBe(70);
    });

    it('applies business-hour boosts and daylight penalties using segment timezone', () => {
      const segs = [makeSegment({ stopType: undefined })];
      // 18:00 UTC = 13:00 CDT (midday) in America/Winnipeg
      const midday = new Date('2026-07-15T18:00:00Z');
      // 02:00 UTC = 21:00 CDT (night) in America/Winnipeg
      const night = new Date('2026-07-16T02:00:00Z');

      const museumMidday = calculateTimingFitScore(makePoi({ category: 'museum' }), segs, midday, 'America/Winnipeg');
      const museumNight = calculateTimingFitScore(makePoi({ category: 'museum' }), segs, night, 'America/Winnipeg');
      expect(museumMidday).toBe(65);
      expect(museumNight).toBe(50);

      const waterfallMidday = calculateTimingFitScore(makePoi({ category: 'waterfall' }), segs, midday, 'America/Winnipeg');
      const waterfallNight = calculateTimingFitScore(makePoi({ category: 'waterfall' }), segs, night, 'America/Winnipeg');
      expect(waterfallMidday).toBe(50);
      expect(waterfallNight).toBe(40);
    });
  });

  describe('calculateWeatherFitScore', () => {
    it('returns neutral 50 without weather data', () => {
      expect(calculateWeatherFitScore(makePoi({ weather: undefined }))).toEqual({ score: 50 });
    });

    it('penalizes outdoor POIs and boosts indoor POIs in rain/snow', () => {
      const rainy = {
        weatherCode: 63,
        temperatureMax: 18,
        temperatureMin: 10,
        precipitationProb: 75,
        timezone: 'America/Winnipeg',
        timezoneAbbr: 'CDT',
      };
      const outdoor = calculateWeatherFitScore(makePoi({ category: 'waterfall', weather: rainy }));
      const indoor = calculateWeatherFitScore(makePoi({ category: 'museum', weather: rainy }));

      expect(outdoor.score).toBe(10);
      expect(outdoor.rationale).toMatch(/rain\/snow/i);
      expect(indoor.score).toBe(80);
      expect(indoor.rationale).toMatch(/indoor/i);
    });

    it('caps outdoor POIs at 30 in extreme heat or sub-zero cold', () => {
      const hot = calculateWeatherFitScore(
        makePoi({
          category: 'park',
          weather: {
            weatherCode: 0,
            temperatureMax: 36,
            temperatureMin: 22,
            precipitationProb: 0,
            timezone: 'America/Winnipeg',
            timezoneAbbr: 'CDT',
          },
        }),
      );
      const freezing = calculateWeatherFitScore(
        makePoi({
          category: 'viewpoint',
          weather: {
            weatherCode: 0,
            temperatureMax: -5,
            temperatureMin: -15,
            precipitationProb: 0,
            timezone: 'America/Winnipeg',
            timezoneAbbr: 'CST',
          },
        }),
      );

      expect(hot.score).toBe(30);
      expect(hot.rationale).toMatch(/heat/i);
      expect(freezing.score).toBe(30);
      expect(freezing.rationale).toMatch(/cold/i);
    });

    it('boosts clear temperate weather for viewpoints/waterfalls (90) and other outdoor spots (75)', () => {
      const sunny = {
        weatherCode: 0,
        temperatureMax: 22,
        temperatureMin: 12,
        precipitationProb: 5,
        timezone: 'America/Winnipeg',
        timezoneAbbr: 'CDT',
      };
      expect(calculateWeatherFitScore(makePoi({ category: 'viewpoint', weather: sunny })).score).toBe(90);
      expect(calculateWeatherFitScore(makePoi({ category: 'park', weather: sunny })).score).toBe(75);
    });
  });

  describe('calculateFatigueScore', () => {
    it('returns 0 for undefined or fresh, 20 for fatigued, and 40 for exhausted', () => {
      expect(calculateFatigueScore(undefined)).toEqual({ score: 0 });
      expect(calculateFatigueScore(makeJourneySeg({ fatigueBucket: 'fresh' }))).toEqual({ score: 0 });

      const fatigued = calculateFatigueScore(
        makeJourneySeg({ fatigueBucket: 'fatigued', cumulativeDriveMinutesBefore: 150 }),
      );
      expect(fatigued.score).toBe(20);
      expect(fatigued.rationale).toBeTruthy();

      const exhausted = calculateFatigueScore(
        makeJourneySeg({ fatigueBucket: 'exhausted', cumulativeDriveMinutesBefore: 240 }),
      );
      expect(exhausted.score).toBe(40);
      expect(exhausted.rationale).toMatch(/safety break/i);
    });
  });

  describe('calculateHungerScore', () => {
    it('boosts restaurant and cafe during lunch/dinner windows, never non-food categories', () => {
      const lunchSeg = makeJourneySeg({ isMealWindowLunch: true });
      const dinnerSeg = makeJourneySeg({ isMealWindowDinner: true });

      expect(calculateHungerScore('viewpoint', lunchSeg)).toEqual({ score: 0 });
      expect(calculateHungerScore('restaurant', lunchSeg).score).toBe(30);
      expect(calculateHungerScore('restaurant', lunchSeg).rationale).toMatch(/lunch/i);
      expect(calculateHungerScore('cafe', dinnerSeg).score).toBe(30);
      expect(calculateHungerScore('cafe', dinnerSeg).rationale).toMatch(/dinner/i);
    });
  });

  describe('checkLateArrivalRisk', () => {
    it('applies no penalty when detour keeps arrival at or before 10:30 PM', () => {
      const arrival = new Date(2026, 6, 15, 21, 30).toISOString();
      const segs = [makeSegment({ arrivalTime: arrival })];
      expect(checkLateArrivalRisk(makePoi({ detourTimeMinutes: 20 }), segs)).toEqual({ penalty: 0 });
    });

    it('applies 25 penalty for regular POIs and 5 for legendary POIs pushed past 10:30 PM', () => {
      const arrival = new Date(2026, 6, 15, 22, 15).toISOString();
      const segs = [makeSegment({ arrivalTime: arrival })];

      const normal = checkLateArrivalRisk(
        makePoi({ detourTimeMinutes: 30, popularityScore: 60 }),
        segs,
      );
      const legendary = checkLateArrivalRisk(
        makePoi({ detourTimeMinutes: 30, popularityScore: 90 }),
        segs,
      );

      expect(normal.penalty).toBe(25);
      expect(normal.rationale).toMatch(/late check-in/i);
      expect(legendary.penalty).toBe(5);
      expect(legendary.rationale).toBeTruthy();
    });
  });
});
