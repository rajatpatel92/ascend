import { ClientCache } from './client-cache.ts';
import { invalidateCurrencyCache } from './currencyCache.ts';

export const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const REMEMBER_ME_STORAGE_KEY = 'rememberMe';
export const LAST_ACTIVITY_STORAGE_KEY = 'ascend_last_activity_at';
export const AUTH_LOGOUT_EVENT_KEY = 'ascend_auth_logout_event';
const AUTH_CHANNEL_NAME = 'ascend_auth_events';

export type AuthLogoutReason = 'inactivity' | 'expired' | 'unauthorized' | 'signed_out';

export interface AuthReasonCopy {
    title: string;
    message: string;
    tone: 'warning' | 'danger' | 'info';
}

interface AuthInvalidatedEvent {
    id: string;
    sourceId: string;
    reason: AuthLogoutReason;
    timestamp: number;
}

const VALID_REASONS = new Set<AuthLogoutReason>([
    'inactivity',
    'expired',
    'unauthorized',
    'signed_out',
]);

const SESSION_COOKIE_BASES = [
    'authjs.session-token',
    '__Secure-authjs.session-token',
    'next-auth.session-token',
    '__Secure-next-auth.session-token',
];

const TAB_ID = `auth_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
const MAX_SEEN_IDS = 100;
const seenEventIds: string[] = [];
const seenEventSet = new Set<string>();
const listeners = new Set<(reason: AuthLogoutReason) => void>();

let authChannel: BroadcastChannel | null = null;
let transportInitialized = false;

export function normalizeAuthReason(raw: string | null | undefined): AuthLogoutReason | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim().toLowerCase() as AuthLogoutReason;
    return VALID_REASONS.has(trimmed) ? trimmed : null;
}

export function getAuthReasonMessage(reason: AuthLogoutReason | null | undefined): AuthReasonCopy | null {
    switch (reason) {
        case 'inactivity':
            return {
                title: 'Logged Out Due to Inactivity',
                message: 'Your session timed out after 30 minutes of inactivity. Please sign in again to continue.',
                tone: 'warning',
            };
        case 'expired':
            return {
                title: 'Session Expired',
                message: 'Your login session has expired or is no longer valid. Please sign in again.',
                tone: 'warning',
            };
        case 'unauthorized':
            return {
                title: 'Not Logged In',
                message: 'Authentication is required to access Ascend. Please sign in to continue.',
                tone: 'danger',
            };
        case 'signed_out':
            return {
                title: 'Signed Out',
                message: 'You have been signed out of your account.',
                tone: 'info',
            };
        default:
            return null;
    }
}

export function sanitizeRelativeCallbackPath(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/')) return null;
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.includes('\\')) {
        return null;
    }
    const pathnameOnly = trimmed.split('?')[0]?.split('#')[0] || '/';
    if (pathnameOnly === '/login' || pathnameOnly.startsWith('/login/') || pathnameOnly === '/') {
        return null;
    }
    return trimmed;
}

export function buildLoginUrl(reason?: AuthLogoutReason | null, callbackUrl?: string | null): string {
    const params = new URLSearchParams();
    if (reason) {
        params.set('reason', reason);
    }
    const safeCallback = sanitizeRelativeCallbackPath(callbackUrl);
    if (safeCallback) {
        params.set('callbackUrl', safeCallback);
    }
    const qs = params.toString();
    return qs ? `/login?${qs}` : '/login';
}

export function parseLastActivityTimestamp(raw: string | null | undefined): number | null {
    if (!raw || typeof raw !== 'string') return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
}

export function isInactivityExpired(
    lastActivityAt: number | null,
    now: number = Date.now(),
    timeoutMs: number = INACTIVITY_TIMEOUT_MS
): boolean {
    if (lastActivityAt === null || !Number.isFinite(lastActivityAt) || !Number.isFinite(now)) {
        return false;
    }
    return now - lastActivityAt >= timeoutMs;
}

export function shouldEnforceInactivity(status: string, rememberMeRaw: string | null | undefined): boolean {
    return status === 'authenticated' && rememberMeRaw !== 'true';
}

export function hasSessionCookieName(cookieNames: Iterable<string>): boolean {
    for (const name of cookieNames) {
        for (const base of SESSION_COOKIE_BASES) {
            if (name === base || name.startsWith(`${base}.`)) {
                return true;
            }
        }
    }
    return false;
}

export function readLastActivity(): number | null {
    if (typeof window === 'undefined') return null;
    try {
        return parseLastActivityTimestamp(localStorage.getItem(LAST_ACTIVITY_STORAGE_KEY));
    } catch {
        return null;
    }
}

export function recordLastActivity(now: number = Date.now()): void {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(LAST_ACTIVITY_STORAGE_KEY, String(now));
    } catch {
        // Ignore restricted storage environments
    }
}

export function clearLastActivity(): void {
    if (typeof window === 'undefined') return;
    try {
        localStorage.removeItem(LAST_ACTIVITY_STORAGE_KEY);
    } catch {
        // Ignore restricted storage environments
    }
}

export function clearSessionCaches(): void {
    ClientCache.clearPortfolioCaches();
    invalidateCurrencyCache();
    clearLastActivity();
}

function recordSeenEvent(id: string): boolean {
    if (seenEventSet.has(id)) return false;
    seenEventSet.add(id);
    seenEventIds.push(id);
    if (seenEventIds.length > MAX_SEEN_IDS) {
        const evicted = seenEventIds.shift();
        if (evicted) seenEventSet.delete(evicted);
    }
    return true;
}

function notifyAuthListeners(reason: AuthLogoutReason): void {
    for (const listener of Array.from(listeners)) {
        try {
            listener(reason);
        } catch (err) {
            console.error('[AuthSession] Listener failed:', err);
        }
    }
}

function handleIncomingAuthEvent(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const candidate = raw as Partial<AuthInvalidatedEvent>;
    if (
        typeof candidate.id !== 'string' ||
        typeof candidate.sourceId !== 'string' ||
        typeof candidate.reason !== 'string'
    ) {
        return;
    }
    if (candidate.sourceId === TAB_ID) return;
    if (!recordSeenEvent(candidate.id)) return;

    const reason = normalizeAuthReason(candidate.reason) ?? 'expired';
    clearSessionCaches();
    notifyAuthListeners(reason);
}

function handleStorageEvent(e: StorageEvent): void {
    if (e.key !== AUTH_LOGOUT_EVENT_KEY || !e.newValue) return;
    try {
        handleIncomingAuthEvent(JSON.parse(e.newValue));
    } catch {
        // Ignore malformed storage payload
    }
}

function ensureAuthTransportInitialized(): void {
    if (transportInitialized || typeof window === 'undefined') return;
    transportInitialized = true;

    if (typeof BroadcastChannel !== 'undefined') {
        try {
            authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
            authChannel.onmessage = (msg: MessageEvent) => {
                handleIncomingAuthEvent(msg.data);
            };
        } catch {
            authChannel = null;
        }
    }

    if (typeof window.addEventListener === 'function') {
        window.addEventListener('storage', handleStorageEvent);
    }
}

export function broadcastAuthInvalidated(reason: AuthLogoutReason): void {
    ensureAuthTransportInitialized();

    const event: AuthInvalidatedEvent = {
        id: `${TAB_ID}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        sourceId: TAB_ID,
        reason,
        timestamp: Date.now(),
    };

    recordSeenEvent(event.id);
    notifyAuthListeners(reason);

    if (typeof window !== 'undefined') {
        if (authChannel) {
            try {
                authChannel.postMessage(event);
            } catch {
                // Fallback handled via storage event below
            }
        }
        try {
            localStorage.setItem(AUTH_LOGOUT_EVENT_KEY, JSON.stringify(event));
        } catch {
            // Ignore private-mode or storage quota errors
        }
    }
}

export function subscribeAuthInvalidated(listener: (reason: AuthLogoutReason) => void): () => void {
    ensureAuthTransportInitialized();
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
