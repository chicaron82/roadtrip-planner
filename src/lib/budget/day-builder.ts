import type { RouteSegment, TripDay, TripSettings } from '../../types';
import type { ProcessedSegment } from './segment-processor';
import type { StrategicFuelStop } from '../fuel-stops';
import { findPreferredHubInWindow } from '../hub-cache';
import { formatLocalYMD } from '../utils';

/**
 * Round a value UP to the nearest increment.
 * Humans budget in round numbers — $65.14 becomes $70.
 * ceilToNearest(65.14, 5) → 70
 * ceilToNearest(0, 5) → 0  (zero stays zero)
 */
export function ceilToNearest(value: number, increment: number): number {
  if (value === 0) return 0;
  return Math.ceil(value / increment) * increment;
}

/**
 * Label a transit day with "In Transit to X (Day N/M)" when the day
 * contains sub-segments from a splitLongSegments split.
 *
 * Called after finalizeTripDay at each of the three finalization points
 * (max-drive split, midpoint split, final day).
 */
export function labelTransitDay(day: TripDay, originalSegments: RouteSegment[]): void {
  const lastPS = day.segments[day.segments.length - 1] as ProcessedSegment | undefined;
  if (!lastPS?._transitPart) return;
  const transitPart = lastPS._transitPart;

  const sameOriginalTransitParts = day.segments.filter(
    (segment): segment is ProcessedSegment =>
      '_originalIndex' in segment &&
      segment._originalIndex === lastPS._originalIndex &&
      !!segment._transitPart,
  );
  const coversWholeSplit =
    sameOriginalTransitParts.length === transitPart.total &&
    sameOriginalTransitParts.some(segment => segment._transitPart?.index === 0) &&
    sameOriginalTransitParts.some(segment => segment._transitPart?.index === transitPart.total - 1);
  if (coversWholeSplit) return;

  const destName = originalSegments[lastPS._originalIndex]?.to.name.split(',')[0].trim();
  if (destName) {
    // Beast mode / marathon: all sub-segments driven in one continuous push.
    // Showing "(Day 3/3)" when there's only 1 day card is misleading — use a
    // continuous-drive label instead.
    if (day.totals.driveTimeMinutes > 16 * 60) {
      day.title = `Continuous Drive to ${destName}`;
    } else {
      day.title = `In Transit to ${destName} (Day ${transitPart.index + 1}/${transitPart.total})`;
    }
  }
}

/**
 * Create an empty day structure.
 */
export function createEmptyDay(dayNumber: number, date: Date): TripDay {
  const dateStr = formatLocalYMD(date);
  const dateFormatted = date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  return {
    dayNumber,
    date: dateStr,
    dateFormatted,
    route: '',
    segments: [],
    segmentIndices: [],
    timezoneChanges: [],
    budget: {
      gasUsed: 0,
      hotelCost: 0,
      foodEstimate: 0,
      miscCost: 0,
      dayTotal: 0,
      bankRemaining: 0,
    },
    totals: {
      distanceKm: 0,
      driveTimeMinutes: 0,
      stopTimeMinutes: 0,
      departureTime: date.toISOString(),
      arrivalTime: date.toISOString(),
    },
  };
}

/**
 * Finalize a trip day with calculated totals.
 */
