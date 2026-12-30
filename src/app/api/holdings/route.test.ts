import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => globalThis.mockAuth();")
    };
  }
  if (specifier === "@/lib/prisma" || specifier === "./prisma" || specifier === "@prisma/client") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.prisma; export class PrismaClient {}")
    };
  }
  if (specifier === "next/server") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export class NextResponse extends Response { static json(data, init) { return new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } }); } }")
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

interface MockHoldingsPrisma {
    activity?: {
        findMany?: (args: { where?: unknown }) => Promise<Array<Record<string, unknown>>>;
    };
    activityType?: {
        findMany?: () => Promise<Array<{ name: string; behavior: string }>>;
    };
}

const prismaDelegate: {
    currentMock: MockHoldingsPrisma | null;
} = {
    currentMock: null
};

const globalMocks = globalThis as unknown as {
    mockAuth: () => Promise<{ user: { id: string; role: string } } | null>;
    prisma: Record<string, unknown>;
};

globalMocks.prisma = {
    activity: {
        findMany: async (args: { where?: unknown }) =>
            prismaDelegate.currentMock?.activity?.findMany?.(args) ?? []
    },
    activityType: {
        findMany: async () => prismaDelegate.currentMock?.activityType?.findMany?.() ?? []
    },
    user: {
        findUnique: async () => ({ hasUnrestrictedAccess: true, ownerAccess: [] })
    }
};

const { GET } = await import('./route.ts');

