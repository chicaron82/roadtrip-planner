import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchRouteGeometry,
  calculateRoute,
  fetchAllRouteStrategies,
} from './api-routing';
import type { Location } from '../types';

function makeLoc(id: string, name: string, lat: number, lng: number): Location {
  return { id, name, lat, lng, type: 'waypoint' };
}

function makeOsrmResponse(
  coordsLngLat: [number, number][],
  legs: Array<{ distance: number; duration: number }>,
) {
  return new Response(
    JSON.stringify({
      code: 'Ok',
      routes: [
        {
          geometry: { coordinates: coordsLngLat },
          legs,
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('api-routing', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('fetchRouteGeometry', () => {
    it('returns null without calling fetch when fewer than 2 valid named locations exist', async () => {
      const zeroLoc = makeLoc('z', 'Empty', 0, 0);
      const unnamed = makeLoc('u', '', 49.89, -97.13);
      const valid = makeLoc('a', 'Winnipeg', 49.8951, -97.1384);

      expect(await fetchRouteGeometry([valid, zeroLoc, unnamed])).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('flips GeoJSON [lng, lat] pairs to [lat, lng] on Ok response and returns null on errors', async () => {
      const a = makeLoc('a', 'Winnipeg', 49.8951, -97.1384);
      const b = makeLoc('b', 'Brandon', 49.8485, -99.95);

      fetchMock.mockResolvedValueOnce(
        makeOsrmResponse(
          [[-97.1384, 49.8951], [-99.95, 49.8485]],
          [{ distance: 214_000, duration: 8400 }],
        ),
      );

      const geom = await fetchRouteGeometry([a, b]);
      expect(geom).toEqual([
        [49.8951, -97.1384],
        [49.8485, -99.95],
      ]);

      // Non-ok HTTP status -> null
      fetchMock.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
      expect(await fetchRouteGeometry([a, b])).toBeNull();

      // OSRM NoRoute -> null
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'NoRoute', routes: [] }), { status: 200 }));
      expect(await fetchRouteGeometry([a, b])).toBeNull();
    });
  });

  describe('calculateRoute', () => {
    it('caches successful routes by coordinates + options and evicts oldest past 20 entries', async () => {
      const a = makeLoc('a', 'OriginA', 50.1001, -97.1001);
      const b = makeLoc('b', 'DestB', 50.5001, -98.5001);

      fetchMock.mockImplementation(async () =>
        makeOsrmResponse(
          [[-97.1001, 50.1001], [-98.5001, 50.5001]],
          [{ distance: 120_000, duration: 4800 }],
        ),
      );

      const first = await calculateRoute([a, b], { avoidTolls: false });
      const second = await calculateRoute([a, b], { avoidTolls: false });
      expect(first).not.toBeNull();
      expect(second).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Positive control: changing options misses the cache and hits fetch again
      await calculateRoute([a, b], { avoidTolls: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Fill 20 more distinct cache keys so the first key is evicted (MAX_ROUTE_CACHE_SIZE = 20)
      for (let i = 0; i < 20; i++) {
        const dest = makeLoc(`d-${i}`, `Dest ${i}`, 51.0 + i * 0.1, -98.0 - i * 0.1);
        await calculateRoute([a, dest]);
      }
      const callsBeforeEvictedRecheck = fetchMock.mock.calls.length;
      await calculateRoute([a, b], { avoidTolls: false });
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeEvictedRecheck + 1);
    });

    it('retries without exclusions when OSRM rejects exclude params, but does NOT retry on DOMException timeout', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const a = makeLoc('a', 'WpgRetry', 49.9111, -97.1111);
      const b = makeLoc('b', 'ReginaRetry', 50.4452, -104.6189);

      // First call with &exclude=motorway fails (HTTP 400); second call without exclude succeeds
      fetchMock
        .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }))
        .mockResolvedValueOnce(
          makeOsrmResponse(
            [[-97.1111, 49.9111], [-104.6189, 50.4452]],
            [{ distance: 570_000, duration: 20_000 }],
          ),
        );

      const retried = await calculateRoute([a, b], { scenicMode: true });
      expect(retried).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[0][0])).toContain('exclude=motorway');
      expect(String(fetchMock.mock.calls[1][0])).not.toContain('exclude=');

      // Timeout DOMException must NOT retry
      const c = makeLoc('c', 'TimeoutStart', 52.1234, -106.67);
      const d = makeLoc('d', 'TimeoutEnd', 53.5461, -113.4938);
      fetchMock.mockRejectedValueOnce(new DOMException('Request timed out', 'TimeoutError'));

      const timedOut = await calculateRoute([c, d], { scenicMode: true });
      expect(timedOut).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(3); // only +1 call, no retry
    });

    it('injects Canadian guard waypoints and reroutes when avoidBorders is true and initial geometry dips into the US', async () => {
      const wpg = makeLoc('wpg', 'Winnipeg', 49.8951, -97.1384);
      const toronto = makeLoc('tor', 'Toronto', 43.6532, -79.3832);

      // 1st OSRM response dips south into Minnesota/Michigan (lat 45.0, lng -90.0 -> lakeSuperior crossing)
      fetchMock
        .mockResolvedValueOnce(
          makeOsrmResponse(
            [[-97.1384, 49.8951], [-90.0, 45.0], [-79.3832, 43.6532]],
            [{ distance: 2_100_000, duration: 75_000 }],
          ),
        )
        // 2nd OSRM response after guard waypoints inserted stays north of Lake Superior
        .mockResolvedValueOnce(
          makeOsrmResponse(
            [[-97.1384, 49.8951], [-89.25, 48.38], [-84.33, 46.51], [-79.3832, 43.6532]],
            [
              { distance: 700_000, duration: 25_000 },
              { distance: 700_000, duration: 25_000 },
              { distance: 800_000, duration: 28_000 },
            ],
          ),
        );

      const safe = await calculateRoute([wpg, toronto], { avoidBorders: true });
      expect(safe).not.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Second URL should have more than 2 semicolon-separated waypoints (guards injected)
      const secondUrl = String(fetchMock.mock.calls[1][0]);
      const wpPart = secondUrl.split('/driving/')[1].split('?')[0];
      expect(wpPart.split(';').length).toBeGreaterThan(2);
      // Returned geometry is the safe northern route, not the US-dipping one
      expect(safe!.fullGeometry.some(([lat]) => lat === 45.0)).toBe(false);
    });
  });

  describe('fetchAllRouteStrategies', () => {
    it('keeps canada-only iff fastest crosses the US border, and keeps scenic iff distance delta > 3%', async () => {
      const a = makeLoc('sa', 'StratOrigin', 49.8888, -97.1222);
      const b = makeLoc('sb', 'StratDest', 43.6511, -79.3811);

      fetchMock.mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('exclude=motorway')) {
          // Scenic: 10% longer (2,310 km) -> kept
          return makeOsrmResponse(
            [[-97.1222, 49.8888], [-89.25, 48.38], [-79.3811, 43.6511]],
            [{ distance: 2_310_000, duration: 85_000 }],
          );
        }
        const wpPart = url.split('/driving/')[1].split('?')[0];
        if (wpPart.split(';').length > 2) {
          // Guard-rerouted Canada-only route
          return makeOsrmResponse(
            [[-97.1222, 49.8888], [-89.25, 48.38], [-84.33, 46.51], [-79.3811, 43.6511]],
            [{ distance: 2_200_000, duration: 80_000 }],
          );
        }
        // Fastest route dips into the US (lat 45.0, lng -90.0)
        return makeOsrmResponse(
          [[-97.1222, 49.8888], [-90.0, 45.0], [-79.3811, 43.6511]],
          [{ distance: 2_100_000, duration: 75_000 }],
        );
      });

      const strategies = await fetchAllRouteStrategies([a, b], false);
      const ids = strategies.map(s => s.id);
      expect(ids).toContain('fastest');
      expect(ids).toContain('canada-only');
      expect(ids).toContain('scenic');
    });
  });
});
