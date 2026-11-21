'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCurrency } from '@/context/CurrencyContext';
import { useLiveSync } from '@/hooks/useLiveSync';
import { ClientCache } from '@/lib/client-cache';
import {
    OWNER_SNAPSHOT_RANGES,
    parseSnapshotRange,
    type OwnerSnapshotRange,
    type OwnerSnapshotResponse,
} from '@/lib/owner-snapshot';

const RANGE_STORAGE_KEY = 'ascend_sidebar_snapshot_range';
const COLLAPSED_STORAGE_KEY = 'ascend_sidebar_owners_collapsed';

interface SnapshotPrefsState {
    range: OwnerSnapshotRange;
    ownersCollapsed: boolean;
    prefsLoaded: boolean;
}

const SERVER_PREFS_SNAPSHOT: SnapshotPrefsState = {
    range: '1D',
    ownersCollapsed: false,
    prefsLoaded: false,
};

let prefsState: SnapshotPrefsState = SERVER_PREFS_SNAPSHOT;
let prefsHydrationStarted = false;
const prefsListeners = new Set<() => void>();

// Shared module-level request deduplication across all mounted instances (Sidebar + Mobile Strip)
const inFlightRequests = new Map<string, Promise<OwnerSnapshotResponse>>();
let syncEpoch = 0;
let lastSyncEventId: string | null = null;
let lastEpochBumpAt = 0;

function subscribePrefs(listener: () => void): () => void {
    prefsListeners.add(listener);
    return () => {
        prefsListeners.delete(listener);
    };
}

function getPrefsSnapshot(): SnapshotPrefsState {
    return prefsState;
}

function getPrefsServerSnapshot(): SnapshotPrefsState {
    return SERVER_PREFS_SNAPSHOT;
}

function emitPrefs(patch: Partial<SnapshotPrefsState>): void {
    prefsState = { ...prefsState, ...patch };
    for (const listener of Array.from(prefsListeners)) {
        listener();
    }
}

function ensurePrefsHydrated(): void {
    if (prefsHydrationStarted || prefsState.prefsLoaded || typeof window === 'undefined') {
        return;
    }
    prefsHydrationStarted = true;

    Promise.resolve().then(() => {
        let nextRange: OwnerSnapshotRange = prefsState.range;
        let nextCollapsed = prefsState.ownersCollapsed;

        try {
            const savedRange = localStorage.getItem(RANGE_STORAGE_KEY);
            if (savedRange) {
                nextRange = parseSnapshotRange(savedRange);
            }
            const savedCollapsed = localStorage.getItem(COLLAPSED_STORAGE_KEY);
            if (savedCollapsed === 'true') {
                nextCollapsed = true;
            }
        } catch {
            // Ignore localStorage restrictions
        }

        emitPrefs({
            range: nextRange,
            ownersCollapsed: nextCollapsed,
            prefsLoaded: true,
        });
    });
}

function bumpSyncEpoch(eventId?: string): void {
    if (eventId && eventId === lastSyncEventId) {
        return;
    }
    const now = Date.now();
    if (!eventId && now - lastEpochBumpAt < 500) {
        return;
    }
    lastSyncEventId = eventId ?? null;
    lastEpochBumpAt = now;
    syncEpoch += 1;
    inFlightRequests.clear();
}

function fetchSharedOwnerSnapshot(
    range: OwnerSnapshotRange,
    currency: string
): Promise<OwnerSnapshotResponse> {
    const viewKey = `${range}:${currency}`;
    const existing = inFlightRequests.get(viewKey);
    if (existing) {
        return existing;
    }

    const capturedEpoch = syncEpoch;
    const cacheKey = ClientCache.generateKey('owner_snapshot', { range, currency });

    const promise = fetch(
        `/api/portfolio/owner-snapshot?range=${encodeURIComponent(range)}&currency=${encodeURIComponent(currency)}`,
        { cache: 'no-store' }
    )
        .then(async (res) => {
            if (!res.ok) {
                throw new Error(`Snapshot fetch failed (${res.status})`);
            }
            const payload = (await res.json()) as OwnerSnapshotResponse;
            if (syncEpoch === capturedEpoch) {
                ClientCache.set(cacheKey, payload);
            }
            return payload;
        })
        .finally(() => {
            if (inFlightRequests.get(viewKey) === promise) {
                inFlightRequests.delete(viewKey);
            }
        });

    inFlightRequests.set(viewKey, promise);
    return promise;
}

