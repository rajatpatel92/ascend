import type { AuthContext } from './api-auth.ts';

export type OwnerAccessLevel = 'VIEW' | 'MANAGE';

export interface AccessibleOwnerScope {
    unrestricted: boolean;
    allowedOwnerIds: ReadonlySet<string> | null;
    writableOwnerIds: ReadonlySet<string> | null;
    /** Stable deterministic key for cache partitioning */
    scopeKey: string;
}

export interface ScopedAccountLike {
    id?: string | null;
    ownerships?: Array<{ ownerId: string; ownershipPercent?: number | null }> | null;
}

export interface ScopedActivityLike {
    accountId?: string | null;
    account?: ScopedAccountLike | null;
}

/**
 * Resolves the caller's household Owner access scope.
 * Unrestricted API keys (apiKeyOwnerIds === null/undefined), ADMIN users, and users with
 * `hasUnrestrictedAccess === true` receive unrestricted read access.
 * Scoped API keys with non-null `apiKeyOwnerIds` fail closed to those owner IDs, and READ-only
 * API keys receive an empty `writableOwnerIds` set.
 * Restricted users fail closed to their explicit `UserOwnerAccess` rows (`VIEW` vs `MANAGE`).
 */
export async function resolveAccessibleOwnerScope(
    auth:
        | AuthContext
        | {
              userId?: string | null;
              role?: string | null;
              isApiKey?: boolean;
              apiKeyScope?: 'READ' | 'WRITE';
              apiKeyOwnerIds?: readonly string[] | null;
          },
    prismaClient: {
        user?: {
            findUnique?: (args: {
                where: { id: string };
                select: {
                    hasUnrestrictedAccess: true;
                    ownerAccess: {
                        select: { ownerId: true; accessLevel: true };
                    };
                };
            }) => Promise<{
                hasUnrestrictedAccess?: boolean | null;
                ownerAccess?: Array<{ ownerId: string; accessLevel: string }>;
            } | null>;
        };
    }
): Promise<AccessibleOwnerScope> {
    if (auth.isApiKey) {
        const isReadOnlyKey = auth.apiKeyScope === 'READ';
        if (auth.apiKeyOwnerIds === null || auth.apiKeyOwnerIds === undefined) {
            return {
                unrestricted: true,
                allowedOwnerIds: null,
                writableOwnerIds: isReadOnlyKey ? new Set<string>() : null,
                scopeKey: isReadOnlyKey ? 'ALL|R' : 'ALL',
            };
        }
        if (!Array.isArray(auth.apiKeyOwnerIds)) {
            return {
                unrestricted: false,
                allowedOwnerIds: new Set<string>(),
                writableOwnerIds: new Set<string>(),
                scopeKey: 'OWNER:NONE',
            };
        }
        const allowed = new Set<string>();
        for (const id of auth.apiKeyOwnerIds) {
            if (typeof id === 'string') {
                const trimmed = id.trim();
                if (trimmed.length > 0) allowed.add(trimmed);
            }
        }
        const writable = isReadOnlyKey ? new Set<string>() : new Set<string>(allowed);
        const sortedIds = Array.from(allowed).sort();
        const sortedWritable = Array.from(writable).sort();
        return {
            unrestricted: false,
            allowedOwnerIds: allowed,
            writableOwnerIds: writable,
            scopeKey: sortedIds.length > 0 ? `APIKEY:${sortedIds.join(',')}|W:${sortedWritable.join(',')}` : 'OWNER:NONE',
        };
    }

    if (auth.role === 'ADMIN') {
        return {
            unrestricted: true,
            allowedOwnerIds: null,
            writableOwnerIds: null,
            scopeKey: 'ALL',
        };
    }

    // Fail closed if prisma.user.findUnique is unavailable on the passed client/tx
    if (typeof prismaClient.user?.findUnique !== 'function') {
        return {
            unrestricted: false,
            allowedOwnerIds: new Set<string>(),
            writableOwnerIds: new Set<string>(),
            scopeKey: 'OWNER:NONE',
        };
    }

    if (!auth.userId) {
        return {
            unrestricted: false,
            allowedOwnerIds: new Set<string>(),
            writableOwnerIds: new Set<string>(),
            scopeKey: 'OWNER:NONE',
        };
    }

    const user = await prismaClient.user.findUnique({
        where: { id: auth.userId },
        select: {
            hasUnrestrictedAccess: true,
            ownerAccess: {
                select: { ownerId: true, accessLevel: true },
            },
        },
    });

    if (!user) {
        // Fail closed when a non-admin user ID is missing from DB
        return {
            unrestricted: false,
            allowedOwnerIds: new Set<string>(),
            writableOwnerIds: new Set<string>(),
            scopeKey: 'OWNER:NONE',
        };
    }

    if (user.hasUnrestrictedAccess === true) {
        return {
            unrestricted: true,
            allowedOwnerIds: null,
            writableOwnerIds: null,
            scopeKey: 'ALL',
        };
    }

    const allowed = new Set<string>();
    const writable = new Set<string>();
    for (const row of user.ownerAccess || []) {
        if (!row?.ownerId) continue;
        const level = String(row.accessLevel || '').trim().toUpperCase();
        if (level === 'VIEW' || level === 'MANAGE') {
            allowed.add(row.ownerId);
        }
        if (level === 'MANAGE') {
            writable.add(row.ownerId);
        }
    }

    const sortedIds = Array.from(allowed).sort();
    const sortedWritable = Array.from(writable).sort();
    return {
        unrestricted: false,
        allowedOwnerIds: allowed,
        writableOwnerIds: writable,
        scopeKey: sortedIds.length > 0 ? `OWNER:${sortedIds.join(',')}|W:${sortedWritable.join(',')}` : 'OWNER:NONE',
    };
}

