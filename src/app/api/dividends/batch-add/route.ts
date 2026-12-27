import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { buildBehaviorMap } from '@/lib/activity-helpers';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    canonicalizeSymbolInput,
    computeSymbolHoldings,
    parseStrictActivityDate,
    parseStrictNumber,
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
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'dividends-batch-add', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ dividends?: unknown }>(
            request,
            DEMO_MAX_BODY_BYTES
        );
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { dividends } = body;

        if (!Array.isArray(dividends)) {
            return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
        }

        if (isDemoMode() && dividends.length > DEMO_ENTITY_LIMITS.maxDividendsBatchDemo) {
            return NextResponse.json(
                { error: `Demo mode limits batch dividend additions to ${DEMO_ENTITY_LIMITS.maxDividendsBatchDemo} rows per request.` },
                { status: 400 }
            );
        }

        const results = [];
        const activitiesToCreate: Array<{
            investmentId: string;
            type: string;
            date: Date;
            quantity: number;
            price: number;
            fee: number;
            currency: string;
            accountId: string;
            platformId: string;
        }> = [];

        // 1. Collect Unique Keys for Bulk Queries
        const uniqueSymbols = [
            ...new Set(
                dividends
                    .map((div) => canonicalizeSymbolInput(div?.symbol) || (typeof div?.symbol === 'string' ? div.symbol.trim() : ''))
                    .filter(Boolean)
            ),
        ];
        const uniqueAccountIds = [
            ...new Set(
                dividends
                    .filter((div) => typeof div?.accountId === 'string' && div.accountId.trim())
                    .map((div) => div.accountId.trim())
            ),
        ];

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        // 2. Bulk Fetch Required Data
        const [investments, accounts, activityTypes] = await Promise.all([
            prisma.investment.findMany({
                where: { symbol: { in: uniqueSymbols } }
            }),
            prisma.account.findMany({
                where: { id: { in: uniqueAccountIds } },
                include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
            }),
            prisma.activityType.findMany(),
        ]);

        if (!scope.unrestricted && accounts.some((acc) => !assertAccountAccess(acc, scope, 'WRITE'))) {
            return NextResponse.json({ error: 'Forbidden: you do not have manage access to one or more target accounts.' }, { status: 403 });
        }

        const investmentIds = investments.map((inv) => inv.id);
        const existingActivities = investmentIds.length > 0
            ? await prisma.activity.findMany({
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
            : [];

        // 3. Create Lookup Maps
        const investmentMap = new Map(investments.map((inv) => [inv.symbol, inv]));
        const accountMap = new Map(accounts.map((acc) => [acc.id, acc]));
        const behaviorMap = buildBehaviorMap(activityTypes);
        const activitiesByInvestment = new Map<string, typeof existingActivities>();
        for (const act of existingActivities) {
            if (!act.investmentId) continue;
            const list = activitiesByInvestment.get(act.investmentId) || [];
            list.push(act);
            activitiesByInvestment.set(act.investmentId, list);
        }

        for (const div of dividends) {
            try {
                const symbolKey = canonicalizeSymbolInput(div?.symbol);
                const investment = investmentMap.get(symbolKey);

                if (!investment) {
                    results.push({ symbol: div?.symbol, status: 'error', message: 'Investment not found' });
                    continue;
                }

                const parsedDate = parseStrictActivityDate(div?.date);
                const parsedQty = parseStrictNumber(div?.quantity);
                const parsedRate = parseStrictNumber(div?.rate);
                const accountId = typeof div?.accountId === 'string' ? div.accountId.trim() : '';
                const currency =
                    typeof div?.currency === 'string' && div.currency.trim()
                        ? div.currency.trim().toUpperCase()
                        : investment.currencyCode;

                if (isDemoMode() && !validateMaxStringLength(currency, 16)) {
                    results.push({ symbol: div?.symbol, status: 'error', message: 'Invalid currency code' });
                    continue;
                }

                if (!parsedDate || parsedQty === null || parsedQty <= 0 || parsedRate === null || parsedRate < 0) {
                    results.push({ symbol: div?.symbol, status: 'error', message: 'Invalid dividend fields' });
                    continue;
                }

                const account = accountId ? accountMap.get(accountId) : undefined;
                if (!account || !assertAccountAccess(account, scope, 'WRITE')) {
                    results.push({
                        symbol: div?.symbol,
                        status: 'error',
                        message: `Please select a valid account that holds ${investment.symbol}.`,
                    });
                    continue;
                }

                const invActivities = activitiesByInvestment.get(investment.id) || [];
                const holdings = computeSymbolHoldings(invActivities, behaviorMap, {
                    asOfDate: parsedDate,
                });
                const divValidation = validateHoldingForActivity({
                    symbol: investment.symbol,
                    type: 'DIVIDEND',
                    accountId: account.id,
                    holdings,
                    date: parsedDate,
                    activities: invActivities,
                    behaviorMap,
                });

                if (!divValidation.valid) {
                    results.push({
                        symbol: div?.symbol,
                        status: 'error',
                        message: divValidation.message || `${investment.symbol} is not held in the selected account.`,
                    });
                    continue;
                }

                let reinvestQty: number | null = null;
                let parsedReinvestPrice: number | null = null;
                if (div?.reinvest) {
                    parsedReinvestPrice = parseStrictNumber(div?.price);
                    const parsedAmount = parseStrictNumber(div?.amount);
                    if (
                        parsedReinvestPrice !== null &&
                        parsedReinvestPrice > 0 &&
                        parsedAmount !== null &&
                        parsedAmount > 0
                    ) {
                        const dripValidation = validateHoldingForActivity({
                            symbol: investment.symbol,
                            type: 'DRIP',
                            accountId: account.id,
                            holdings,
                            date: parsedDate,
                            activities: invActivities,
                            behaviorMap,
                        });
                        if (!dripValidation.valid) {
                            results.push({
                                symbol: div?.symbol,
                                status: 'error',
                                message: dripValidation.message || `${investment.symbol} is not held in the selected account.`,
                            });
                            continue;
                        }
                        reinvestQty = Math.round((parsedAmount / parsedReinvestPrice) * 10000) / 10000;
                    }
                }

                // 3. Prepare Dividend Activity
                activitiesToCreate.push({
                    investmentId: investment.id,
                    type: 'DIVIDEND',
                    date: parsedDate,
                    quantity: parsedQty,
                    price: parsedRate,
                    fee: 0,
                    currency,
                    accountId: account.id,
                    platformId: account.platformId,
                });

                // 4. Handle Reinvestment (DRIP) - Leg 2 share acquisition
                if (reinvestQty !== null && reinvestQty > 0 && parsedReinvestPrice !== null) {
                    activitiesToCreate.push({
                        investmentId: investment.id,
                        type: 'DRIP',
                        date: parsedDate,
                        quantity: reinvestQty,
                        price: parsedReinvestPrice,
                        fee: 0,
                        currency,
                        accountId: account.id,
                        platformId: account.platformId,
                    });
                }

                results.push({ symbol: div?.symbol, status: 'success' });
            } catch (err) {
                console.error(`Error processing dividend for ${div?.symbol}:`, err);
                results.push({ symbol: div?.symbol, status: 'error', message: 'Internal error' });
            }
        }

        // 5. Bulk Create Activities
        if (activitiesToCreate.length > 0) {
            const txRes = await prisma.$transaction(async (tx) => {
                if (isDemoMode()) {
                    try {
                        await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839107)`;
                    } catch {
                        // Ignore for non-Postgres test doubles
                    }
                    const activityCount = await tx.activity.count();
                    if (activityCount + activitiesToCreate.length > DEMO_ENTITY_LIMITS.maxActivities) {
                        return { ok: false as const, response: demoLimitResponse('activities', DEMO_ENTITY_LIMITS.maxActivities) };
                    }
                }
                await tx.activity.createMany({
                    data: activitiesToCreate
                });
                return { ok: true as const };
            });
            if (!txRes.ok) return txRes.response;
            invalidatePortfolioMutationCaches();
        }

        return NextResponse.json({ results });
    } catch (error) {
        console.error('Error batch adding dividends:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
