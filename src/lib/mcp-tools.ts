import type { AuthContext } from './api-auth.ts';
import type { AccessibleOwnerScope } from './household-scope.ts';
import { assertAccountAccess, assertOwnerAccess } from './household-scope.ts';
import { buildTaxStatusMap } from './contribution-limits.ts';
import { classifyAccountTaxStatus } from './rebalance-extensions.ts';
import { computeRebalancePlan } from './rebalance-planner.ts';
import { buildBehaviorMap } from './activity-helpers.ts';
import { buildHistoricalUsdFxLookupFromRows, resolveHistoricalFxRateFromSeries } from './fx-historical.ts';
import {
    replayTaxLotsAndCostBasis,
    type CostBasisMethod,
    type TaxLotAccountMeta,
    type TaxLotActivityInput,
} from './tax-lots.ts';
import {
    auditAssetLocationAndFwt,
    checkProposedTradeWashHazard,
    normalizeJurisdiction,
    scanHouseholdWashAndSuperficialEvents,
    scanTaxLossCandidates,
    type AccountTaxStatus,
    type AssetLocationHoldingInput,
    type TaxAlphaActivityRecord,
    type TaxAlphaOwnerMeta,
    type TaxAlphaPriceQuote,
} from './tax-alpha.ts';
import { analyzeEtfOverlapAndFees, type EtfOverlapConstituent } from './etf-overlap.ts';
import { runFireMonteCarlo } from './fire-montecarlo.ts';
import {
    buildCanadaTaxPack,
    buildIndiaTaxPack,
    buildUsTaxPack,
    type T1135ActivityInput,
    type TaxPackDividendInput,
    type TaxPackJurisdiction,
} from './tax-packs.ts';
import { loadSentinelDigestSnapshot } from './sentinel-engine.ts';
import type { UnderlyingHoldingEntry } from './issuers/types.ts';

export interface McpToolDefinition {
    name: string;
    scope: 'READ' | 'WRITE';
    category: 'Tax & Lots' | 'Portfolio & Overlap' | 'Rebalance & FX' | 'Instruments & FIRE' | 'Ledger';
    description: string;
    inputSchema: Record<string, unknown>;
    examplePrompt: string;
    sampleResponse: Record<string, unknown>;
}

/**
 * Full ascend-mcp 2.0 catalog: 10 analytical READ tools + 2 core READ tools + 1 WRITE tool.
 */
