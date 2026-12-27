import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    buildBehaviorMap,
    isCashLedgerActivityType,
    normalizeActivityType,
    validateActivityMetadataInput,
} from '@/lib/activity-helpers';
import { Prisma } from '@prisma/client';
import {
    computeSymbolHoldings,
    isSellActivityType,
    parseStrictActivityDate,
    parseStrictNumber,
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

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'activities-write', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const bounded = await readDemoBoundedJson<{
            date?: unknown;
            type?: unknown;
            quantity?: unknown;
            price?: unknown;
            fee?: unknown;
            currency?: unknown;
            platformId?: unknown;
            accountId?: unknown;
            fxRateToUsd?: unknown;
            fxRateToAccount?: unknown;
            fxRateSource?: unknown;
            lotSelection?: unknown;
            notes?: unknown;
            externalRef?: unknown;
            meta?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { date, type, quantity, price, fee, currency, platformId, accountId } = body;

        const parsedDate = parseStrictActivityDate(date);
        const parsedQty = parseStrictNumber(quantity);
        const parsedPrice = parseStrictNumber(price);
        const parsedFee =
            fee === undefined || fee === null || fee === '' ? 0 : parseStrictNumber(fee);
        const normalizedType = typeof type === 'string' ? normalizeActivityType(type) : '';
        const normalizedCurrency =
            typeof currency === 'string' ? currency.trim().toUpperCase() : '';
        const trimmedPlatformId = typeof platformId === 'string' ? platformId.trim() : '';
        const normalizedAccountId =
            typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;

        if (accountId !== undefined && accountId !== null && typeof accountId !== 'string') {
            return NextResponse.json({ error: 'Invalid accountId' }, { status: 400 });
        }

        const metaCheck = validateActivityMetadataInput(body as Record<string, unknown>, normalizedType);
        if (!metaCheck.ok) {
            return NextResponse.json({ error: metaCheck.error }, { status: 400 });
        }
        const metaFields = metaCheck.data;

        if (
            isDemoMode() &&
            (!validateMaxStringLength(normalizedType) || !validateMaxStringLength(normalizedCurrency, 16))
        ) {
            return NextResponse.json(
                { error: `Activity fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        if (
            !parsedDate ||
            !normalizedType ||
            normalizedType.length > 64 ||
            !normalizedCurrency ||
            normalizedCurrency.length > 16 ||
            !trimmedPlatformId ||
            parsedQty === null ||
            parsedQty <= 0 ||
            parsedPrice === null ||
            parsedPrice < 0 ||
            parsedFee === null ||
            parsedFee < 0
        ) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        // Validate account/platform existence and linkage
        if (normalizedAccountId) {
            const account = await prisma.account.findUnique({
                where: { id: normalizedAccountId },
                select: {
                    id: true,
                    platformId: true,
                    ownerships: {
                        select: { ownerId: true, ownershipPercent: true },
                    },
                },
            });
            if (!account) {
                return NextResponse.json(
                    { error: 'Selected account does not exist.' },
                    { status: 400 }
                );
            }
            if (!assertAccountAccess(account, scope, 'WRITE')) {
                return NextResponse.json(
                    { error: 'Forbidden: you do not have manage access to the destination account.' },
                    { status: 403 }
                );
            }
            if (account.platformId !== trimmedPlatformId) {
                return NextResponse.json(
                    { error: 'Selected account does not belong to the specified platform.' },
                    { status: 400 }
                );
            }
        } else {
            if (!scope.unrestricted) {
                return NextResponse.json(
                    { error: 'Forbidden: restricted users must specify a permitted account.' },
                    { status: 403 }
                );
            }
            const platform = await prisma.platform.findUnique({
                where: { id: trimmedPlatformId },
                select: { id: true },
            });
            if (!platform) {
                return NextResponse.json(
                    { error: 'Selected platform does not exist.' },
                    { status: 400 }
                );
            }
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            if (normalizedAccountId && !txScope.unrestricted) {
                const destAcc = await tx.account.findUnique({
                    where: { id: normalizedAccountId },
                    select: { id: true, ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                if (!destAcc || !assertAccountAccess(destAcc, txScope, 'WRITE')) {
                    return {
                        ok: false as const,
                        status: 403,
                        error: 'Forbidden: you do not have manage access to the destination account.',
                    };
                }
            }

            const existing = await tx.activity.findUnique({
                where: { id },
                include: {
                    investment: true,
                    account: {
                        include: {
                            ownerships: {
                                select: { ownerId: true, ownershipPercent: true },
                            },
                        },
                    },
                },
            });

            if (!existing) {
                return {
                    ok: false as const,
                    status: 404,
                    error: 'Activity not found',
                };
            }
            if (!assertAccountAccess(existing.account, txScope, 'WRITE')) {
                return {
                    ok: false as const,
                    status: 403,
                    error: 'Forbidden: you do not have manage access to this activity.',
                };
            }

            const existingNormalizedType = normalizeActivityType(existing.type);
            const typeChanged = existingNormalizedType !== normalizedType;
            const accountChanged = (existing.accountId || null) !== normalizedAccountId;
            const qtyChanged = Math.abs(existing.quantity - parsedQty) > 1e-9;
            const existingDay = existing.date ? new Date(existing.date).toISOString().split('T')[0] : '';
            const nextDay = parsedDate.toISOString().split('T')[0];
            const dateChanged = existingDay !== nextDay;

            const needsSellValidation = isSellActivityType(normalizedType);
            const needsHoldingValidation =
                requiresExistingHolding(normalizedType) &&
                (typeChanged || accountChanged || dateChanged);

            if (!existing.investmentId && !isCashLedgerActivityType(normalizedType)) {
                return {
                    ok: false as const,
                    status: 400,
                    error: `Activity type '${normalizedType}' requires an associated security symbol.`,
                };
            }
            if (
                typeChanged &&
                existing.investmentId &&
                (normalizedType === 'ACCOUNT_FEE' || normalizedType === 'TAX_WITHHELD' || normalizedType === 'FX_CONVERSION')
            ) {
                return {
                    ok: false as const,
                    status: 400,
                    error: `Cannot change a security activity to cash-only type '${normalizedType}'.`,
                };
            }

            if (
                existing.investment &&
                existing.investmentId &&
                (needsSellValidation ||
                    needsHoldingValidation ||
                    typeChanged ||
                    accountChanged ||
                    qtyChanged ||
                    dateChanged)
            ) {
                const [siblingActivities, activityTypes] = await Promise.all([
                    tx.activity.findMany({
                        where: { investmentId: existing.investmentId },
                        select: {
                            id: true,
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
                    }),
                    tx.activityType.findMany(),
                ]);

                const behaviorMap = buildBehaviorMap(activityTypes);
                const existingBehavior =
                    behaviorMap.get(existing.type) ||
                    behaviorMap.get(existingNormalizedType) ||
                    'NEUTRAL';
                const newBehavior = behaviorMap.get(normalizedType) || 'NEUTRAL';

                if (needsSellValidation || needsHoldingValidation) {
                    const useHistoricalDateScope =
                        !isSellActivityType(normalizedType) &&
                        !typeChanged &&
                        !accountChanged;
                    const holdings = computeSymbolHoldings(siblingActivities, behaviorMap, {
                        excludeActivityId: id,
                        asOfDate: useHistoricalDateScope ? parsedDate : undefined,
                    });
                    const validation = validateHoldingForActivity({
                        symbol: existing.investment.symbol,
                        type: normalizedType,
                        accountId: normalizedAccountId,
                        holdings,
                        quantity: parsedQty,
                        date: parsedDate,
                        activities: siblingActivities,
                        behaviorMap,
                        excludeActivityId: id,
                    });
                    if (!validation.valid) {
                        return {
                            ok: false as const,
                            status: 400,
                            error: validation.message || 'Invalid activity for current holdings.',
                            code: validation.code,
                        };
                    }
                }

                if (
                    (existingBehavior === 'ADD' ||
                        existingBehavior === 'SPLIT' ||
                        newBehavior === 'ADD' ||
                        newBehavior === 'SPLIT') &&
                    (typeChanged || accountChanged || qtyChanged || dateChanged)
                ) {
                    const simulated = siblingActivities.map((a) =>
                        a.id === id
                            ? {
                                  ...a,
                                  type: normalizedType,
                                  date: parsedDate,
                                  quantity: parsedQty,
                                  accountId: normalizedAccountId,
                              }
                            : a
                    );
                    const affectsAllAccounts =
                        existingBehavior === 'SPLIT' || newBehavior === 'SPLIT';
                    const targetAccountIds = affectsAllAccounts
                        ? undefined
                        : new Set([
                              existing.accountId || '__unassigned__',
                              normalizedAccountId || '__unassigned__',
                          ]);
                    const ledgerCheck = validateLedgerNoOversell(
                        simulated,
                        behaviorMap,
                        existing.investment.symbol,
                        targetAccountIds ? { targetAccountIds } : undefined
                    );
                    if (!ledgerCheck.valid) {
                        return {
                            ok: false as const,
                            status: 400,
                            error:
                                ledgerCheck.message ||
                                'Edit would leave downstream activities without held shares.',
                            code: ledgerCheck.code,
                        };
                    }
                }
            }

            const metadataUpdateData: Record<string, unknown> = {
                ...(metaFields.fxRateToUsd !== undefined ? { fxRateToUsd: metaFields.fxRateToUsd } : {}),
                ...(metaFields.fxRateToAccount !== undefined ? { fxRateToAccount: metaFields.fxRateToAccount } : {}),
                ...(metaFields.fxRateSource !== undefined ? { fxRateSource: metaFields.fxRateSource } : {}),
                ...(metaFields.lotSelection !== undefined
                    ? {
                          lotSelection:
                              metaFields.lotSelection === null
                                  ? Prisma.DbNull
                                  : (metaFields.lotSelection as unknown as Prisma.InputJsonValue),
                      }
                    : {}),
                ...(metaFields.notes !== undefined ? { notes: metaFields.notes } : {}),
                ...(metaFields.externalRef !== undefined ? { externalRef: metaFields.externalRef } : {}),
                ...(metaFields.meta !== undefined
                    ? {
                          meta:
                              metaFields.meta === null
                                  ? Prisma.DbNull
                                  : (metaFields.meta as unknown as Prisma.InputJsonValue),
                      }
                    : {}),
            };

            const activity = await tx.activity.update({
                where: { id },
                data: {
                    date: parsedDate,
                    type: normalizedType,
                    quantity: parsedQty,
                    price: parsedPrice,
                    fee: parsedFee,
                    currency: normalizedCurrency,
                    platformId: trimmedPlatformId,
                    accountId: normalizedAccountId,
                    ...metadataUpdateData,
                },
            });

            return { ok: true as const, activity };
        }, { isolationLevel: 'Serializable' });

        if (!txResult.ok) {
            return NextResponse.json(
                { error: txResult.error, code: txResult.code },
                { status: txResult.status }
            );
        }

        invalidatePortfolioMutationCaches();

        return NextResponse.json(txResult.activity);
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2034') {
            return NextResponse.json(
                { error: 'Concurrent portfolio update conflict. Please retry.' },
                { status: 409 }
            );
        }
        console.error('Error updating activity:', error);
        return NextResponse.json({ error: 'Error updating activity' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'activities-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const txResult = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            if (!txScope.unrestricted) {
                const existing = await tx.activity.findUnique({
                    where: { id },
                    include: {
                        account: {
                            include: {
                                ownerships: {
                                    select: { ownerId: true, ownershipPercent: true },
                                },
                            },
                        },
                    },
                });
                if (!existing) {
                    return { ok: false as const, status: 404, error: 'Activity not found' };
                }
                if (!assertAccountAccess(existing.account, txScope, 'WRITE')) {
                    return {
                        ok: false as const,
                        status: 403,
                        error: 'Forbidden: you do not have manage access to this activity.',
                    };
                }
            }
            await tx.activity.delete({ where: { id } });
            return { ok: true as const };
        });

        if (!txResult.ok) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        invalidatePortfolioMutationCaches();

        return NextResponse.json({ success: true });
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2025') {
            return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
        }
        console.error('Error deleting activity:', error);
        return NextResponse.json({ error: 'Error deleting activity' }, { status: 500 });
    }
}
