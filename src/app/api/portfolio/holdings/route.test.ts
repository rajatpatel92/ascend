import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register(
    'data:text/javascript,' +
        encodeURIComponent(`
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
  if (specifier === "@/lib/api-auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent(\`
        export async function requireAuth() {
          return globalThis.__mockHoldingsAuth();
        }
      \`)
    };
  }
  if (specifier === "@/lib/prisma") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent(\`
        export const prisma = {
          marketDataCache: {
            findMany: (...args) => globalThis.__mockHoldingsFindMany(...args)
          }
        };
      \`)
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
`)
);

interface HoldingsMockGlobals {
    __mockHoldingsAuth: () => Promise<{ authorized: boolean; response?: Response }>;
    __mockHoldingsFindMany: (args: { where?: { symbol?: { in?: string[] } } }) => Promise<
        Array<{ symbol: string; topHoldings: unknown }>
    >;
}

const g = globalThis as unknown as HoldingsMockGlobals;

g.__mockHoldingsAuth = async () => ({ authorized: true });
g.__mockHoldingsFindMany = async () => [];

const { GET } = await import('./route.ts');
const { resetCacheVersionsForTests, invalidateMarketCaches } = await import('@/lib/cache-invalidation');

test('GET /api/portfolio/holdings', async (t) => {
    t.beforeEach(() => {
        resetCacheVersionsForTests();
        g.__mockHoldingsAuth = async () => ({ authorized: true });
        g.__mockHoldingsFindMany = async () => [];
    });

    await t.test('returns unauthorized response when requireAuth fails', async () => {
        g.__mockHoldingsAuth = async () => ({
            authorized: false,
            response: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
        });

        const res = await GET(new Request('http://localhost/api/portfolio/holdings') as Parameters<typeof GET>[0]);
        assert.strictEqual(res.status, 401);
    });

    await t.test('filters by requested symbols, sanitizes holdings, and caches by marketDataVersion', async () => {
        let queryCount = 0;
        let lastWhereSymbols: string[] | undefined;

        g.__mockHoldingsFindMany = async (args) => {
            queryCount++;
            lastWhereSymbols = args?.where?.symbol?.in;
            return [
                {
                    symbol: 'XEQT.TO',
                    topHoldings: [
                        { name: 'NVIDIA CORP - Common', ticker: 'NVDA', weight: 4.5, assetClass: 'EQUITY', source: 'ishares' },
                    ],
                },
                {
                    symbol: 'EMPTY.TO',
                    topHoldings: [],
                },
            ];
        };

        const res1 = await GET(
            new Request('http://localhost/api/portfolio/holdings?symbols=VEQT.TO,XEQT.TO') as Parameters<typeof GET>[0]
        );
        assert.strictEqual(res1.status, 200);
        const data1 = await res1.json();

        assert.deepStrictEqual(lastWhereSymbols, ['VEQT.TO', 'XEQT.TO']);
        assert.strictEqual(queryCount, 1);
        assert.ok(Array.isArray(data1.holdingsBySymbol['XEQT.TO']));
        assert.strictEqual(data1.holdingsBySymbol['XEQT.TO'][0].ticker, 'NVDA');
        assert.strictEqual(data1.holdingsBySymbol['XEQT.TO'][0].weight, 0.045);
        assert.strictEqual(data1.holdingsBySymbol['EMPTY.TO'], undefined);

        // Second request with reordered symbols hits cache without DB query
        const res2 = await GET(
            new Request('http://localhost/api/portfolio/holdings?symbols=XEQT.TO,VEQT.TO') as Parameters<typeof GET>[0]
        );
        assert.strictEqual(res2.status, 200);
        assert.strictEqual(queryCount, 1);

        // Invalidating market caches forces fresh DB query
        invalidateMarketCaches({ symbols: ['XEQT.TO'] });
        const res3 = await GET(
            new Request('http://localhost/api/portfolio/holdings?symbols=XEQT.TO,VEQT.TO') as Parameters<typeof GET>[0]
        );
        assert.strictEqual(res3.status, 200);
        assert.strictEqual(queryCount, 2);
    });
});
