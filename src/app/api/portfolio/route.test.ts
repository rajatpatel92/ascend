import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

// Register module hook to resolve `@/auth`, `@/lib/prisma`, `@/lib/market-data`, `@/lib/xirr`, and `next/server` to global mocks
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent(\`
        export class NextResponse extends Response {
          static json(body, init) {
            const status = init?.status ?? 200;
            return new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json', ...(init?.headers || {}) }
            });
          }
        }
        export class NextRequest extends Request {}
      \`)
    };
  }
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = (...args) => globalThis.__mockAuth(...args);")
    };
  }
  if (specifier === "@/lib/prisma") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = { activity: { findMany: (...args) => globalThis.__mockPrisma.activity.findMany(...args) }, activityType: { findMany: (...args) => globalThis.__mockPrisma.activityType.findMany(...args) }, user: { findMany: (...args) => globalThis.__mockPrisma.user.findMany(...args) }, marketDataCache: { findMany: (...args) => globalThis.__mockPrisma.marketDataCache?.findMany ? globalThis.__mockPrisma.marketDataCache.findMany(...args) : [] } };")
    };
  }
  if (specifier === "@/lib/market-data") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const MarketDataService = { getPrice: (...args) => globalThis.__mockMarketDataService.getPrice(...args), getHistoricalPrices: (...args) => globalThis.__mockMarketDataService.getHistoricalPrices(...args), getExchangeRate: (...args) => globalThis.__mockMarketDataService.getExchangeRate(...args) };")
    };
  }
  if (specifier === "@/lib/xirr") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const calculateXIRR = () => 0.1; export class Transaction {}")
    };
  }
  if (specifier.startsWith("@/")) {
    let relativePath = specifier.replace("@/", "./src/");
    if (!relativePath.endsWith(".ts") && !relativePath.endsWith(".js") && !relativePath.endsWith(".json")) {
      relativePath += ".ts";
    }
    return nextResolve(new URL(relativePath, "file://" + process.cwd() + "/").href, context);
  }
  return nextResolve(specifier, context);
}
`));

interface MockGlobals {
    __mockAuth: () => Promise<{ user: { name: string } } | null>;
    __mockPrisma: {
        activity: { findMany: () => Promise<unknown[]> };
        activityType: { findMany: () => Promise<unknown[]> };
        user: { findMany: () => Promise<unknown[]> };
        marketDataCache?: { findMany: (args: unknown) => Promise<unknown[]> };
    };
    __mockMarketDataService: {
        getPrice: (symbol: string) => Promise<Record<string, unknown> | null>;
        getHistoricalPrices: (symbol: string) => Promise<Record<string, number>>;
        getExchangeRate: (from: string, to: string) => Promise<number>;
    };
}

const mockGlobals = globalThis as unknown as MockGlobals;

// Setup global mock holders before importing route module
mockGlobals.__mockAuth = async () => null;
mockGlobals.__mockPrisma = {
    activity: {
        findMany: async () => []
    },
    activityType: {
        findMany: async () => []
    },
    user: {
        findMany: async () => []
    },
    marketDataCache: {
        findMany: async () => []
    }
};
mockGlobals.__mockMarketDataService = {
    getPrice: async () => null,
    getHistoricalPrices: async () => ({}),
    getExchangeRate: async () => 1
};

// Import route GET function
const { GET } = await import('./route.ts');

