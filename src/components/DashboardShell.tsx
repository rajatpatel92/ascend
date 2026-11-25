'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Sidebar from '@/components/Sidebar';
import MobileBottomNav from '@/components/MobileBottomNav';
import PullToRefreshIndicator from '@/components/PullToRefreshIndicator';
import OfflineBanner from '@/components/OfflineBanner';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { canUseQuickAdd } from '@/lib/mobile-nav';
import { emitLiveSyncEvent } from '@/lib/live-sync';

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

export default function DashboardShell({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const pathname = usePathname();
    const { data: session, status } = useSession();
    const user = session?.user as SessionUser | undefined;
    const role = user?.role ?? null;
    const canEdit = canUseQuickAdd(role);

    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [quickAddOpen, setQuickAddOpen] = useState(false);
    const mainRef = useRef<HTMLElement>(null);

    useEffect(() => {
        if (status !== 'authenticated') {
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
                setQuickAddOpen(true);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [status, canEdit, pathname]);

    const handlePullRefresh = useCallback(async () => {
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
    }, [canEdit]);

    const { pullDistance, state: pullState, feedbackMessage } = usePullToRefresh({
        containerRef: mainRef,
        enabled: !mobileDrawerOpen && !(canEdit && quickAddOpen),
        onRefresh: handlePullRefresh,
    });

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
                <OfflineBanner />
                {children}
            </main>
            <MobileBottomNav
                role={role}
                isDrawerOpen={mobileDrawerOpen}
                onOpenQuickAdd={() => {
                    setMobileDrawerOpen(false);
                    setQuickAddOpen(true);
                }}
                onToggleDrawer={() => setMobileDrawerOpen((prev) => !prev)}
            />
            {canEdit && quickAddOpen && (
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
