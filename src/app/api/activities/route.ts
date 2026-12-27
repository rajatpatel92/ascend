import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import {
    assertAccountAccess,
    filterActivitiesByOwnerScope,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import {
    buildBehaviorMap,
    isCashLedgerActivityType,
    normalizeActivityType,
    validateActivityMetadataInput,
} from '@/lib/activity-helpers';
import { Prisma } from '@prisma/client';
import {
    canonicalizeSymbolInput,
    computeSymbolHoldings,
    MAX_SYMBOL_LENGTH,
    parseStrictActivityDate,
    parseStrictNumber,
    requiresExistingHolding,
    validateHoldingForActivity,
} from '@/lib/symbol-holdings';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'activities-write', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            symbol?: unknown;
            type?: unknown;
            date?: unknown;
            quantity?: unknown;
            price?: unknown;
            fee?: unknown;
            platformId?: unknown;
            accountId?: unknown;
            currency?: unknown;
            name?: unknown;
            investmentType?: unknown;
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
        const { symbol: rawSymbol, type, date, quantity, price, fee, platformId, accountId, currency } = body;
        const canonicalSymbol = canonicalizeSymbolInput(rawSymbol);

        const normalizedType = typeof type === 'string' ? normalizeActivityType(type) : '';
        const isPureCash = !canonicalSymbol && isCashLedgerActivityType(normalizedType);
        const parsedDate = parseStrictActivityDate(date);
        const parsedQty = parseStrictNumber(quantity);
        const parsedPrice = parseStrictNumber(price);
        const parsedFee =
            fee === undefined || fee === null || fee === '' ? 0 : parseStrictNumber(fee);
        const trimmedPlatformId = typeof platformId === 'string' ? platformId.trim() : '';
        const normalizedCurrency =
            typeof currency === 'string' ? currency.trim().toUpperCase() : '';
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

        let providedName: string | undefined;
        if (body.name !== undefined && body.name !== null) {
            if (typeof body.name !== 'string') {
                return NextResponse.json({ error: 'Invalid investment name' }, { status: 400 });
            }
            providedName = body.name.trim() || undefined;
        }

        let providedInvestmentType: string | undefined;
        if (body.investmentType !== undefined && body.investmentType !== null) {
            if (typeof body.investmentType !== 'string') {
                return NextResponse.json({ error: 'Invalid investment type' }, { status: 400 });
            }
            providedInvestmentType = body.investmentType.trim() || undefined;
        }

        if (
            isDemoMode() &&
            (!validateMaxStringLength(providedName) ||
                !validateMaxStringLength(providedInvestmentType) ||
                !validateMaxStringLength(normalizedType) ||
                !validateMaxStringLength(normalizedCurrency, 16))
        ) {
            return NextResponse.json(
                { error: `Activity fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        if (
            (!isPureCash && (!canonicalSymbol || canonicalSymbol.length > MAX_SYMBOL_LENGTH)) ||
            !normalizedType ||
            normalizedType.length > 64 ||
            !parsedDate ||
            !trimmedPlatformId ||
            !normalizedCurrency ||
            normalizedCurrency.length > 16 ||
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
                    { error: 'Forbidden: you do not have manage access to this account.' },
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

        const existingInvestment = !isPureCash
            ? await prisma.investment.findUnique({
                  where: { symbol: canonicalSymbol },
                  select: { id: true },
              })
            : null;

        if (!isPureCash && isDemoMode() && !existingInvestment) {
            const cachedSymbol = await prisma.marketDataCache.findUnique({
                where: { symbol: canonicalSymbol },
                select: { symbol: true, price: true },
            });
            if (!cachedSymbol || cachedSymbol.price <= 0) {
                return NextResponse.json(
                    {
                        error: 'In demo mode, please choose a symbol from the pre-loaded demo catalog (search for tickers like AAPL, GOOGL, AMZN, VOO, QQQ, XEQT.TO, etc.).',
                    },
                    { status: 400 }
                );
            }
        }

        // Pre-fetch market data outside the DB transaction only for new investments on non-holding-required types
        const marketData =
            !isPureCash && !existingInvestment && !requiresExistingHolding(normalizedType)
                ? await MarketDataService.getPrice(canonicalSymbol)
                : null;

        const metadataCreateData = {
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

        const txResult = await prisma.$transaction(async (tx) => {
            if (normalizedAccountId && !scope.unrestricted) {
                const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
                const txAcc = await tx.account.findUnique({
                    where: { id: normalizedAccountId },
                    select: { id: true, ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                if (!txAcc || !assertAccountAccess(txAcc, txScope, 'WRITE')) {
                    return { ok: false as const, status: 403, error: 'Forbidden: you do not have manage access to this account.' };
                }
            }
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839107)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const activityCount = await tx.activity.count();
                if (activityCount >= DEMO_ENTITY_LIMITS.maxActivities) {
                    return {
                        ok: false as const,
                        status: 429,
                        error: (await demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities).json()).error as string,
                    };
                }
            }

            if (isPureCash) {
                const activity = await tx.activity.create({
                    data: {
                        investmentId: null,
                        type: normalizedType,
                        date: parsedDate,
                        quantity: parsedQty,
                        price: parsedPrice,
                        fee: parsedFee,
                        currency: normalizedCurrency,
                        platformId: trimmedPlatformId,
                        accountId: normalizedAccountId,
                        ...metadataCreateData,
                    },
                });
                return { ok: true as const, activity };
            }

            let investment = await tx.investment.findUnique({
                where: { symbol: canonicalSymbol },
            });

            if (isDemoMode() && !investment) {
                const investmentCount = await tx.investment.count();
                if (investmentCount >= DEMO_ENTITY_LIMITS.maxInvestments) {
                    return {
                        ok: false as const,
                        status: 429,
                        error: (await demoLimitResponse('investments', DEMO_ENTITY_LIMITS.maxInvestments).json()).error as string,
                    };
                }
            }

            if (requiresExistingHolding(normalizedType)) {
                if (!investment) {
                    const validation = validateHoldingForActivity({
                        symbol: canonicalSymbol,
                        type: normalizedType,
                        accountId: normalizedAccountId,
                        holdings: { quantity: 0, byAccount: [], unassignedQuantity: 0 },
                    });
                    return {
                        ok: false as const,
                        status: 400,
                        error: validation.message || 'Symbol is not held in your portfolio.',
                        code: validation.code,
                    };
                }

                const [existingActivities, activityTypes] = await Promise.all([
                    tx.activity.findMany({
                        where: { investmentId: investment.id },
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
                const holdings = computeSymbolHoldings(existingActivities, behaviorMap);
                const validation = validateHoldingForActivity({
                    symbol: canonicalSymbol,
                    type: normalizedType,
                    accountId: normalizedAccountId,
                    holdings,
                    quantity: parsedQty,
                    date: parsedDate,
                    activities: existingActivities,
                    behaviorMap,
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

            if (!investment) {
                const currencyCode = (marketData?.currency || 'USD').trim().toUpperCase();
                const name =
                    providedName || marketData?.name || marketData?.symbol || canonicalSymbol;

                await tx.currency.upsert({
                    where: { code: currencyCode },
                    update: {},
                    create: { code: currencyCode, rateToBase: 1.0 },
                });

                investment = await tx.investment.upsert({
                    where: { symbol: canonicalSymbol },
                    update: {},
                    create: {
                        symbol: canonicalSymbol,
                        name,
                        type: providedInvestmentType || 'EQUITY',
                        currencyCode,
                    },
                });
            } else if (providedName && investment.name === investment.symbol) {
                investment = await tx.investment.update({
                    where: { id: investment.id },
                    data: { name: providedName },
                });
            }

            const activity = await tx.activity.create({
                data: {
                    investmentId: investment.id,
                    type: normalizedType,
                    date: parsedDate,
                    quantity: parsedQty,
                    price: parsedPrice,
                    fee: parsedFee,
                    currency: normalizedCurrency,
                    platformId: trimmedPlatformId,
                    accountId: normalizedAccountId,
                    ...metadataCreateData,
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

        // Trigger Async Market Data Refresh only for security activities
        if (!isPureCash && canonicalSymbol) {
            MarketDataService.refreshMarketData(canonicalSymbol).catch((err) =>
                console.error(`Background refresh failed for ${canonicalSymbol}:`, err)
            );
        }

        return NextResponse.json(txResult.activity);
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2034') {
            return NextResponse.json(
                { error: 'Concurrent portfolio update conflict. Please retry.' },
                { status: 409 }
            );
        }
        console.error('Error creating activity:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'activities-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const limitParam = searchParams.get('limit');
        const offsetParam = searchParams.get('offset');
        const limit = limitParam ? parseInt(limitParam, 10) : undefined;
        const offset = offsetParam ? parseInt(offsetParam, 10) : undefined;

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const whereClause = scope.unrestricted
            ? undefined
            : {
                  account: {
                      ownerships: {
                          some: {
                              ownerId: { in: Array.from(scope.allowedOwnerIds || []) },
                          },
                      },
                  },
              };

        const activities = await prisma.activity.findMany({
            ...(whereClause ? { where: whereClause } : {}),
            take: limit && !isNaN(limit) && limit > 0 ? Math.min(limit, 500) : undefined,
            skip: offset && !isNaN(offset) && offset >= 0 ? offset : undefined,
            include: {
                investment: true,
                platform: true,
                account: {
                    include: {
                        ownerships: {
                            select: { ownerId: true, ownershipPercent: true },
                        },
                    },
                },
            },
            orderBy: [
                { date: 'desc' },
                { createdAt: 'desc' },
                { id: 'desc' }
            ],
        });

        const scopedActivities = filterActivitiesByOwnerScope(activities, scope).map((act) => {
            if (!act.account || !('ownerships' in act.account)) return act;
            const accountCopy = { ...(act.account as Record<string, unknown>) };
            delete accountCopy.ownerships;
            return { ...act, account: accountCopy };
        });

        return NextResponse.json(scopedActivities);
    } catch (error) {
        console.error('Error fetching activities:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
