import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateScopedApiKey, requireAuth } from '@/lib/api-auth';
import { MCP_TOOL_CATALOG } from '@/lib/mcp-tools';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';
const API_KEY_WRITE_LOCK_ID = 30202;

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'api-keys-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const [keysRaw, ownersRaw] = await Promise.all([
            prisma.apiKey.findMany({
                orderBy: { createdAt: 'desc' },
                include: { createdByUser: { select: { id: true, username: true } } },
            }),
            prisma.owner.findMany({ select: { id: true, name: true, taxJurisdiction: true }, orderBy: { name: 'asc' } }),
        ]);

        const apiKeys = keysRaw.map((k) => ({
            id: k.id,
            name: k.name,
            tokenPrefix: k.tokenPrefix,
            tokenLastFour: k.tokenLastFour,
            scope: k.scope,
            allowedOwnerIds: k.allowedOwnerIds,
            createdByUser: k.createdByUser,
            lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
            expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
            revokedAt: k.revokedAt ? k.revokedAt.toISOString() : null,
            createdAt: k.createdAt.toISOString(),
        }));

        return NextResponse.json({
            apiKeys,
            owners: ownersRaw,
            mcpToolCatalog: MCP_TOOL_CATALOG,
            demoMode: isDemoMode(),
            mcpEndpoint: '/api/mcp',
        });
    } catch (error) {
        console.error('Error loading API keys:', error);
        return NextResponse.json({ error: 'Failed to load API keys.' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'api-keys-write', 15, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            scope?: unknown;
            allowedOwnerIds?: unknown;
            expiresInDays?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const maxLen = isDemoMode() ? DEMO_ENTITY_LIMITS.maxStringLength : 100;
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > maxLen) {
            return NextResponse.json({ error: `name is required and must be at most ${maxLen} characters.` }, { status: 400 });
        }

        const rawScope = typeof body.scope === 'string' ? body.scope.trim().toUpperCase() : 'READ';
        if (rawScope !== 'READ' && rawScope !== 'WRITE') {
            return NextResponse.json({ error: 'scope must be READ or WRITE.' }, { status: 400 });
        }
        const scope = rawScope as 'READ' | 'WRITE';

        let allowedOwnerIds: string[] | null = null;
        if (Array.isArray(body.allowedOwnerIds)) {
            const cleaned = body.allowedOwnerIds
                .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                .map((id) => id.trim());
            allowedOwnerIds = Array.from(new Set(cleaned));
            if (allowedOwnerIds.length > 0) {
                const found = await prisma.owner.findMany({
                    where: { id: { in: allowedOwnerIds } },
                    select: { id: true },
                });
                if (found.length !== allowedOwnerIds.length) {
                    return NextResponse.json({ error: 'One or more allowedOwnerIds do not exist.' }, { status: 400 });
                }
            }
        }

        let expiresAt: Date | null = null;
        if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== '') {
            const days = Number(body.expiresInDays);
            if (!Number.isFinite(days) || days < 1 || days > 3650) {
                return NextResponse.json({ error: 'expiresInDays must be between 1 and 3650.' }, { status: 400 });
            }
            expiresAt = new Date(Date.now() + Math.round(days) * 86_400_000);
        }

        const generated = generateScopedApiKey(scope);

        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${API_KEY_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const activeCount = await tx.apiKey.count({ where: { revokedAt: null } });
                if (activeCount >= DEMO_ENTITY_LIMITS.maxApiKeys) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('active API keys', DEMO_ENTITY_LIMITS.maxApiKeys),
                    };
                }
            }

            const created = await tx.apiKey.create({
                data: {
                    name,
                    tokenHash: generated.tokenHash,
                    tokenPrefix: generated.tokenPrefix,
                    tokenLastFour: generated.tokenLastFour,
                    scope,
                    allowedOwnerIds: allowedOwnerIds === null ? undefined : JSON.parse(JSON.stringify(allowedOwnerIds)),
                    createdByUserId: authResult.auth.userId ?? null,
                    expiresAt,
                },
            });
            return { ok: true as const, created };
        });

        if (!txResult.ok) return txResult.response;
        const row = txResult.created;

        return NextResponse.json(
            {
                id: row.id,
                name: row.name,
                tokenPrefix: row.tokenPrefix,
                tokenLastFour: row.tokenLastFour,
                scope: row.scope,
                allowedOwnerIds: row.allowedOwnerIds,
                expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
                createdAt: row.createdAt.toISOString(),
                // Returned ONCE at creation time; only SHA-256 tokenHash is persisted in DB
                token: generated.token,
            },
            { status: 201 }
        );
    } catch (error) {
        console.error('Error creating API key:', error);
        return NextResponse.json({ error: 'Failed to create API key.' }, { status: 500 });
    }
}
