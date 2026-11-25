'use client';

import { useEffect, useRef } from 'react';
import { signOut, useSession } from 'next-auth/react';
import { usePathname } from 'next/navigation';
import {
    INACTIVITY_TIMEOUT_MS,
    LAST_ACTIVITY_STORAGE_KEY,
    REMEMBER_ME_STORAGE_KEY,
    broadcastAuthInvalidated,
    buildLoginUrl,
    clearSessionCaches,
    isInactivityExpired,
    parseLastActivityTimestamp,
    readLastActivity,
    recordLastActivity,
    shouldEnforceInactivity,
} from '@/lib/auth-session';

const ACTIVITY_WRITE_THROTTLE_MS = 5_000;

export default function InactivityManager() {
    const { status } = useSession();
    const pathname = usePathname();
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastWriteAtRef = useRef<number>(0);
    const loggingOutRef = useRef<boolean>(false);

    const isOnLoginPage = pathname === '/login' || Boolean(pathname?.startsWith('/login/'));

    useEffect(() => {
        if (isOnLoginPage || status === 'unauthenticated') {
            loggingOutRef.current = false;
        }
        if (isOnLoginPage) {
            return;
        }

        let rememberMeRaw: string | null = null;
        try {
            rememberMeRaw = localStorage.getItem(REMEMBER_ME_STORAGE_KEY);
        } catch {
            rememberMeRaw = null;
        }

        if (!shouldEnforceInactivity(status, rememberMeRaw)) {
            if (timerRef.current) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }
            return;
        }

        const performInactivityLogout = async () => {
            if (loggingOutRef.current) return;
            loggingOutRef.current = true;

            if (timerRef.current) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }

            const currentSearch = typeof window !== 'undefined' ? window.location.search : '';
            const currentTarget = pathname ? `${pathname}${currentSearch}` : null;

            try {
                clearSessionCaches();
                broadcastAuthInvalidated('inactivity');
                await signOut({ redirect: false });
            } catch {
                // Always redirect even if signOut request fails
            } finally {
                window.location.assign(buildLoginUrl('inactivity', currentTarget));
            }
        };

        const scheduleTimer = (delayMs: number) => {
            if (timerRef.current) {
                clearTimeout(timerRef.current);
            }
            timerRef.current = setTimeout(() => {
                void checkAndMaybeLogout();
            }, Math.max(250, delayMs));
        };

        const checkAndMaybeLogout = async (): Promise<boolean> => {
            let currentRemember: string | null = null;
            try {
                currentRemember = localStorage.getItem(REMEMBER_ME_STORAGE_KEY);
            } catch {
                currentRemember = null;
            }
            if (currentRemember === 'true') {
                return false;
            }

            const lastActivity = readLastActivity();
            const now = Date.now();
            if (isInactivityExpired(lastActivity, now, INACTIVITY_TIMEOUT_MS)) {
                await performInactivityLogout();
                return true;
            }

            const remainingMs =
                lastActivity !== null
                    ? Math.max(250, INACTIVITY_TIMEOUT_MS - (now - lastActivity))
                    : INACTIVITY_TIMEOUT_MS;
            scheduleTimer(remainingMs);
            return false;
        };

        const handleUserActivity = () => {
            if (loggingOutRef.current) return;
            const now = Date.now();
            if (now - lastWriteAtRef.current >= ACTIVITY_WRITE_THROTTLE_MS) {
                lastWriteAtRef.current = now;
                recordLastActivity(now);
            }
            scheduleTimer(INACTIVITY_TIMEOUT_MS);
        };

        const handleResumeCheck = () => {
            if (document.visibilityState && document.visibilityState !== 'visible') {
                return;
            }
            void checkAndMaybeLogout();
        };

        const handleStorage = (e: StorageEvent) => {
            if (e.key === REMEMBER_ME_STORAGE_KEY && e.newValue === 'true') {
                if (timerRef.current) {
                    clearTimeout(timerRef.current);
                    timerRef.current = null;
                }
                return;
            }
            if (e.key === LAST_ACTIVITY_STORAGE_KEY) {
                const updatedTs = parseLastActivityTimestamp(e.newValue);
                if (updatedTs !== null) {
                    const remaining = Math.max(250, INACTIVITY_TIMEOUT_MS - (Date.now() - updatedTs));
                    scheduleTimer(remaining);
                }
            }
        };

        // Initialize or validate existing activity timestamp on authenticated mount
        const initialLastActivity = readLastActivity();
        const now = Date.now();
        if (isInactivityExpired(initialLastActivity, now, INACTIVITY_TIMEOUT_MS)) {
            void performInactivityLogout();
            return;
        }
        if (initialLastActivity === null) {
            lastWriteAtRef.current = now;
            recordLastActivity(now);
            scheduleTimer(INACTIVITY_TIMEOUT_MS);
        } else {
            lastWriteAtRef.current = initialLastActivity;
            scheduleTimer(Math.max(250, INACTIVITY_TIMEOUT_MS - (now - initialLastActivity)));
        }

        const activityEvents = ['mousedown', 'keydown', 'scroll', 'touchstart', 'pointerdown'] as const;
        activityEvents.forEach((eventName) => {
            window.addEventListener(eventName, handleUserActivity, { capture: true, passive: true });
        });
        document.addEventListener('visibilitychange', handleResumeCheck);
        window.addEventListener('focus', handleResumeCheck);
        window.addEventListener('pageshow', handleResumeCheck);
        window.addEventListener('storage', handleStorage);

        return () => {
            if (timerRef.current) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }
            activityEvents.forEach((eventName) => {
                window.removeEventListener(eventName, handleUserActivity, { capture: true });
            });
            document.removeEventListener('visibilitychange', handleResumeCheck);
            window.removeEventListener('focus', handleResumeCheck);
            window.removeEventListener('pageshow', handleResumeCheck);
            window.removeEventListener('storage', handleStorage);
        };
    }, [status, isOnLoginPage, pathname]);

    return null;
}