export function finalizeTripDay(
  day: TripDay,
  bankRemaining: number,
  settings: TripSettings,
  fuelStops?: StrategicFuelStop[],
): void {
  if (day.segments.length === 0) return;

  // Calculate route string — strip "(transit)" labels from split-point names.
  // Un-snapped transit split-points use the format "CityA → CityB (transit)".
  //   As a FROM name: take CityA (the source — directionally correct)
  //   As a TO name:   take CityB (the destination — avoids "Winnipeg → Winnipeg")
  const cleanFrom = (n: string, seg?: ProcessedSegment): string => {
    // For transit sub-segments at unnamed split points, resolve the actual city
    // from the hub cache rather than showing "En route from [distant origin]".
    if (n.includes('(transit)') && seg) {
      const hub = findPreferredHubInWindow(seg.from.lat, seg.from.lng, 40);
      if (hub) return hub.name;
    }
    if (n.includes('(transit)')) {
      const name = n.replace(/\s*\(transit\)\s*$/, '');
      const arrow = name.indexOf(' → ');
      if (arrow >= 0) {
        return `En route from ${name.substring(0, arrow).trim()}`;
      }
    }
    const name = n.replace(/\s*\(transit\)\s*$/, '');
    const arrow = name.indexOf(' → ');
    return arrow >= 0 ? name.substring(0, arrow).trim() : name;
  };
  const cleanTo = (n: string, seg?: ProcessedSegment): string => {
    // Same hub resolution for the TO side of transit sub-segments.
    if (n.includes('(transit)') && seg) {
      const hub = findPreferredHubInWindow(seg.to.lat, seg.to.lng, 40);
      if (hub) return hub.name;
    }
    if (n.includes('(transit)')) {
      const name = n.replace(/\s*\(transit\)\s*$/, '');
      const arrow = name.indexOf(' → ');
      if (arrow >= 0) {
        return `towards ${name.substring(arrow + 3).trim()}`;
      }
    }
    const name = n.replace(/\s*\(transit\)\s*$/, '');
    const arrow = name.indexOf(' → ');
    return arrow >= 0 ? name.substring(arrow + 3).trim() : name;
  };
  const firstSeg = day.segments[0] as ProcessedSegment | undefined;
  const lastSeg = day.segments[day.segments.length - 1] as ProcessedSegment | undefined;
  const firstStop = cleanFrom(day.segments[0].from.name, firstSeg);
  const lastStop = cleanTo(day.segments[day.segments.length - 1].to.name, lastSeg);
  day.route = `${firstStop} → ${lastStop}`;

  // Calculate totals
  day.totals.distanceKm = day.segments.reduce((sum, s) => sum + s.distanceKm, 0);
  day.totals.driveTimeMinutes = day.segments.reduce((sum, s) => sum + s.durationMinutes, 0);
  day.totals.stopTimeMinutes = day.segments.reduce((sum, s) => sum + (s.stopDuration || 0), 0);

  // Get departure time. Priority:
  //   1. day.totals.departureTime from split-by-days (smart departure hour)
  //   2. firstSegment.departureTime (from route calculation)
  //   3. midnight placeholder from createTripDay (never correct — means the
  //      departure time was never computed)
  //
  // The midnight test catches the createTripDay placeholder: it's always at
  // 00:00:00 which causes stop times in generateSmartStops to fire before
  // the visible departure hour (e.g. fuel at 6:45 AM on a 10:00 AM departure).
  const firstSegment = day.segments[0];
  const currentDep = day.totals.departureTime;
  const isMidnightPlaceholder = currentDep && new Date(currentDep).getHours() === 0
    && new Date(currentDep).getMinutes() === 0 && new Date(currentDep).getSeconds() === 0;
  if (isMidnightPlaceholder && firstSegment?.departureTime) {
    day.totals.departureTime = firstSegment.departureTime;
  }

  // Re-stamp segment times based on the day's actual departure time.
  // This fixes stale times on multi-day trips where departure was adjusted.
  if (day.totals.departureTime) {
    let currentTimeMs = new Date(day.totals.departureTime).getTime();
    for (const segment of day.segments) {
      segment.departureTime = new Date(currentTimeMs).toISOString();
      currentTimeMs += segment.durationMinutes * 60 * 1000;
      segment.arrivalTime = new Date(currentTimeMs).toISOString();
      // Add stop duration for next segment's departure
      const stopMs = (segment.stopDuration ?? 0) * 60 * 1000;
      currentTimeMs += stopMs;
    }
  }

  // Compute day's arrival time from departure + total drive + stop time
  const departureSource = day.totals.departureTime || firstSegment?.departureTime;
  if (departureSource && day.totals.driveTimeMinutes > 0) {
    const depMs = new Date(departureSource).getTime();
    const totalMinutes = day.totals.driveTimeMinutes + day.totals.stopTimeMinutes;
    day.totals.arrivalTime = new Date(depMs + totalMinutes * 60 * 1000).toISOString();
  }

  // Calculate budget
  // RECONCILED: Unified Human Fuel Model
  // 1. Charge for actual fuel stops occurrence (at-the-pump cost)
  // 2. Only charge mathematical L/km for segments that occur AFTER the very last fuel stop
  //    (the "home stretch" top-off).
  let gasUsed: number;
  if (fuelStops && fuelStops.length > 0) {
    const firstSeg = day.segments[0];
    const lastSeg = day.segments[day.segments.length - 1];
    const dayStartKm = firstSeg.distanceFromStart ?? 0;
    const dayEndKm = (lastSeg.distanceFromStart ?? 0) + lastSeg.distanceKm;

    // A. Sum any fuel stops that occurred during this day's range
    const stopsToday = fuelStops.filter(s =>
      s.distanceFromStart > dayStartKm && s.distanceFromStart <= dayEndKm,
    );
    gasUsed = stopsToday.reduce((sum, s) => sum + (s.cost ?? 0), 0);

    // B. Add mathematical cost for any driving done AFTER the absolute last fuel stop
    const ultimateLastStopKm = fuelStops[fuelStops.length - 1].distanceFromStart;
    for (const s of day.segments) {
      if (s.distanceFromStart !== undefined && s.distanceFromStart >= ultimateLastStopKm) {
        // This segment (or part of it) is in the home stretch
        gasUsed += s.fuelCost;
      } else if (s.distanceFromStart !== undefined && s.distanceFromStart + s.distanceKm > ultimateLastStopKm) {
        // Segment straddles the last fuel stop — only take the part after
        const postStopDist = (s.distanceFromStart + s.distanceKm) - ultimateLastStopKm;
        const ratio = postStopDist / s.distanceKm;
        gasUsed += s.fuelCost * ratio;
      }
    }
  } else {
    // No strategic stops available (perhaps trip is too short) — use math
    gasUsed = day.segments.reduce((sum, s) => sum + s.fuelCost, 0);
  }

  const hotelCost = day.overnight?.cost || 0;
  const mealsToday = estimateMealsForDay(day, settings);
  const foodEstimate = mealsToday * settings.mealPricePerDay / 3;

  const roundedGas = ceilToNearest(gasUsed, 5);
  const roundedHotel = ceilToNearest(hotelCost, 5);
  const roundedFood = ceilToNearest(foodEstimate, 5);

  day.budget = {
    gasUsed: roundedGas,
    hotelCost: roundedHotel,
    foodEstimate: roundedFood,
    miscCost: 0,
    dayTotal: roundedGas + roundedHotel + roundedFood,
    bankRemaining: Math.round((bankRemaining - (roundedGas + roundedHotel + roundedFood)) * 100) / 100,
  };
}

/**
 * Estimate number of meals needed for a day based on drive time and stops.
 */
export function estimateMealsForDay(day: TripDay, settings: TripSettings): number {
  const mealStops = day.segments.filter(s =>
    s.stopType === 'meal' || s.stopType === 'quickMeal'
  ).length;

  // At least count meal stops, plus estimate based on day length
  const driveHours = day.totals.driveTimeMinutes / 60;
  const estimatedMeals = Math.ceil(driveHours / 4); // One meal per 4 hours of travel

  return Math.max(mealStops, estimatedMeals) * settings.numTravelers;
}
