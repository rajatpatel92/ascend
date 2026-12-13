'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
    MdDashboard,
    MdFormatListBulleted,
    MdAdd,
    MdPieChart,
    MdMenu,
} from 'react-icons/md';
import {
    getMobileNavItems,
    isMobileNavItemActive,
    type MobileNavItemId,
} from '@/lib/mobile-nav';
import { SlidingIndicator } from './MotionPrimitives';
import styles from './MobileBottomNav.module.css';

export interface MobileBottomNavProps {
    role?: string | null;
    isDrawerOpen: boolean;
    onOpenQuickAdd: () => void;
    onToggleDrawer: () => void;
}

function renderItemIcon(id: MobileNavItemId) {
    switch (id) {
        case 'dashboard':
            return <MdDashboard size={22} aria-hidden="true" />;
        case 'activities':
            return <MdFormatListBulleted size={22} aria-hidden="true" />;
        case 'quick-add':
            return <MdAdd size={24} aria-hidden="true" />;
        case 'allocation':
            return <MdPieChart size={22} aria-hidden="true" />;
        case 'more':
            return <MdMenu size={22} aria-hidden="true" />;
    }
}

export default function MobileBottomNav({
    role,
    isDrawerOpen,
    onOpenQuickAdd,
    onToggleDrawer,
}: MobileBottomNavProps) {
    const pathname = usePathname();
    const items = getMobileNavItems(role);

    return (
        <nav className={styles.bottomNav} aria-label="Mobile navigation">
            {items.map((item) => {
                const isActive = isMobileNavItemActive(item.id, pathname, isDrawerOpen);
                const showIndicator = item.id === 'more' ? isActive : isActive && !isDrawerOpen;

                if (item.kind === 'action' && item.id === 'quick-add') {
                    return (
                        <div key={item.id} className={styles.quickAddSlot}>
                            <button
                                type="button"
                                className={styles.quickAddButton}
                                onClick={onOpenQuickAdd}
                                aria-label="Add activity"
                            >
                                {renderItemIcon(item.id)}
                            </button>
                        </div>
                    );
                }

                if (item.kind === 'action' && item.id === 'more') {
                    return (
                        <button
                            key={item.id}
                            type="button"
                            className={`${styles.navItem} ${isActive ? styles.active : ''}`}
                            onClick={onToggleDrawer}
                            aria-expanded={isDrawerOpen}
                            aria-controls="ascend-mobile-sidebar"
                            aria-label="More navigation and settings"
                        >
                            {showIndicator && (
                                <SlidingIndicator
                                    layoutId="mobile-nav-active-bar"
                                    className={styles.activeBar}
                                />
                            )}
                            <span className={styles.iconWrap}>{renderItemIcon(item.id)}</span>
                            <span className={styles.label}>{item.label}</span>
                        </button>
                    );
                }

                return (
                    <Link
                        key={item.id}
                        href={item.href ?? '/'}
                        className={`${styles.navItem} ${isActive ? styles.active : ''}`}
                        aria-current={isActive ? 'page' : undefined}
                    >
                        {showIndicator && (
                            <SlidingIndicator
                                layoutId="mobile-nav-active-bar"
                                className={styles.activeBar}
                            />
                        )}
                        <span className={styles.iconWrap}>{renderItemIcon(item.id)}</span>
                        <span className={styles.label}>{item.label}</span>
                    </Link>
                );
            })}
        </nav>
    );
}