export const MCP_TOOL_CATALOG: readonly McpToolDefinition[] = [
    {
        name: 'get_tax_lots',
        scope: 'READ',
        category: 'Tax & Lots',
        description: 'Returns open tax lots and realized disposals using CRA ACB, US FIFO/HIFO, or India FIFO.',
        inputSchema: {
            type: 'object',
            properties: {
                symbol: { type: 'string', description: 'Optional ticker filter' },
                ownerId: { type: 'string', description: 'Optional household owner filter' },
                currency: { type: 'string', default: 'CAD' },
            },
        },
        examplePrompt: 'Show my open tax lots and unrealized gains for AAPL in CAD.',
        sampleResponse: { currency: 'CAD', openLotCount: 3, realizedCount: 1, openLots: [{ symbol: 'AAPL', remainingQuantity: 25, totalCostDisplay: 5400 }] },
    },
    {
        name: 'scan_tax_loss_harvest_candidates',
        scope: 'READ',
        category: 'Tax & Lots',
        description: 'Scans taxable lots with unrealized losses, net tax savings, and non-identical proxy ETF pairs.',
        inputSchema: {
            type: 'object',
            properties: {
                currency: { type: 'string', default: 'CAD' },
                minLoss: { type: 'number', default: 250 },
                ownerId: { type: 'string' },
            },
        },
        examplePrompt: 'Find tax-loss harvesting opportunities over C$500 across my taxable accounts.',
        sampleResponse: { currency: 'CAD', candidateCount: 2, totalEstimatedTaxSavings: 685.4 },
    },
    {
        name: 'check_wash_sale_window',
        scope: 'READ',
        category: 'Tax & Lots',
        description: 'Checks whether buying or selling a symbol triggers a 30-day superficial loss or wash-sale hazard.',
        inputSchema: {
            type: 'object',
            required: ['symbol'],
            properties: {
                symbol: { type: 'string' },
                action: { type: 'string', enum: ['BUY', 'SELL'], default: 'BUY' },
                tradeDate: { type: 'string', description: 'YYYY-MM-DD' },
                accountId: { type: 'string' },
            },
        },
        examplePrompt: 'Is it safe to buy VUN.TO today without triggering a CRA superficial loss?',
        sampleResponse: { isHazard: false, severity: null, safeRebuyDate: null },
    },
    {
        name: 'get_lookthrough_overlap',
        scope: 'READ',
        category: 'Portfolio & Overlap',
        description: 'Computes pairwise ETF look-through overlap, duplicate stocks, and blended MER fee drag.',
        inputSchema: {
            type: 'object',
            properties: {
                currency: { type: 'string', default: 'CAD' },
                ownerId: { type: 'string' },
            },
        },
        examplePrompt: 'Which of my ETFs overlap the most and how much am I losing to MER fees over 20 years?',
        sampleResponse: { pairCount: 3, weightedAverageMerPct: 0.19, compoundedFeeDrag20Y: 18420 },
    },
    {
        name: 'audit_fwt_and_fee_drag',
        scope: 'READ',
        category: 'Portfolio & Overlap',
        description: 'Audits cross-border 15% US Foreign Withholding Tax leakage across TFSA, RRSP, and Taxable accounts.',
        inputSchema: {
            type: 'object',
            properties: {
                currency: { type: 'string', default: 'CAD' },
                ownerId: { type: 'string' },
            },
        },
        examplePrompt: 'Audit my portfolio for unrecoverable foreign withholding tax leakage.',
        sampleResponse: { totalAnnualFwtDragDisplay: 412.5, issueCount: 2 },
    },
    {
        name: 'simulate_rebalance_plan',
        scope: 'READ',
        category: 'Rebalance & FX',
        description: 'Simulates cash-inflow or full rebalance trades against TargetAllocation weights.',
        inputSchema: {
            type: 'object',
            properties: {
                cashToInvest: { type: 'number', default: 5000 },
                mode: { type: 'string', enum: ['BUY_ONLY', 'FULL'], default: 'BUY_ONLY' },
                wholeShares: { type: 'boolean', default: true },
                currency: { type: 'string', default: 'CAD' },
            },
        },
        examplePrompt: 'If I add C$5,000 today in buy-only mode, which ETFs should I purchase?',
        sampleResponse: { currency: 'CAD', mode: 'BUY_ONLY', tradeCount: 2, cashDeployed: 4920 },
    },
    {
        name: 'get_fx_return_attribution',
        scope: 'READ',
        category: 'Rebalance & FX',
        description: 'Decomposes realized gains/losses into Local Asset Price Return vs FX Translation Return.',
        inputSchema: {
            type: 'object',
            properties: {
                currency: { type: 'string', default: 'CAD' },
                symbol: { type: 'string' },
                ownerId: { type: 'string' },
            },
        },
        examplePrompt: 'How much of my USD stock gains came from stock appreciation vs USD/CAD exchange rate?',
        sampleResponse: { currency: 'CAD', totalLocalGain: 8400, totalFxGain: 1250 },
    },
    {
        name: 'get_upcoming_vests_and_maturities',
        scope: 'READ',
        category: 'Instruments & FIRE',
        description: 'Lists upcoming RSU/ESPP vests, Fixed-Income maturities, expiring Options, and contribution deadlines.',
        inputSchema: {
            type: 'object',
            properties: {},
        },
        examplePrompt: 'What RSUs vest, GICs mature, or options expire in the next 45 days?',
        sampleResponse: { upcomingVests: 1, upcomingMaturities: 1, expiringOptions: 2 },
    },
    {
        name: 'run_fire_montecarlo',
        scope: 'READ',
        category: 'Instruments & FIRE',
        description: 'Runs deterministic-seeded 1926–2026 moving-block bootstrap Monte Carlo and tax drawdown modeling.',
        inputSchema: {
            type: 'object',
            required: ['startingBalance', 'monthlySpend'],
            properties: {
                startingBalance: { type: 'number' },
                monthlyContribution: { type: 'number', default: 2000 },
                monthlySpend: { type: 'number' },
                equityPct: { type: 'number', default: 75 },
                currentAge: { type: 'number', default: 38 },
                retireYear: { type: 'number' },
                horizonAge: { type: 'number', default: 90 },
                guardrail: { type: 'string', enum: ['STATIC_SWR', 'GUYTON_KLINGER', 'VPW', 'CAPE_FLOOR_CEILING'] },
                drawdownOrder: { type: 'string', enum: ['TAXABLE_FIRST', 'RRSP_MELTDOWN', 'PRO_RATA'] },
                jurisdiction: { type: 'string', enum: ['CA', 'US', 'IN'] },
                regime: { type: 'string', enum: ['bootstrap', '1966', '1973', '2000', '2022'] },
                paths: { type: 'number', default: 2000 },
            },
        },
        examplePrompt: 'Stress test retiring in 2036 on C$6,000/mo with Guyton-Klinger guardrails.',
        sampleResponse: { successRatePct: 91.4, terminalWealthP50: 3420000, lifetimeTaxDragSaved: 118400 },
    },
    {
        name: 'generate_tax_summary',
        scope: 'READ',
        category: 'Tax & Lots',
        description: 'Generates CRA Schedule 3 + T1135, IRS Form 8949, or India FY Apr–Mar tax summary JSON.',
        inputSchema: {
            type: 'object',
            properties: {
                jurisdiction: { type: 'string', enum: ['CA', 'US', 'IN'], default: 'CA' },
                taxYear: { type: 'number' },
                ownerId: { type: 'string' },
            },
        },
        examplePrompt: 'Check whether my 2026 taxable US stocks crossed the CRA Form T1135 C$100k cost threshold.',
        sampleResponse: { jurisdiction: 'CA', taxYear: 2026, t1135FilingStatus: 'NONE', schedule3NetGain: 4120 },
    },
    {
        name: 'get_holdings',
        scope: 'READ',
        category: 'Portfolio & Overlap',
        description: 'Lists current scoped portfolio share holdings with cached market prices.',
        inputSchema: {
            type: 'object',
            properties: {
                ownerId: { type: 'string' },
            },
        },
        examplePrompt: 'List my current holdings and share counts.',
        sampleResponse: { holdingCount: 6, holdings: [{ symbol: 'XEQT.TO', quantity: 1200, price: 34.5 }] },
    },
    {
        name: 'get_accounts',
        scope: 'READ',
        category: 'Ledger',
        description: 'Lists accessible household investment accounts and their tax status.',
        inputSchema: {
            type: 'object',
            properties: {},
        },
        examplePrompt: 'Show my investment accounts and tax wrappers.',
        sampleResponse: { accountCount: 4, accounts: [{ name: 'Personal TFSA', type: 'TFSA', currency: 'CAD' }] },
    },
    {
        name: 'add_activity',
        scope: 'WRITE',
        category: 'Ledger',
        description: 'Records a new ledger activity (BUY, SELL, DIVIDEND, etc.). Requires WRITE API key scope.',
        inputSchema: {
            type: 'object',
            required: ['symbol', 'type', 'date', 'quantity', 'price', 'currency'],
            properties: {
                symbol: { type: 'string' },
                type: { type: 'string', enum: ['BUY', 'SELL', 'DIVIDEND', 'DRIP', 'FEE', 'DEPOSIT', 'WITHDRAWAL'] },
                date: { type: 'string', description: 'YYYY-MM-DD' },
                quantity: { type: 'number' },
                price: { type: 'number' },
                fee: { type: 'number', default: 0 },
                currency: { type: 'string' },
                accountId: { type: 'string' },
                notes: { type: 'string' },
            },
        },
        examplePrompt: 'Log a BUY of 10 shares of VFV.TO at C$142.50 today.',
        sampleResponse: { created: true, id: 'act_123', symbol: 'VFV.TO', type: 'BUY', quantity: 10 },
    },
];

