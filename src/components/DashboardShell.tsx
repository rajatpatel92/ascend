'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Sidebar from '@/components/Sidebar';
import MobileBottomNav from '@/components/MobileBottomNav';
import PullToRefreshIndicator from '@/components/PullToRefreshIndicator';
import OfflineBanner from '@/components/OfflineBanner';
import DemoBanner from '@/components/DemoBanner';
import UnauthorizedGate from '@/components/UnauthorizedGate';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { canUseQuickAdd } from '@/lib/mobile-nav';
import { emitLiveSyncEvent } from '@/lib/live-sync';
import {
    broadcastAuthInvalidated,
    clearSessionCaches,
    subscribeAuthInvalidated,
    type AuthLogoutReason,
} from '@/lib/auth-session';

const ActivityFormModal = dynamic(() => import('@/components/ActivityFormModal'), {
    ssr: false,
});

interface SessionUser {
    role?: string | null;
}

interface MarketRefreshPayload {
    error?: string;
    message?: string;
    skippedReason?: string;
    cooldownRemainingMs?: number;
    syncStatus?: {
        marketDataVersion?: number;
    };
}

interface DashboardShellProps {
    children: React.ReactNode;
    initialAuthenticated?: boolean;
    demoMode?: boolean;
    demoWebsiteUrl?: string;
}

