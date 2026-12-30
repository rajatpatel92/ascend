import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEFAULT_TAX_PROXY_PAIRS,
    VALID_TAX_PROXY_JURISDICTIONS,
    normalizeProxySymbol,
} from '@/lib/tax-proxy-defaults';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-proxies-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawJur = searchParams.get('jurisdiction')?.trim().toUpperCase();
        const ownerId = searchParams.get('ownerId')?.trim() || null;

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const where: Record<string, unknown> = {};

        if (rawJur && (VALID_TAX_PROXY_JURISDICTIONS as readonly string[]).includes(rawJur)) {
            where.jurisdiction = rawJur;
        }
        if (ownerId) {
            if (!assertOwnerAccess(ownerId, scope, 'READ')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }
            where.OR = [{ ownerId: null }, { ownerId }];
        } else if (!scope.unrestricted) {
            const allowed = Array.from(scope.allowedOwnerIds || []);
            where.OR = [{ ownerId: null }, { ownerId: { in: allowed } }];
        }

        const pairs = await prisma.taxProxyPair.findMany({
            where,
            include: { owner: { select: { id: true, name: true } } },
            orderBy: [{ jurisdiction: 'asc' }, { sourceSymbol: 'asc' }, { proxySymbol: 'asc' }],
        });

        return NextResponse.json(pairs);
    } catch (error) {
        console.error('Error loading tax proxy pairs:', error);
        return NextResponse.json({ error: 'Failed to load tax proxy pairs.' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-proxies-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const bounded = await readDemoBoundedJson<{
            action?: unknown;
            ownerId?: unknown;
            sourceSymbol?: unknown;
            proxySymbol?: unknown;
            jurisdiction?: unknown;
            reason?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (body.action === 'restoreDefaults') {
            if (!scope.unrestricted) {
                return NextResponse.json(
                    { error: 'Only administrators or unrestricted users can restore default proxy pairs.' },
                    { status: 403 }
                );
            }
            let restored = 0;
            for (const item of DEFAULT_TAX_PROXY_PAIRS) {
                const existing = await prisma.taxProxyPair.findFirst({
                    where: {
                        ownerId: null,
                        sourceSymbol: item.sourceSymbol,
                        proxySymbol: item.proxySymbol,
                    },
                    select: { id: true },
                });
                if (!existing) {
                    await prisma.taxProxyPair.create({
                        data: {
                            ownerId: null,
                            sourceSymbol: item.sourceSymbol,
                            proxySymbol: item.proxySymbol,
                            jurisdiction: item.jurisdiction,
                            reason: item.reason,
                            isSystem: true,
                        },
                    });
                    restored++;
                }
            }
            invalidatePortfolioMutationCaches();
            return NextResponse.json({ restored });
        }

        const sourceSymbol = normalizeProxySymbol(body.sourceSymbol);
        const proxySymbol = normalizeProxySymbol(body.proxySymbol);
        const jurisdiction =
            typeof body.jurisdiction === 'string' ? body.jurisdiction.trim().toUpperCase() : 'CA';
        const reason =
            typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) || null : null;
        const ownerId =
            typeof body.ownerId === 'string' && body.ownerId.trim() ? body.ownerId.trim() : null;

        if (!sourceSymbol || !proxySymbol) {
            return NextResponse.json(
                { error: 'Source symbol and proxy symbol are required.' },
                { status: 400 }
            );
        }
        if (sourceSymbol === proxySymbol) {
            return NextResponse.json(
                { error: 'Proxy symbol must be different from source symbol.' },
                { status: 400 }
            );
        }
        if (!(VALID_TAX_PROXY_JURISDICTIONS as readonly string[]).includes(jurisdiction)) {
            return NextResponse.json({ error: 'jurisdiction must be CA, US, or IN.' }, { status: 400 });
        }
        if (ownerId) {
            if (!assertOwnerAccess(ownerId, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }
        } else if (!scope.unrestricted) {
            return NextResponse.json(
                { error: 'Select one of your accessible owners for a custom pair.' },
                { status: 403 }
            );
        }

        const existing = await prisma.taxProxyPair.findFirst({
            where: { ownerId, sourceSymbol, proxySymbol },
            select: { id: true },
        });
        if (existing) {
            return NextResponse.json(
                { error: `Proxy pair ${sourceSymbol} → ${proxySymbol} already exists.` },
                { status: 409 }
            );
        }

        if (isDemoMode()) {
            const count = await prisma.taxProxyPair.count();
            if (count >= DEMO_ENTITY_LIMITS.maxTaxProxyPairs) {
                return demoLimitResponse('tax proxy pairs', DEMO_ENTITY_LIMITS.maxTaxProxyPairs);
            }
        }

        const created = await prisma.taxProxyPair.create({
            data: {
                ownerId,
                sourceSymbol,
                proxySymbol,
                jurisdiction,
                reason,
                isSystem: false,
            },
            include: { owner: { select: { id: true, name: true } } },
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json(created, { status: 201 });
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
            return NextResponse.json({ error: 'This proxy pair already exists.' }, { status: 409 });
        }
        console.error('Error creating tax proxy pair:', error);
        return NextResponse.json({ error: 'Failed to save tax proxy pair.' }, { status: 500 });
    }
}