export class McpToolError extends Error {
    code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

export interface McpExecutionContext {
    auth: AuthContext;
    scope: AccessibleOwnerScope;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prismaClient: any;
    onPortfolioMutated?: () => void;
}

async function loadTaxReplayBundle(
    ctx: McpExecutionContext,
    displayCurrency: string,
    requestedOwnerId?: string | null,
    defaultCostBasisMethod: CostBasisMethod = 'CRA_ACB'
) {
    const { prismaClient, scope } = ctx;
    const [ownersRaw, accountTypesRaw, activityTypesRaw, accountsRaw, activitiesRaw, proxyPairsRaw] =
        await Promise.all([
            prismaClient.owner.findMany({ orderBy: { name: 'asc' } }),
            prismaClient.accountType.findMany(),
            prismaClient.activityType.findMany(),
            prismaClient.account.findMany({
                include: { platform: { select: { name: true } }, ownerships: { include: { owner: true } } },
            }),
            prismaClient.activity.findMany({
                where: { investmentId: { not: null } },
                include: {
                    investment: { select: { symbol: true, name: true, type: true, currencyCode: true } },
                    platform: { select: { name: true } },
                    account: { include: { ownerships: { include: { owner: true } } } },
                },
                orderBy: { date: 'asc' },
            }),
            prismaClient.taxProxyPair.findMany(),
        ]);

    const taxStatusMap = buildTaxStatusMap(accountTypesRaw);
    const behaviorMap = buildBehaviorMap(activityTypesRaw);

    const accessibleOwners = scope.unrestricted
        ? ownersRaw
        : ownersRaw.filter((o: { id: string }) => scope.allowedOwnerIds?.has(o.id));
    if (requestedOwnerId && !assertOwnerAccess(requestedOwnerId, scope, 'READ')) {
        throw new McpToolError(-32003, 'Forbidden: ownerId is outside API key or user scope.');
    }

    const accessibleAccountIds: Set<string> | null = scope.unrestricted
        ? null
        : new Set(
              accountsRaw
                  .filter((a: { id: string; ownerships: Array<{ ownerId: string; ownershipPercent?: number | null }> }) =>
                      assertAccountAccess(a, scope, 'READ')
                  )
                  .map((a: { id: string }) => a.id)
          );

    const accountTaxStatusById = new Map<string, AccountTaxStatus>();
    const accountMetaById = new Map<string, TaxLotAccountMeta>();
    const accountLabelById = new Map<string, string>();
    const currencies = new Set<string>(['USD', 'CAD', displayCurrency]);

    for (const acc of accountsRaw) {
        const cur = String(acc.currency || 'USD').toUpperCase();
        currencies.add(cur);
        const status = classifyAccountTaxStatus(acc.type, taxStatusMap, cur);
        accountTaxStatusById.set(acc.id, status);
        accountLabelById.set(acc.id, acc.displayName || `${acc.name} ${acc.type}`);
        accountMetaById.set(acc.id, {
            id: acc.id,
            name: acc.name,
            displayName: acc.displayName,
            type: acc.type,
            currency: cur,
            taxStatus: status,
            costBasisMethodOverride: acc.costBasisMethodOverride,
            ownerships: acc.ownerships.map((ow: { ownerId: string; ownershipPercent: number; owner: { name: string; costBasisMethod: string; taxJurisdiction: string } }) => ({
                ownerId: ow.ownerId,
                ownerName: ow.owner.name,
                ownershipPercent: ow.ownershipPercent,
                costBasisMethod: ow.owner.costBasisMethod,
                taxJurisdiction: ow.owner.taxJurisdiction,
            })),
        });
    }

    const symbols = new Set<string>();
    for (const a of activitiesRaw) {
        if (a.investment?.symbol) symbols.add(String(a.investment.symbol).toUpperCase());
        if (a.currency) currencies.add(String(a.currency).toUpperCase());
    }
    const fxSymbols = Array.from(currencies).filter((c) => c !== 'USD').map((c) => `${c}=X`);
    const cacheRows = await prismaClient.marketDataCache.findMany({
        where: { symbol: { in: Array.from(new Set([...symbols, ...fxSymbols])) } },
    });
    const cacheBySymbol = new Map<string, (typeof cacheRows)[number]>();
    for (const r of cacheRows) cacheBySymbol.set(String(r.symbol).toUpperCase(), r);

    const spotUsdToCurrency: Record<string, number> = { USD: 1 };
    for (const c of currencies) {
        if (c === 'USD') continue;
        const row = cacheBySymbol.get(`${c}=X`);
        if (row && row.price > 0) spotUsdToCurrency[c] = row.price;
    }
    const fxLookup = buildHistoricalUsdFxLookupFromRows(
        Array.from(currencies),
        cacheRows.filter((r: { symbol: string }) => String(r.symbol).endsWith('=X')),
        spotUsdToCurrency
    );
    const spotUsdToDisplay = spotUsdToCurrency[displayCurrency] || 1;
    const spotFromToUsdByCurrency: Record<string, number> = { USD: 1 };
    const currentRatesByCurrency = new Map<string, number>([[displayCurrency, 1]]);
    for (const c of currencies) {
        if (c === 'USD') {
            currentRatesByCurrency.set('USD', spotUsdToDisplay);
            continue;
        }
        const usdToC = spotUsdToCurrency[c] || 1;
        spotFromToUsdByCurrency[c] = usdToC > 0 ? 1 / usdToC : 1;
        currentRatesByCurrency.set(c, usdToC > 0 ? spotUsdToDisplay / usdToC : 1);
    }

    const quotesBySymbol = new Map<string, TaxAlphaPriceQuote>();
    const currentPricesBySymbol = new Map<string, { price: number; currency: string }>();
    for (const sym of symbols) {
        const row = cacheBySymbol.get(sym);
        if (!row || row.price <= 0) continue;
        const cur = String(row.currency || 'USD').toUpperCase();
        currentPricesBySymbol.set(sym, { price: row.price, currency: cur });
        quotesBySymbol.set(sym, {
            price: row.price,
            currency: cur,
            rateToDisplay: currentRatesByCurrency.get(cur) || 1,
            dividendYield: row.dividendYield ?? null,
            exDividendDate: row.exDividendDate ?? null,
            fundDomicile: row.fundDomicile ?? null,
            countryAllocations: row.countryAllocations ?? null,
        });
    }

    const taxLotInputs: TaxLotActivityInput[] = activitiesRaw
        .filter((a: { investment?: { symbol?: string } | null }) => Boolean(a.investment?.symbol))
        .map((a: {
            id: string; type: string; date: Date; quantity: number; price: number; fee: number | null;
            currency: string; accountId: string | null; platformId: string | null; platform: { name: string } | null;
            investment: { symbol: string; currencyCode: string }; fxRateToUsd: number | null; fxRateSource: string | null; lotSelection: unknown;
        }) => ({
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
            investment: { symbol: a.investment.symbol, currencyCode: a.investment.currencyCode },
            fxRateToUsd: a.fxRateToUsd,
            fxRateSource: a.fxRateSource,
            lotSelection: a.lotSelection,
        }));

    const replay = replayTaxLotsAndCostBasis({
        activities: taxLotInputs,
        displayCurrency,
        fxLookup,
        currentPricesBySymbol,
        spotUsdToDisplay,
        spotFromToUsdByCurrency,
        currentRatesByCurrency,
        behaviorMap,
        accountMetaById,
        defaultCostBasisMethod,
    });

    const ownersById = new Map<string, TaxAlphaOwnerMeta>();
    for (const o of accessibleOwners) {
        ownersById.set(o.id, {
            id: o.id,
            name: o.name,
            taxJurisdiction: normalizeJurisdiction(o.taxJurisdiction),
            costBasisMethod: (o.costBasisMethod as CostBasisMethod) || 'CRA_ACB',
            marginalTaxRate: o.marginalTaxRate ?? null,
            capitalGainsInclusion: o.capitalGainsInclusion ?? null,
        });
    }

    return {
        replay,
        accessibleOwners,
        accessibleAccountIds,
        ownersById,
        accountTaxStatusById,
        accountLabelById,
        quotesBySymbol,
        cacheBySymbol,
        currentRatesByCurrency,
        activitiesRaw,
        accountsRaw,
        proxyPairsRaw,
        fxLookup,
        spotUsdToCurrency,
        spotUsdToDisplay,
    };
}

/**
 * Executes a single MCP tool strictly enforcing READ vs WRITE scope and household owner access.
 */
export async function executeMcpTool(
    toolName: string,
    rawArgs: Record<string, unknown> | undefined,
    ctx: McpExecutionContext
): Promise<unknown> {
    const def = MCP_TOOL_CATALOG.find((t) => t.name === toolName);
    if (!def) {
        throw new McpToolError(-32601, `Unknown tool: ${toolName}`);
    }

    // Strict READ/WRITE enforcement (including API keys AND Viewer RBAC!)
    if (def.scope === 'WRITE') {
        if (ctx.auth.isApiKey && ctx.auth.apiKeyScope !== 'WRITE') {
            throw new McpToolError(-32003, `Forbidden: tool '${toolName}' requires WRITE scope.`);
        }
        if (!ctx.auth.isApiKey && ctx.auth.role === 'VIEWER') {
            throw new McpToolError(-32003, `Forbidden: VIEWER role cannot invoke write tool '${toolName}'.`);
        }
    }

    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const ownerId = typeof args.ownerId === 'string' && args.ownerId.trim() ? args.ownerId.trim() : null;
    if (ownerId && !assertOwnerAccess(ownerId, ctx.scope, 'READ')) {
        throw new McpToolError(-32003, 'Forbidden: ownerId is outside authorized scope.');
    }

    switch (toolName) {
        case 'get_accounts': {
            const accounts = await ctx.prismaClient.account.findMany({
                include: { ownerships: { include: { owner: { select: { id: true, name: true } } } } },
                orderBy: { name: 'asc' },
            });
            const visible = accounts.filter((a: { ownerships: Array<{ ownerId: string; ownershipPercent?: number | null }> }) =>
                assertAccountAccess(a, ctx.scope, 'READ')
            );
            return {
                accountCount: visible.length,
                accounts: visible.map((a: { id: string; name: string; displayName: string | null; type: string; currency: string; isActive: boolean }) => ({
                    id: a.id,
                    name: a.displayName || a.name,
                    type: a.type,
                    currency: a.currency,
                    isActive: a.isActive,
                })),
            };
        }

        case 'get_holdings': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const qtyBySym = new Map<string, number>();
            for (const lot of bundle.replay.openLots) {
                if (bundle.accessibleAccountIds !== null && (!lot.accountId || !bundle.accessibleAccountIds.has(lot.accountId))) continue;
                if (ownerId && lot.ownerId !== ownerId) continue;
                qtyBySym.set(lot.symbol, (qtyBySym.get(lot.symbol) || 0) + lot.remainingQuantity);
            }
            const holdings = Array.from(qtyBySym.entries())
                .filter(([, q]) => q > 1e-5)
                .map(([symbol, quantity]) => ({
                    symbol,
                    quantity,
                    price: bundle.quotesBySymbol.get(symbol)?.price ?? null,
                    currency: bundle.quotesBySymbol.get(symbol)?.currency ?? null,
                }))
                .sort((a, b) => a.symbol.localeCompare(b.symbol));
            return { currency, holdingCount: holdings.length, holdings };
        }

        case 'get_tax_lots': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const symbolFilter = typeof args.symbol === 'string' && args.symbol.trim() ? args.symbol.trim().toUpperCase() : null;
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const openLots = bundle.replay.openLots.filter((l) => {
                if (bundle.accessibleAccountIds !== null && (!l.accountId || !bundle.accessibleAccountIds.has(l.accountId))) return false;
                if (ownerId && l.ownerId !== ownerId) return false;
                if (symbolFilter && l.symbol !== symbolFilter) return false;
                return true;
            });
            const realized = bundle.replay.realizedDisposals.filter((d) => {
                if (bundle.accessibleAccountIds !== null && (!d.accountId || !bundle.accessibleAccountIds.has(d.accountId))) return false;
                if (ownerId && d.ownerId !== ownerId) return false;
                if (symbolFilter && d.symbol !== symbolFilter) return false;
                return true;
            });
            return {
                currency,
                openLotCount: openLots.length,
                realizedCount: realized.length,
                openLots: openLots.slice(0, 100),
                realizedDisposals: realized.slice(0, 100),
            };
        }

