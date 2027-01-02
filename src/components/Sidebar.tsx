'use client';

import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSession, signOut } from 'next-auth/react';
import { AnimatePresence, m } from 'framer-motion';
import { BACKDROP_VARIANTS, createSidebarNavVariants } from '@/lib/motion';
import { SlidingIndicator } from './MotionPrimitives';
import { useTheme } from '@/context/ThemeContext';
import styles from './Sidebar.module.css';
import AscendLogo from './AscendLogo';
import SidebarOwnerSnapshot from './SidebarOwnerSnapshot';
import ThemeQuickSwitcher from './ThemeQuickSwitcher';
import { useCurrency } from '@/context/CurrencyContext';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    broadcastAuthInvalidated,
    buildLoginUrl,
    clearSessionCaches,
} from '@/lib/auth-session';
import {
    getVisibleSettingsSections,
    groupSettingsSections,
    isSettingsPath,
    type SettingsSectionId,
} from '@/lib/settings-nav';
import {
    MdDashboard,
    MdFormatListBulleted,
    MdSettings,
    MdMenu,
    MdClose,
    MdLogout,
    MdPieChart,
    MdCompareArrows,
    MdCalculate,
    MdBarChart,
    MdBalance,
    MdChevronLeft,
    MdChevronRight,
    MdArrowBack,
    MdTune,
    MdPalette,
    MdCurrencyExchange,
    MdAccountBalance,
    MdGroup,
    MdStorage,
    MdSavings,
    MdLayers,
    MdNotificationsActive,
} from 'react-icons/md';

interface NavItem {
    name: string;
    href: string;
    icon: React.ReactNode;
    exact?: boolean;
}

interface NavSection {
    title: string;
    items: NavItem[];
}

interface SessionUser {
    id?: string;
    name?: string | null;
    username?: string | null;
    email?: string | null;
    role?: string;
}

const SIDEBAR_COLLAPSE_KEY = 'ascend_sidebar_collapsed';
const emptySubscribe = () => () => {};
const collapseListeners = new Set<() => void>();
let fallbackSidebarCollapsed = false;

function subscribeSidebarCollapse(onChange: () => void): () => void {
    collapseListeners.add(onChange);
    const onStorage = (event: StorageEvent) => {
        if (event.key === SIDEBAR_COLLAPSE_KEY) onChange();
    };
    window.addEventListener('storage', onStorage);
    return () => {
        collapseListeners.delete(onChange);
        window.removeEventListener('storage', onStorage);
    };
}

function getSidebarCollapseSnapshot(): boolean {
    try {
        return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === 'true';
    } catch {
        return fallbackSidebarCollapsed;
    }
}

function setSidebarCollapsed(next: boolean): void {
    fallbackSidebarCollapsed = next;
    try {
        localStorage.setItem(SIDEBAR_COLLAPSE_KEY, String(next));
    } catch {
        // Ignore localStorage access errors in restricted contexts
    }
    collapseListeners.forEach((listener) => listener());
}

const SETTINGS_ICON_MAP: Record<SettingsSectionId, React.ReactNode> = {
    general: <MdTune size={19} />,
    appearance: <MdPalette size={19} />,
    currency: <MdCurrencyExchange size={19} />,
    accounts: <MdAccountBalance size={19} />,
    tax: <MdSavings size={19} />,
    users: <MdGroup size={19} />,
    data: <MdStorage size={19} />,
    sentinel: <MdNotificationsActive size={19} />,
};

