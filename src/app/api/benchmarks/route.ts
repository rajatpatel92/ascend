
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { extractAmfiSchemeCode, formatAmfiSymbol } from '@/lib/amfi';
import { extractUlipSfinCode, formatUlipSymbol } from '@/lib/ulip';
import { auth } from '@/auth';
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

export async function GET() {
    const session = await auth();
    if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const benchmarks = await prisma.benchmark.findMany({
            orderBy: { name: 'asc' }
        });
        return NextResponse.json(benchmarks);
    } catch (error) {
        return NextResponse.json({ error: 'Failed to fetch benchmarks' }, { status: 500 });
    }
}

export async function POST(req: Request) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'benchmarks-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ symbol?: unknown; name?: unknown }>(
            req,
            DEMO_MAX_BODY_BYTES
        );
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { symbol: rawSymbol, name } = body;
        const trimmedSymbol = typeof rawSymbol === 'string' ? rawSymbol.trim() : '';
        const amfiCode = trimmedSymbol ? extractAmfiSchemeCode(trimmedSymbol) : null;
        const ulipSfin = !amfiCode && trimmedSymbol ? extractUlipSfinCode(trimmedSymbol) : null;
        const symbol = amfiCode
            ? formatAmfiSymbol(amfiCode)
            : ulipSfin
              ? formatUlipSymbol(ulipSfin)
              : trimmedSymbol;

        if (!symbol || typeof name !== 'string' || !name.trim()) {
            return NextResponse.json({ error: 'Symbol and Name are required' }, { status: 400 });
        }

        const safeName = name.trim();

        if (isDemoMode()) {
            if (!validateMaxStringLength(name) || !validateMaxStringLength(symbol, 32)) {
                return NextResponse.json(
                    { error: `Benchmark name must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                    { status: 400 }
                );
            }
            const cached = await prisma.marketDataCache.findUnique({
                where: { symbol },
                select: { symbol: true, price: true },
            });
            if (!cached || cached.price <= 0) {
                return NextResponse.json(
                    { error: 'In demo mode, please choose a benchmark symbol from the pre-loaded demo catalog.' },
                    { status: 400 }
                );
            }
        }

        const txRes = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839110)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.benchmark.count();
                if (count >= DEMO_ENTITY_LIMITS.maxBenchmarks) {
                    return { ok: false as const, response: demoLimitResponse('benchmarks', DEMO_ENTITY_LIMITS.maxBenchmarks) };
                }
            }
            const benchmark = await tx.benchmark.create({
                data: {
                    symbol,
                    name: safeName,
                    isSystem: false
                }
            });
            return { ok: true as const, benchmark };
        });

        if (!txRes.ok) return txRes.response;

        invalidatePortfolioMutationCaches();

        return NextResponse.json(txRes.benchmark);
    } catch (error) {
        return NextResponse.json({ error: 'Failed to create benchmark' }, { status: 500 });
    }
}
