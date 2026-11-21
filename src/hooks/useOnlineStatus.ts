'use client';

import { useSyncExternalStore } from 'react';

function subscribe(callback: () => void): () => void {
    if (typeof window === 'undefined') {
        return () => {};
    }
    window.addEventListener('online', callback);
    window.addEventListener('offline', callback);
    return () => {
        window.removeEventListener('online', callback);
        window.removeEventListener('offline', callback);
    };
}

function getSnapshot(): boolean {
    return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

function getServerSnapshot(): boolean {
    return true;
}

/**
 * Returns whether the browser currently reports network connectivity.
 * Uses `useSyncExternalStore` with an SSR-safe `true` server snapshot.
 */
export function useOnlineStatus(): boolean {
    return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
