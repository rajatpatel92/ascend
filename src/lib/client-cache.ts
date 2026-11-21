const CACHE_PREFIX = 'portfolio_cache_';
export const DEFAULT_CLIENT_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface CacheEntry<T> {
    timestamp: number;
    data: T;
    version: number;
}

export interface ClientCacheGetOptions {
    ttlMs?: number;
}

export interface ClientCacheResult<T> {
    data: T;
    timestamp: number;
    isStale: boolean;
}

export interface ClientCacheMetaOptions {
    ttlMs?: number;
    allowStale?: boolean;
    maxStaleMs?: number;
}

const CURRENT_VERSION = 2;

const PORTFOLIO_CACHE_PREFIXES = [
    'portfolio_summary_',
    'portfolio-history-',
    'comparison-',
    'evolution_',
    'analysis_',
    'owner_snapshot_',
];

const LEGACY_RAW_PREFIXES = [
    'portfolio_summary_',
    'analysis_',
];

function getStorageKeys(): string[] {
    if (typeof window === 'undefined') return [];
    try {
        const keys = new Set<string>(Object.keys(localStorage));
        if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key) keys.add(key);
            }
        }
        return Array.from(keys);
    } catch {
        return [];
    }
}

export const ClientCache = {
    getWithMeta: <T>(key: string, options?: ClientCacheMetaOptions): ClientCacheResult<T> | null => {
        if (typeof window === 'undefined') return null;
        try {
            const storageKey = CACHE_PREFIX + key;
            const item = localStorage.getItem(storageKey);
            if (!item) return null;

            let entry: CacheEntry<T>;
            try {
                entry = JSON.parse(item) as CacheEntry<T>;
            } catch (parseError) {
                try {
                    localStorage.removeItem(storageKey);
                } catch {
                    // Ignore storage removal errors
                }
                console.error('Cache Read Error', parseError);
                return null;
            }

            // Version and timestamp integrity check
            if (
                !entry ||
                typeof entry !== 'object' ||
                entry.version !== CURRENT_VERSION ||
                typeof entry.timestamp !== 'number' ||
                !Number.isFinite(entry.timestamp) ||
                entry.timestamp < 0
            ) {
                localStorage.removeItem(storageKey);
                return null;
            }

            const ttlMs = options?.ttlMs !== undefined ? options.ttlMs : DEFAULT_CLIENT_CACHE_TTL_MS;
            const ageMs = Date.now() - entry.timestamp;
            const validTtl = typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0;
            const isStale = !validTtl || ageMs > ttlMs;

            if (!isStale) {
                return {
                    data: entry.data,
                    timestamp: entry.timestamp,
                    isStale: false,
                };
            }

            if (options?.allowStale) {
                const maxStaleMs = options.maxStaleMs !== undefined ? options.maxStaleMs : DEFAULT_MAX_STALE_MS;
                if (
                    typeof maxStaleMs === 'number' &&
                    Number.isFinite(maxStaleMs) &&
                    maxStaleMs > 0 &&
                    ageMs <= maxStaleMs
                ) {
                    return {
                        data: entry.data,
                        timestamp: entry.timestamp,
                        isStale: true,
                    };
                }
            }

            localStorage.removeItem(storageKey);
            return null;
        } catch (e) {
            console.error('Cache Read Error', e);
            return null;
        }
    },

    get: <T>(key: string, ttlOrOptions?: number | ClientCacheGetOptions): T | null => {
        const requestedTtl =
            typeof ttlOrOptions === 'number'
                ? ttlOrOptions
                : ttlOrOptions && typeof ttlOrOptions === 'object'
                    ? ttlOrOptions.ttlMs
                    : undefined;
        const result = ClientCache.getWithMeta<T>(key, { ttlMs: requestedTtl, allowStale: false });
        return result ? result.data : null;
    },

    getStale: <T>(key: string, maxStaleMs?: number): ClientCacheResult<T> | null => {
        return ClientCache.getWithMeta<T>(key, { allowStale: true, maxStaleMs });
    },

    set: <T>(key: string, data: T): void => {
        if (typeof window === 'undefined') return;
        const entry: CacheEntry<T> = {
            timestamp: Date.now(),
            data,
            version: CURRENT_VERSION
        };
        try {
            localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
        } catch (e) {
            // Handle QuotaExceeded
            if (e instanceof DOMException && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
                console.warn('LocalStorage Quota Exceeded. Clearing old cache and retrying.');
                ClientCache.clear();
                try {
                    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
                } catch (retryError) {
                    console.error('Cache Write Error after clear', retryError);
                }
            } else {
                console.error('Cache Write Error', e);
            }
        }
    },

    generateKey: (base: string, params: Record<string, unknown>): string => {
        // Recursive stable stringify
        const stableStringify = (obj: unknown): string => {
            if (obj === null || typeof obj !== 'object') {
                return JSON.stringify(obj);
            }
            if (Array.isArray(obj)) {
                // Sort arrays primitives to ensure order independence for filters
                // For object arrays, simpler sort might be needed or just map-sort
                try {
                    const copy = [...obj].sort();
                    return '[' + copy.map(stableStringify).join(',') + ']';
                } catch {
                    return JSON.stringify(obj);
                }
            }
            // Sort object keys
            const record = obj as Record<string, unknown>;
            const keys = Object.keys(record).sort();
            const parts = keys.map(k => `${JSON.stringify(k)}:${stableStringify(record[k])}`);
            return '{' + parts.join(',') + '}';
        };

        const stableString = stableStringify(params);
        return `${base}_${btoa(stableString)}`;
    },

    invalidateByPrefix: (prefix: string): void => {
        if (typeof window === 'undefined' || !prefix) return;
        const fullPrefix = CACHE_PREFIX + prefix;
        try {
            for (const key of getStorageKeys()) {
                if (key.startsWith(fullPrefix)) {
                    localStorage.removeItem(key);
                }
            }
        } catch {
            // Ignore restricted storage errors
        }
    },

    clearPortfolioCaches: (): void => {
        if (typeof window === 'undefined') return;
        try {
            for (const key of getStorageKeys()) {
                if (PORTFOLIO_CACHE_PREFIXES.some(prefix => key.startsWith(CACHE_PREFIX + prefix))) {
                    localStorage.removeItem(key);
                } else if (LEGACY_RAW_PREFIXES.some(prefix => key.startsWith(prefix))) {
                    localStorage.removeItem(key);
                }
            }
        } catch {
            // Ignore restricted storage errors
        }
    },

    clear: (): void => {
        if (typeof window === 'undefined') return;
        try {
            for (const key of getStorageKeys()) {
                if (key.startsWith(CACHE_PREFIX)) {
                    localStorage.removeItem(key);
                }
            }
        } catch {
            // Ignore restricted storage errors
        }
    }
};
