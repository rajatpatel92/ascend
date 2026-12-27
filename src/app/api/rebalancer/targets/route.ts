import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import {
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

const MAX_DEMO_TARGET_ALLOCATIONS = 50;

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;


    try {
        const targets = await prisma.targetAllocation.findMany({
            where: { scopeKey: 'global' },
            orderBy: { symbol: 'asc' }
        });
        return NextResponse.json({ targets });
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'rebalancer-targets', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ targets?: unknown }>(request, 64 * 1024);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { targets } = body;

        if (!Array.isArray(targets)) {
            return NextResponse.json({ error: 'targets must be an array' }, { status: 400 });
        }

        if (isDemoMode() && targets.length > MAX_DEMO_TARGET_ALLOCATIONS) {
            return demoLimitResponse('target allocations', MAX_DEMO_TARGET_ALLOCATIONS);
        }

        const deduped = new Map<string, { symbol: string; targetPercentage: number; yearlyDriftAdjustment: number | null }>();
        for (const entry of targets) {
            const sym = entry?.symbol;
            const pct = Number(entry?.targetPercentage);
            const rawDrift = entry?.yearlyDriftAdjustment;
            let drift: number | null = null;
            if (rawDrift !== undefined && rawDrift !== null && rawDrift !== '') {
                const parsedDrift = Number(rawDrift);
                if (!Number.isFinite(parsedDrift) || Math.abs(parsedDrift) > 100) {
                    return NextResponse.json({ error: 'Invalid yearlyDriftAdjustment' }, { status: 400 });
                }
                drift = parsedDrift;
            }
            if (typeof sym !== 'string' || !sym.trim() || !Number.isFinite(pct) || pct < 0 || pct > 100) {
                return NextResponse.json({ error: 'Invalid target allocation entry' }, { status: 400 });
            }
            if (isDemoMode() && !validateMaxStringLength(sym, 32)) {
                return NextResponse.json({ error: 'Invalid target allocation entry' }, { status: 400 });
            }
            const normalizedSym = sym.trim().toUpperCase();
            deduped.set(normalizedSym, { symbol: normalizedSym, targetPercentage: pct, yearlyDriftAdjustment: drift });
        }

        const normalizedTargets = Array.from(deduped.values());
        if (isDemoMode() && normalizedTargets.length > MAX_DEMO_TARGET_ALLOCATIONS) {
            return demoLimitResponse('target allocations', MAX_DEMO_TARGET_ALLOCATIONS);
        }

        const inputSymbols = normalizedTargets.map((t) => t.symbol);

        // Delete targets that are no longer in payload and upsert remaining targets in a single transaction
        const upsertOperations = normalizedTargets.map((t) =>
            prisma.targetAllocation.upsert({
                where: { scopeKey_symbol: { scopeKey: 'global', symbol: t.symbol } },
                create: {
                    scopeKey: 'global',
                    symbol: t.symbol,
                    targetPercentage: t.targetPercentage,
                    yearlyDriftAdjustment: t.yearlyDriftAdjustment,
                    lastAdjustmentDate: new Date()
                },
                update: {
                    targetPercentage: t.targetPercentage,
                    yearlyDriftAdjustment: t.yearlyDriftAdjustment
                }
            })
        );

        const [, ...results] = await prisma.$transaction([
            prisma.targetAllocation.deleteMany({
                where: {
                    scopeKey: 'global',
                    symbol: {
                        notIn: inputSymbols
                    }
                }
            }),
            ...upsertOperations
        ]);

        return NextResponse.json({ success: true, targets: results });
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}
