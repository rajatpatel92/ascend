import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    try {
        const platforms = await prisma.platform.findMany();
        return NextResponse.json(platforms);
    } catch {
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'platforms-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            return NextResponse.json({ error: 'Only unrestricted users or admins can create global platforms.' }, { status: 403 });
        }
        const bounded = await readDemoBoundedJson<{ name?: unknown; currency?: unknown }>(
            request,
            DEMO_MAX_BODY_BYTES
        );
        if (!bounded.ok) return bounded.response;
        const { name, currency } =
            bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (!name || typeof name !== 'string' || !name.trim()) return NextResponse.json({ error: 'Name required' }, { status: 400 });

        if (isDemoMode()) {
            if (!validateMaxStringLength(name) || !validateMaxStringLength(currency, 16)) {
                return NextResponse.json(
                    { error: `Platform fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                    { status: 400 }
                );
            }
        }

        const safeName = name.trim();
        const safeCurrency = typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : 'USD';
        const slug = safeName.toLowerCase().replace(/\s+/g, '-');

        const txRes = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839109)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.platform.count();
                if (count >= DEMO_ENTITY_LIMITS.maxPlatforms) {
                    return { ok: false as const, response: demoLimitResponse('platforms', DEMO_ENTITY_LIMITS.maxPlatforms) };
                }
            }

            const platform = await tx.platform.create({
                data: {
                    name: safeName,
                    slug,
                    currency: safeCurrency
                },
            });
            return { ok: true as const, platform };
        });

        if (!txRes.ok) return txRes.response;
        invalidatePortfolioMutationCaches();

        return NextResponse.json(txRes.platform);
    } catch {
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