export interface UseOwnerSnapshotResult {
    range: OwnerSnapshotRange;
    setRange: (nextRange: OwnerSnapshotRange) => void;
    cycleRange: () => void;
    ownersCollapsed: boolean;
    toggleOwnersCollapse: () => void;
    data: OwnerSnapshotResponse | null;
    loading: boolean;
}

export function useOwnerSnapshot(): UseOwnerSnapshotResult {
    const { currency } = useCurrency();
    const { range, ownersCollapsed, prefsLoaded } = useSyncExternalStore(
        subscribePrefs,
        getPrefsSnapshot,
        getPrefsServerSnapshot
    );

    const activeViewKey = `${range}:${currency}`;
    const [snapshotState, setSnapshotState] = useState<{
        viewKey: string;
        payload: OwnerSnapshotResponse;
    } | null>(null);
    const [settledViewKey, setSettledViewKey] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [syncTick, setSyncTick] = useState(0);
    const loadedViewKeyRef = useRef<string | null>(null);

    useLiveSync({
        enabled: prefsLoaded,
        onSync: (_reason, event) => {
            bumpSyncEpoch(event?.id);
            setSyncTick((t) => t + 1);
        },
    });

    useEffect(() => {
        ensurePrefsHydrated();
    }, []);

    useEffect(() => {
        if (!prefsLoaded) return;

        let active = true;
        const viewKey = `${range}:${currency}`;
        const cacheKey = ClientCache.generateKey('owner_snapshot', { range, currency });
        const isBackground = loadedViewKeyRef.current === viewKey;

        Promise.resolve().then(() => {
            if (!active) return;

            const rawCached = ClientCache.getWithMeta<OwnerSnapshotResponse>(cacheKey, { allowStale: true });
            const validCached =
                rawCached &&
                rawCached.data &&
                typeof rawCached.data === 'object' &&
                !('error' in rawCached.data) &&
                Array.isArray(rawCached.data.owners)
                    ? rawCached
                    : null;
            const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

            if (validCached && !validCached.isStale) {
                setSnapshotState({ viewKey, payload: validCached.data });
                setSettledViewKey(viewKey);
                setLoading(false);
            } else if (!isBackground && !isOffline) {
                setLoading(true);
            }

            if (isOffline) {
                if (validCached) {
                    setSnapshotState({ viewKey, payload: validCached.data });
                }
                setSettledViewKey(viewKey);
                setLoading(false);
                return;
            }

            fetchSharedOwnerSnapshot(range, currency)
                .then((payload) => {
                    if (!active) return;
                    loadedViewKeyRef.current = viewKey;
                    setSnapshotState({ viewKey, payload });
                    setSettledViewKey(viewKey);
                    setLoading(false);
                })
                .catch(() => {
                    if (!active) return;
                    if (validCached && loadedViewKeyRef.current !== viewKey) {
                        setSnapshotState({ viewKey, payload: validCached.data });
                    }
                    setSettledViewKey(viewKey);
                    setLoading(false);
                });
        });

        return () => {
            active = false;
        };
    }, [prefsLoaded, range, currency, syncTick]);

    const setRange = useCallback((nextRange: OwnerSnapshotRange) => {
        try {
            localStorage.setItem(RANGE_STORAGE_KEY, nextRange);
        } catch {
            // Ignore localStorage restrictions
        }
        emitPrefs({ range: nextRange });
    }, []);

    const cycleRange = useCallback(() => {
        const currentIdx = OWNER_SNAPSHOT_RANGES.indexOf(prefsState.range);
        const nextRange = OWNER_SNAPSHOT_RANGES[(currentIdx + 1) % OWNER_SNAPSHOT_RANGES.length];
        setRange(nextRange);
    }, [setRange]);

    const toggleOwnersCollapse = useCallback(() => {
        const next = !prefsState.ownersCollapsed;
        try {
            localStorage.setItem(COLLAPSED_STORAGE_KEY, String(next));
        } catch {
            // Ignore localStorage restrictions
        }
        emitPrefs({ ownersCollapsed: next });
    }, []);

    const effectiveLoading = !prefsLoaded || loading || settledViewKey !== activeViewKey;

    return {
        range,
        setRange,
        cycleRange,
        ownersCollapsed,
        toggleOwnersCollapse,
        data: snapshotState && snapshotState.viewKey === activeViewKey ? snapshotState.payload : null,
        loading: effectiveLoading,
    };
}