function getInitials(displayName: string): string {
    const parts = displayName.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'U';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export interface SidebarProps {
    mobileOpen?: boolean;
    onMobileOpenChange?: (open: boolean) => void;
    hideMobileToggle?: boolean;
}

export default function Sidebar({
    mobileOpen,
    onMobileOpenChange,
    hideMobileToggle = false,
}: SidebarProps = {}) {
    const pathname = usePathname();
    const { currency, setCurrency } = useCurrency();
    const { resolvedMotion } = useTheme();
    const reducedMotion = resolvedMotion === 'reduced';
    const settingsNavVariants = useMemo(
        () => createSidebarNavVariants(reducedMotion, 1),
        [reducedMotion]
    );
    const mainNavVariants = useMemo(
        () => createSidebarNavVariants(reducedMotion, -1),
        [reducedMotion]
    );
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
    const [browsingAppNav, setBrowsingAppNav] = useState(false);
    const [isSigningOut, setIsSigningOut] = useState(false);
    const asideRef = useRef<HTMLElement>(null);
    const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
    const isCollapsed = useSyncExternalStore(
        subscribeSidebarCollapse,
        getSidebarCollapseSnapshot,
        () => false
    );

    const resolvedOpen = mobileOpen !== undefined ? mobileOpen : uncontrolledOpen;
    const setDrawerOpen = useCallback(
        (next: boolean) => {
            onMobileOpenChange?.(next);
            if (mobileOpen === undefined) {
                setUncontrolledOpen(next);
            }
        },
        [mobileOpen, onMobileOpenChange]
    );

    const toggleCollapse = () => {
        setSidebarCollapsed(!isCollapsed);
    };

    const { data: session } = useSession();
    const user = (session?.user as SessionUser | undefined) ?? undefined;
    const role = user?.role || 'VIEWER';
    const displayName = user?.name || user?.username || user?.email || 'Account';
    const initials = getInitials(displayName);
    const roleLabel = role.charAt(0).toUpperCase() + role.slice(1).toLowerCase();

    const inSettingsRoute = isSettingsPath(pathname);
    const showSettingsNav = inSettingsRoute && !browsingAppNav;
    const settingsSections = getVisibleSettingsSections(role);
    const settingsGroups = groupSettingsSections(settingsSections);

    const sections: NavSection[] = [
        {
            title: 'Overview',
            items: [
                { name: 'Dashboard', href: '/', icon: <MdDashboard size={19} />, exact: true },
                { name: 'Activities', href: '/activities', icon: <MdFormatListBulleted size={19} /> },
                { name: 'Instruments', href: '/instruments', icon: <MdLayers size={19} /> },
            ],
        },
        {
            title: 'Analytics',
            items: [
                { name: 'Allocation', href: '/analysis/allocation', icon: <MdPieChart size={19} /> },
                { name: 'Evolution', href: '/analysis/evolution', icon: <MdBarChart size={19} /> },
                { name: 'Comparison', href: '/analysis/comparison', icon: <MdCompareArrows size={19} /> },
                { name: 'Tax Alpha', href: '/analysis/tax-alpha', icon: <MdSavings size={19} /> },
                { name: 'FIRE', href: '/analysis/fire', icon: <MdCalculate size={19} /> },
                { name: 'Rebalancer', href: '/rebalancer', icon: <MdBalance size={19} /> },
            ],
        },
        {
            title: 'System',
            items: [{ name: 'Settings', href: '/settings', icon: <MdSettings size={19} /> }],
        },
    ];

    // Mark background regions inert and allow Escape dismissal while the mobile drawer is open
    useEffect(() => {
        const mainEl = document.querySelector('main');
        if (!mainEl) return;

        const asideEl = asideRef.current;
        const mobileNavEl = document.querySelector<HTMLElement>('nav[aria-label="Mobile navigation"]');

        const syncModality = () => {
            const isMobile = window.innerWidth <= 768;
            mainEl.inert = resolvedOpen && isMobile;
            if (asideEl) {
                asideEl.inert = isMobile && !resolvedOpen;
            }
            if (mobileNavEl) {
                mobileNavEl.inert = isMobile && resolvedOpen;
            }
        };

        syncModality();
        window.addEventListener('resize', syncModality);

        const handleKeyDown = (e: KeyboardEvent) => {
            if (resolvedOpen && e.key === 'Escape') {
                setDrawerOpen(false);
            }
        };
        document.addEventListener('keydown', handleKeyDown);

        return () => {
            mainEl.inert = false;
            if (asideEl) {
                asideEl.inert = false;
            }
            if (mobileNavEl) {
                mobileNavEl.inert = false;
            }
            window.removeEventListener('resize', syncModality);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [resolvedOpen, setDrawerOpen]);

    const collapsedDesktop = mounted && isCollapsed;

    return (
        <>
            {/* Mobile Toggle Button */}
            {!hideMobileToggle && (
                <button
                    type="button"
                    className={styles.mobileToggle}
                    onClick={() => setDrawerOpen(true)}
                    aria-label="Open Menu"
                    aria-expanded={resolvedOpen}
                    aria-controls="ascend-mobile-sidebar"
                >
                    <MdMenu size={22} />
                </button>
            )}

            {/* Overlay */}
            <AnimatePresence>
                {resolvedOpen && (
                    <m.div
                        key="sidebar-overlay"
                        className={styles.overlay}
                        variants={BACKDROP_VARIANTS}
                        initial="initial"
                        animate="animate"
                        exit="exit"
                        onClick={() => setDrawerOpen(false)}
                        aria-hidden="true"
                    />
                )}
            </AnimatePresence>

            <aside
                ref={asideRef}
                id="ascend-mobile-sidebar"
                className={`${styles.sidebar} ${resolvedOpen ? styles.open : ''} ${collapsedDesktop ? styles.collapsed : ''}`}
            >
                <div className={styles.brandHeader}>
                    <Link
                        href="/"
                        className={styles.brandLink}
                        onClick={() => {
                            setBrowsingAppNav(false);
                            setDrawerOpen(false);
                        }}
                        aria-label="Ascend Dashboard"
                        title="Ascend Portfolio Manager"
                    >
                        <AscendLogo compact={collapsedDesktop} size="md" />
                    </Link>

                    <button
                        type="button"
                        className={styles.collapseBtn}
                        onClick={toggleCollapse}
                        aria-label={collapsedDesktop ? 'Expand sidebar' : 'Collapse sidebar'}
                        title={collapsedDesktop ? 'Expand sidebar' : 'Collapse sidebar'}
                    >
                        {collapsedDesktop ? <MdChevronRight size={18} /> : <MdChevronLeft size={18} />}
                    </button>

                    <button
                        type="button"
                        className={styles.closeButton}
                        onClick={() => setDrawerOpen(false)}
                        aria-label="Close Menu"
                    >
                        <MdClose size={22} />
                    </button>
                </div>

                <AnimatePresence mode="wait" initial={false}>
                    {showSettingsNav ? (
                        <m.nav
                            key="settings-nav"
                            className={styles.nav}
                            aria-label="Settings navigation"
                            variants={settingsNavVariants}
                            initial="initial"
                            animate="animate"
                            exit="exit"
                        >
                            <div className={styles.navSection}>
                                <button
                                    type="button"
                                    className={styles.backToAppBtn}
                                    onClick={() => setBrowsingAppNav(true)}
                                    title={collapsedDesktop ? 'Back to App navigation' : undefined}
                                    aria-label="Back to App navigation"
                                >
                                    <span className={styles.iconWrapper}>
                                        <MdArrowBack size={17} aria-hidden="true" />
                                    </span>
                                    <span className={styles.backToAppLabel}>Back to App</span>
                                </button>
                            </div>

                            {settingsGroups.map((group) => (
                                <div key={group.id} className={styles.navSection}>
                                    <div className={styles.sectionTitle}>{group.label}</div>
                                    {group.items.map((item) => {
                                        const isActive =
                                            pathname === item.href ||
                                            (item.href !== '/settings' && Boolean(pathname?.startsWith(`${item.href}/`)));

                                        return (
                                            <Link
                                                key={item.href}
                                                href={item.href}
                                                className={`${styles.link} ${isActive ? styles.active : ''}`}
                                                onClick={() => {
                                                    setBrowsingAppNav(false);
                                                    setDrawerOpen(false);
                                                }}
                                                title={collapsedDesktop ? item.name : undefined}
                                                aria-current={isActive ? 'page' : undefined}
                                            >
                                                {isActive && (
                                                    <SlidingIndicator
                                                        layoutId="sidebar-settings-active-bar"
                                                        className={styles.activeBar}
                                                    />
                                                )}
                                                <span className={styles.iconWrapper}>{SETTINGS_ICON_MAP[item.id]}</span>
                                                <span className={styles.linkLabel}>{item.name}</span>
                                            </Link>
                                        );
                                    })}
                                </div>
                            ))}
                        </m.nav>
                    ) : (
                        <m.nav
                            key="main-nav"
                            className={styles.nav}
                            aria-label="Main navigation"
                            variants={mainNavVariants}
                            initial="initial"
                            animate="animate"
                            exit="exit"
                        >
                            {sections.map((section) => (
                                <div key={section.title} className={styles.navSection}>
                                    <div className={styles.sectionTitle}>{section.title}</div>
                                    {section.items.map((item) => {
                                        const isActive = item.exact
                                            ? pathname === item.href
                                            : pathname === item.href || Boolean(pathname?.startsWith(`${item.href}/`));
                                        const isSettingsItem = item.href === '/settings';

                                        return (
                                            <Link
                                                key={item.href}
                                                href={item.href}
                                                className={`${styles.link} ${isActive ? styles.active : ''}`}
                                                onClick={(e) => {
                                                    if (isSettingsItem && inSettingsRoute) {
                                                        e.preventDefault();
                                                        setBrowsingAppNav(false);
                                                        return;
                                                    }
                                                    setBrowsingAppNav(false);
                                                    setDrawerOpen(false);
                                                }}
                                                title={collapsedDesktop ? item.name : undefined}
                                                aria-current={isActive ? 'page' : undefined}
                                            >
                                                {isActive && (
                                                    <SlidingIndicator
                                                        layoutId="sidebar-main-active-bar"
                                                        className={styles.activeBar}
                                                    />
                                                )}
                                                <span className={styles.iconWrapper}>{item.icon}</span>
                                                <span className={styles.linkLabel}>{item.name}</span>
                                                {isSettingsItem && (
                                                    <MdChevronRight
                                                        size={16}
                                                        className={styles.linkTrailingIcon}
                                                        aria-hidden="true"
                                                    />
                                                )}
                                            </Link>
                                        );
                                    })}
                                </div>
                            ))}
                        </m.nav>
                    )}
                </AnimatePresence>

                <SidebarOwnerSnapshot collapsed={collapsedDesktop} />

                <div className={styles.footer}>
                    <div className={styles.controls}>
                        <select
                            className={styles.currencySelect}
                            value={currency}
                            onChange={(e) => setCurrency(e.target.value)}
                            aria-label="Display Currency"
                            title="Display Currency"
                        >
                            {SUPPORTED_CURRENCIES.map((c) => (
                                <option key={c.code} value={c.code}>
                                    {collapsedDesktop ? c.code : `${c.code} (${c.symbol})`}
                                </option>
                            ))}
                        </select>

                        <ThemeQuickSwitcher
                            collapsed={collapsedDesktop}
                            onNavigate={() => setDrawerOpen(false)}
                        />
                    </div>

                    <div className={styles.userCard}>
                        <div className={styles.userIdentity} title={`${displayName} (${roleLabel})`}>
                            <div className={styles.avatar} aria-hidden="true">
                                {initials}
                            </div>
                            <div className={styles.userMeta}>
                                <span className={styles.userName}>{displayName}</span>
                                <span className={styles.userRole}>{roleLabel}</span>
                            </div>
                        </div>

                        <button
                            type="button"
                            className={styles.logoutButton}
                            disabled={isSigningOut}
                            onClick={async () => {
                                if (isSigningOut) return;
                                setIsSigningOut(true);
                                try {
                                    clearSessionCaches();
                                    broadcastAuthInvalidated('signed_out');
                                    await signOut({ redirect: false });
                                } catch {
                                    // Always navigate to login even if signOut fails
                                } finally {
                                    window.location.assign(buildLoginUrl('signed_out'));
                                }
                            }}
                            aria-label="Logout"
                            title="Sign out"
                        >
                            <MdLogout size={18} />
                        </button>
                    </div>
                </div>
            </aside>
        </>
    );
}
