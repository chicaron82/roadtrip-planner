import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useMapInteractions } from './useMapInteractions';
import { DEFAULT_SETTINGS } from '../../stores/tripStore';
import type { Location } from '../../types';
import * as toast from '../../lib/toast';

describe('useMapInteractions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('falls back to a coordinate pin with a warning toast when reverse geocoding fails', async () => {
    let locs: Location[] = [
      { id: 'origin', name: '', lat: 0, lng: 0, type: 'origin' },
      { id: 'dest', name: '', lat: 0, lng: 0, type: 'destination' },
    ];
    const setLocations = vi.fn((updater: React.SetStateAction<Location[]>) => {
      locs = typeof updater === 'function' ? updater(locs) : updater;
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network timeout'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const toastSpy = vi.spyOn(toast, 'showToast').mockImplementation(() => '');

    const { result } = renderHook(() =>
      useMapInteractions({
        locations: locs,
        setLocations,
        routeSummary: null,
        feasibilitySummary: null,
        settings: DEFAULT_SETTINGS,
        addStop: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleMapClick(49.8951, -97.1384);
    });

    expect(locs[0].name).toBe('Location at 49.8951, -97.1384');
    expect(locs[0].lat).toBe(49.8951);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
  });

  it('passes noopener,noreferrer when opening Google Maps', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const locs: Location[] = [
      { id: 'origin', name: 'Winnipeg', lat: 49.8951, lng: -97.1384, type: 'origin' },
      { id: 'dest', name: 'Kenora', lat: 49.767, lng: -94.4894, type: 'destination' },
    ];

    const { result } = renderHook(() =>
      useMapInteractions({
        locations: locs,
        setLocations: vi.fn(),
        routeSummary: null,
        feasibilitySummary: null,
        settings: DEFAULT_SETTINGS,
        addStop: vi.fn(),
      }),
    );

    result.current.openInGoogleMaps();
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining('https://www.google.com/maps/dir/'),
      '_blank',
      'noopener,noreferrer',
    );
  });
});
