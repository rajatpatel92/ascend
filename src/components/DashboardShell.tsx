'use client';

import { useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import Sidebar from '@/components/Sidebar';
import MobileBottomNav from '@/components/MobileBottomNav';
import ActivityFormModal from '@/components/ActivityFormModal';
import { canUseQuickAdd } from '@/lib/mobile-nav';
import { emitLiveSyncEvent } from '@/lib/live-sync';

interface SessionUser {
    role?: string | null;
}

export default function DashboardShell({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const { data: session, status } = useSession();
    const user = session?.user as SessionUser | undefined;
    const role = user?.role ?? null;
    const canEdit = canUseQuickAdd(role);

    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [quickAddOpen, setQuickAddOpen] = useState(false);
    const mainRef = useRef<HTMLElement>(null);
    const handledQuickAddRef = useRef(false);

    useEffect(() => {
        if (status !== 'authenticated' || handledQuickAddRef.current) {
            return;
        }

        const params = new URLSearchParams(window.location.search);
        if (params.get('quickAdd') !== '1') {
            return;
        }

        let cancelled = false;
        Promise.resolve().then(() => {
            if (cancelled || handledQuickAddRef.current) {
                return;
            }

            handledQuickAddRef.current = true;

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
    }, [status, canEdit]);

    return (
        <div className="app-container">
            <Sidebar
                mobileOpen={mobileDrawerOpen}
                onMobileOpenChange={setMobileDrawerOpen}
                hideMobileToggle
            />
            <main ref={mainRef} className="main-content">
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
            {canEdit && (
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