test('GET /api/holdings', async (t) => {
    t.beforeEach(() => {
        prismaDelegate.currentMock = null;
        globalMocks.mockAuth = () => Promise.resolve({ user: { id: '1', role: 'USER' } });
        process.env.MCP_API_KEY = 'test-mcp-key';
    });

    await t.test('returns 401 Unauthorized when session is missing and x-api-key is invalid/missing', async () => {
        globalMocks.mockAuth = () => Promise.resolve(null);
        const req = new Request('http://localhost/api/holdings?symbol=AAPL');
        const res = await GET(req);
        assert.strictEqual(res.status, 401);

        const data = await res.json();
        assert.deepStrictEqual(data, { error: 'Unauthorized' });
    });

    await t.test('allows request with valid MCP_API_KEY header when session is missing', async () => {
        globalMocks.mockAuth = () => Promise.resolve(null);
        prismaDelegate.currentMock = {
            activity: {
                findMany: async () => [{ type: 'BUY', quantity: 10 }]
            },
            activityType: {
                findMany: async () => []
            }
        };

        const req = new Request('http://localhost/api/holdings?symbol=AAPL', {
            headers: { 'x-api-key': 'test-mcp-key' }
        });
        const res = await GET(req);
        assert.strictEqual(res.status, 200);

        const data = await res.json();
        assert.strictEqual(data.quantity, 10);
    });

    await t.test('returns 400 error when symbol parameter is missing', async () => {
        const req = new Request('http://localhost/api/holdings');
        const res = await GET(req);
        assert.strictEqual(res.status, 400);

        const data = await res.json();
        assert.deepStrictEqual(data, { error: 'Symbol is required' });
    });

    await t.test('calculates correct quantity with default activity behaviors (BUY, SELL, TRANSFER_IN, TRANSFER_OUT)', async () => {
        let requestedWhere: unknown = null;

        prismaDelegate.currentMock = {
            activity: {
                findMany: async (args: { where?: unknown }) => {
                    requestedWhere = args.where;
                    return [
                        { type: 'BUY', quantity: 10 },
                        { type: 'SELL', quantity: 3 },
                        { type: 'TRANSFER_IN', quantity: 5 },
                        { type: 'TRANSFER_OUT', quantity: 2 },
                        { type: 'DIVIDEND', quantity: 100 }
                    ];
                }
            },
            activityType: {
                findMany: async () => []
            }
        };

        const req = new Request('http://localhost/api/holdings?symbol=AAPL');
        const res = await GET(req);

        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(requestedWhere, { investment: { symbol: 'AAPL' } });

        const data = await res.json();
        assert.strictEqual(data.quantity, 10);
    });

    await t.test('uses activity types and custom behaviors from database', async () => {
        prismaDelegate.currentMock = {
            activity: {
                findMany: async () => [
                    { type: 'CUSTOM_BUY', quantity: 50 },
                    { type: 'CUSTOM_SELL', quantity: 15 }
                ]
            },
            activityType: {
                findMany: async () => [
                    { name: 'CUSTOM_BUY', behavior: 'ADD' },
                    { name: 'CUSTOM_SELL', behavior: 'REMOVE' }
                ]
            }
        };

        const req = new Request('http://localhost/api/holdings?symbol=MSFT');
        const res = await GET(req);

        assert.strictEqual(res.status, 200);
        const data = await res.json();
        assert.strictEqual(data.quantity, 35);
    });

    await t.test('returns 500 status when database query fails', async () => {
        const originalConsoleError = console.error;
        let loggedError: unknown[] | null = null;
        console.error = (...args: unknown[]) => {
            loggedError = args;
        };

        try {
            prismaDelegate.currentMock = {
                activity: {
                    findMany: async () => {
                        throw new Error('Database connection failed');
                    }
                }
            };

            const req = new Request('http://localhost/api/holdings?symbol=GOOGL');
            const res = await GET(req);

            assert.strictEqual(res.status, 500);
            const data = await res.json();
            assert.deepStrictEqual(data, { error: 'Internal Server Error' });
            assert.ok(loggedError);
        } finally {
            console.error = originalConsoleError;
        }
    });

    await t.test('clamps floating-point dust on sold positions to 0 and applies STOCK_SPLIT', async () => {
        prismaDelegate.currentMock = {
            activity: {
                findMany: async () => [
                    { type: 'BUY', quantity: 0.1 },
                    { type: 'BUY', quantity: 0.2 },
                    { type: 'SELL', quantity: 0.3 }
                ]
            },
            activityType: {
                findMany: async () => []
            }
        };

        const dustRes = await GET(new Request('http://localhost/api/holdings?symbol=CASH.TO'));
        assert.strictEqual(dustRes.status, 200);
        const dustData = await dustRes.json();
        assert.strictEqual(dustData.quantity, 0);

        prismaDelegate.currentMock = {
            activity: {
                findMany: async () => [
                    { type: 'BUY', quantity: 5 },
                    { type: 'STOCK_SPLIT', quantity: 2 },
                    { type: 'SELL', quantity: 4 }
                ]
            },
            activityType: {
                findMany: async () => []
            }
        };

        const splitRes = await GET(new Request('http://localhost/api/holdings?symbol=NVDA'));
        assert.strictEqual(splitRes.status, 200);
        const splitData = await splitRes.json();
        assert.strictEqual(splitData.quantity, 6);
    });

    await t.test('does not compound multi-account STOCK_SPLIT rows into ratio^N shares', async () => {
        prismaDelegate.currentMock = {
            activity: {
                findMany: async () => [
                    { type: 'BUY', accountId: 'acc-1', date: new Date('2024-01-01T00:00:00Z'), quantity: 5 },
                    { type: 'BUY', accountId: 'acc-2', date: new Date('2024-01-01T00:00:00Z'), quantity: 3 },
                    { type: 'STOCK_SPLIT', accountId: 'acc-1', date: new Date('2024-06-10T00:00:00Z'), quantity: 10 },
                    { type: 'STOCK_SPLIT', accountId: 'acc-2', date: new Date('2024-06-10T00:00:00Z'), quantity: 10 }
                ]
            },
            activityType: {
                findMany: async () => []
            }
        };

        const res = await GET(new Request('http://localhost/api/holdings?symbol=NVDA'));
        assert.strictEqual(res.status, 200);
        const data = await res.json();
        assert.strictEqual(data.quantity, 80);
    });

    await t.test('returns per-account byAccount breakdown, unassignedQuantity, and respects excludeActivityId', async () => {
        prismaDelegate.currentMock = {
            activity: {
                findMany: async () => [
                    { id: 'a1', type: 'BUY', accountId: 'acc-1', platformId: 'plat-1', date: new Date('2024-01-01T00:00:00Z'), quantity: 10 },
                    { id: 'a2', type: 'BUY', accountId: 'acc-2', platformId: 'plat-2', date: new Date('2024-01-02T00:00:00Z'), quantity: 5 },
                    { id: 'a3', type: 'BUY', accountId: null, platformId: 'plat-1', date: new Date('2024-01-03T00:00:00Z'), quantity: 2 },
                    { id: 'a4', type: 'SELL', accountId: 'acc-1', platformId: 'plat-1', date: new Date('2024-02-01T00:00:00Z'), quantity: 4 }
                ]
            },
            activityType: {
                findMany: async () => []
            }
        };

        const res = await GET(new Request('http://localhost/api/holdings?symbol=AAPL'));
        assert.strictEqual(res.status, 200);
        const data = await res.json();
        assert.strictEqual(data.quantity, 13);
        assert.strictEqual(data.unassignedQuantity, 2);
        assert.deepStrictEqual(data.byAccount, [
            { accountId: 'acc-1', platformId: 'plat-1', quantity: 6 },
            { accountId: 'acc-2', platformId: 'plat-2', quantity: 5 }
        ]);

        const excludedRes = await GET(new Request('http://localhost/api/holdings?symbol=AAPL&excludeActivityId=a4'));
        assert.strictEqual(excludedRes.status, 200);
        const excludedData = await excludedRes.json();
        assert.strictEqual(excludedData.quantity, 17);
        assert.deepStrictEqual(excludedData.byAccount, [
            { accountId: 'acc-1', platformId: 'plat-1', quantity: 10 },
            { accountId: 'acc-2', platformId: 'plat-2', quantity: 5 }
        ]);
    });
});
