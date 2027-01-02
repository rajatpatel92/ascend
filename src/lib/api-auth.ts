import { auth } from '@/auth';
import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { isDemoMode } from './demo-mode.ts';

export type UserRole = 'ADMIN' | 'EDITOR' | 'VIEWER';
export type ApiKeyScope = 'READ' | 'WRITE';

export interface AuthContext {
    userId?: string;
    username?: string;
    role: UserRole;
    isApiKey: boolean;
    apiKeyId?: string;
    apiKeyScope?: ApiKeyScope;
    apiKeyOwnerIds?: string[] | null;
    apiKeyName?: string;
}

export type AuthResult =
    | { authorized: true; auth: AuthContext }
    | { authorized: false; response: NextResponse };

export interface ResolvedApiKey {
    scope: ApiKeyScope;
    ownerIds: string[] | null;
    id?: string;
    name?: string;
    source: 'MCP_READ_KEY' | 'MCP_WRITE_KEY' | 'MCP_API_KEY' | 'DB';
}

const API_KEY_PREFIX = 'asc_';
const LAST_USED_THROTTLE_MS = 60_000;

/**
 * Constant-time string comparison to prevent timing attacks (CWE-208).
 * Ensures both buffers are evaluated in constant time even on length mismatch.
 */
export function safeCompare(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);

    if (bufA.length !== bufB.length) {
        // Run dummy timingSafeEqual to avoid timing leak through branch timing
        crypto.timingSafeEqual(bufA, bufA);
        return false;
    }

    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Computes the hex-encoded SHA-256 digest of a raw API key token.
 */
export function hashApiKey(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

/**
 * Generates a new CSPRNG-backed scoped API key token (`asc_rd_...` or `asc_wr_...`)
 * along with its SHA-256 digest and display prefix/last-four metadata.
 */
export function generateScopedApiKey(scope: ApiKeyScope): {
    token: string;
    tokenHash: string;
    tokenPrefix: string;
    tokenLastFour: string;
} {
    const scopeTag = scope === 'WRITE' ? 'wr' : 'rd';
    const randomPart = crypto.randomBytes(24).toString('base64url');
    const token = `${API_KEY_PREFIX}${scopeTag}_${randomPart}`;
    return {
        token,
        tokenHash: hashApiKey(token),
        tokenPrefix: token.slice(0, 11),
        tokenLastFour: token.slice(-4),
    };
}

/**
 * Extracts an API key from `x-api-key` or `Authorization: Bearer <token>`.
 */
export function extractApiKeyFromRequest(request: Request | null | undefined): string | null {
    const headers = request?.headers;
    if (!headers?.get) return null;

    const xApiKey = headers.get('x-api-key');
    if (xApiKey && xApiKey.trim().length > 0) {
        return xApiKey.trim();
    }

    const authHeader = headers.get('authorization');
    if (authHeader) {
        const match = /^Bearer\s+(\S+)\s*$/i.exec(authHeader.trim());
        if (match && match[1]) {
            return match[1].trim();
        }
    }

    return null;
}

/**
 * Matches an incoming token against environment-configured MCP keys using constant-time comparison.
 * Always disabled in DEMO_MODE.
 */
export function resolveEnvApiKey(apiKey: string | null | undefined): ResolvedApiKey | null {
    if (isDemoMode() || !apiKey) return null;
    const candidate = apiKey.trim();
    if (!candidate) return null;

    const writeKey = process.env.MCP_WRITE_KEY?.trim();
    const legacyKey = process.env.MCP_API_KEY?.trim();
    const readKey = process.env.MCP_READ_KEY?.trim();

    const matchedWrite = Boolean(writeKey && safeCompare(candidate, writeKey));
    const matchedLegacy = Boolean(legacyKey && safeCompare(candidate, legacyKey));
    const matchedRead = Boolean(readKey && safeCompare(candidate, readKey));

    if (matchedWrite) {
        return { scope: 'WRITE', ownerIds: null, source: 'MCP_WRITE_KEY' };
    }
    if (matchedLegacy) {
        return { scope: 'WRITE', ownerIds: null, source: 'MCP_API_KEY' };
    }
    if (matchedRead) {
        return { scope: 'READ', ownerIds: null, source: 'MCP_READ_KEY' };
    }
    return null;
}

/**
 * Verifies if an incoming API key matches any configured MCP env key using constant-time comparison.
 * Always disabled in DEMO_MODE.
 */
export function isValidApiKey(apiKey: string | null | undefined): boolean {
    return resolveEnvApiKey(apiKey) !== null;
}

/**
 * Normalizes stored `ApiKey.allowedOwnerIds` JSON safely:
 * - `null` / `undefined` -> unrestricted (`null`)
 * - array -> filtered string array (empty array stays `[]`, failing closed)
 * - any other malformed non-null value -> `[]` (fail closed)
 */
function parseAllowedOwnerIds(raw: unknown): string[] | null {
    if (raw === null || raw === undefined) return null;
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item === 'string') {
            const trimmed = item.trim();
            if (trimmed.length > 0 && !out.includes(trimmed)) {
                out.push(trimmed);
            }
        }
    }
    return out;
}

