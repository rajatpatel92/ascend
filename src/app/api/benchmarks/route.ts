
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
        const bounded = await readDemoBoundedJson<{
            symbol?: unknown;
            name?: unknown;
            components?: unknown;
        }>(req, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { symbol: rawSymbol, name, components: rawComponents } = body;

        if (typeof name !== 'string' || !name.trim()) {
            return NextResponse.json({ error: 'Name is required.' }, { status: 400 });
        }
        const safeName = name.trim();

        let components: Array<{ symbol: string; weight: number }> | undefined;
        let symbol = '';

        if (rawComponents !== undefined && rawComponents !== null) {
            if (!Array.isArray(rawComponents) || rawComponents.length < 2 || rawComponents.length > 8) {
                return NextResponse.json(
                    { error: 'Blended benchmark requires between 2 and 8 components.' },
                    { status: 400 }
                );
            }
            const parsed: Array<{ symbol: string; weight: number }> = [];
            const seen = new Set<string>();
            let weightSum = 0;
            for (const entry of rawComponents) {
                const rawSym = typeof entry?.symbol === 'string' ? entry.symbol.trim().toUpperCase() : '';
                const weight = Number(entry?.weight);
                if (!rawSym || rawSym.length > 32) {
                    return NextResponse.json({ error: 'Each component needs a valid symbol.' }, { status: 400 });
                }
                if (seen.has(rawSym)) {
                    return NextResponse.json({ error: `Duplicate component symbol: ${rawSym}` }, { status: 400 });
                }
                if (!Number.isFinite(weight) || weight <= 0 || weight > 100) {
                    return NextResponse.json({ error: 'Component weights must be between 0.01 and 100.' }, { status: 400 });
                }
                seen.add(rawSym);
                weightSum += weight;
                parsed.push({ symbol: rawSym, weight: Math.round(weight * 100) / 100 });
            }
            if (Math.abs(weightSum - 100) > 0.05) {
                return NextResponse.json(
                    { error: `Component weights must sum to 100% (currently ${weightSum.toFixed(2)}%).` },
                    { status: 400 }
                );
            }
            components = parsed;
            const providedSym = typeof rawSymbol === 'string' ? rawSymbol.trim().toUpperCase() : '';
            if (providedSym) {
                symbol = providedSym.startsWith('BLEND:') ? providedSym : `BLEND:${providedSym.replace(/[^A-Z0-9_-]/g, '').slice(0, 24)}`;
            } else {
                const slug = safeName.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
                symbol = `BLEND:${slug || 'CUSTOM'}_${Date.now().toString(36).slice(-4).toUpperCase()}`;
            }

            if (isDemoMode()) {
                for (const comp of components) {
                    const cached = await prisma.marketDataCache.findUnique({
                        where: { symbol: comp.symbol },
                        select: { symbol: true, price: true },
                    });
                    if (!cached || cached.price <= 0) {
                        return NextResponse.json(
                            { error: `In demo mode, component ${comp.symbol} must exist in the pre-loaded demo catalog.` },
                            { status: 400 }
                        );
                    }
                }
            }
        } else {
            const trimmedSymbol = typeof rawSymbol === 'string' ? rawSymbol.trim() : '';
            const amfiCode = trimmedSymbol ? extractAmfiSchemeCode(trimmedSymbol) : null;
            const ulipSfin = !amfiCode && trimmedSymbol ? extractUlipSfinCode(trimmedSymbol) : null;
            symbol = amfiCode
                ? formatAmfiSymbol(amfiCode)
                : ulipSfin
                  ? formatUlipSymbol(ulipSfin)
                  : trimmedSymbol;

            if (!symbol) {
                return NextResponse.json({ error: 'Symbol and Name are required' }, { status: 400 });
            }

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
                    ...(components ? { components } : {}),
                    isSystem: false,
                },
            });
            return { ok: true as const, benchmark };
        });

        if (!txRes.ok) return txRes.response;

        invalidatePortfolioMutationCaches();

        return NextResponse.json(txRes.benchmark);
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
            return NextResponse.json({ error: 'A benchmark with that symbol already exists.' }, { status: 409 });
        }
        return NextResponse.json({ error: 'Failed to create benchmark' }, { status: 500 });
    }
}
