import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { buildBehaviorMap, isCashLedgerActivityType, normalizeActivityType } from '@/lib/activity-helpers';
import {
    computeSymbolHoldings,
    requiresExistingHolding,
    validateHoldingForActivity,
    validateLedgerNoOversell,
} from '@/lib/symbol-holdings';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

export async function POST(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'activities-batch-update', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ ids?: unknown; updates?: Record<string, unknown> }>(
            req,
            DEMO_MAX_BODY_BYTES
        );
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { ids, updates } = body;

        if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id.trim())) {
            return NextResponse.json({ error: 'No IDs provided' }, { status: 400 });
        }

        if (!updates || typeof updates !== 'object' || Object.keys(updates).length === 0) {
            return NextResponse.json({ error: 'No updates provided' }, { status: 400 });
        }

        const normalizedIds = Array.from(new Set(ids.map((id: string) => id.trim())));

        if (isDemoMode() && normalizedIds.length > DEMO_ENTITY_LIMITS.maxBatchIdsDemo) {
            return NextResponse.json(
                { error: `Demo mode limits batch update to ${DEMO_ENTITY_LIMITS.maxBatchIdsDemo} activities per request.` },
                { status: 400 }
            );
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        const activityUpdates: {
            accountId?: string;
            platformId?: string;
            type?: string;
        } = {};

        if (updates.accountId !== undefined && updates.accountId !== '') {
            if (typeof updates.accountId !== 'string') {
                return NextResponse.json({ error: 'Invalid accountId' }, { status: 400 });
            }
            const account = await prisma.account.findUnique({
                where: { id: updates.accountId.trim() },
                select: {
                    id: true,
                    platformId: true,
                    ownerships: { select: { ownerId: true, ownershipPercent: true } },
                },
            });
            if (!account) {
                return NextResponse.json({ error: 'Selected account does not exist.' }, { status: 400 });
            }
            if (!assertAccountAccess(account, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden: you do not have manage access to the destination account.' }, { status: 403 });
            }
            if (
                updates.platformId !== undefined &&
                updates.platformId !== '' &&
                updates.platformId !== account.platformId
            ) {
                return NextResponse.json(
                    { error: 'Selected account does not belong to the specified platform.' },
                    { status: 400 }
                );
            }
            activityUpdates.accountId = account.id;
            activityUpdates.platformId = account.platformId;
        } else if (updates.platformId !== undefined && updates.platformId !== '') {
            if (!scope.unrestricted) {
                return NextResponse.json({ error: 'Forbidden: restricted users cannot change platform independently of a permitted account.' }, { status: 403 });
            }
            if (typeof updates.platformId !== 'string') {
                return NextResponse.json({ error: 'Invalid platformId' }, { status: 400 });
            }
            const platform = await prisma.platform.findUnique({
                where: { id: updates.platformId.trim() },
                select: { id: true },
            });
            if (!platform) {
                return NextResponse.json({ error: 'Selected platform does not exist.' }, { status: 400 });
            }
            activityUpdates.platformId = platform.id;
        }

        if (updates.type !== undefined && updates.type !== '') {
            if (typeof updates.type !== 'string' || !updates.type.trim()) {
                return NextResponse.json({ error: 'Invalid activity type' }, { status: 400 });
            }
            if (isDemoMode() && !validateMaxStringLength(updates.type)) {
                return NextResponse.json(
                    { error: `Activity type must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                    { status: 400 }
                );
            }
            activityUpdates.type = normalizeActivityType(updates.type);
        }

        const investmentTypeUpdate =
            typeof updates.investmentType === 'string' && updates.investmentType.trim()
                ? updates.investmentType.trim()
                : undefined;

        if (investmentTypeUpdate && !scope.unrestricted) {
            return NextResponse.json(
                { error: 'Forbidden: only unrestricted users can update global investment types.' },
                { status: 403 }
            );
        }

        if (isDemoMode() && !validateMaxStringLength(investmentTypeUpdate)) {
            return NextResponse.json(
                { error: `Investment type must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            if (activityUpdates.accountId && !txScope.unrestricted) {
                const destAcc = await tx.account.findUnique({
                    where: { id: activityUpdates.accountId },
                    select: {
                        id: true,
                        ownerships: { select: { ownerId: true, ownershipPercent: true } },
                    },
                });
                if (!destAcc || !assertAccountAccess(destAcc, txScope, 'WRITE')) {
                    return { ok: false as const, status: 403, error: 'Forbidden: you do not have manage access to the destination account.' };
                }
            }

            const targetActivities = await tx.activity.findMany({
                where: { id: { in: normalizedIds } },
                select: {
                    id: true,
                    investmentId: true,
                    type: true,
                    date: true,
                    quantity: true,
                    accountId: true,
                    platformId: true,
                    account: {
                        select: {
                            id: true,
                            platformId: true,
                            ownerships: { select: { ownerId: true, ownershipPercent: true } },
                        },
                    },
                    investment: { select: { symbol: true } },
                },
            });

            if (targetActivities.length === 0) {
                return { ok: false as const, status: 404, error: 'No matching activities found' };
            }
            if (!txScope.unrestricted && targetActivities.some((act) => !assertAccountAccess(act.account, txScope, 'WRITE'))) {
                return { ok: false as const, status: 403, error: 'Forbidden: you do not have manage access to one or more selected activities.' };
            }

            if (activityUpdates.platformId && !activityUpdates.accountId) {
                const hasMismatchedAccount = targetActivities.some(
                    (act) => act.account && act.account.platformId !== activityUpdates.platformId
                );
                if (hasMismatchedAccount) {
                    return {
                        ok: false as const,
                        status: 400,
                        error: 'One or more selected activities belong to an account on a different platform.',
                    };
                }
            }

            if (activityUpdates.type && !isCashLedgerActivityType(activityUpdates.type)) {
                const hasPureCashRow = targetActivities.some((a) => !a.investmentId);
                if (hasPureCashRow) {
                    return {
                        ok: false as const,
                        status: 400,
                        error: `Cannot change pure cash activities to security type '${activityUpdates.type}'.`,
                    };
                }
            }

            if (activityUpdates.type || activityUpdates.accountId) {
                const investmentIds = Array.from(
                    new Set(targetActivities.map((a) => a.investmentId).filter((id): id is string => Boolean(id)))
                );
                const [allActivities, activityTypes] = await Promise.all([
                    investmentIds.length > 0
                        ? tx.activity.findMany({
                            where: { investmentId: { in: investmentIds } },
                            select: {
                                id: true,
                                investmentId: true,
                                type: true,
                                date: true,
                                quantity: true,
                                accountId: true,
                                platformId: true,
                            },
                            orderBy: [
                                { date: 'asc' },
                                { createdAt: 'asc' },
                                { id: 'asc' },
                            ],
                        })
                        : Promise.resolve([]),
                    tx.activityType.findMany(),
                ]);

                const behaviorMap = buildBehaviorMap(activityTypes);
                const activitiesByInvestment = new Map<string, typeof allActivities>();
                for (const act of allActivities) {
                    if (!act.investmentId) continue;
                    const list = activitiesByInvestment.get(act.investmentId) || [];
                    list.push(act);
                    activitiesByInvestment.set(act.investmentId, list);
                }

                const targetIdSet = new Set(targetActivities.map((a) => a.id));
                const targetsByInvestment = new Map<string, typeof targetActivities>();
                for (const target of targetActivities) {
                    if (!target.investmentId) continue;
                    const list = targetsByInvestment.get(target.investmentId) || [];
                    list.push(target);
                    targetsByInvestment.set(target.investmentId, list);
                }

                for (const [invId, targets] of targetsByInvestment.entries()) {
                    const symbol = targets[0]?.investment?.symbol || 'Symbol';
                    const invActivities = activitiesByInvestment.get(invId) || [];
                    const affectedAccounts = new Set<string>();

                    const simulated = invActivities.map((act) => {
                        if (!targetIdSet.has(act.id)) return act;
                        const nextType = activityUpdates.type || act.type;
                        const nextAccountId = activityUpdates.accountId ?? act.accountId;
                        affectedAccounts.add(act.accountId || '__unassigned__');
                        affectedAccounts.add(nextAccountId || '__unassigned__');
                        return {
                            ...act,
                            type: nextType,
                            accountId: nextAccountId,
                            platformId: activityUpdates.platformId ?? act.platformId,
                        };
                    });

                    for (const target of targets) {
                        const nextType = activityUpdates.type || target.type;
                        const nextAccountId = activityUpdates.accountId ?? target.accountId;
                        if (requiresExistingHolding(nextType)) {
                            const otherActivities = simulated.filter((a) => a.id !== target.id);
                            const holdings = computeSymbolHoldings(otherActivities, behaviorMap);
                            const validation = validateHoldingForActivity({
                                symbol,
                                type: nextType,
                                accountId: nextAccountId,
                                holdings,
                                quantity: target.quantity,
                                date: target.date,
                                activities: otherActivities,
                                behaviorMap,
                            });
                            if (!validation.valid) {
                                return {
                                    ok: false as const,
                                    status: 400,
                                    error:
                                        validation.message ||
                                        'Batch update violates holding requirements.',
                                    code: validation.code,
                                };
                            }
                        }
                    }

                    const ledgerCheck = validateLedgerNoOversell(
                        simulated,
                        behaviorMap,
                        symbol,
                        { targetAccountIds: affectedAccounts }
                    );
                    if (!ledgerCheck.valid) {
                        return {
                            ok: false as const,
                            status: 400,
                            error:
                                ledgerCheck.message ||
                                'Batch update would leave downstream activities without held shares.',
                            code: ledgerCheck.code,
                        };
                    }
                }
            }

            if (Object.keys(activityUpdates).length > 0) {
                await tx.activity.updateMany({
                    where: { id: { in: normalizedIds } },
                    data: activityUpdates,
                });
            }

            if (investmentTypeUpdate) {
                const investmentIds = Array.from(
                    new Set(targetActivities.map((a) => a.investmentId).filter((id): id is string => Boolean(id)))
                );
                if (investmentIds.length > 0) {
                    await tx.investment.updateMany({
                        where: { id: { in: investmentIds } },
                        data: { type: investmentTypeUpdate },
                    });
                }
            }

            return { ok: true as const, count: targetActivities.length };
        });

        if (!txResult.ok) {
            return NextResponse.json(
                { error: txResult.error, code: txResult.code },
                { status: txResult.status }
            );
        }

        invalidatePortfolioMutationCaches();

        return NextResponse.json({ success: true, count: txResult.count });
    } catch (error) {
        console.error('Batch update failed:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