/**
 * Checks whether the given scope can access a specific Owner record.
 */
export function assertOwnerAccess(
    ownerId: string | null | undefined,
    scope: AccessibleOwnerScope,
    mode: 'READ' | 'WRITE' = 'READ'
): boolean {
    if (mode === 'WRITE') {
        if (scope.unrestricted && scope.writableOwnerIds === null) return true;
        if (!ownerId) return false;
        return Boolean(scope.writableOwnerIds && scope.writableOwnerIds.has(ownerId));
    }
    if (scope.unrestricted) return true;
    if (!ownerId) return false;
    return Boolean(scope.allowedOwnerIds && scope.allowedOwnerIds.has(ownerId));
}

/**
 * Checks whether the given scope can read or write an Account.
 * - READ: permitted if the user has READ access to at least one beneficial owner on the account.
 * - WRITE: permitted only if the user has MANAGE access to EVERY beneficial owner on the account
 *   (prevents modifying another owner's share of a Joint account without permission).
 */
export function assertAccountAccess(
    account: ScopedAccountLike | null | undefined,
    scope: AccessibleOwnerScope,
    mode: 'READ' | 'WRITE' = 'READ'
): boolean {
    if (mode === 'WRITE' && scope.unrestricted && scope.writableOwnerIds === null) return true;
    if (mode === 'READ' && scope.unrestricted) return true;
    if (!account) return false;
    const ownerships = (account.ownerships || []).filter(
        (o) =>
            o &&
            typeof o.ownerId === 'string' &&
            o.ownerId.length > 0 &&
            (o.ownershipPercent === undefined || o.ownershipPercent === null || Number(o.ownershipPercent) > 0)
    );
    if (ownerships.length === 0) return false;
    if (mode === 'WRITE') {
        return ownerships.every((o) => Boolean(scope.writableOwnerIds?.has(o.ownerId)));
    }
    return ownerships.some((o) => Boolean(scope.allowedOwnerIds?.has(o.ownerId)));
}

/**
 * Filters a list of activities down to those whose accounts are readable under the caller's scope.
 */
export function filterActivitiesByOwnerScope<T extends ScopedActivityLike>(
    activities: T[],
    scope: AccessibleOwnerScope
): T[] {
    if (scope.unrestricted) return activities;
    return activities.filter((act) => {
        if (!act.accountId || !act.account) return false;
        return assertAccountAccess(act.account, scope, 'READ');
    });
}

/**
 * Builds a fail-closed Prisma `where` filter scoping Account queries to readable owners.
 */
export function buildAccountOwnerWhere(scope: AccessibleOwnerScope): Record<string, unknown> | undefined {
    if (scope.unrestricted) return undefined;
    return {
        ownerships: {
            some: {
                ownerId: { in: Array.from(scope.allowedOwnerIds || []) },
                ownershipPercent: { gt: 0 },
            },
        },
    };
}

/**
 * Builds a fail-closed Prisma `where` filter scoping Activity queries to readable owners.
 */
export function buildActivityOwnerWhere(scope: AccessibleOwnerScope): Record<string, unknown> | undefined {
    if (scope.unrestricted) return undefined;
    return {
        account: {
            ownerships: {
                some: {
                    ownerId: { in: Array.from(scope.allowedOwnerIds || []) },
                    ownershipPercent: { gt: 0 },
                },
            },
        },
    };
}

/**
 * Safely selects an optional ownerId from body vs query params without letting empty strings override a query param.
 */
export function pickOwnerIdParam(bodyOwnerId: unknown, queryOwnerId: string | null | undefined): string | null {
    if (typeof bodyOwnerId === 'string' && bodyOwnerId.trim().length > 0) {
        return bodyOwnerId.trim();
    }
    if (typeof queryOwnerId === 'string' && queryOwnerId.trim().length > 0) {
        return queryOwnerId.trim();
    }
    return null;
}

/**
 * Resolves an optional `?ownerId=` query param into a validated TargetAllocation/Profile scopeKey.
 * Restricted users cannot read or write the household-wide `'global'` scope.
 */
export function resolveProfileScopeKey(
    rawOwnerId: string | null | undefined,
    scope: AccessibleOwnerScope,
    mode: 'READ' | 'WRITE' = 'READ'
): { ok: true; scopeKey: string; ownerId: string | null } | { ok: false; status: 400 | 403; error: string } {
    const trimmed = String(rawOwnerId || '').trim();
    if (!trimmed || trimmed === 'global') {
        const canAccessGlobal =
            mode === 'WRITE' ? scope.unrestricted && scope.writableOwnerIds === null : scope.unrestricted;
        if (!canAccessGlobal) {
            return {
                ok: false,
                status: 403,
                error: mode === 'WRITE'
                    ? 'Restricted or read-only callers cannot modify global profiles.'
                    : 'Restricted users cannot access global household profiles. Specify an accessible ownerId.',
            };
        }
        return { ok: true, scopeKey: 'global', ownerId: null };
    }
    if (trimmed.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
        return { ok: false, status: 400, error: 'Invalid ownerId scope parameter.' };
    }
    if (!assertOwnerAccess(trimmed, scope, mode)) {
        return { ok: false, status: 403, error: 'Forbidden: you do not have access to this owner scope.' };
    }
    return { ok: true, scopeKey: `owner:${trimmed}`, ownerId: trimmed };
}