/**
 * Looks up a DB-backed scoped `asc_...` token by SHA-256 hash.
 * Uses lazy dynamic import of `@/lib/prisma` so unit tests that do not mock Prisma stay green.
 * Always disabled in DEMO_MODE.
 */
async function lookupDbApiKey(rawToken: string): Promise<ResolvedApiKey | null> {
    if (isDemoMode()) return null;
    const trimmed = rawToken.trim();
    if (!trimmed.startsWith(API_KEY_PREFIX)) return null;

    const tokenHash = hashApiKey(trimmed);

    try {
        const { prisma } = await import('@/lib/prisma');
        if (typeof prisma?.apiKey?.findUnique !== 'function') {
            return null;
        }

        const record = await prisma.apiKey.findUnique({
            where: { tokenHash },
            select: {
                id: true,
                name: true,
                tokenHash: true,
                scope: true,
                allowedOwnerIds: true,
                lastUsedAt: true,
                expiresAt: true,
                revokedAt: true,
            },
        });

        if (!record) return null;
        if (record.revokedAt) return null;
        if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
            return null;
        }
        if (!safeCompare(tokenHash, record.tokenHash)) {
            return null;
        }

        const normalizedScope: ApiKeyScope =
            String(record.scope || '').trim().toUpperCase() === 'WRITE' ? 'WRITE' : 'READ';
        const ownerIds = parseAllowedOwnerIds(record.allowedOwnerIds);

        const nowMs = Date.now();
        const lastUsedMs = record.lastUsedAt ? new Date(record.lastUsedAt).getTime() : 0;
        if (
            typeof prisma.apiKey.update === 'function' &&
            (!lastUsedMs || nowMs - lastUsedMs >= LAST_USED_THROTTLE_MS)
        ) {
            void prisma.apiKey
                .update({
                    where: { id: record.id },
                    data: { lastUsedAt: new Date(nowMs) },
                })
                .catch(() => {
                    // Best-effort telemetry; never block or fail auth
                });
        }

        return {
            id: record.id,
            name: record.name,
            scope: normalizedScope,
            ownerIds,
            source: 'DB',
        };
    } catch {
        // Fail closed on any DB lookup error
        return null;
    }
}

/**
 * Resolves an API key from either env vars or DB-backed SHA-256 tokens.
 * Always disabled in DEMO_MODE.
 */
export async function resolveApiKeyAuth(apiKey: string | null | undefined): Promise<ResolvedApiKey | null> {
    if (isDemoMode() || !apiKey) return null;
    const envMatch = resolveEnvApiKey(apiKey);
    if (envMatch) return envMatch;
    return lookupDbApiKey(apiKey);
}

/**
 * Verifies if an incoming secret matches CRON_SECRET using constant-time comparison.
 * Always disabled in DEMO_MODE.
 */
export function isValidCronSecret(secret: string | null | undefined): boolean {
    if (isDemoMode()) return false;
    const configuredSecret = process.env.CRON_SECRET;
    if (!configuredSecret || !secret) return false;
    return safeCompare(secret.trim(), configuredSecret.trim());
}

