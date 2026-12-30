import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { DEMO_MAX_BODY_BYTES, checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { buildTaxStatusMap } from '@/lib/contribution-limits';
import { classifyAccountTaxStatus } from '@/lib/rebalance-extensions';
import { buildBehaviorMap } from '@/lib/activity-helpers';
import { buildHistoricalUsdFxLookupFromRows } from '@/lib/fx-historical';
import {
    replayTaxLotsAndCostBasis,
    type TaxLotAccountMeta,
    type TaxLotActivityInput,
} from '@/lib/tax-lots';
import {
    checkProposedTradeWashHazard,
    normalizeJurisdiction,
    type AccountTaxStatus,
} from '@/lib/tax-alpha';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-alpha-wash-check', 90, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            symbol?: unknown;
            date?: unknown;
            type?: unknown;
            accountId?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase().slice(0, 32) : '';
        const date = typeof body.date === 'string' ? body.date.trim().slice(0, 32) : '';
        const type = typeof body.type === 'string' ? body.type.trim().toUpperCase().slice(0, 32) : 'BUY';
        const accountId = typeof body.accountId === 'string' && body.accountId.trim() ? body.accountId.trim() : null;

        if (!symbol || !date) {
            return NextResponse.json({
                isHazard: false,
                severity: null,
                reason: null,
                safeRebuyDate: null,
                conflictScope: null,
                isRegisteredPermanentDenial: false,
                suggestedProxies: [],
            });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        const [accountTypesRaw, activityTypesRaw, accountsRaw, activitiesRaw, proxyPairsRaw] =
            await Promise.all([
                prisma.accountType.findMany(),
                prisma.activityType.findMany(),
                prisma.account.findMany({
                    include: { ownerships: { include: { owner: true } } },
                }),
                prisma.activity.findMany({
                    where: {
                        investment: { symbol: { equals: symbol, mode: 'insensitive' } },
                    },
                    include: {
                        investment: { select: { symbol: true, currencyCode: true } },
                        platform: { select: { name: true } },
                        account: { include: { ownerships: { include: { owner: true } } } },
                    },
                    orderBy: { date: 'asc' },
                }),
                prisma.taxProxyPair.findMany({
                    where: { sourceSymbol: { equals: symbol, mode: 'insensitive' } },
                }),
            ]);

        const taxStatusMap = buildTaxStatusMap(accountTypesRaw);
        const behaviorMap = buildBehaviorMap(activityTypesRaw);

        const accessibleAccountIds: Set<string> | null = scope.unrestricted
            ? null
            : new Set(accountsRaw.filter((a) => assertAccountAccess(a, scope, 'READ')).map((a) => a.id));

        const accountTaxStatusById = new Map<string, AccountTaxStatus>();
        const accountMetaById = new Map<string, TaxLotAccountMeta>();
        const currencies = new Set<string>(['USD', 'CAD']);

        for (const acc of accountsRaw) {
            const cur = (acc.currency || 'USD').toUpperCase();
            currencies.add(cur);
            const status = classifyAccountTaxStatus(acc.type, taxStatusMap, cur);
            accountTaxStatusById.set(acc.id, status);
            accountMetaById.set(acc.id, {
                id: acc.id,
                name: acc.name,
                displayName: acc.displayName,
                type: acc.type,
                currency: cur,
                taxStatus: status,
                costBasisMethodOverride: acc.costBasisMethodOverride,
                ownerships: acc.ownerships.map((ow) => ({
                    ownerId: ow.ownerId,
                    ownerName: ow.owner.name,
                    ownershipPercent: ow.ownershipPercent,
                    costBasisMethod: ow.owner.costBasisMethod,
                    taxJurisdiction: ow.owner.taxJurisdiction,
                })),
            });
        }

        const fxSymbols = Array.from(currencies).filter((c) => c !== 'USD').map((c) => `${c}=X`);
        const fxRows = fxSymbols.length > 0
            ? await prisma.marketDataCache.findMany({
                  where: { symbol: { in: fxSymbols } },
                  select: { symbol: true, price: true, history: true },
              })
            : [];
        const fxLookup = buildHistoricalUsdFxLookupFromRows(Array.from(currencies), fxRows);

        const taxLotInputs: TaxLotActivityInput[] = activitiesRaw
            .filter((a) => Boolean(a.investment?.symbol))
            .map((a) => ({
                id: a.id,
                type: a.type,
                date: a.date,
                quantity: a.quantity,
                price: a.price,
                fee: a.fee,
                currency: a.currency,
                accountId: a.accountId,
                platformId: a.platformId,
                platform: a.platform,
                account: a.accountId ? accountMetaById.get(a.accountId) || null : null,
                investment: a.investment
                    ? { symbol: a.investment.symbol, currencyCode: a.investment.currencyCode }
                    : null,
                fxRateToUsd: a.fxRateToUsd,
                fxRateSource: a.fxRateSource,
                lotSelection: a.lotSelection,
            }));

        const replay = replayTaxLotsAndCostBasis({
            activities: taxLotInputs,
            displayCurrency: 'USD',
            fxLookup,
            behaviorMap,
            accountMetaById,
            defaultCostBasisMethod: 'CRA_ACB',
        });

        const targetAccMeta = accountId ? accountMetaById.get(accountId) : undefined;
        const targetTaxStatus: AccountTaxStatus =
            (accountId ? accountTaxStatusById.get(accountId) : undefined) || 'TAXABLE';
        const ownerJur = normalizeJurisdiction(
            targetAccMeta?.ownerships?.[0]?.taxJurisdiction as string | undefined
        );

        const visibleProxies = proxyPairsRaw.filter(
            (p) => !p.ownerId || scope.unrestricted || scope.allowedOwnerIds?.has(p.ownerId)
        );

        const result = checkProposedTradeWashHazard({
            symbol,
            date,
            type,
            accountId,
            accountTaxStatus: targetTaxStatus,
            realizedDisposals: replay.realizedDisposals,
            accountTaxStatusById,
            accessibleAccountIds,
            proxyPairs: visibleProxies,
            ownerJurisdiction: ownerJur,
        });

        return NextResponse.json(result);
    } catch (error) {
        console.error('Wash check API Error:', error);
        return NextResponse.json({ error: 'Failed to check wash-sale hazard.' }, { status: 500 });
    }
}