export default function DashboardShell({
    children,
    initialAuthenticated = false,
    demoMode = false,
    demoWebsiteUrl = 'https://ascend.air0.net',
}: Readonly<DashboardShellProps>) {
    const pathname = usePathname();
    const { data: session, status, update } = useSession();
    const user = session?.user as SessionUser | undefined;
    const role = user?.role ?? null;
    const canEdit = canUseQuickAdd(role);

    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [quickAddOpen, setQuickAddOpen] = useState(false);
    const [quickAddMounted, setQuickAddMounted] = useState(false);
    const [invalidatedReason, setInvalidatedReason] = useState<AuthLogoutReason | null>(null);
    const mainRef = useRef<HTMLElement>(null);
    const wasAuthenticatedRef = useRef(initialAuthenticated);
    const verifyingSessionRef = useRef(false);
    const lastSessionVerifyAtRef = useRef(0);

    const isAuthenticated =
        invalidatedReason === null &&
        (status === 'authenticated' || (status === 'loading' && initialAuthenticated));

    useEffect(() => {
        if (status === 'authenticated') {
            wasAuthenticatedRef.current = true;
        }
    }, [status]);

    useEffect(() => {
        return subscribeAuthInvalidated((reason) => {
            clearSessionCaches();
            setInvalidatedReason(reason);
        });
    }, []);

    // Verify session when any dashboard API call returns 401 Unauthorized
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
            return;
        }

        const originalFetch = window.fetch;

        const verifySessionAfter401 = async () => {
            const now = Date.now();
            if (verifyingSessionRef.current || now - lastSessionVerifyAtRef.current < 2000) {
                return;
            }
            verifyingSessionRef.current = true;
            lastSessionVerifyAtRef.current = now;

            try {
                const res = await originalFetch.call(window, '/api/auth/session', { cache: 'no-store' });
                if (!res.ok) return;
                const payload = (await res.json().catch(() => null)) as { user?: unknown } | null;
                if (!payload?.user) {
                    clearSessionCaches();
                    broadcastAuthInvalidated('expired');
                    await update();
                }
            } catch {
                // Ignore transient network errors
            } finally {
                verifyingSessionRef.current = false;
            }
        };

        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const response = await originalFetch.apply(window, args);
            if (response.status === 401) {
                const rawUrl =
                    typeof args[0] === 'string'
                        ? args[0]
                        : args[0] instanceof Request
                          ? args[0].url
                          : args[0] instanceof URL
                            ? args[0].toString()
                            : '';

                if (rawUrl) {
                    try {
                        const parsed = new URL(rawUrl, window.location.origin);
                        if (
                            parsed.origin === window.location.origin &&
                            parsed.pathname.startsWith('/api/') &&
                            !parsed.pathname.startsWith('/api/auth/')
                        ) {
                            void verifySessionAfter401();
                        }
                    } catch {
                        // Ignore invalid URLs
                    }
                }
            }
            return response;
        };

        return () => {
            window.fetch = originalFetch;
        };
    }, [update]);

    useEffect(() => {
        if (status !== 'authenticated' || invalidatedReason !== null) {
            return;
        }

        const params = new URLSearchParams(window.location.search);
        if (params.get('quickAdd') !== '1') {
            return;
        }

        let cancelled = false;
        Promise.resolve().then(() => {
            if (cancelled) {
                return;
            }

            const currentParams = new URLSearchParams(window.location.search);
            if (currentParams.get('quickAdd') !== '1') {
                return;
            }

            const nextUrl = new URL(window.location.href);
            nextUrl.searchParams.delete('quickAdd');
            const cleanedUrl = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
            window.history.replaceState(window.history.state, '', cleanedUrl);

            if (canEdit) {
                setQuickAddMounted(true);
                setQuickAddOpen(true);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [status, invalidatedReason, canEdit, pathname]);

    const handlePullRefresh = useCallback(async () => {
        if (!isAuthenticated) {
            return 'Not logged in';
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            return 'Offline — unable to refresh';
        }

        if (!canEdit) {
            try {
                const statusRes = await fetch('/api/market-data/status', { cache: 'no-store' });
                if (!statusRes.ok) {
                    return 'Refresh failed';
                }
                emitLiveSyncEvent('PORTFOLIO_UPDATED', { reason: 'pull-to-refresh' });
                return;
            } catch {
                return 'Refresh failed';
            }
        }

        try {
            const res = await fetch('/api/market-data/refresh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ scope: 'portfolio', mode: 'price' }),
            });

            const payload = (await res.json().catch(() => null)) as MarketRefreshPayload | null;

            if (!res.ok) {
                return payload?.error || payload?.message || 'Refresh failed';
            }

            if (payload?.skippedReason === 'cooldown') {
                const secs = Math.max(1, Math.ceil((payload.cooldownRemainingMs || 15000) / 1000));
                return `On cooldown (${secs}s)`;
            }

            emitLiveSyncEvent('MARKET_SYNCED', {
                version: payload?.syncStatus?.marketDataVersion,
                reason: 'pull-to-refresh',
            });
        } catch {
            return 'Refresh failed';
        }
    }, [isAuthenticated, canEdit]);

    const { pullDistance, state: pullState, feedbackMessage } = usePullToRefresh({
        containerRef: mainRef,
        enabled: isAuthenticated && !mobileDrawerOpen && !(canEdit && quickAddOpen),
        onRefresh: handlePullRefresh,
    });

    if (invalidatedReason !== null || status === 'unauthenticated') {
        const fallbackReason: AuthLogoutReason =
            invalidatedReason ?? (wasAuthenticatedRef.current ? 'expired' : 'unauthorized');
        return <UnauthorizedGate reason={fallbackReason} />;
    }

    if (status === 'loading' && !initialAuthenticated) {
        return (
            <div
                style={{
                    minHeight: '100vh',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: 'var(--background)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.9375rem',
                }}
                role="status"
                aria-live="polite"
            >
                Verifying session…
            </div>
        );
    }

    return (
        <div className="app-container">
            <Sidebar
                mobileOpen={mobileDrawerOpen}
                onMobileOpenChange={setMobileDrawerOpen}
                hideMobileToggle
            />
            <main ref={mainRef} className="main-content">
                <PullToRefreshIndicator
                    pullDistance={pullDistance}
                    state={pullState}
                    feedbackMessage={feedbackMessage}
                />
                <DemoBanner enabled={demoMode} websiteUrl={demoWebsiteUrl} />
                <OfflineBanner />
                {children}
            </main>
            <MobileBottomNav
                role={role}
                isDrawerOpen={mobileDrawerOpen}
                onOpenQuickAdd={() => {
                    setMobileDrawerOpen(false);
                    setQuickAddMounted(true);
                    setQuickAddOpen(true);
                }}
                onToggleDrawer={() => setMobileDrawerOpen((prev) => !prev)}
            />
            {canEdit && quickAddMounted && (
                <ActivityFormModal
                    isOpen={quickAddOpen}
                    onClose={() => setQuickAddOpen(false)}
                    onSuccess={() => {
                        setQuickAddOpen(false);
                        emitLiveSyncEvent('ACTIVITIES_CHANGED', { reason: 'mobile-quick-add' });
                    }}
                />
            )}
        </div>
    );
}