export type RequireAuthOptions = {
    allowedRoles?: UserRole[];
    allowApiKey?: boolean;
    requiredApiKeyScope?: ApiKeyScope;
};

function inferRequiredApiKeyScope(request: Request | null | undefined, explicit?: ApiKeyScope): ApiKeyScope {
    if (explicit === 'READ' || explicit === 'WRITE') return explicit;
    const method = (request?.method || '').trim().toUpperCase();
    if (method === 'GET' || method === 'HEAD') return 'READ';
    return 'WRITE';
}

/**
 * Validates request authentication and RBAC permissions.
 * Supports NextAuth sessions and optional scoped MCP/DB API keys for programmatic access.
 * Accepts either:
 * - requireAuth(req, ['ADMIN', 'EDITOR'], true)
 * - requireAuth(req, { allowedRoles: ['ADMIN', 'EDITOR'], allowApiKey: true, requiredApiKeyScope: 'READ' })
 */
export async function requireAuth(
    request: Request,
    rolesOrOptions?: UserRole[] | RequireAuthOptions,
    allowApiKeyArg: boolean = false
): Promise<AuthResult> {
    let allowedRoles: UserRole[] = ['ADMIN', 'EDITOR', 'VIEWER'];
    let allowApiKey = false;
    let explicitScope: ApiKeyScope | undefined;

    if (Array.isArray(rolesOrOptions)) {
        allowedRoles = rolesOrOptions;
        allowApiKey = Boolean(allowApiKeyArg);
    } else if (rolesOrOptions && typeof rolesOrOptions === 'object') {
        if (rolesOrOptions.allowedRoles) allowedRoles = rolesOrOptions.allowedRoles;
        if (typeof rolesOrOptions.allowApiKey === 'boolean') allowApiKey = rolesOrOptions.allowApiKey;
        if (rolesOrOptions.requiredApiKeyScope) explicitScope = rolesOrOptions.requiredApiKeyScope;
    }

    const rawApiKey = extractApiKeyFromRequest(request);

    // 1. Check Scoped API Key (env keys + DB SHA-256 keys) if permitted
    if (allowApiKey && rawApiKey) {
        const resolvedKey = await resolveApiKeyAuth(rawApiKey);
        if (resolvedKey) {
            const requiredScope = inferRequiredApiKeyScope(request, explicitScope);
            if (requiredScope === 'WRITE' && resolvedKey.scope !== 'WRITE') {
                return {
                    authorized: false,
                    response: NextResponse.json(
                        { error: 'Forbidden: API key has READ scope; WRITE scope is required for this request.' },
                        { status: 403 }
                    ),
                };
            }

            return {
                authorized: true,
                auth: {
                    role: resolvedKey.scope === 'WRITE' ? 'ADMIN' : 'VIEWER',
                    isApiKey: true,
                    apiKeyId: resolvedKey.id,
                    apiKeyScope: resolvedKey.scope,
                    apiKeyOwnerIds: resolvedKey.ownerIds,
                    apiKeyName: resolvedKey.name,
                },
            };
        }
    }

    // 2. Check NextAuth Session
    const session = await auth();
    if (!session?.user) {
        return {
            authorized: false,
            response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        };
    }

    // 3. Extract and normalize User Role (defaults non-admin/editor roles like USER to VIEWER)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rawRole = (session.user as any)?.role;
    let userRole: UserRole = 'VIEWER';
    if (rawRole === 'ADMIN' || rawRole === 'EDITOR') {
        userRole = rawRole;
    }

    // 4. Enforce Role-Based Access Control
    if (!allowedRoles.includes(userRole)) {
        return {
            authorized: false,
            response: NextResponse.json(
                { error: `Forbidden: Insufficient permissions for role '${userRole}'` },
                { status: 403 }
            )
        };
    }

    return {
        authorized: true,
        auth: {
            userId: session.user.id,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            username: (session.user as any).username || session.user.name || undefined,
            role: userRole,
            isApiKey: false
        }
    };
}