        case 'scan_tax_loss_harvest_candidates': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const minLoss = Number.isFinite(Number(args.minLoss)) ? Math.max(0, Number(args.minLoss)) : 250;
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const visibleLots = bundle.replay.openLots.filter((l) => {
                if (bundle.accessibleAccountIds !== null && (!l.accountId || !bundle.accessibleAccountIds.has(l.accountId))) return false;
                if (ownerId && l.ownerId !== ownerId) return false;
                return true;
            });
            const allActs: TaxAlphaActivityRecord[] = bundle.activitiesRaw
                .filter((a: { investment?: { symbol?: string } | null }) => Boolean(a.investment?.symbol))
                .map((a: { id: string; date: Date; type: string; quantity: number; accountId: string | null; investment: { symbol: string } }) => ({
                    id: a.id,
                    date: a.date,
                    type: String(a.type).toUpperCase(),
                    symbol: String(a.investment.symbol).toUpperCase(),
                    quantity: a.quantity,
                    accountId: a.accountId,
                    accountLabel: a.accountId ? bundle.accountLabelById.get(a.accountId) || 'Account' : 'Unassigned',
                    taxStatus: a.accountId ? bundle.accountTaxStatusById.get(a.accountId) || 'TAXABLE' : 'TAXABLE',
                }));
            const historicalDripSymbols = new Set<string>(
                allActs.filter((a) => a.type === 'DRIP').map((a) => a.symbol)
            );
            const candidates = scanTaxLossCandidates({
                openLots: visibleLots,
                ownersById: bundle.ownersById,
                quotesBySymbol: bundle.quotesBySymbol,
                proxyPairs: bundle.proxyPairsRaw,
                historicalDripSymbols,
                minLossDisplay: minLoss,
            });
            return {
                currency,
                candidateCount: candidates.length,
                totalEstimatedTaxSavings: candidates.reduce((s, c) => s + c.estimatedTaxSavingsDisplay, 0),
                candidates,
            };
        }

        case 'check_wash_sale_window': {
            const symbol = typeof args.symbol === 'string' ? args.symbol.trim().toUpperCase() : '';
            if (!symbol) throw new McpToolError(-32602, 'symbol is required.');
            const bundle = await loadTaxReplayBundle(ctx, 'CAD', ownerId);
            const accountId = typeof args.accountId === 'string' && args.accountId.trim() ? args.accountId.trim() : null;
            const accountTaxStatus: AccountTaxStatus = accountId
                ? bundle.accountTaxStatusById.get(accountId) || 'TAXABLE'
                : 'TAXABLE';
            const tradeDateStr =
                typeof args.tradeDate === 'string' && args.tradeDate.trim()
                    ? args.tradeDate.trim().slice(0, 10)
                    : new Date().toISOString().slice(0, 10);
            const visibleDisposals = bundle.replay.realizedDisposals.filter(
                (d) => bundle.accessibleAccountIds === null || (d.accountId && bundle.accessibleAccountIds.has(d.accountId))
            );
            return checkProposedTradeWashHazard({
                symbol,
                type: args.action === 'SELL' ? 'SELL' : 'BUY',
                date: tradeDateStr,
                accountId,
                accountTaxStatus,
                realizedDisposals: visibleDisposals,
                accountTaxStatusById: bundle.accountTaxStatusById,
                accessibleAccountIds: bundle.accessibleAccountIds,
                proxyPairs: bundle.proxyPairsRaw,
            });
        }

        case 'get_lookthrough_overlap': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const valBySym = new Map<string, number>();
            for (const lot of bundle.replay.openLots) {
                if (bundle.accessibleAccountIds !== null && (!lot.accountId || !bundle.accessibleAccountIds.has(lot.accountId))) continue;
                if (ownerId && lot.ownerId !== ownerId) continue;
                const q = bundle.quotesBySymbol.get(lot.symbol);
                const unitDisp = q ? q.price * q.rateToDisplay : 0;
                valBySym.set(lot.symbol, (valBySym.get(lot.symbol) || 0) + lot.remainingQuantity * unitDisp);
            }
            const constituents: EtfOverlapConstituent[] = [];
            for (const [symbol, value] of valBySym.entries()) {
                if (value <= 0.01) continue;
                const cRow = bundle.cacheBySymbol.get(symbol);
                constituents.push({
                    symbol,
                    name: cRow?.name || symbol,
                    type: cRow?.topHoldings ? 'ETF' : 'Equity',
                    value,
                    expenseRatio: typeof cRow?.expenseRatio === 'number' ? cRow.expenseRatio : null,
                    topHoldings: (cRow?.topHoldings as UnderlyingHoldingEntry[] | null) ?? null,
                });
            }
            return analyzeEtfOverlapAndFees(constituents);
        }

        case 'audit_fwt_and_fee_drag': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const holdings: AssetLocationHoldingInput[] = [];
            const agg = new Map<string, AssetLocationHoldingInput>();
            for (const lot of bundle.replay.openLots) {
                if (bundle.accessibleAccountIds !== null && (!lot.accountId || !bundle.accessibleAccountIds.has(lot.accountId))) continue;
                if (ownerId && lot.ownerId !== ownerId) continue;
                const q = bundle.quotesBySymbol.get(lot.symbol);
                if (!q) continue;
                const val = lot.remainingQuantity * q.price * q.rateToDisplay;
                const key = `${lot.accountId || 'unassigned'}::${lot.symbol}`;
                const existing = agg.get(key);
                if (existing) {
                    existing.valueDisplay += val;
                } else {
                    const cRow = bundle.cacheBySymbol.get(lot.symbol);
                    const ownerMeta = bundle.ownersById.get(lot.ownerId);
                    agg.set(key, {
                        symbol: lot.symbol,
                        name: cRow?.name || lot.symbol,
                        investmentType: cRow?.topHoldings ? 'ETF' : 'Equity',
                        accountId: lot.accountId,
                        accountLabel: lot.accountLabel,
                        accountType: lot.taxBucket,
                        taxStatus: lot.accountId ? bundle.accountTaxStatusById.get(lot.accountId) || 'TAXABLE' : 'TAXABLE',
                        ownerJurisdiction: ownerMeta?.taxJurisdiction ?? 'CA',
                        valueDisplay: val,
                        dividendYield: typeof q.dividendYield === 'number' ? q.dividendYield : 0,
                        fundDomicile: q.fundDomicile ?? null,
                        countryAllocations: q.countryAllocations ?? null,
                    });
                }
            }
            for (const item of agg.values()) holdings.push(item);
            return auditAssetLocationAndFwt(holdings);
        }

        case 'simulate_rebalance_plan': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const cashToInvest = Number.isFinite(Number(args.cashToInvest)) ? Math.max(0, Number(args.cashToInvest)) : 5000;
            const mode = args.mode === 'FULL' ? 'FULL' : 'BUY_ONLY';
            const wholeShares = args.wholeShares !== false;
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const targets = await ctx.prismaClient.targetAllocation.findMany({ where: { scopeKey: 'global' } });
            const valBySym = new Map<string, number>();
            for (const lot of bundle.replay.openLots) {
                if (bundle.accessibleAccountIds !== null && (!lot.accountId || !bundle.accessibleAccountIds.has(lot.accountId))) continue;
                if (ownerId && lot.ownerId !== ownerId) continue;
                const q = bundle.quotesBySymbol.get(lot.symbol);
                valBySym.set(lot.symbol, (valBySym.get(lot.symbol) || 0) + lot.remainingQuantity * (q ? q.price * q.rateToDisplay : 0));
            }
            const totalValue = Array.from(valBySym.values()).reduce((s, v) => s + v, 0);
            const targetMap = new Map<string, number>(
                targets.map((t: { symbol: string; targetPercentage: number }) => [String(t.symbol).toUpperCase(), Number(t.targetPercentage)])
            );
            const symbols = Array.from(new Set([...valBySym.keys(), ...targetMap.keys()]));
            const items = symbols.map((sym) => {
                const currentValue = valBySym.get(sym) || 0;
                const targetPercent = targetMap.get(sym) || 0;
                const currentPercent = totalValue > 0 ? (currentValue / totalValue) * 100 : 0;
                const targetValue = (targetPercent / 100) * totalValue;
                const driftValue = currentValue - targetValue;
                const q = bundle.quotesBySymbol.get(sym);
                const priceDisp = q ? q.price * q.rateToDisplay : 1;
                return {
                    symbol: sym,
                    currentPercent,
                    targetPercent,
                    glidePathPercent: null,
                    driftPercent: currentPercent - targetPercent,
                    currentValue,
                    targetValue,
                    driftValue,
                    action: (Math.abs(driftValue) > 0.01 ? (driftValue > 0 ? 'SELL' : 'BUY') : 'HOLD') as 'BUY' | 'SELL' | 'HOLD',
                    actionShares: priceDisp > 0 ? Math.abs(driftValue) / priceDisp : 0,
                    assetPrice: q?.price ?? 1,
                    assetCurrency: q?.currency ?? currency,
                    priceInTargetCurrency: priceDisp,
                };
            });
            const plan = computeRebalancePlan(items, { newCash: cashToInvest, tolerancePercent: 0, mode, wholeShares });
            return {
                currency,
                mode,
                wholeShares,
                totalValue,
                summary: plan.summary,
                trades: plan.rows.filter((r) => r.effectiveAction !== 'HOLD'),
            };
        }

        case 'get_fx_return_attribution': {
            const currency = typeof args.currency === 'string' && args.currency.trim() ? args.currency.trim().toUpperCase() : 'CAD';
            const symbolFilter = typeof args.symbol === 'string' && args.symbol.trim() ? args.symbol.trim().toUpperCase() : null;
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId);
            const rows = bundle.replay.realizedDisposals.filter((d) => {
                if (bundle.accessibleAccountIds !== null && (!d.accountId || !bundle.accessibleAccountIds.has(d.accountId))) return false;
                if (ownerId && d.ownerId !== ownerId) return false;
                if (symbolFilter && d.symbol !== symbolFilter) return false;
                return true;
            });
            const bySymMap = new Map<
                string,
                {
                    symbol: string;
                    disposalCount: number;
                    localPriceGainDisplay: number;
                    fxGainDisplay: number;
                    totalRealizedGainDisplay: number;
                }
            >();
            for (const r of rows) {
                const sym = r.symbol.toUpperCase();
                const cur = bySymMap.get(sym);
                if (cur) {
                    cur.disposalCount += 1;
                    cur.localPriceGainDisplay += r.localPriceGainDisplay;
                    cur.fxGainDisplay += r.fxGainDisplay;
                    cur.totalRealizedGainDisplay += r.totalRealizedGainDisplay;
                } else {
                    bySymMap.set(sym, {
                        symbol: sym,
                        disposalCount: 1,
                        localPriceGainDisplay: r.localPriceGainDisplay,
                        fxGainDisplay: r.fxGainDisplay,
                        totalRealizedGainDisplay: r.totalRealizedGainDisplay,
                    });
                }
            }
            return {
                currency,
                disposalCount: rows.length,
                totalLocalGain: rows.reduce((s, r) => s + r.localPriceGainDisplay, 0),
                totalFxGain: rows.reduce((s, r) => s + r.fxGainDisplay, 0),
                totalRealizedGain: rows.reduce((s, r) => s + r.totalRealizedGainDisplay, 0),
                bySymbol: Array.from(bySymMap.values()).sort((a, b) => a.symbol.localeCompare(b.symbol)),
            };
        }

        case 'get_upcoming_vests_and_maturities': {
            const effectiveUnrestricted = ctx.scope.unrestricted && !ownerId;
            const effectiveOwnerIds: ReadonlySet<string> | null = ownerId
                ? new Set([ownerId])
                : ctx.scope.allowedOwnerIds;
            let accessibleAccountIds: Set<string> | null = null;
            if (!effectiveUnrestricted && typeof ctx.prismaClient?.account?.findMany === 'function') {
                const accts = await ctx.prismaClient.account.findMany({
                    include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                accessibleAccountIds = new Set(
                    accts
                        .filter((a: { ownerships: Array<{ ownerId: string; ownershipPercent?: number | null }> }) =>
                            assertAccountAccess(a, ctx.scope, 'READ') &&
                            (!ownerId || a.ownerships.some((o) => o.ownerId === ownerId && (o.ownershipPercent ?? 100) > 0))
                        )
                        .map((a: { id: string }) => a.id)
                );
            }
            return loadSentinelDigestSnapshot(ctx.prismaClient, new Date(), {
                unrestricted: effectiveUnrestricted,
                allowedOwnerIds: effectiveOwnerIds,
                accessibleAccountIds,
            });
        }

        case 'run_fire_montecarlo': {
            const startingBalance = Number(args.startingBalance);
            const monthlySpend = Number(args.monthlySpend);
            if (!Number.isFinite(startingBalance) || startingBalance < 0 || !Number.isFinite(monthlySpend) || monthlySpend < 0) {
                throw new McpToolError(-32602, 'startingBalance and monthlySpend must be non-negative numbers.');
            }
            const curYear = new Date().getUTCFullYear();
            return runFireMonteCarlo({
                startingBalance,
                monthlyContribution: Number.isFinite(Number(args.monthlyContribution)) ? Number(args.monthlyContribution) : 2000,
                monthlySpend,
                equityPct: Number.isFinite(Number(args.equityPct)) ? Number(args.equityPct) : 75,
                currentAge: Number.isFinite(Number(args.currentAge)) ? Number(args.currentAge) : 38,
                retireYear: Number.isFinite(Number(args.retireYear)) ? Number(args.retireYear) : curYear + 10,
                horizonAge: Number.isFinite(Number(args.horizonAge)) ? Number(args.horizonAge) : 90,
                guardrail: typeof args.guardrail === 'string' ? (args.guardrail as never) : undefined,
                drawdownOrder: typeof args.drawdownOrder === 'string' ? (args.drawdownOrder as never) : undefined,
                jurisdiction: typeof args.jurisdiction === 'string' ? (args.jurisdiction as never) : undefined,
                regime: typeof args.regime === 'string' ? (args.regime as never) : undefined,
                paths: Number.isFinite(Number(args.paths)) ? Math.min(10000, Math.max(100, Number(args.paths))) : 2000,
            });
        }

        case 'generate_tax_summary': {
            const rawJur = typeof args.jurisdiction === 'string' ? args.jurisdiction.trim().toUpperCase() : 'CA';
            const jurisdiction: TaxPackJurisdiction = rawJur === 'US' || rawJur === 'IN' ? rawJur : 'CA';
            const currency = jurisdiction === 'US' ? 'USD' : jurisdiction === 'IN' ? 'INR' : 'CAD';
            const defaultMethod: CostBasisMethod =
                jurisdiction === 'US' ? 'FIFO' : jurisdiction === 'IN' ? 'INDIA_FIFO' : 'CRA_ACB';
            const taxYear = Number.isInteger(Number(args.taxYear)) ? Number(args.taxYear) : new Date().getUTCFullYear() - 1;
            const bundle = await loadTaxReplayBundle(ctx, currency, ownerId, defaultMethod);
            const disposals = bundle.replay.realizedDisposals.filter((d) => {
                if (bundle.accessibleAccountIds !== null && (!d.accountId || !bundle.accessibleAccountIds.has(d.accountId))) return false;
                if (ownerId && d.ownerId !== ownerId) return false;
                return true;
            });
            const symbolMetaBySymbol = new Map();
            for (const [sym, c] of bundle.cacheBySymbol.entries()) {
                symbolMetaBySymbol.set(sym, {
                    symbol: sym,
                    currency: c?.currency ?? null,
                    fundDomicile: c?.fundDomicile ?? null,
                    country: c?.country ?? null,
                });
            }
            for (const a of bundle.activitiesRaw) {
                if (!a.investment?.symbol) continue;
                const sym = String(a.investment.symbol).toUpperCase();
                const m = symbolMetaBySymbol.get(sym) ?? { symbol: sym };
                if (!m.investmentType) m.investmentType = a.investment.type;
                if (!m.currency && a.investment.currencyCode) m.currency = String(a.investment.currencyCode).toUpperCase();
                symbolMetaBySymbol.set(sym, m);
            }

            const allHouseholdAlphaRecords: TaxAlphaActivityRecord[] = bundle.activitiesRaw
                .filter((a: { investment?: { symbol?: string } | null }) => Boolean(a.investment?.symbol))
                .map(
                    (a: {
                        id: string;
                        type: string;
                        date: Date;
                        quantity: number;
                        accountId: string | null;
                        investment: { symbol: string };
                    }) => ({
                        id: a.id,
                        type: String(a.type).toUpperCase(),
                        date: a.date,
                        quantity: a.quantity,
                        accountId: a.accountId,
                        accountLabel: a.accountId ? bundle.accountLabelById.get(a.accountId) || 'Account' : 'Unassigned',
                        symbol: String(a.investment.symbol).toUpperCase(),
                        taxStatus: a.accountId ? bundle.accountTaxStatusById.get(a.accountId) || 'TAXABLE' : 'TAXABLE',
                    })
                );

            const historicalDripSymbols = new Set<string>(
                allHouseholdAlphaRecords.filter((a) => a.type === 'DRIP').map((a) => a.symbol)
            );
            const washCheck = scanHouseholdWashAndSuperficialEvents({
                realizedDisposals: disposals,
                allHouseholdActivities: allHouseholdAlphaRecords,
                accountTaxStatusById: bundle.accountTaxStatusById,
                accessibleAccountIds: bundle.accessibleAccountIds,
                quotesBySymbol: bundle.quotesBySymbol,
                proxyPairs: bundle.proxyPairsRaw,
                historicalDripSymbols,
                ownerJurisdiction: jurisdiction,
            });

            const spotUsdToCad = bundle.spotUsdToCurrency.CAD || 1;
            const toDateFxRate = (date: Date, fromCur: string, toCur: string, storedToUsd?: number | null): number => {
                const from = (fromCur || 'USD').toUpperCase();
                const to = toCur.toUpperCase();
                if (from === to) return 1;
                const dateKey = date.toISOString().slice(0, 10);
                const fromSeries = from === 'USD' ? undefined : bundle.fxLookup.usdToCurrency.get(from);
                const usdToFrom =
                    from === 'USD'
                        ? 1
                        : resolveHistoricalFxRateFromSeries(fromSeries, dateKey, bundle.spotUsdToCurrency[from] || 1);
                const fromToUsd =
                    from === 'USD' ? 1 : storedToUsd && storedToUsd > 0 ? storedToUsd : usdToFrom > 0 ? 1 / usdToFrom : 1;
                const toSeries = to === 'USD' ? undefined : bundle.fxLookup.usdToCurrency.get(to);
                const usdToTarget =
                    to === 'USD'
                        ? 1
                        : resolveHistoricalFxRateFromSeries(
                              toSeries,
                              dateKey,
                              to === 'CAD' ? spotUsdToCad : bundle.spotUsdToDisplay
                          );
                return fromToUsd * usdToTarget;
            };

            const feesByActivityId = new Map<string, number>();
            const dividends: TaxPackDividendInput[] = [];
            const t1135Activities: T1135ActivityInput[] = [];
            for (const a of bundle.activitiesRaw) {
                if (!a.investment?.symbol) continue;
                if (bundle.accessibleAccountIds !== null && (!a.accountId || !bundle.accessibleAccountIds.has(a.accountId))) {
                    continue;
                }
                let ownerFactor = 1;
                if (ownerId) {
                    const match = a.account?.ownerships?.find(
                        (ow: { ownerId: string; ownershipPercent: number }) =>
                            ow.ownerId === ownerId && Number(ow.ownershipPercent) > 0
                    );
                    if (!match) continue;
                    ownerFactor = Number(match.ownershipPercent) / 100;
                }
                const dateKey = a.date.toISOString().slice(0, 10);
                const upperSym = String(a.investment.symbol).toUpperCase();
                const upperType = String(a.type).toUpperCase();
                const rateDisplay = toDateFxRate(a.date, a.currency, currency, a.fxRateToUsd);
                const rateCad = toDateFxRate(a.date, a.currency, 'CAD', a.fxRateToUsd);
                const scaledQty =
                    upperType === 'STOCK_SPLIT' || upperType === 'SPLIT'
                        ? Math.abs(a.quantity)
                        : Math.abs(a.quantity) * ownerFactor;
                const scaledFee = Math.max(0, (a.fee || 0) * ownerFactor);
                if (upperType === 'SELL' || upperType === 'REMOVE') {
                    feesByActivityId.set(a.id, scaledFee * rateDisplay);
                }
                if (upperType === 'DIVIDEND' || upperType === 'DRIP') {
                    dividends.push({
                        id: a.id,
                        date: dateKey,
                        symbol: upperSym,
                        accountId: a.accountId,
                        amountDisplay: scaledQty * Math.max(0, a.price) * rateDisplay,
                    });
                }
                t1135Activities.push({
                    id: a.id,
                    date: dateKey,
                    type: upperType,
                    symbol: upperSym,
                    accountId: a.accountId,
                    quantity: scaledQty,
                    costBasisDeltaCad: (scaledQty * Math.max(0, a.price) + scaledFee) * rateCad,
                    proceedsCad: Math.max(0, scaledQty * Math.max(0, a.price) - scaledFee) * rateCad,
                });
            }

            const selectedOwnerMeta = ownerId ? bundle.ownersById.get(ownerId) : undefined;
            if (jurisdiction === 'CA') {
                return buildCanadaTaxPack({
                    taxYear,
                    currency,
                    realizedDisposals: disposals,
                    washConflicts: washCheck.conflicts,
                    accountTaxStatusById: bundle.accountTaxStatusById,
                    symbolMetaBySymbol,
                    t1135Activities,
                    dividends,
                    feesByActivityId,
                    inclusionRatePct: selectedOwnerMeta?.capitalGainsInclusion ?? null,
                });
            }
            if (jurisdiction === 'US') {
                return buildUsTaxPack({
                    taxYear,
                    currency,
                    realizedDisposals: disposals,
                    washConflicts: washCheck.conflicts,
                    accountTaxStatusById: bundle.accountTaxStatusById,
                });
            }
            return buildIndiaTaxPack({
                taxYear,
                currency,
                realizedDisposals: disposals,
                accountTaxStatusById: bundle.accountTaxStatusById,
                symbolMetaBySymbol,
                dividends,
            });
        }

        case 'add_activity': {
            const ALLOWED_ACTIVITY_TYPES = new Set(['BUY', 'SELL', 'DIVIDEND', 'DRIP', 'FEE', 'DEPOSIT', 'WITHDRAWAL']);
            const symbol = typeof args.symbol === 'string' ? args.symbol.trim().toUpperCase() : '';
            const type = typeof args.type === 'string' ? args.type.trim().toUpperCase() : '';
            const dateStr = typeof args.date === 'string' ? args.date.trim() : '';
            const quantity = Number(args.quantity);
            const price = Number(args.price);
            const fee = args.fee !== undefined ? Number(args.fee) : 0;
            const currency = typeof args.currency === 'string' ? args.currency.trim().toUpperCase() : 'USD';
            const accountId = typeof args.accountId === 'string' && args.accountId.trim() ? args.accountId.trim() : null;
            if (!symbol || !type || !dateStr || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price < 0) {
                throw new McpToolError(-32602, 'Invalid add_activity arguments.');
            }
            if (!ALLOWED_ACTIVITY_TYPES.has(type)) {
                throw new McpToolError(-32602, `Invalid activity type '${type}'. Allowed: BUY, SELL, DIVIDEND, DRIP, FEE, DEPOSIT, WITHDRAWAL.`);
            }
            const parsedDate = new Date(/^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${dateStr}T00:00:00.000Z` : dateStr);
            if (Number.isNaN(parsedDate.getTime())) throw new McpToolError(-32602, 'Invalid date.');

            if (!ctx.scope.unrestricted && !accountId) {
                throw new McpToolError(
                    -32003,
                    'Forbidden: restricted API keys and scoped users must specify an accessible accountId when adding activities.'
                );
            }

            let platformId: string | null = null;
            if (accountId) {
                const account = await ctx.prismaClient.account.findUnique({
                    where: { id: accountId },
                    include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                if (!account) throw new McpToolError(-32602, 'Account not found.');
                if (!assertAccountAccess(account, ctx.scope, 'WRITE')) {
                    throw new McpToolError(-32003, 'Forbidden: cannot write to this account.');
                }
                platformId = account.platformId;
            }

            await ctx.prismaClient.currency.upsert({
                where: { code: currency },
                update: {},
                create: { code: currency, rateToBase: 1 },
            });
            let investment = await ctx.prismaClient.investment.findUnique({ where: { symbol } });
            if (!investment) {
                investment = await ctx.prismaClient.investment.create({
                    data: { symbol, name: symbol, type: 'Equity', currencyCode: currency },
                });
            }
            const created = await ctx.prismaClient.activity.create({
                data: {
                    investmentId: investment.id,
                    type,
                    date: parsedDate,
                    quantity,
                    price,
                    fee: Number.isFinite(fee) && fee >= 0 ? fee : 0,
                    currency,
                    accountId,
                    platformId,
                    notes: typeof args.notes === 'string' ? args.notes.trim().slice(0, 500) : 'Logged via ascend-mcp 2.0',
                },
            });
            ctx.onPortfolioMutated?.();
            return { created: true, id: created.id, symbol, type, quantity, price, currency, date: dateStr };
        }

        default:
            throw new McpToolError(-32601, `Unknown tool: ${toolName}`);
    }
}