test('GET /api/portfolio', async (t) => {
    t.beforeEach(() => {
        mockGlobals.__mockAuth = async () => ({ user: { name: 'Test User', role: 'ADMIN' } });
        mockGlobals.__mockPrisma = {
            activity: {
                findMany: async () => []
            },
            activityType: {
                findMany: async () => []
            },
            user: {
                findMany: async () => []
            },
            marketDataCache: {
                findMany: async () => []
            }
        };
        mockGlobals.__mockMarketDataService = {
            getPrice: async () => null,
            getHistoricalPrices: async () => ({}),
            getExchangeRate: async () => 1
        };
    });

    await t.test('returns 401 Unauthorized when user is not authenticated', async () => {
        mockGlobals.__mockAuth = async () => null;

        const request = new Request('http://localhost/api/portfolio');

        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 401);

        const data = await response.json();
        assert.deepStrictEqual(data, { error: 'Unauthorized' });
    });

    await t.test('returns 200 OK and portfolio summary when authenticated', async () => {
        const request = new Request('http://localhost/api/portfolio');

        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 200);

        const data = await response.json();
        assert.ok('totalValue' in data);
        assert.ok('constituents' in data);
    });

    await t.test('populates allocationByAccount with resolved account names and aggregates by account name + platform', async () => {
        mockGlobals.__mockPrisma.user.findMany = async () => [
            { username: 'rajat', name: 'Rajat' }
        ];
        mockGlobals.__mockPrisma.activityType.findMany = async () => [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'SELL', behavior: 'REMOVE' }
        ];
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            {
                id: 'act-1',
                type: 'BUY',
                date: new Date('2025-01-10T00:00:00Z'),
                quantity: 10,
                price: 100,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'XEQT.TO', name: 'iShares Core Equity ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'rajat', type: 'TFSA' }
            },
            {
                id: 'act-2',
                type: 'BUY',
                date: new Date('2025-01-11T00:00:00Z'),
                quantity: 5,
                price: 100,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'XEQT.TO', name: 'iShares Core Equity ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'RRSP' }
            },
            {
                id: 'act-3',
                type: 'BUY',
                date: new Date('2025-01-12T00:00:00Z'),
                quantity: 2,
                price: 50,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'BTC-CAD', name: 'Bitcoin CAD', type: 'CRYPTO' },
                platform: { name: 'Coinbase' },
                account: { name: 'Rajat', type: 'Crypto' }
            }
        ];
        mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
            if (symbol === 'XEQT.TO') {
                return { price: 100, currency: 'USD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            }
            if (symbol === 'BTC-CAD') {
                return { price: 50, currency: 'USD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            }
            return null;
        };

        const request = new Request('http://localhost/api/portfolio?currency=USD');
        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 200);

        const data = await response.json();
        assert.deepStrictEqual(data.allocationByAccount, [
            { name: 'Rajat - WealthSimple', value: 1500, platformName: 'WealthSimple' },
            { name: 'Rajat - Coinbase', value: 100, platformName: 'Coinbase' }
        ]);
        assert.ok(!data.allocationByAccount.some((a: { name: string }) => a.name.includes('undefined')));
        assert.deepStrictEqual(data.allocationByAccountType, [
            { name: 'TFSA', value: 1000 },
            { name: 'RRSP', value: 500 },
            { name: 'Crypto', value: 100 }
        ]);
    });

    await t.test('handles missing account/platform, colons in account names, sold positions, and currency conversion', async () => {
        mockGlobals.__mockPrisma.activityType.findMany = async () => [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'SELL', behavior: 'REMOVE' }
        ];
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            {
                id: 'act-1',
                type: 'BUY',
                date: new Date('2025-01-10T00:00:00Z'),
                quantity: 4,
                price: 25,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Family:Joint', type: 'Taxable' }
            },
            {
                id: 'act-2',
                type: 'BUY',
                date: new Date('2025-01-10T00:00:00Z'),
                quantity: 1,
                price: 50,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'MSFT', name: 'Microsoft', type: 'EQUITY' },
                platform: null,
                account: null
            },
            {
                id: 'act-3',
                type: 'BUY',
                date: new Date('2025-01-10T00:00:00Z'),
                quantity: 3,
                price: 10,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'SOLD', name: 'Sold Co', type: 'EQUITY' },
                platform: { name: 'Questrade' },
                account: { name: 'Main', type: 'TFSA' }
            },
            {
                id: 'act-4',
                type: 'SELL',
                date: new Date('2025-01-11T00:00:00Z'),
                quantity: 3,
                price: 12,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'SOLD', name: 'Sold Co', type: 'EQUITY' },
                platform: { name: 'Questrade' },
                account: { name: 'Main', type: 'TFSA' }
            }
        ];
        mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
            if (symbol === 'AAPL') return { price: 25, currency: 'USD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            if (symbol === 'MSFT') return { price: 50, currency: 'USD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            if (symbol === 'SOLD') return { price: 12, currency: 'USD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            return null;
        };
        mockGlobals.__mockMarketDataService.getExchangeRate = async (from: string, to: string) => {
            if (from === 'USD' && to === 'CAD') return 1.4;
            return 1;
        };

        const request = new Request('http://localhost/api/portfolio?currency=CAD');
        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 200);

        const data = await response.json();
        assert.deepStrictEqual(data.allocationByAccount, [
            { name: 'Family:Joint - WealthSimple', value: 140, platformName: 'WealthSimple' },
            { name: 'Unassigned - Unknown', value: 70, platformName: 'Unknown' }
        ]);

        const aapl = data.constituents.find((c: { symbol: string }) => c.symbol === 'AAPL');
        assert.deepStrictEqual(aapl.accountNames, ['Family:Joint']);
        const breakdownEntry = Object.values(aapl.accountsBreakdown)[0] as { name: string };
        assert.strictEqual(breakdownEntry.name, 'Family:Joint');
    });

    await t.test('excludes sold dust positions from upcomingDividends and keeps YTD dividends from sold holdings', async () => {
        const currentYear = new Date().getUTCFullYear();
        const todayMidnightUTC = new Date();
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);
        const upcomingExDate = new Date(todayMidnightUTC.getTime() + 5 * 24 * 60 * 60 * 1000);

        mockGlobals.__mockPrisma.activityType.findMany = async () => [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'SELL', behavior: 'REMOVE' },
            { name: 'DIVIDEND', behavior: 'NEUTRAL' }
        ];
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            // Sold ETF with IEEE-754 float dust: 10.1 + 20.2 - 30.3 !== 0 in JS float math
            {
                id: 'sold-1',
                type: 'BUY',
                date: new Date(`${currentYear}-01-05T00:00:00Z`),
                quantity: 10.1,
                price: 50,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'CASH.TO', name: 'Global X Cash ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'sold-2',
                type: 'BUY',
                date: new Date(`${currentYear}-01-10T00:00:00Z`),
                quantity: 20.2,
                price: 50,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'CASH.TO', name: 'Global X Cash ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'sold-3',
                type: 'DIVIDEND',
                date: new Date(`${currentYear}-01-01T00:00:00Z`),
                quantity: 1,
                price: 500,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'CASH.TO', name: 'Global X Cash ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'sold-4',
                type: 'SELL',
                date: new Date(`${currentYear}-03-01T00:00:00Z`),
                quantity: 30.3,
                price: 50,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'CASH.TO', name: 'Global X Cash ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            // Active holding with exDate today (00:00 UTC) and valid payout
            {
                id: 'act-1',
                type: 'BUY',
                date: new Date(`${currentYear}-02-01T00:00:00Z`),
                quantity: 100,
                price: 30,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'VTI', name: 'Vanguard Total Stock Market', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'RRSP' }
            },
            // Active holding with future exDate in window but $0 payout (must be filtered out)
            {
                id: 'act-2',
                type: 'BUY',
                date: new Date(`${currentYear}-02-01T00:00:00Z`),
                quantity: 50,
                price: 20,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'ZERO.TO', name: 'Zero Payout ETF', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'RRSP' }
            }
        ];

        mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
            if (symbol === 'CASH.TO') {
                return {
                    price: 50,
                    currency: 'CAD',
                    regularMarketChange: 0,
                    regularMarketChangePercent: 0,
                    dividendRate: 2.0,
                    dividendYield: 0.04,
                    exDividendDate: upcomingExDate.toISOString(),
                    estNextDividendAmount: 0.16
                };
            }
            if (symbol === 'VTI') {
                return {
                    price: 30,
                    currency: 'USD',
                    regularMarketChange: 0,
                    regularMarketChangePercent: 0,
                    dividendRate: 3.6,
                    dividendYield: 0.12,
                    exDividendDate: todayMidnightUTC.toISOString(),
                    estNextDividendAmount: 0.90
                };
            }
            if (symbol === 'ZERO.TO') {
                return {
                    price: 20,
                    currency: 'CAD',
                    regularMarketChange: 0,
                    regularMarketChangePercent: 0,
                    dividendRate: 0,
                    dividendYield: 0,
                    exDividendDate: upcomingExDate.toISOString(),
                    estNextDividendAmount: 0
                };
            }
            return null;
        };

        mockGlobals.__mockMarketDataService.getExchangeRate = async (from: string, to: string) => {
            if (from === 'CAD' && to === 'USD') return 0.7;
            if (from === 'USD' && to === 'CAD') return 1.4;
            return 1;
        };

        const request = new Request('http://localhost/api/portfolio?currency=CAD');
        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 200);

        const data = await response.json();

        // Sold dust position must be clamped to 0 and excluded from upcomingDividends
        const cashConstituent = data.constituents.find((c: { symbol: string }) => c.symbol === 'CASH.TO');
        assert.strictEqual(cashConstituent.quantity, 0);
        assert.strictEqual(cashConstituent.dividendsYTDNative, 500);
        assert.ok(Math.abs(cashConstituent.dividendsYTDTarget - 490) < 1e-6); // 500 * 0.7 * 1.4

        // Only VTI should remain in upcomingDividends (estNextDividendAmount 0.90 * 100 * 1.4 CAD/USD = 126)
        assert.strictEqual(data.upcomingDividends.length, 1);
        assert.strictEqual(data.upcomingDividends[0].symbol, 'VTI');
        assert.ok(Math.abs(data.upcomingDividends[0].estimatedAmount - 126) < 1e-6);

        // Projected annual reflects active VTI only (3.6 * 100 * 1.4 = 504 CAD), excluding sold CASH.TO
        assert.ok(Math.abs(data.projectedDividends - 504) < 1e-6);
        // Sold CASH.TO YTD dividend (Jan 1 UTC) is still counted in Received YTD
        assert.ok(Math.abs(data.dividendsYTD - 490) < 1e-6);
    });

    await t.test('estimates upcoming and projected dividends from recorded activity history when Yahoo omits dividend data', async () => {
        const todayMidnightUTC = new Date();
        todayMidnightUTC.setUTCHours(0, 0, 0, 0);

        const buyDate = new Date(todayMidnightUTC.getTime() - 100 * 24 * 60 * 60 * 1000);
        const div1Date = new Date(todayMidnightUTC.getTime() - 45 * 24 * 60 * 60 * 1000);
        const div2Date = new Date(todayMidnightUTC.getTime() - 15 * 24 * 60 * 60 * 1000);
        // div2Date + 30d = today + 15d (inside 45-day upcoming window)

        const declaredFarFuture = new Date(todayMidnightUTC.getTime() + 65 * 24 * 60 * 60 * 1000);

        mockGlobals.__mockPrisma.activityType.findMany = async () => [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'DIVIDEND', behavior: 'NEUTRAL' }
        ];
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            // ZMMK.TO: Yahoo gives only price=50, no dividend fields -> must fall back to recorded payouts ($0.15/sh monthly)
            {
                id: 'zmmk-buy',
                type: 'BUY',
                date: buyDate,
                quantity: 200,
                price: 50,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'ZMMK.TO', name: 'BMO Money Market Fund', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'zmmk-div1',
                type: 'DIVIDEND',
                date: div1Date,
                quantity: 200,
                price: 0.15,
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'ZMMK.TO', name: 'BMO Money Market Fund', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'zmmk-div2',
                type: 'DIVIDEND',
                date: div2Date,
                quantity: 1,
                price: 30, // Lump-sum convention (qty=1, payout=$30 across 200 shares = $0.15/sh)
                fee: 0,
                currency: 'CAD',
                investment: { symbol: 'ZMMK.TO', name: 'BMO Money Market Fund', type: 'ETF' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'TFSA' }
            },
            // AAPL: Yahoo declared exDividendDate 65 days out -> local activities must NOT invent a <45d upcoming row
            {
                id: 'aapl-buy',
                type: 'BUY',
                date: buyDate,
                quantity: 10,
                price: 150,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'RRSP' }
            },
            {
                id: 'aapl-div1',
                type: 'DIVIDEND',
                date: div1Date,
                quantity: 10,
                price: 0.25,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'RRSP' }
            },
            {
                id: 'aapl-div2',
                type: 'DIVIDEND',
                date: div2Date,
                quantity: 10,
                price: 0.25,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY' },
                platform: { name: 'WealthSimple' },
                account: { name: 'Rajat', type: 'RRSP' }
            }
        ];

        mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
            if (symbol === 'ZMMK.TO') {
                return {
                    price: 50,
                    currency: 'CAD',
                    regularMarketChange: 0,
                    regularMarketChangePercent: 0
                };
            }
            if (symbol === 'AAPL') {
                return {
                    price: 150,
                    currency: 'USD',
                    regularMarketChange: 0,
                    regularMarketChangePercent: 0,
                    dividendRate: 1.0,
                    dividendYield: 0.0067,
                    exDividendDate: declaredFarFuture.toISOString(),
                    estNextDividendAmount: 0.25
                };
            }
            return null;
        };

        mockGlobals.__mockMarketDataService.getExchangeRate = async (from: string, to: string) => {
            if (from === 'CAD' && to === 'USD') return 0.7;
            if (from === 'USD' && to === 'CAD') return 1 / 0.7;
            return 1;
        };

        const request = new Request('http://localhost/api/portfolio?currency=CAD');
        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 200);

        const data = await response.json();

        // Only ZMMK.TO should appear in upcomingDividends, marked isEstimated: true
        assert.strictEqual(data.upcomingDividends.length, 1);
        assert.strictEqual(data.upcomingDividends[0].symbol, 'ZMMK.TO');
        assert.strictEqual(data.upcomingDividends[0].isEstimated, true);
        // 0.15 CAD * 200 = 30 CAD
        assert.ok(Math.abs(data.upcomingDividends[0].estimatedAmount - 30) < 1e-6);

        // Projected annual includes annualized ZMMK.TO (0.15 * 12 * 200 = 360 CAD) + AAPL (10 USD = 14.2857 CAD)
        const expectedProjectedCAD = 360 + (10 / 0.7);
        assert.ok(Math.abs(data.projectedDividends - expectedProjectedCAD) < 1e-4);

        const zmmkConstituent = data.constituents.find((c: { symbol: string }) => c.symbol === 'ZMMK.TO');
        assert.ok(Math.abs(zmmkConstituent.dividendYield - (1.8 / 50)) < 1e-6);
    });

    await t.test('applies multi-account STOCK_SPLIT rows once per account without ratio^N compounding or phantom Unknown platforms', async () => {
        mockGlobals.__mockPrisma.activityType.findMany = async () => [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'STOCK_SPLIT', behavior: 'SPLIT' }
        ];
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            {
                id: 'buy-1',
                type: 'BUY',
                date: new Date('2024-01-10T00:00:00Z'),
                quantity: 5,
                price: 500,
                fee: 0,
                currency: 'USD',
                accountId: 'acc-1',
                investment: { symbol: 'NVDA', name: 'NVIDIA', type: 'EQUITY' },
                platform: { name: 'WealthSimple' },
                account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'buy-2',
                type: 'BUY',
                date: new Date('2024-02-10T00:00:00Z'),
                quantity: 3,
                price: 500,
                fee: 0,
                currency: 'USD',
                accountId: 'acc-2',
                investment: { symbol: 'NVDA', name: 'NVIDIA', type: 'EQUITY' },
                platform: { name: 'Questrade' },
                account: { id: 'acc-2', name: 'Rajat', type: 'RRSP' }
            },
            // SplitService inserts one STOCK_SPLIT per account with platformId: null
            {
                id: 'split-1',
                type: 'STOCK_SPLIT',
                date: new Date('2024-06-10T00:00:00Z'),
                quantity: 10,
                price: 0,
                fee: 0,
                currency: 'USD',
                accountId: 'acc-1',
                investment: { symbol: 'NVDA', name: 'NVIDIA', type: 'EQUITY' },
                platform: null,
                account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
            },
            {
                id: 'split-2',
                type: 'STOCK_SPLIT',
                date: new Date('2024-06-10T00:00:00Z'),
                quantity: 10,
                price: 0,
                fee: 0,
                currency: 'USD',
                accountId: 'acc-2',
                investment: { symbol: 'NVDA', name: 'NVIDIA', type: 'EQUITY' },
                platform: null,
                account: { id: 'acc-2', name: 'Rajat', type: 'RRSP' }
            }
        ];
        mockGlobals.__mockMarketDataService.getPrice = async () => ({
            price: 100,
            currency: 'USD',
            regularMarketChange: 0,
            regularMarketChangePercent: 0
        });

        const request = new Request('http://localhost/api/portfolio?currency=USD');
        const response = await GET(request as Parameters<typeof GET>[0]);
        assert.strictEqual(response.status, 200);

        const data = await response.json();
        const nvda = data.constituents.find((c: { symbol: string }) => c.symbol === 'NVDA');
        assert.strictEqual(nvda.quantity, 80); // (5 + 3) * 10 = 80, NOT 800
        assert.strictEqual(nvda.value, 8000);
        assert.strictEqual(data.totalValue, 8000);
        assert.ok(!data.allocationByPlatform.some((p: { name: string }) => p.name === 'Unknown'));
        assert.strictEqual(data.allocationByAccount.length, 2);
    });

    await t.test('skips getPrice and getHistoricalPrices for exited holdings while applying FX and populating syncStatus', async (subT) => {
        subT.mock.timers.enable({
            apis: ['Date'],
            now: new Date('2026-07-15T15:00:00.000Z'), // Wed 11:00 ET (2m regular TTL)
        });

        try {
            const { resetCacheVersionsForTests, invalidateMarketCaches } = await import('@/lib/cache-invalidation');
            const { resetSyncStateForTests } = await import('@/lib/sync-state');
            resetSyncStateForTests();
            resetCacheVersionsForTests();
            invalidateMarketCaches({ symbols: ['AAPL'] });

            mockGlobals.__mockPrisma.activityType.findMany = async () => [
                { name: 'BUY', behavior: 'ADD' },
                { name: 'SELL', behavior: 'REMOVE' },
                { name: 'DIVIDEND', behavior: 'NEUTRAL' }
            ];
            mockGlobals.__mockPrisma.activity.findMany = async () => [
                {
                    id: 'sold-buy',
                    type: 'BUY',
                    date: new Date('2026-01-05T00:00:00Z'),
                    quantity: 10,
                    price: 50,
                    fee: 0,
                    currency: 'CAD',
                    investment: { symbol: 'SOLD.TO', name: 'Sold ETF', type: 'ETF', currencyCode: 'CAD' },
                    platform: { name: 'WealthSimple' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
                },
                {
                    id: 'sold-div',
                    type: 'DIVIDEND',
                    date: new Date('2026-02-01T00:00:00Z'),
                    quantity: 1,
                    price: 100,
                    fee: 0,
                    currency: 'CAD',
                    investment: { symbol: 'SOLD.TO', name: 'Sold ETF', type: 'ETF', currencyCode: 'CAD' },
                    platform: { name: 'WealthSimple' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
                },
                {
                    id: 'sold-sell',
                    type: 'SELL',
                    date: new Date('2026-03-01T00:00:00Z'),
                    quantity: 10,
                    price: 60, // Realized gain = 100 CAD
                    fee: 0,
                    currency: 'CAD',
                    investment: { symbol: 'SOLD.TO', name: 'Sold ETF', type: 'ETF', currencyCode: 'CAD' },
                    platform: { name: 'WealthSimple' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
                },
                {
                    id: 'active-buy',
                    type: 'BUY',
                    date: new Date('2026-01-10T00:00:00Z'),
                    quantity: 5,
                    price: 180,
                    fee: 0,
                    currency: 'USD',
                    investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY', currencyCode: 'USD' },
                    platform: { name: 'Questrade' },
                    account: { id: 'acc-2', name: 'Rajat', type: 'RRSP' }
                }
            ];

            const priceCalledFor: string[] = [];
            const histCalledFor: string[] = [];
            const marketTime = new Date('2026-07-15T14:59:00.000Z');
            const syncedTime = new Date(Date.now() - 10_000); // 10s old (fresh)

            mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
                priceCalledFor.push(symbol);
                if (symbol === 'AAPL') {
                    return {
                        price: 200,
                        currency: 'USD',
                        regularMarketTime: marketTime.toISOString(),
                        regularMarketChange: 2,
                        regularMarketChangePercent: 1
                    };
                }
                return null;
            };
            mockGlobals.__mockMarketDataService.getHistoricalPrices = async (symbol: string) => {
                histCalledFor.push(symbol);
                return {};
            };
            mockGlobals.__mockMarketDataService.getExchangeRate = async (from: string, to: string) => {
                if (from === 'CAD' && to === 'USD') return 0.7;
                return 1;
            };
            mockGlobals.__mockPrisma.marketDataCache = {
                findMany: async () => [
                    { symbol: 'AAPL', price: 200, lastUpdated: syncedTime }
                ]
            };

            const request = new Request('http://localhost/api/portfolio?currency=USD');
            const response = await GET(request as Parameters<typeof GET>[0]);
            assert.strictEqual(response.status, 200);
            const data = await response.json();

            // Exited holding SOLD.TO must NEVER trigger MarketDataService.getPrice or getHistoricalPrices
            assert.deepStrictEqual(priceCalledFor, ['AAPL']);
            assert.deepStrictEqual(histCalledFor, ['AAPL']);

            // Realized gains (100 CAD * 0.7 = 70 USD) & Dividends (100 CAD * 0.7 = 70 USD) still apply CAD->USD FX
            const sold = data.constituents.find((c: { symbol: string }) => c.symbol === 'SOLD.TO');
            assert.ok(sold);
            assert.ok(Math.abs(sold.realizedGain - 70) < 1e-6);
            assert.ok(Math.abs(sold.lifetimeDividends - 70) < 1e-6);

            // syncStatus telemetry & backward-compatible lastUpdated
            assert.ok(data.lastUpdated);
            assert.ok(data.syncStatus);
            assert.strictEqual(data.syncStatus.syncedAt, syncedTime.toISOString());
            assert.strictEqual(data.syncStatus.marketTime, marketTime.toISOString());
            assert.strictEqual(data.syncStatus.isRefreshing, false);
            assert.strictEqual(data.syncStatus.staleCount, 0);
            assert.strictEqual(data.syncStatus.marketDataVersion, 2);
            assert.strictEqual(data.syncStatus.isMarketOpen, true);
            assert.strictEqual(data.syncStatus.effectivePriceTtlMs, 120000);
            assert.strictEqual(data.syncStatus.throttledUntil, null);

            resetSyncStateForTests();
            resetCacheVersionsForTests();
        } finally {
            subT.mock.timers.reset();
        }
    });

    await t.test('populates syncStatus.staleCount > 0 and throttledUntil when symbols are stale or rate limited', async (subT) => {
        subT.mock.timers.enable({
            apis: ['Date'],
            now: new Date('2026-07-15T15:00:00.000Z'), // Wed 11:00 ET (2m TTL)
        });

        try {
            const { resetSyncStateForTests, setThrottlerSnapshot } = await import('@/lib/sync-state');
            resetSyncStateForTests();
            const resetIso = new Date(Date.now() + 45_000).toISOString();
            setThrottlerSnapshot({
                isRateLimited: true,
                resetTime: resetIso,
                queueLength: 2,
                activeCount: 0,
            });

            mockGlobals.__mockPrisma.activityType.findMany = async () => [{ name: 'BUY', behavior: 'ADD' }];
            mockGlobals.__mockPrisma.activity.findMany = async () => [
                {
                    id: 'b1',
                    type: 'BUY',
                    date: new Date('2026-01-10T00:00:00Z'),
                    quantity: 5,
                    price: 180,
                    fee: 0,
                    currency: 'USD',
                    investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY', currencyCode: 'USD' },
                    platform: { name: 'Questrade' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'RRSP' }
                }
            ];
            mockGlobals.__mockMarketDataService.getPrice = async () => ({
                price: 200,
                currency: 'USD',
                regularMarketTime: new Date().toISOString(),
                regularMarketChange: 0,
                regularMarketChangePercent: 0
            });
            mockGlobals.__mockPrisma.marketDataCache = {
                findMany: async () => [
                    { symbol: 'AAPL', price: 200, lastUpdated: new Date(Date.now() - 10 * 60 * 1000) } // 10m > 2m TTL
                ]
            };

            const res = await GET(new Request('http://localhost/api/portfolio?currency=USD') as Parameters<typeof GET>[0]);
            assert.strictEqual(res.status, 200);
            const data = await res.json();
            assert.strictEqual(data.syncStatus.staleCount, 1);
            assert.strictEqual(data.syncStatus.throttledUntil, resetIso);

            resetSyncStateForTests();
        } finally {
            subT.mock.timers.reset();
        }
    });

    await t.test('omits constituent topHoldings by default and includes them when includeHoldings=true', async () => {
        mockGlobals.__mockPrisma.activityType.findMany = async () => [{ name: 'BUY', behavior: 'ADD' }];
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            {
                id: 'etf-1',
                type: 'BUY',
                date: new Date('2026-01-10T00:00:00Z'),
                quantity: 10,
                price: 50,
                fee: 0,
                currency: 'USD',
                investment: { symbol: 'XEQT.TO', name: 'iShares Core Equity ETF', type: 'ETF', currencyCode: 'USD' },
                platform: { name: 'WealthSimple' },
                account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
            }
        ];
        mockGlobals.__mockMarketDataService.getPrice = async () => ({
            price: 55,
            currency: 'USD',
            regularMarketChange: 0,
            regularMarketChangePercent: 0,
            countryAllocations: [{ 'United States': 0.5 }, { Canada: 0.5 }],
            sectorAllocations: [{ Technology: 0.25 }],
            topHoldings: [
                { name: 'NVIDIA CORP', ticker: 'NVDA', weight: 0.05, assetClass: 'EQUITY', source: 'ishares' }
            ]
        });

        const defaultRes = await GET(new Request('http://localhost/api/portfolio?currency=USD') as Parameters<typeof GET>[0]);
        assert.strictEqual(defaultRes.status, 200);
        const defaultData = await defaultRes.json();
        assert.strictEqual(defaultData.constituents[0].topHoldings, undefined);

        const withHoldingsRes = await GET(
            new Request('http://localhost/api/portfolio?currency=USD&includeHoldings=true') as Parameters<typeof GET>[0]
        );
        assert.strictEqual(withHoldingsRes.status, 200);
        const withHoldingsData = await withHoldingsRes.json();
        assert.strictEqual(withHoldingsData.constituents[0].topHoldings.length, 1);
        assert.strictEqual(withHoldingsData.constituents[0].topHoldings[0].ticker, 'NVDA');
    });

    await t.test('calculates true 1D portfolio impact for symbols purchased today within day movement', async (subT) => {
        const fixedNow = new Date('2026-12-03T18:30:00.000Z');
        subT.mock.timers.enable({ apis: ['Date'], now: fixedNow });

        try {
            mockGlobals.__mockPrisma.activityType.findMany = async () => [
                { name: 'BUY', behavior: 'ADD' },
                { name: 'SELL', behavior: 'REMOVE' }
            ];
            mockGlobals.__mockPrisma.activity.findMany = async () => [
                {
                    id: 'new-today',
                    type: 'BUY',
                    date: new Date('2026-12-03T00:00:00.000Z'),
                    quantity: 100,
                    price: 108, // Bought today within [100, 110]
                    fee: 0,
                    currency: 'USD',
                    investment: { symbol: 'NVDA', name: 'NVIDIA Corp', type: 'EQUITY', currencyCode: 'USD' },
                    platform: { name: 'Questrade' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
                },
                {
                    id: 'held-prior',
                    type: 'BUY',
                    date: new Date('2026-10-01T00:00:00.000Z'),
                    quantity: 50,
                    price: 180,
                    fee: 0,
                    currency: 'USD',
                    investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY', currencyCode: 'USD' },
                    platform: { name: 'Questrade' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'TFSA' }
                }
            ];

            mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
                if (symbol === 'NVDA') {
                    return {
                        price: 110,
                        currency: 'USD',
                        regularMarketTime: fixedNow.toISOString(),
                        regularMarketChange: 10,
                        regularMarketChangePercent: 10
                    };
                }
                if (symbol === 'AAPL') {
                    return {
                        price: 200,
                        currency: 'USD',
                        regularMarketTime: fixedNow.toISOString(),
                        regularMarketChange: 5,
                        regularMarketChangePercent: 2.56
                    };
                }
                return null;
            };

            const res = await GET(new Request('http://localhost/api/portfolio?currency=USD') as Parameters<typeof GET>[0]);
            assert.strictEqual(res.status, 200);
            const data = await res.json();

            const nvda = data.constituents.find((c: { symbol: string }) => c.symbol === 'NVDA');
            const aapl = data.constituents.find((c: { symbol: string }) => c.symbol === 'AAPL');

            // NVDA bought today at 108, now 110 => 100 * (110 - 108) = 200 (not 100 * 10 = 1000)
            assert.strictEqual(nvda.dayChange.absolute, 200);
            assert.strictEqual(nvda.dayChange.absoluteTarget, 200);
            assert.strictEqual(nvda.dayChange.percent, 10);

            // AAPL held prior to today => 50 * 5 = 250
            assert.strictEqual(aapl.dayChange.absolute, 250);
            assert.strictEqual(aapl.dayChange.absoluteTarget, 250);

            // Total portfolio dayChange matches sum of true constituent impacts (200 + 250 = 450)
            assert.strictEqual(data.dayChange, 450);

            // Top Movers ranks AAPL (impact 250) ahead of NVDA (impact 200)
            assert.strictEqual(data.topMovers[0].symbol, 'AAPL');
            assert.strictEqual(data.topMovers[0].dayChange.absolute, 250);
            assert.strictEqual(data.topMovers[1].symbol, 'NVDA');
            assert.strictEqual(data.topMovers[1].dayChange.absolute, 200);
        } finally {
            subT.mock.timers.reset();
        }
    });

    await t.test('computes portfolio CAGR for portfolios older than 1 year and returns null when younger than 1 year', async (subT) => {
        const fixedNow = new Date('2026-12-03T18:30:00.000Z');
        const twoYearsAgo = new Date(fixedNow.getTime() - 2 * 365.25 * 24 * 60 * 60 * 1000);
        subT.mock.timers.enable({ apis: ['Date'], now: fixedNow });

        try {
            mockGlobals.__mockPrisma.activityType.findMany = async () => [
                { name: 'BUY', behavior: 'ADD' }
            ];
            mockGlobals.__mockPrisma.activity.findMany = async () => [
                {
                    id: 'long-term-buy',
                    type: 'BUY',
                    date: twoYearsAgo,
                    quantity: 100,
                    price: 100, // cost basis = 10,000
                    fee: 0,
                    currency: 'USD',
                    investment: { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', type: 'ETF', currencyCode: 'USD' },
                    platform: { name: 'Questrade' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'RRSP' }
                }
            ];
            mockGlobals.__mockMarketDataService.getPrice = async () => ({
                price: 121, // value = 12,100 => +21% over 2 years => CAGR = 10% (0.10)
                currency: 'USD',
                regularMarketTime: fixedNow.toISOString(),
                regularMarketChange: 0,
                regularMarketChangePercent: 0
            });

            const res = await GET(new Request('http://localhost/api/portfolio?currency=USD') as Parameters<typeof GET>[0]);
            assert.strictEqual(res.status, 200);
            const data = await res.json();

            assert.strictEqual(data.isPortfolioYoungerThan1Y, false);
            assert.ok(typeof data.cagr === 'number');
            assert.ok(Math.abs(data.cagr - 0.1) < 1e-6);

            // Now test a <1Y portfolio
            mockGlobals.__mockPrisma.activity.findMany = async () => [
                {
                    id: 'recent-buy',
                    type: 'BUY',
                    date: new Date('2026-09-01T00:00:00.000Z'),
                    quantity: 100,
                    price: 100,
                    fee: 0,
                    currency: 'USD',
                    investment: { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', type: 'ETF', currencyCode: 'USD' },
                    platform: { name: 'Questrade' },
                    account: { id: 'acc-1', name: 'Rajat', type: 'RRSP' }
                }
            ];

            const youngRes = await GET(new Request('http://localhost/api/portfolio?currency=USD') as Parameters<typeof GET>[0]);
            assert.strictEqual(youngRes.status, 200);
            const youngData = await youngRes.json();

            assert.strictEqual(youngData.isPortfolioYoungerThan1Y, true);
            assert.strictEqual(youngData.cagr, null);
        } finally {
            subT.mock.timers.reset();
        }
    });

    await t.test('uses historical trade-date FX for cost basis and decomposes local vs FX gains exactly', async () => {
        mockGlobals.__mockPrisma.activityType.findMany = async () => [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'RETURN_OF_CAPITAL', behavior: 'ROC' },
        ];
        mockGlobals.__mockPrisma.marketDataCache = {
            findMany: async () => [
                {
                    symbol: 'CAD=X',
                    price: 1.4,
                    history: {
                        '2024-01-10': 1.25,
                        '2026-12-27': 1.4,
                    },
                },
            ],
        };
        mockGlobals.__mockPrisma.activity.findMany = async () => [
            {
                id: 'usd-buy',
                type: 'BUY',
                date: new Date('2024-01-10T00:00:00Z'),
                quantity: 10,
                price: 100, // $1,000 USD bought @ 1.25 = $1,250 CAD (NOT $1,400 spot!)
                fee: 0,
                currency: 'USD',
                accountId: 'acc-us',
                investment: { symbol: 'AAPL', name: 'Apple Inc.', type: 'EQUITY', currencyCode: 'USD' },
                platform: { name: 'IBKR' },
                account: { id: 'acc-us', name: 'Alex', type: 'Taxable', currency: 'USD', taxStatus: 'TAXABLE' },
            },
            {
                id: 'cad-buy',
                type: 'BUY',
                date: new Date('2024-01-10T00:00:00Z'),
                quantity: 10,
                price: 50, // $500 CAD viewed in CAD -> exact 0 FX gain
                fee: 0,
                currency: 'CAD',
                accountId: 'acc-ca',
                investment: { symbol: 'XEQT.TO', name: 'iShares Core Equity', type: 'ETF', currencyCode: 'CAD' },
                platform: { name: 'Wealthsimple' },
                account: { id: 'acc-ca', name: 'Alex', type: 'Taxable', currency: 'CAD', taxStatus: 'TAXABLE' },
            },
        ];
        mockGlobals.__mockMarketDataService.getPrice = async (symbol: string) => {
            if (symbol === 'AAPL') return { price: 110, currency: 'USD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            if (symbol === 'XEQT.TO') return { price: 55, currency: 'CAD', regularMarketChange: 0, regularMarketChangePercent: 0 };
            return null;
        };
        mockGlobals.__mockMarketDataService.getExchangeRate = async (from: string, to: string) => {
            if (from === 'USD' && to === 'CAD') return 1.4;
            if (from === 'CAD' && to === 'USD') return 1 / 1.4;
            return 1;
        };

        const res = await GET(new Request('http://localhost/api/portfolio?currency=CAD') as Parameters<typeof GET>[0]);
        assert.strictEqual(res.status, 200);
        const data = await res.json();

        const aapl = data.constituents.find((c: { symbol: string }) => c.symbol === 'AAPL');
        const xeqt = data.constituents.find((c: { symbol: string }) => c.symbol === 'XEQT.TO');

        // AAPL: Cost basis = 1000 * 1.25 = 1250 CAD; Value = 1100 * 1.40 = 1540 CAD; Total = 290 CAD
        // Local price gain = (110 - 100) * 10 * 1.25 = 125 CAD; FX gain = 290 - 125 = 165 CAD
        assert.ok(Math.abs(aapl.bookValueDisplay - 1250) < 0.01, `Expected 1250, got ${aapl.bookValueDisplay}`);
        assert.ok(Math.abs(aapl.bookValueTarget - 1250) < 0.01);
        assert.ok(Math.abs(aapl.localGainDisplay - 125) < 0.01, `Expected 125, got ${aapl.localGainDisplay}`);
        assert.ok(Math.abs(aapl.fxGainDisplay - 165) < 0.01, `Expected 165, got ${aapl.fxGainDisplay}`);
        assert.ok(Math.abs(aapl.localGainDisplay + aapl.fxGainDisplay - aapl.totalGainDisplay) < 0.01);

        // XEQT.TO: CAD in CAD => exact 0 FX gain and 500 cost basis
        assert.ok(Math.abs(xeqt.bookValueDisplay - 500) < 0.01);
        assert.strictEqual(xeqt.fxGainDisplay, 0);
        assert.ok(Math.abs(xeqt.localGainDisplay - 50) < 0.01);

        // Portfolio totals: 1250 + 500 = 1750 cost basis; 1540 + 550 = 2090 value; local+fx === 340
        assert.ok(Math.abs(data.totalCostBasis - 1750) < 0.01);
        assert.ok(Math.abs(data.totalValue - 2090) < 0.01);
        assert.ok(Math.abs(data.localUnrealizedGain + data.fxUnrealizedGain - (data.totalValue - data.totalCostBasis)) < 0.01);
    });

    await t.test('rejects invalid currency query parameters with 400', async () => {
        const res = await GET(new Request('http://localhost/api/portfolio?currency=INVALID') as Parameters<typeof GET>[0]);
        assert.strictEqual(res.status, 400);
    });
});
