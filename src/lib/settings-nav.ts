export type SettingsSectionId =
    | 'general'
    | 'appearance'
    | 'currency'
    | 'accounts'
    | 'tax'
    | 'users'
    | 'data'
    | 'sentinel';

export type SettingsGroupId = 'workspace' | 'portfolio' | 'admin';

export interface SettingsSectionMeta {
    id: SettingsSectionId;
    name: string;
    description: string;
    href: string;
    group: SettingsGroupId;
    groupLabel: string;
    minRole?: 'EDITOR' | 'ADMIN';
}

export interface SettingsSectionGroup {
    id: SettingsGroupId;
    label: string;
    items: SettingsSectionMeta[];
}

export const SETTINGS_GROUPS: ReadonlyArray<{ id: SettingsGroupId; label: string }> = [
    { id: 'workspace', label: 'Workspace' },
    { id: 'portfolio', label: 'Portfolio & Tax' },
    { id: 'admin', label: 'Administration' },
] as const;

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
    {
        id: 'general',
        name: 'General',
        description: 'Color mode, date formatting, default display currency, and build info',
        href: '/settings',
        group: 'workspace',
        groupLabel: 'Workspace',
    },
    {
        id: 'appearance',
        name: 'Appearance',
        description: 'Themes, custom color studio, typography, and layout density',
        href: '/settings/appearance',
        group: 'workspace',
        groupLabel: 'Workspace',
    },
    {
        id: 'currency',
        name: 'Currency & FX',
        description: 'Base reporting currency and cached spot rate matrix',
        href: '/settings/currency',
        group: 'workspace',
        groupLabel: 'Workspace',
    },
    {
        id: 'accounts',
        name: 'Accounts & Owners',
        description: 'Brokerages, accounts, joint splits, household owners, tax rates, and yearly limits',
        href: '/settings/accounts',
        group: 'portfolio',
        groupLabel: 'Portfolio & Tax',
        minRole: 'EDITOR',
    },
    {
        id: 'tax',
        name: 'Tax & Benchmarks',
        description: 'Tax-loss harvesting proxy ETF pairs, custom blended benchmarks, and MER overrides',
        href: '/settings/tax',
        group: 'portfolio',
        groupLabel: 'Portfolio & Tax',
        minRole: 'EDITOR',
    },
    {
        id: 'users',
        name: 'Users & Access',
        description: 'Household logins, roles, and owner-scoped RBAC permissions',
        href: '/settings/users',
        group: 'admin',
        groupLabel: 'Administration',
    },
    {
        id: 'data',
        name: 'Data & Integrations',
        description: 'Market sync, direct-issuer coverage, IBKR Flex auto-sync, and master types',
        href: '/settings/data',
        group: 'admin',
        groupLabel: 'Administration',
        minRole: 'ADMIN',
    },
    {
        id: 'sentinel',
        name: 'Alerts & MCP',
        description: 'Self-hosted Sentinel notifications, alert rules, weekly digests, and scoped ascend-mcp API keys',
        href: '/settings/sentinel',
        group: 'admin',
        groupLabel: 'Administration',
        minRole: 'ADMIN',
    },
] as const;

export function isSettingsPath(pathname: string | null | undefined): boolean {
    if (!pathname) return false;
    return pathname === '/settings' || pathname.startsWith('/settings/');
}

export function getVisibleSettingsSections(role?: string | null): SettingsSectionMeta[] {
    const normalized = (role || 'VIEWER').toUpperCase();
    return SETTINGS_SECTIONS.filter((item) => {
        if (!item.minRole) return true;
        if (item.minRole === 'EDITOR') {
            return normalized === 'ADMIN' || normalized === 'EDITOR';
        }
        if (item.minRole === 'ADMIN') {
            return normalized === 'ADMIN';
        }
        return true;
    });
}

export function groupSettingsSections(sections: readonly SettingsSectionMeta[]): SettingsSectionGroup[] {
    return SETTINGS_GROUPS.map((g) => ({
        id: g.id,
        label: g.label,
        items: sections.filter((s) => s.group === g.id),
    })).filter((g) => g.items.length > 0);
}

export function getActiveSettingsSection(pathname: string | null | undefined): SettingsSectionMeta {
    if (!pathname) return SETTINGS_SECTIONS[0];
    const exact = SETTINGS_SECTIONS.find((s) => s.href === pathname);
    if (exact) return exact;
    const prefix = SETTINGS_SECTIONS.find(
        (s) => s.href !== '/settings' && pathname.startsWith(`${s.href}/`)
    );
    return prefix || SETTINGS_SECTIONS[0];
}
