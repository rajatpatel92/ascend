import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
    'data:text/javascript,' +
        encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@prisma/client") {
    const prismaStub = [
      "export const Activity = {};",
      "export class PrismaClient {",
      "  constructor() {",
      "    const emptyList = async () => [];",
      "    const nullOne = async () => null;",
      "    const noop = async () => {};",
      "    this.marketDataCache = { findUnique: nullOne, findMany: emptyList, upsert: noop, updateMany: noop };",
      "    this.investment = { findMany: emptyList, findUnique: nullOne, create: noop };",
      "    this.activityType = { findUnique: nullOne, findMany: emptyList };",
      "    this.accountType = { findMany: emptyList };",
      "    this.owner = { findMany: emptyList };",
      "    this.account = { findMany: emptyList, findUnique: nullOne };",
      "    this.activity = { findMany: emptyList, create: noop };",
      "    this.taxProxyPair = { findMany: emptyList };",
      "    this.targetAllocation = { findMany: emptyList };",
      "    this.equityGrant = { findMany: emptyList };",
      "    this.fixedIncomeInstrument = { findMany: emptyList };",
      "    this.optionContract = { findMany: emptyList };",
      "    this.sentinelChannel = { findMany: emptyList };",
      "    this.sentinelRule = { count: async () => 1, findMany: emptyList, create: noop, updateMany: noop };",
      "    this.sentinelEventLog = { findUnique: nullOne, create: async (args) => args.data };",
      "    this.apiKey = { findUnique: async () => { throw new Error('DB_API_KEY_CHECK_BLOCKED_IN_DEMO'); } };",
      "    this.$transaction = async (fn) => (typeof fn === 'function' ? fn(this) : undefined);",
      "  }",
      "}",
    ].join("\\n");
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent(prismaStub)
    };
  }
  if (specifier === "yahoo-finance2") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export default class YahooFinance { constructor() {} async quote() { throw new Error('EGRESS_BLOCKED:quote'); } async quoteSummary() { throw new Error('EGRESS_BLOCKED:quoteSummary'); } async chart() { throw new Error('EGRESS_BLOCKED:chart'); } async search() { throw new Error('EGRESS_BLOCKED:search'); } async historical() { throw new Error('EGRESS_BLOCKED:historical'); } }")
    };
  }
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => Promise.resolve(null);")
    };
  }
  if (specifier === "next/server") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export class NextResponse extends Response { static json(data, init) { return new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } }); } }")
    };
  }
  if (specifier.startsWith("@/")) {
    const relativePath = specifier.replace("@/", "./src/");
    return nextResolve(new URL(relativePath, "file://" + process.cwd() + "/").href, context);
  }
  if (specifier === "./market-data" && context.parentURL?.endsWith("/portfolio-analytics.ts")) {
    return nextResolve("./market-data.ts", context);
  }
  return nextResolve(specifier, context);
}
`)
);

const { prisma } = await import('./prisma.ts');
const { MarketDataService, estimateDividendDetails } = await import('./market-data.ts');
const { SplitService } = await import('./split-detector.ts');
const { resetSyncStateForTests } = await import('./sync-state.ts');

test('Zero-egress DEMO_MODE guarantees', async (t) => {
    const originalDemoMode = process.env.DEMO_MODE;
    const originalFetch = globalThis.fetch;
    const originalFindUnique = prisma.marketDataCache.findUnique;
    const originalFindMany = prisma.marketDataCache.findMany;
    let fetchCalls = 0;

    t.beforeEach(() => {
        process.env.DEMO_MODE = 'true';
        resetSyncStateForTests();
        fetchCalls = 0;
        globalThis.fetch = (async () => {
            fetchCalls += 1;
            throw new Error('EGRESS_BLOCKED:fetch');
        }) as typeof fetch;
    });

    t.afterEach(() => {
        globalThis.fetch = originalFetch;
        prisma.marketDataCache.findUnique = originalFindUnique;
        prisma.marketDataCache.findMany = originalFindMany;
        if (originalDemoMode === undefined) delete process.env.DEMO_MODE;
        else process.env.DEMO_MODE = originalDemoMode;
    });

    await t.test('searchSymbols serves from local demo catalog without network calls', async () => {
        const res = await MarketDataService.searchSymbols('microsoft');
        assert.ok(res.some((r) => r.symbol === 'MSFT'));
        assert.equal(fetchCalls, 0);
    });

    await t.test('getPrice returns cached row or null strictly without background sync', async () => {
        prisma.marketDataCache.findUnique = (async ({ where }: { where: { symbol: string } }) => {
            if (where.symbol === 'MSFT') {
                return {
                    symbol: 'MSFT',
                    price: 448.3,
                    change: 5.0,
                    changePercent: 1.13,
                    currency: 'USD',
                    lastUpdated: new Date(0), // Intentionally ancient to verify TTL is ignored in demo mode
                    marketTime: new Date('2026-12-18T16:00:00Z'),
                };
            }
            return null;
        }) as unknown as typeof prisma.marketDataCache.findUnique;

        const hit = await MarketDataService.getPrice('MSFT', { forceRefresh: true, mode: 'blocking' });
        assert.ok(hit);
        assert.equal(hit.price, 448.3);

        const miss = await MarketDataService.getPrice('FAKEUNKNOWN999');
        assert.equal(miss, null);
        assert.equal(fetchCalls, 0);
    });

    await t.test('getPortfolioBatch returns cached rows and null/empty for misses without egress', async () => {
        prisma.marketDataCache.findMany = (async () => [
            {
                symbol: 'AAPL',
                price: 242.65,
                change: 1.35,
                changePercent: 0.56,
                currency: 'USD',
                lastUpdated: new Date(0),
                marketTime: new Date('2026-12-18T16:00:00Z'),
                history: { '2026-12-18': 242.65 },
            },
        ]) as unknown as typeof prisma.marketDataCache.findMany;

        const batch = await MarketDataService.getPortfolioBatch(['AAPL', 'MISSING']);
        assert.equal(batch.prices.get('AAPL')?.price, 242.65);
        assert.equal(batch.prices.get('MISSING'), null);
        assert.deepEqual(batch.histories.get('MISSING'), {});
        assert.equal(fetchCalls, 0);
    });

    await t.test('getHistoricalExchangeRate, getHistoricalPrices, getDailyHistory, and getIntradayPrices stay cache-only', async () => {
        prisma.marketDataCache.findUnique = (async ({ where }: { where: { symbol: string } }) => {
            if (where.symbol === 'CAD=X') {
                return {
                    symbol: 'CAD=X',
                    price: 1.39,
                    change: 0,
                    changePercent: 0,
                    currency: 'CAD',
                    history: { '2026-01-02': 1.35, '2026-12-18': 1.39 },
                };
            }
            if (where.symbol === 'MSFT') {
                return {
                    symbol: 'MSFT',
                    price: 448.3,
                    change: 5.05,
                    changePercent: 1.14,
                    currency: 'USD',
                    history: { '2026-12-17': 443.25, '2026-12-18': 448.3 },
                };
            }
            return null;
        }) as unknown as typeof prisma.marketDataCache.findUnique;

        const fxHist = await MarketDataService.getHistoricalExchangeRate('USD', 'CAD', new Date('2026-06-01T00:00:00Z'));
        assert.equal(fxHist, 1.35);

        const fxMissing = await MarketDataService.getHistoricalExchangeRate('USD', 'ZZZ', new Date('2026-06-01T00:00:00Z'));
        assert.equal(fxMissing, null);

        const histMiss = await MarketDataService.getHistoricalPrices('NOPE', true);
        assert.deepEqual(histMiss, {});

        const dailyMiss = await MarketDataService.getDailyHistory('NOPE', new Date('2026-01-01T00:00:00Z'), true);
        assert.deepEqual(dailyMiss, {});

        const intraday = await MarketDataService.getIntradayPrices('MSFT');
        assert.equal(intraday.length, 27);
        assert.equal(intraday[intraday.length - 1].value, 448.3);

        const intradayMiss = await MarketDataService.getIntradayPrices('NOPE');
        assert.deepEqual(intradayMiss, []);

        assert.equal(fetchCalls, 0);
    });

    await t.test('refresh, dividend estimator, and split detector are strict no-ops in demo mode', async () => {
        await MarketDataService.refreshMarketData(['AAPL', 'MSFT']);
        const updated = await MarketDataService.refreshPriceOnly(['AAPL', 'MSFT']);
        assert.equal(updated, 0);

        const div = await estimateDividendDetails('AAPL');
        assert.equal(div, undefined);

        await SplitService.detectAndApply('NVDA');
        assert.equal(fetchCalls, 0);
    });

    await t.test('Wave 1 FX backfill, IBKR Flex sync, and universal importer make zero network calls in demo mode', async () => {
        const { backfillMissingActivityFxRates } = await import('./fx-historical.ts');
        const { syncIbkrFlexConfig } = await import('./ibkr-flex-sync.ts');
        const { detectAndParseImport } = await import('./importers/detector.ts');

        const backfilled = await backfillMissingActivityFxRates(
            prisma as never,
            [{ id: 'a1', date: new Date('2026-01-02'), currency: 'CAD', fxRateToUsd: null }],
            new Map(),
            10
        );
        assert.equal(backfilled, 0);

        await assert.rejects(
            () => syncIbkrFlexConfig('demo-cfg', { prisma, fetchFn: globalThis.fetch }),
            /DEMO_MODE/
        );

        const parsed = detectAndParseImport({
            fileName: 'wealthsimple.csv',
            content: 'date,transaction,description,amount,balance,currency\n2026-01-10,BUY,XEQT.TO - Bought 5 shares at $32.00,-160,1000,CAD',
        });
        assert.equal(parsed.format, 'WEALTHSIMPLE_CSV');
        assert.equal(parsed.drafts.length, 1);

        assert.equal(fetchCalls, 0);
    });

    await t.test('Wave 2 engines, ^IRX fallback, and blended benchmarks make zero network calls in demo mode', async () => {
        const { solveLookThroughRebalance } = await import('./look-through-rebalancer.ts');
        const { analyzeEtfOverlapAndFees } = await import('./etf-overlap.ts');
        const {
            scanTaxLossCandidates,
            scanHouseholdWashAndSuperficialEvents,
            auditAssetLocationAndFwt,
        } = await import('./tax-alpha.ts');
        const { calculateRiskAnalytics } = await import('./risk-analytics.ts');
        const { computeBrinsonFachlerAttribution } = await import('./brinson-attribution.ts');
        const { PortfolioAnalytics } = await import('./portfolio-analytics.ts');

        const ltPlan = solveLookThroughRebalance({
            dimension: 'LOOKTHROUGH_GEO',
            holdings: [
                {
                    symbol: 'VFV.TO',
                    currentValue: 1000,
                    price: 100,
                    type: 'ETF',
                    countryAllocations: [{ 'United States': 1 }],
                },
            ],
            targetBuckets: [{ bucket: 'United States', targetPercentage: 100 }],
            mode: 'BUY_ONLY',
            cashToInvest: 500,
            wholeShares: false,
        });
        assert.ok(ltPlan);

        const overlap = analyzeEtfOverlapAndFees(
            [
                {
                    symbol: 'VFV.TO',
                    name: 'Vanguard S&P 500',
                    type: 'ETF',
                    value: 5000,
                    expenseRatio: 0.0009,
                    topHoldings: [{ name: 'Apple Inc.', ticker: 'AAPL', weight: 0.07 }],
                },
                {
                    symbol: 'ZSP.TO',
                    name: 'BMO S&P 500',
                    type: 'ETF',
                    value: 5000,
                    expenseRatio: 0.0009,
                    topHoldings: [{ name: 'Apple Inc.', ticker: 'AAPL', weight: 0.07 }],
                },
            ],
            { expectedReturnPct: 7 }
        );
        assert.ok(overlap);

        assert.deepEqual(
            scanTaxLossCandidates({
                openLots: [],
                ownersById: new Map(),
                quotesBySymbol: new Map(),
                proxyPairs: [],
                historicalDripSymbols: new Set(),
            }),
            []
        );
        assert.deepEqual(
            scanHouseholdWashAndSuperficialEvents({
                realizedDisposals: [],
                allHouseholdActivities: [],
                accountTaxStatusById: new Map(),
                accessibleAccountIds: null,
                quotesBySymbol: new Map(),
                proxyPairs: [],
                historicalDripSymbols: new Set(),
            }).conflicts,
            []
        );
        assert.equal(auditAssetLocationAndFwt([]).efficiencyScore, 100);

        const risk = calculateRiskAnalytics(
            [
                { date: '2026-01-05', nav: 100 },
                { date: '2026-01-06', nav: 101 },
                { date: '2026-01-07', nav: 100.5 },
            ],
            [
                { date: '2026-01-05', normalized: 100 },
                { date: '2026-01-06', normalized: 100.8 },
                { date: '2026-01-07', normalized: 100.2 },
            ],
            4.25
        );
        assert.ok(risk.metrics.observations >= 1);

        const brinson = computeBrinsonFachlerAttribution({
            buckets: [],
            portfolioTotalReturnPct: 0,
            benchmarkTotalReturnPct: 0,
        });
        assert.equal(brinson.rows.length, 0);

        // ^IRX lookup in DEMO_MODE must stay cache-only with zero egress
        const irx = await MarketDataService.getPrice('^IRX', { includeHoldings: false });
        assert.equal(irx, null);

        // Blended benchmark history in DEMO_MODE must make zero fetch calls
        const comp = await PortfolioAnalytics.calculateComparisonHistory(
            [],
            'BLEND:6040',
            new Date('2026-12-01T00:00:00.000Z'),
            'CAD',
            {
                benchmarkComponents: [
                    { symbol: '^GSPC', weight: 60 },
                    { symbol: 'AGG', weight: 40 },
                ],
            }
        );
        assert.ok(Array.isArray(comp.benchmark));
        assert.equal(fetchCalls, 0);
    });

    await t.test('Wave 3 sentinel-engine, fire-montecarlo, api-auth, and mcp-tools make zero network calls in demo mode', async () => {
        const prevSecret = process.env.NEXTAUTH_SECRET;
        const prevReadKey = process.env.MCP_READ_KEY;
        const prevWriteKey = process.env.MCP_WRITE_KEY;
        const prevLegacyKey = process.env.MCP_API_KEY;
        process.env.NEXTAUTH_SECRET = 'demo-zero-egress-secret-key-32-chars!!';
        process.env.MCP_READ_KEY = 'asc_rd_demo_env_read_key_123456';
        process.env.MCP_WRITE_KEY = 'asc_wr_demo_env_write_key_123456';
        process.env.MCP_API_KEY = 'asc_legacy_demo_env_key_123456';

        try {
            const {
                dispatchSentinelMessage,
                encryptChannelConfig,
                runSentinelEvaluation,
            } = await import('./sentinel-engine.ts');
            const { runFireMonteCarlo } = await import('./fire-montecarlo.ts');
            const { isValidApiKey, resolveApiKeyAuth, requireAuth } = await import('./api-auth.ts');
            const { executeMcpTool } = await import('./mcp-tools.ts');

            // 1. Sentinel dispatch across ALL 5 channel types returns SKIPPED_DEMO with zero egress
            for (const channelType of ['NTFY', 'TELEGRAM', 'DISCORD', 'SLACK', 'SMTP'] as const) {
                const res = await dispatchSentinelMessage(
                    channelType,
                    {
                        serverUrl: 'https://ntfy.sh',
                        topic: 'demo-topic',
                        botToken: '1234567890:demo',
                        chatId: '999',
                        webhookUrl: 'https://discord.com/api/webhooks/1/demo',
                        host: 'smtp.example.com',
                        port: 587,
                        from: 'a@example.com',
                        to: 'b@example.com',
                    },
                    { title: 'Zero Egress Test', summary: 'Should never hit network in DEMO_MODE' }
                );
                assert.deepEqual(res, { status: 'SKIPPED_DEMO', errorMessage: null });
            }

            // runSentinelEvaluation records SKIPPED_DEMO without touching fetch/network
            const enc = encryptChannelConfig({ webhookUrl: 'https://discord.com/api/webhooks/1/demo' });
            const recordedLogs: Array<{ status: string; ruleType: string }> = [];
            const mockSentinelPrisma = {
                sentinelRule: {
                    count: async () => 1,
                    findMany: async () => [{ id: 'r1', ruleType: 'WEEKLY_DIGEST', isEnabled: true, paramsJson: {} }],
                    updateMany: async () => ({ count: 1 }),
                },
                sentinelChannel: {
                    findMany: async () => [{ id: 'ch1', channelType: 'DISCORD', isEnabled: true, ...enc }],
                },
                sentinelEventLog: {
                    findUnique: async () => null,
                    create: async ({ data }: { data: { status: string; ruleType: string } }) => {
                        recordedLogs.push(data);
                        return data;
                    },
                },
                equityGrant: { findMany: async () => [] },
                fixedIncomeInstrument: { findMany: async () => [] },
                optionContract: { findMany: async () => [] },
                targetAllocation: { findMany: async () => [] },
                activity: { findMany: async () => [] },
                marketDataCache: { findMany: async () => [] },
            };
            const evalRes = await runSentinelEvaluation(mockSentinelPrisma, { ruleTypes: ['WEEKLY_DIGEST'] });
            assert.equal(evalRes.dispatched, 1);
            assert.equal(recordedLogs[0]?.status, 'SKIPPED_DEMO');

            // 2. Stochastic FIRE 2.0 10k-path Monte Carlo & crash regimes stay 100% local
            const mc10k = runFireMonteCarlo({
                startingBalance: 1_200_000,
                monthlyContribution: 2500,
                monthlySpend: 5000,
                equityPct: 75,
                currentAge: 38,
                retireYear: 2037,
                horizonAge: 90,
                guardrail: 'GUYTON_KLINGER',
                drawdownOrder: 'RRSP_MELTDOWN',
                jurisdiction: 'CA',
                regime: 'bootstrap',
                paths: 10000,
            });
            assert.equal(mc10k.pathsRun, 10000);
            for (const regime of ['1966', '1973', '2000', '2022'] as const) {
                const replay = runFireMonteCarlo({
                    startingBalance: 1_000_000,
                    monthlySpend: 4500,
                    equityPct: 75,
                    currentAge: 38,
                    retireYear: 2037,
                    horizonAge: 90,
                    regime,
                    paths: 100,
                });
                assert.equal(replay.regime, regime);
            }

            // 3. API keys (env + DB) are strictly disabled in DEMO_MODE
            assert.equal(isValidApiKey('asc_rd_demo_env_read_key_123456'), false);
            assert.equal(isValidApiKey('asc_wr_demo_env_write_key_123456'), false);
            assert.equal(isValidApiKey('asc_legacy_demo_env_key_123456'), false);
            assert.equal(await resolveApiKeyAuth('asc_rd_db_should_not_query_123456'), null);

            const req = new Request('http://localhost/api/mcp', {
                method: 'POST',
                headers: { Authorization: 'Bearer asc_rd_demo_env_read_key_123456' },
            });
            const authRes = await requireAuth(req, {
                allowedRoles: ['ADMIN', 'EDITOR', 'VIEWER'],
                allowApiKey: true,
                requiredApiKeyScope: 'READ',
            });
            assert.equal(authRes.authorized, false);
            if (!authRes.authorized) {
                assert.equal(authRes.response.status, 401);
            }

            // 4. ascend-mcp 2.0 analytical tools run strictly in-process with zero egress
            const mcpCtx = {
                auth: { role: 'VIEWER' as const, isApiKey: false },
                scope: {
                    unrestricted: true,
                    allowedOwnerIds: null,
                    writableOwnerIds: new Set<string>(),
                    scopeKey: 'ALL|R',
                },
                prismaClient: prisma,
            };
            const toolsToCheck: Array<{ name: string; args: Record<string, unknown> }> = [
                { name: 'get_holdings', args: { currency: 'CAD' } },
                { name: 'get_tax_lots', args: { currency: 'CAD' } },
                { name: 'scan_tax_loss_harvest_candidates', args: { currency: 'CAD' } },
                { name: 'get_lookthrough_overlap', args: { currency: 'CAD' } },
                { name: 'audit_fwt_and_fee_drag', args: { currency: 'CAD' } },
                { name: 'get_upcoming_vests_and_maturities', args: {} },
                { name: 'run_fire_montecarlo', args: { startingBalance: 800000, monthlySpend: 3500, paths: 200 } },
                { name: 'generate_tax_summary', args: { jurisdiction: 'CA', taxYear: 2026 } },
            ];
            for (const tc of toolsToCheck) {
                const out = await executeMcpTool(tc.name, tc.args, mcpCtx);
                assert.ok(out !== null && out !== undefined, `Expected result from ${tc.name}`);
            }

            assert.equal(fetchCalls, 0);
        } finally {
            if (prevSecret === undefined) delete process.env.NEXTAUTH_SECRET;
            else process.env.NEXTAUTH_SECRET = prevSecret;
            if (prevReadKey === undefined) delete process.env.MCP_READ_KEY;
            else process.env.MCP_READ_KEY = prevReadKey;
            if (prevWriteKey === undefined) delete process.env.MCP_WRITE_KEY;
            else process.env.MCP_WRITE_KEY = prevWriteKey;
            if (prevLegacyKey === undefined) delete process.env.MCP_API_KEY;
            else process.env.MCP_API_KEY = prevLegacyKey;
        }
    });
});
