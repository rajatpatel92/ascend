import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { buildBehaviorMap } from '@/lib/activity-helpers';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'accounts-transfer', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            sourceAccountId?: unknown;
            destinationAccountId?: unknown;
            deactivateSourceAccount?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { sourceAccountId, destinationAccountId } = body;

        if (
            typeof sourceAccountId !== 'string' ||
            typeof destinationAccountId !== 'string' ||
            !sourceAccountId.trim() ||
            !destinationAccountId.trim()
        ) {
            return NextResponse.json({ error: 'Source and Destination accounts are required' }, { status: 400 });
        }

        const safeSourceId = sourceAccountId.trim();
        const safeDestId = destinationAccountId.trim();

        if (safeSourceId === safeDestId) {
            return NextResponse.json({ error: 'Source and Destination accounts cannot be the same' }, { status: 400 });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const [sourceAccount, destinationAccount] = await Promise.all([
            prisma.account.findUnique({
                where: { id: safeSourceId },
                include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
            }),
            prisma.account.findUnique({
                where: { id: safeDestId },
                include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
            }),
        ]);

        if (!sourceAccount) {
            return NextResponse.json({ error: 'Source account not found' }, { status: 404 });
        }
        if (!destinationAccount) {
            return NextResponse.json({ error: 'Destination account not found' }, { status: 404 });
        }
        if (!assertAccountAccess(sourceAccount, scope, 'WRITE') || !assertAccountAccess(destinationAccount, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden: you do not have manage access to both accounts.' }, { status: 403 });
        }

        // 1. Fetch all activities for the source account
        const sourceActivities = await prisma.activity.findMany({
            where: { accountId: safeSourceId },
            include: { investment: true, platform: true }
        });

        if (sourceActivities.length === 0) {
            return NextResponse.json({ error: 'No holdings found in the source account to transfer' }, { status: 400 });
        }

        // 2. Map activity types to behaviors
        const activityTypes = await prisma.activityType.findMany();
        const behaviorMap = buildBehaviorMap(activityTypes);

        // 3. Calculate holdings and cost basis per investment
        const holdingsMap = new Map<string, { quantity: number; costBasis: number; investmentId: string; currency: string; platformId: string | null }>();

        // Sort activities by date to properly calculate running average/cost basis
        sourceActivities.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

        for (const activity of sourceActivities) {
            if (!activity.investment) continue;
            const symbol = activity.investment.symbol;
            if (!holdingsMap.has(symbol)) {
                holdingsMap.set(symbol, {
                    quantity: 0,
                    costBasis: 0,
                    investmentId: activity.investment.id,
                    currency: activity.currency,
                    platformId: activity.platformId
                });
            }

            const current = holdingsMap.get(symbol)!;
            const behavior = behaviorMap.get(activity.type) || 'NEUTRAL';
            const absQty = Math.abs(activity.quantity);
            const amount = absQty * activity.price;
            const fee = activity.fee || 0;

            if (behavior === 'ADD') {
                current.quantity += absQty;
                current.costBasis += (amount + fee);
                if (!current.platformId && activity.platformId) {
                    current.platformId = activity.platformId;
                }
            } else if (behavior === 'REMOVE') {
                if (current.quantity > 0) {
                    const removeRatio = Math.min(1, absQty / current.quantity);
                    current.costBasis = Math.max(0, current.costBasis - (current.costBasis * removeRatio));
                }
                current.quantity = Math.max(0, current.quantity - absQty);
                if (current.quantity < 1e-9) {
                    current.quantity = 0;
                    current.costBasis = 0;
                }
            } else if (behavior === 'SPLIT') {
                if (absQty > 0) {
                    current.quantity *= absQty;
                }
            }
        }

        // 4. Generate TRANSFER_IN and TRANSFER_OUT activities for positive holdings
        const transferActivitiesToCreate: Array<{
            investmentId: string;
            type: string;
            date: Date;
            quantity: number;
            price: number;
            fee: number;
            currency: string;
            platformId: string | null;
            accountId: string;
        }> = [];
        const now = new Date();

        for (const [, holding] of Array.from(holdingsMap.entries())) {
            if (holding.quantity > 0.000001) {
                const averageCost = holding.quantity > 0 ? (holding.costBasis / holding.quantity) : 0;

                transferActivitiesToCreate.push({
                    investmentId: holding.investmentId,
                    type: 'TRANSFER_OUT',
                    date: now,
                    quantity: holding.quantity,
                    price: averageCost,
                    fee: 0,
                    currency: holding.currency,
                    platformId: holding.platformId,
                    accountId: safeSourceId
                });

                transferActivitiesToCreate.push({
                    investmentId: holding.investmentId,
                    type: 'TRANSFER_IN',
                    date: now,
                    quantity: holding.quantity,
                    price: averageCost,
                    fee: 0,
                    currency: holding.currency,
                    platformId: destinationAccount.platformId,
                    accountId: safeDestId
                });
            }
        }

        if (transferActivitiesToCreate.length === 0) {
            return NextResponse.json({ error: 'No positive holdings found to transfer' }, { status: 400 });
        }

        // 5. Save all new activities in a transaction (with atomic auth + demo cap checks)
        const txRes = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            if (!txScope.unrestricted) {
                const [txSrc, txDst] = await Promise.all([
                    tx.account.findUnique({ where: { id: safeSourceId }, select: { id: true, ownerships: { select: { ownerId: true, ownershipPercent: true } } } }),
                    tx.account.findUnique({ where: { id: safeDestId }, select: { id: true, ownerships: { select: { ownerId: true, ownershipPercent: true } } } }),
                ]);
                if (!assertAccountAccess(txSrc, txScope, 'WRITE') || !assertAccountAccess(txDst, txScope, 'WRITE')) {
                    return { ok: false as const, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
                }
            }

            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839107)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const existingActivities = await tx.activity.count();
                if (existingActivities + transferActivitiesToCreate.length > DEMO_ENTITY_LIMITS.maxActivities) {
                    return { ok: false as const, response: demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities) };
                }
            }

            await tx.activity.createMany({
                data: transferActivitiesToCreate
            });

            if (body.deactivateSourceAccount === true) {
                await tx.account.update({
                    where: { id: safeSourceId },
                    data: { isActive: false }
                });
            }
            return { ok: true as const };
        });

        if (!txRes.ok) return txRes.response;

        invalidatePortfolioMutationCaches();

        return NextResponse.json({ success: true, transferredHoldingsCount: transferActivitiesToCreate.length / 2 });

    } catch (error) {
        console.error('Error transferring accounts:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}