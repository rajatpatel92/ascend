export type MobileNavItemId = 'dashboard' | 'activities' | 'quick-add' | 'allocation' | 'more';

export interface MobileNavItem {
    id: MobileNavItemId;
    label: string;
    href?: string;
    kind: 'link' | 'action';
}

const DASHBOARD_ITEM: MobileNavItem = {
    id: 'dashboard',
    label: 'Dashboard',
    href: '/',
    kind: 'link',
};

const ACTIVITIES_ITEM: MobileNavItem = {
    id: 'activities',
    label: 'Activities',
    href: '/activities',
    kind: 'link',
};

const QUICK_ADD_ITEM: MobileNavItem = {
    id: 'quick-add',
    label: 'Add',
    kind: 'action',
};

const ALLOCATION_ITEM: MobileNavItem = {
    id: 'allocation',
    label: 'Allocation',
    href: '/analysis/allocation',
    kind: 'link',
};

const MORE_ITEM: MobileNavItem = {
    id: 'more',
    label: 'More',
    kind: 'action',
};

/**
 * Returns true only for roles permitted to create/edit portfolio activities.
 */
export function canUseQuickAdd(role?: string | null): boolean {
    const normalized = (role || '').toUpperCase();
    return normalized === 'ADMIN' || normalized === 'EDITOR';
}

/**
 * Returns the bottom navigation items visible for the given user role.
 */
export function getMobileNavItems(role?: string | null): MobileNavItem[] {
    if (canUseQuickAdd(role)) {
        return [
            DASHBOARD_ITEM,
            ACTIVITIES_ITEM,
            QUICK_ADD_ITEM,
            ALLOCATION_ITEM,
            MORE_ITEM,
        ];
    }

    return [
        DASHBOARD_ITEM,
        ACTIVITIES_ITEM,
        ALLOCATION_ITEM,
        MORE_ITEM,
    ];
}

/**
 * Determines whether a mobile bottom navigation item should render as active.
 */
export function isMobileNavItemActive(
    itemId: MobileNavItemId,
    pathname: string | null | undefined,
    isDrawerOpen: boolean
): boolean {
    switch (itemId) {
        case 'quick-add':
            return false;
        case 'dashboard':
            return pathname === '/';
        case 'activities':
            return pathname === '/activities' || Boolean(pathname?.startsWith('/activities/'));
        case 'allocation':
            return (
                pathname === '/analysis/allocation' ||
                Boolean(pathname?.startsWith('/analysis/allocation/'))
            );
        case 'more':
            return (
                isDrawerOpen ||
                Boolean(
                    pathname &&
                        (pathname === '/rebalancer' ||
                            pathname.startsWith('/rebalancer/') ||
                            pathname === '/settings' ||
                            pathname.startsWith('/settings/') ||
                            (pathname.startsWith('/analysis/') &&
                                pathname !== '/analysis/allocation' &&
                                !pathname.startsWith('/analysis/allocation/')))
                )
            );
        default:
            return false;
    }
}
