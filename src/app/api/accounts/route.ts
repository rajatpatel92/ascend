import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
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
    if (!authResult.authorized) return authResult.response;

    const { searchParams } = new URL(request.url);
    const platformId = searchParams.get('platformId');
    const includeInactive = searchParams.get('includeInactive') === 'true';

    try {
        const where: any = {};
        if (platformId) {
            where.platformId = platformId;
        }
        if (!includeInactive) {
            where.isActive = true;
        }

        const accounts = await prisma.account.findMany({
            where,
            include: {
                platform: true,
                ownerships: {
                    include: {
                        owner: {
                            select: {
                                id: true,
                                name: true,
                                costBasisMethod: true,
                                taxJurisdiction: true,
                            },
                        },
                    },
                },
            },
            orderBy: { name: 'asc' }
        });
        return NextResponse.json(accounts);
    } catch (error) {
        console.error('Error fetching accounts:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'accounts-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            type?: unknown;
            platformId?: string;
            currency?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { name, type, platformId, currency } = body;

        if (typeof name !== 'string' || !name.trim() || typeof type !== 'string' || !type.trim() || !platformId) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        if (isDemoMode()) {
            if (
                !validateMaxStringLength(name) ||
                !validateMaxStringLength(type) ||
                !validateMaxStringLength(currency, 16)
            ) {
                return NextResponse.json(
                    { error: `Account fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                    { status: 400 }
                );
            }
        }

        const safeName = typeof name === 'string' ? name.trim() : name;
        const safeType = typeof type === 'string' ? type.trim() : type;
        const safeCurrency = typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : 'USD';

        const txRes = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839108)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.account.count();
                if (count >= DEMO_ENTITY_LIMITS.maxAccounts) {
                    return { ok: false as const, response: demoLimitResponse('accounts', DEMO_ENTITY_LIMITS.maxAccounts) };
                }
            }

            const account = await tx.account.create({
                data: {
                    name: safeName,
                    type: safeType,
                    platformId,
                    currency: safeCurrency
                },
                include: { platform: true }
            });
            return { ok: true as const, account };
        });

        if (!txRes.ok) return txRes.response;
        invalidatePortfolioMutationCaches();

        return NextResponse.json(txRes.account);
    } catch (error) {
        console.error('Error creating account:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
