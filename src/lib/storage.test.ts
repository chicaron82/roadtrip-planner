import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import {
  getFavorites,
  toggleFavorite,
  getHistory,
  addToHistory,
  clearHistory,
  saveLastOrigin,
  getLastOrigin,
  saveSettingsDefaults,
  loadSettingsDefaults,
  clearSettingsDefaults,
  saveActiveSession,
  loadActiveSession,
  clearActiveSession,
  saveSessionPhase,
  loadSessionPhase,
  clearSessionPhase,
  getEntryPreference,
  saveEntryPreference,
} from './storage';
import { DEFAULT_SETTINGS } from '../stores/tripStore';
import type { Location, TripSummary } from '../types';

/**
 * Give the global no-op localStorage mock (src/test/setup.ts) a real in-memory
 * backing Map so round-trip persistence, capping, and clear assertions actually
 * verify storage reads/writes instead of passing vacuously against undefined.
 */
function useMemoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const ls = localStorage as unknown as Record<'getItem' | 'setItem' | 'removeItem' | 'clear', Mock>;
  ls.getItem.mockImplementation((k: string) => store.get(k) ?? null);
  ls.setItem.mockImplementation((k: string, v: string) => {
    store.set(k, String(v));
  });
  ls.removeItem.mockImplementation((k: string) => {
    store.delete(k);
  });
  ls.clear.mockImplementation(() => {
    store.clear();
  });
  return store;
}

const WINNIPEG: Location = { id: 'wpg', name: 'Winnipeg', lat: 49.8951, lng: -97.1384, type: 'origin' };
const GIMLI: Location = { id: 'gim', name: 'Gimli', lat: 50.6336, lng: -96.9903, type: 'destination' };

function makeSummary(distanceKm: number): TripSummary {
  return {
    totalDistanceKm: distanceKm,
    totalDurationMinutes: Math.round(distanceKm * 0.7),
    totalFuelLitres: 20,
    totalFuelCost: 30,
    gasStops: 0,
    costPerPerson: 30,
    drivingDays: 1,
    segments: [],
    fullGeometry: [],
  };
}

describe('storage', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = useMemoryStorage();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('toggles favorites on and off in real storage', () => {
    expect(getFavorites()).toEqual([]);

    toggleFavorite(WINNIPEG);
    // Positive control: verify the favorite is actually persisted before toggling off
    const saved = getFavorites();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'Winnipeg', isFavorite: true });

    toggleFavorite(WINNIPEG);
    expect(getFavorites()).toEqual([]);
  });

  it('caps trip history at 5 most recent snapshots and clears cleanly', () => {
    for (let i = 1; i <= 7; i++) {
      addToHistory(makeSummary(i * 100), [WINNIPEG, GIMLI], false, 0);
    }

    const hist = getHistory();
    expect(hist).toHaveLength(5);
    // Newest first (700 down to 300; 200 and 100 evicted)
    expect(hist.map(h => h.totalDistanceKm)).toEqual([700, 600, 500, 400, 300]);

    clearHistory();
    expect(getHistory()).toEqual([]);
  });

  it('persists valid last origin and rejects zero coordinates, unnamed locations, or corrupt JSON', () => {
    saveLastOrigin(WINNIPEG);
    expect(getLastOrigin()).toEqual(WINNIPEG);

    saveLastOrigin({ id: 'bad', name: 'Null Island', lat: 0, lng: -97.1, type: 'origin' });
    expect(getLastOrigin()).toBeNull();

    saveLastOrigin({ id: 'bad2', name: '', lat: 49.9, lng: -97.1, type: 'origin' });
    expect(getLastOrigin()).toBeNull();

    store.set('roadtrip_last_origin', '{not valid json');
    expect(getLastOrigin()).toBeNull();
  });

  it('saves only preference-level settings defaults (excluding trip-specific dates and budget totals)', () => {
    saveSettingsDefaults({
      ...DEFAULT_SETTINGS,
      units: 'imperial',
      gasPrice: 3.79,
      departureDate: '2026-08-01',
      returnDate: '2026-08-10',
      budget: { ...DEFAULT_SETTINGS.budget, total: 9999 },
    });

    const loaded = loadSettingsDefaults();
    // Positive control: preference fields saved
    expect(loaded.units).toBe('imperial');
    expect(loaded.gasPrice).toBe(3.79);
    // Trip-specific fields intentionally excluded
    expect(loaded.departureDate).toBeUndefined();
    expect(loaded.returnDate).toBeUndefined();
    expect(loaded.budget).toBeUndefined();

    clearSettingsDefaults();
    expect(loadSettingsDefaults()).toEqual({});
  });

  it('round-trips active session and rejects invalid versions, < 2 locations, or all-zero coords', () => {
    saveActiveSession([WINNIPEG, GIMLI], DEFAULT_SETTINGS);
    const loaded = loadActiveSession();
    expect(loaded).not.toBeNull();
    expect(loaded!.locations).toHaveLength(2);
    expect(loaded!.locations[0].name).toBe('Winnipeg');

    // Wrong schema version -> null
    const raw = JSON.parse(store.get('roadtrip_active_session')!);
    store.set('roadtrip_active_session', JSON.stringify({ ...raw, version: 999 }));
    expect(loadActiveSession()).toBeNull();

    // All-zero coordinates -> null
    saveActiveSession(
      [
        { id: 'z1', name: '', lat: 0, lng: 0, type: 'origin' },
        { id: 'z2', name: '', lat: 0, lng: 0, type: 'destination' },
      ],
      DEFAULT_SETTINGS,
    );
    expect(loadActiveSession()).toBeNull();

    // Re-save valid, assert present, then clear
    saveActiveSession([WINNIPEG, GIMLI], DEFAULT_SETTINGS);
    expect(loadActiveSession()).not.toBeNull();
    clearActiveSession();
    expect(loadActiveSession()).toBeNull();
  });

  it('persists session phase and validates entry preference values', () => {
    saveSessionPhase('voila');
    expect(loadSessionPhase()).toBe('voila');
    clearSessionPhase();
    expect(loadSessionPhase()).toBeNull();

    expect(getEntryPreference()).toBeNull();
    saveEntryPreference('classic');
    expect(getEntryPreference()).toBe('classic');
    saveEntryPreference('conversational');
    expect(getEntryPreference()).toBe('conversational');

    store.set('mee_entry_preference', 'bogus-value');
    expect(getEntryPreference()).toBeNull();
  });

  it('handles QuotaExceededError gracefully without throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ls = localStorage as unknown as Record<'setItem', Mock>;
    ls.setItem.mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    expect(() => toggleFavorite(WINNIPEG)).not.toThrow();
    expect(() => addToHistory(makeSummary(200), [WINNIPEG, GIMLI], false, 0)).not.toThrow();
    expect(() => saveLastOrigin(WINNIPEG)).not.toThrow();
    expect(() => saveSettingsDefaults(DEFAULT_SETTINGS)).not.toThrow();
    expect(() => saveActiveSession([WINNIPEG, GIMLI], DEFAULT_SETTINGS)).not.toThrow();
    expect(() => saveSessionPhase('voila')).not.toThrow();
    expect(() => saveEntryPreference('classic')).not.toThrow();
    expect(warnSpy).toHaveBeenCalled();
  });
});
