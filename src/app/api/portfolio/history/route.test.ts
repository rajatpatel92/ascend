import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

// Register module hook to resolve `@/auth`, `@/lib/prisma`, `@/lib/portfolio-analytics`, and `next/server` to global mocks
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
      url: "data:text/javascript," + encodeURIComponent("export const prisma = { activity: { findMany: (...args) => globalThis.__mockPrismaActivityFindMany(...args) } };")
    };
  }
  if (specifier === "@/lib/portfolio-analytics") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const PortfolioAnalytics = { calculateComparisonHistory: (...args) => globalThis.__mockCalculateComparisonHistory(...args), calculateIntradayHistory: (...args) => globalThis.__mockCalculateIntradayHistory(...args) };")
    };
  }
  if (specifier.startsWith("@/")) {
    let relativePath = specifier.replace("@/", "./src/");
    if (!relativePath.endsWith('.ts') && !relativePath.endsWith('.js') && !relativePath.endsWith('.json')) {
      relativePath += '.ts';
    }
    return nextResolve(new URL(relativePath, "file://" + process.cwd() + "/").href, context);
  }
  return nextResolve(specifier, context);
}
`));

// Setup global mock holders before importing route module
(globalThis as any).__mockAuth = async () => null;
(globalThis as any).__mockPrismaActivityFindMany = async () => [];
(globalThis as any).__mockCalculateComparisonHistory = async () => ({ portfolio: [] });
(globalThis as any).__mockCalculateIntradayHistory = async () => [];

// Import route GET function
const { GET, dynamic } = await import('./route.ts');

test('GET /api/portfolio/history', async (t) => {
  await t.test('exports dynamic configuration set to force-dynamic', () => {
    assert.strictEqual(dynamic, 'force-dynamic');
  });

  await t.test('returns 401 Unauthorized when user is not authenticated', async () => {
    (globalThis as any).__mockAuth = async () => null;

    const request = new Request('http://localhost/api/portfolio/history');
    const response = await GET(request);

    assert.strictEqual(response.status, 401);
    const body = await response.json();
    assert.deepStrictEqual(body, { error: 'Unauthorized' });
  });

  await t.test('returns 200 OK when user is authenticated', async () => {
    (globalThis as any).__mockAuth = async () => ({ user: { id: 'user-1' } });
    (globalThis as any).__mockPrismaActivityFindMany = async () => [];

    const request = new Request('http://localhost/api/portfolio/history');
    const response = await GET(request);

    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.deepStrictEqual(body, []);
  });

  await t.test('Security Check: route file contains auth check before request processing', () => {
    const filePath = path.resolve('src/app/api/portfolio/history/route.ts');
    const content = fs.readFileSync(filePath, 'utf8');

    assert.ok(
      content.includes("import { auth } from '@/auth'") || content.includes('import { auth } from "@auth"'),
      'Should import auth from @/auth'
    );

    const getMatch = content.match(/export async function GET[\s\S]*?\{([\s\S]*?)\n[ ]*try/);
    assert.ok(getMatch, 'GET function body before try block not found');
    assert.ok(getMatch[1].includes('await auth()'), 'GET should call auth()');
    assert.ok(getMatch[1].includes('401'), 'GET should return 401 if unauthorized');
  });

  await t.test('1D fast-path avoids calculateComparisonHistory and handles openValue = 0 safely', async () => {
    (globalThis as any).__mockAuth = async () => ({ user: { id: 'user-1' } });
    (globalThis as any).__mockPrismaActivityFindMany = async () => ([
      {
        id: 'act-1',
        type: 'BUY',
        quantity: 10,
        price: 100,
        date: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        investment: { symbol: 'AAPL', type: 'EQUITY', currencyCode: 'USD' },
        account: { type: 'TFSA' }
      }
    ]);

    let compCalled = 0;
    (globalThis as any).__mockCalculateComparisonHistory = async () => {
      compCalled++;
      return { portfolio: [] };
    };
    (globalThis as any).__mockCalculateIntradayHistory = async () => ([
      { date: '2026-01-02T14:30:00.000Z', marketValue: 0 },
      { date: '2026-01-02T15:00:00.000Z', marketValue: 1050 }
    ]);
    (globalThis as any)._portfolio1DCache = null;

    const response = await GET(new Request('http://localhost/api/portfolio/history?range=1D&currency=USD'));
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.strictEqual(compCalled, 0);
    assert.strictEqual(body.length, 2);
    assert.strictEqual(body[0].nav, 100);
    assert.strictEqual(body[1].nav, 100);
  });

  await t.test('sub-range attaches prior* pre-window baseline from day before window start', async () => {
    (globalThis as any).__mockAuth = async () => ({ user: { id: 'user-1' } });
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const twoDaysAgo = new Date(today);
    twoDaysAgo.setUTCDate(twoDaysAgo.getUTCDate() - 2);
    const todayIso = today.toISOString().split('T')[0];
    const yesterdayIso = yesterday.toISOString().split('T')[0];
    const twoDaysAgoIso = twoDaysAgo.toISOString().split('T')[0];

    (globalThis as any).__mockPrismaActivityFindMany = async () => ([
      {
        id: 'act-1',
        type: 'BUY',
        quantity: 10,
        price: 100,
        date: twoDaysAgo,
        investment: { symbol: 'AAPL', type: 'EQUITY', currencyCode: 'USD' },
        account: { type: 'TFSA' }
      }
    ]);
    (globalThis as any).__mockCalculateComparisonHistory = async () => ({
      portfolio: [
        { date: twoDaysAgoIso, marketValue: 1000, nav: 100, netFlow: 1000, dividend: 0, unreinvestedDividends: 0 },
        { date: yesterdayIso, marketValue: 1500, nav: 105, netFlow: 450, dividend: 0, unreinvestedDividends: 0 },
        { date: todayIso, marketValue: 1600, nav: 112, netFlow: 0, dividend: 0, unreinvestedDividends: 0 }
      ]
    });

    const response = await GET(new Request(`http://localhost/api/portfolio/history?range=CUSTOM&startDate=${yesterdayIso}&endDate=${todayIso}&currency=USD`));
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.strictEqual(body.length, 2);
    assert.strictEqual(body[0].date, yesterdayIso);
    assert.strictEqual(body[0].priorValue, 1000);
    assert.strictEqual(body[0].priorInvested, 1000);
    assert.strictEqual(body[0].priorNav, 100);
    assert.strictEqual(body[0].priorUnreinvestedDividend, 0);
  });

  await t.test('invalidateMarketCaches and invalidatePortfolioMutationCaches bust 1D cache and recompute intraday history', async () => {
    const {
      invalidateMarketCaches,
      invalidatePortfolioMutationCaches,
      resetCacheVersionsForTests,
    } = await import('@/lib/cache-invalidation');

    const mockG = globalThis as unknown as {
      _portfolio1DCache: unknown;
      __mockAuth: () => Promise<{ user: { id: string } } | null>;
      __mockPrismaActivityFindMany: () => Promise<unknown[]>;
      __mockCalculateIntradayHistory: () => Promise<Array<{ date: string; marketValue: number }>>;
    };

    resetCacheVersionsForTests();
    mockG._portfolio1DCache = null;
    mockG.__mockAuth = async () => ({ user: { id: 'user-1' } });
    mockG.__mockPrismaActivityFindMany = async () => ([
      {
        id: 'act-1',
        type: 'BUY',
        quantity: 10,
        price: 100,
        date: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        investment: { symbol: 'AAPL', type: 'EQUITY', currencyCode: 'USD' },
        account: { type: 'TFSA' }
      }
    ]);

    let intradayCalls = 0;
    mockG.__mockCalculateIntradayHistory = async () => {
      intradayCalls++;
      return [
        { date: '2026-01-02T14:30:00.000Z', marketValue: 1000 },
        { date: '2026-01-02T15:00:00.000Z', marketValue: 1000 + intradayCalls * 10 }
      ];
    };

    const req = () => new Request('http://localhost/api/portfolio/history?range=1D&currency=USD');

    // First request populates cache
    const res1 = await GET(req());
    assert.strictEqual(res1.status, 200);
    assert.strictEqual(intradayCalls, 1);

    // Second request reuses cache
    const res2 = await GET(req());
    assert.strictEqual(res2.status, 200);
    assert.strictEqual(intradayCalls, 1);

    // Market data invalidation forces recompute
    invalidateMarketCaches({ symbols: ['AAPL'] });
    const res3 = await GET(req());
    assert.strictEqual(res3.status, 200);
    assert.strictEqual(intradayCalls, 2);

    // Mutation invalidation forces recompute
    invalidatePortfolioMutationCaches();
    const res4 = await GET(req());
    assert.strictEqual(res4.status, 200);
    assert.strictEqual(intradayCalls, 3);

    resetCacheVersionsForTests();
    mockG._portfolio1DCache = null;
  });

  await t.test('caches full non-1D history across range switches and busts on cache invalidation', async () => {
    const {
      invalidateMarketCaches,
      invalidatePortfolioMutationCaches,
      resetCacheVersionsForTests,
    } = await import('@/lib/cache-invalidation');

    const mockG = globalThis as unknown as {
      _portfolioHistoryCache?: Map<string, unknown>;
      __mockAuth: () => Promise<{ user: { id: string } } | null>;
      __mockPrismaActivityFindMany: () => Promise<unknown[]>;
      __mockCalculateComparisonHistory: (...args: unknown[]) => Promise<{ portfolio: Array<{ date: string; marketValue: number; nav: number; netFlow: number; dividend: number; unreinvestedDividends: number }> }>;
    };

    resetCacheVersionsForTests();
    mockG._portfolioHistoryCache?.clear();
    mockG.__mockAuth = async () => ({ user: { id: 'user-1' } });

    const today = new Date();
    const tenDaysAgo = new Date(today);
    tenDaysAgo.setUTCDate(tenDaysAgo.getUTCDate() - 10);
    const twoDaysAgo = new Date(today);
    twoDaysAgo.setUTCDate(twoDaysAgo.getUTCDate() - 2);
    const todayIso = today.toISOString().split('T')[0];
    const twoDaysAgoIso = twoDaysAgo.toISOString().split('T')[0];
    const tenDaysAgoIso = tenDaysAgo.toISOString().split('T')[0];

    mockG.__mockPrismaActivityFindMany = async () => ([
      {
        id: 'act-hist-1',
        type: 'BUY',
        quantity: 10,
        price: 100,
        date: tenDaysAgo,
        updatedAt: tenDaysAgo,
        investment: { symbol: 'AAPL', type: 'EQUITY', currencyCode: 'USD' },
        account: { type: 'TFSA' }
      }
    ]);

    let compCalls = 0;
    let lastOptions: unknown;
    mockG.__mockCalculateComparisonHistory = async (...args: unknown[]) => {
      compCalls++;
      lastOptions = args[4];
      return {
        portfolio: [
          { date: tenDaysAgoIso, marketValue: 1000, nav: 100, netFlow: 1000, dividend: 0, unreinvestedDividends: 0 },
          { date: twoDaysAgoIso, marketValue: 1100, nav: 110, netFlow: 0, dividend: 0, unreinvestedDividends: 0 },
          { date: todayIso, marketValue: 1200, nav: 120, netFlow: 0, dividend: 0, unreinvestedDividends: 0 },
        ]
      };
    };

    // 1. YTD computes once and skips benchmark
    const res1 = await GET(new Request('http://localhost/api/portfolio/history?range=YTD&currency=USD'));
    assert.strictEqual(res1.status, 200);
    assert.strictEqual(compCalls, 1);
    assert.deepStrictEqual(lastOptions, { skipBenchmark: true });

    // 2. Switching to 1W reuses cached series without re-running calculateComparisonHistory
    const res2 = await GET(new Request('http://localhost/api/portfolio/history?range=1W&currency=USD'));
    assert.strictEqual(res2.status, 200);
    assert.strictEqual(compCalls, 1);
    const body2 = await res2.json();
    assert.ok(body2.length >= 1);

    // 3. Market invalidation clears _portfolioHistoryCache
    invalidateMarketCaches({ symbols: ['AAPL'] });
    const res3 = await GET(new Request('http://localhost/api/portfolio/history?range=1M&currency=USD'));
    assert.strictEqual(res3.status, 200);
    assert.strictEqual(compCalls, 2);

    // 4. Portfolio mutation invalidation clears _portfolioHistoryCache
    invalidatePortfolioMutationCaches();
    const res4 = await GET(new Request('http://localhost/api/portfolio/history?range=ALL&currency=USD'));
    assert.strictEqual(res4.status, 200);
    assert.strictEqual(compCalls, 3);

    resetCacheVersionsForTests();
    mockG._portfolioHistoryCache?.clear();
  });
});

