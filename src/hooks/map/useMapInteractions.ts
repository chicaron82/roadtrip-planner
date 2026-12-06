import { useMemo, useCallback } from 'react';
import type { Location, TripSettings, POI, RouteSegment } from '../../types';
import { analyzeFeasibility, type FeasibilityStatus } from '../../lib/feasibility';
import { showToast } from '../../lib/toast';
import { NOMINATIM_BASE_URL } from '../../lib/constants';
import type { FeasibilitySummary, MapInteractionRouteSummary } from '../../lib/trip-summary-slices';

interface UseMapInteractionsOptions {
  locations: Location[];
  setLocations: React.Dispatch<React.SetStateAction<Location[]>>;
  routeSummary: MapInteractionRouteSummary | null;
  feasibilitySummary: FeasibilitySummary | null;
  settings: TripSettings;
  addStop: (poi: POI, segments: RouteSegment[], afterSegmentIndex?: number) => void;
}

interface UseMapInteractionsReturn {
  validRouteGeometry: [number, number][] | null;
  routeFeasibilityStatus: FeasibilityStatus | null;
  mapDayOptions: { dayNumber: number; label: string; segmentIndex: number }[] | undefined;
  handleMapClick: (lat: number, lng: number) => Promise<void>;
  handleAddPOIFromMap: (poi: POI, afterSegmentIndex?: number) => void;
  openInGoogleMaps: () => void;
  copyShareLink: (shareUrl: string | null) => Promise<void>;
}

export function useMapInteractions({
  locations,
  setLocations,
  routeSummary,
  feasibilitySummary,
  settings,
  addStop,
}: UseMapInteractionsOptions): UseMapInteractionsReturn {
  const validRouteGeometry = useMemo(() => {
    const geometry = routeSummary?.fullGeometry;
    if (!geometry) return null;
    const filtered = geometry.filter(coord =>
      coord && Array.isArray(coord) && coord.length === 2 &&
      typeof coord[0] === 'number' && typeof coord[1] === 'number' &&
      !isNaN(coord[0]) && !isNaN(coord[1]) && !(coord[0] === 0 && coord[1] === 0)
    );
    return filtered.length >= 2 ? filtered as [number, number][] : null;
  }, [routeSummary]);

  const routeFeasibilityStatus = useMemo(
    () => feasibilitySummary ? analyzeFeasibility(feasibilitySummary, settings).status : null,
    [feasibilitySummary, settings],
  );

  const mapDayOptions = useMemo(() => {
    if (!routeSummary?.days || routeSummary.days.length <= 1) return undefined;
    return routeSummary.days.map(day => ({
      dayNumber: day.dayNumber,
      label: `Day ${day.dayNumber} — ${day.route}`,
      segmentIndex: day.segmentIndices[day.segmentIndices.length - 1] ?? 0,
    }));
  }, [routeSummary]);

  const handleMapClick = useCallback(async (lat: number, lng: number) => {
    const fallbackName = `Location at ${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    let name = fallbackName;
    try {
      const response = await fetch(
        `${NOMINATIM_BASE_URL}/reverse?format=json&lat=${lat}&lon=${lng}`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (response.ok) {
        const data = await response.json();
        if (data?.display_name) name = data.display_name;
      } else {
        showToast({ message: 'Could not look up place name — pinned by coordinates.', type: 'warning', duration: 3500 });
      }
    } catch (err) {
      console.error('Failed to reverse geocode:', err);
      showToast({ message: 'Could not look up place name — pinned by coordinates.', type: 'warning', duration: 3500 });
    }

    const originEmpty = !locations[0]?.name || locations[0].lat === 0;
    const destEmpty =
      !locations[locations.length - 1]?.name || locations[locations.length - 1].lat === 0;

    if (originEmpty) {
      setLocations(prev => prev.map((loc, i) => (i === 0 ? { ...loc, name, lat, lng } : loc)));
    } else if (destEmpty) {
      setLocations(prev =>
        prev.map((loc, i) => (i === prev.length - 1 ? { ...loc, name, lat, lng } : loc))
      );
    } else {
      const newWaypoint: Location = {
        id: `waypoint-${Date.now()}`,
        name,
        lat,
        lng,
        type: 'waypoint',
      };
      setLocations(prev => [...prev.slice(0, -1), newWaypoint, prev[prev.length - 1]]);
    }
  }, [locations, setLocations]);

  const handleAddPOIFromMap = useCallback((poi: POI, afterSegmentIndex?: number) => {
    if (!routeSummary) return;
    addStop(poi, routeSummary.segments, afterSegmentIndex);
  }, [addStop, routeSummary]);

  const openInGoogleMaps = useCallback(() => {
    const validLocations = locations.filter(loc => loc.lat !== 0 && loc.lng !== 0);
    if (validLocations.length < 2) return;
    const locStr = (loc: Location) => encodeURIComponent(loc.address || loc.name);
    const origin = validLocations[0];
    const destination = validLocations[validLocations.length - 1];
    const waypoints = validLocations.slice(1, -1).map(locStr).join('|');
    let url = `https://www.google.com/maps/dir/?api=1&origin=${locStr(origin)}&destination=${locStr(destination)}`;
    if (waypoints) url += `&waypoints=${waypoints}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [locations]);

  const copyShareLink = useCallback(async (shareUrl: string | null) => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast({ message: 'Link copied — send it.', type: 'success' });
    } catch {
      showToast({ message: 'Could not copy link.', type: 'error' });
    }
  }, []);

  return {
    validRouteGeometry,
    routeFeasibilityStatus,
    mapDayOptions,
    handleMapClick,
    handleAddPOIFromMap,
    openInGoogleMaps,
    copyShareLink,
  };
}
