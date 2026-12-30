import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => globalThis.mockActivitiesAuth();")
    };
  }
  if (specifier === "@/lib/prisma" || specifier === "./prisma" || specifier === "@prisma/client") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.mockActivitiesPrisma; export class PrismaClient {} export const Prisma = { DbNull: Symbol('DbNull') };")
    };
  }
  if (specifier === "@/lib/market-data") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const MarketDataService = { getPrice: (...args) => globalThis.mockActivitiesMarketData.getPrice(...args), refreshMarketData: (...args) => globalThis.mockActivitiesMarketData.refreshMarketData(...args) };")
    };
  }
  if (specifier === "@/lib/cache-invalidation") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const invalidatePortfolioMutationCaches = () => { globalThis.mockActivitiesCacheInvalidated = (globalThis.mockActivitiesCacheInvalidated || 0) + 1; };")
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

interface MockPrisma {
    account?: {
        findUnique?: (...args: unknown[]) => Promise<{ id: string; platformId: string } | null>;
    };
    platform?: {
        findUnique?: (...args: unknown[]) => Promise<{ id: string } | null>;
    };
    investment?: {
        findUnique?: (...args: unknown[]) => Promise<unknown>;
        upsert?: (...args: unknown[]) => Promise<unknown>;
        create?: (...args: unknown[]) => Promise<unknown>;
        update?: (...args: unknown[]) => Promise<unknown>;
    };
    currency?: {
        findUnique?: (...args: unknown[]) => Promise<unknown>;
        upsert?: (...args: unknown[]) => Promise<unknown>;
        create?: (...args: unknown[]) => Promise<unknown>;
    };
    activity?: {
        findMany?: (...args: unknown[]) => Promise<unknown[]>;
        create?: (...args: unknown[]) => Promise<unknown>;
    };
    activityType?: {
        findMany?: (...args: unknown[]) => Promise<unknown[]>;
    };
}

const mockState: {
    prisma: MockPrisma | null;
    getPriceCalls: number;
    investmentCreateCalls: number;
    createdRecords: Array<Record<string, unknown>>;
} = {
    prisma: null,
    getPriceCalls: 0,
    investmentCreateCalls: 0,
    createdRecords: [],
};

const globalMocks = globalThis as unknown as {
    mockActivitiesAuth: () => Promise<{ user: { id: string; role: string } } | null>;
    mockActivitiesPrisma: Record<string, unknown>;
    mockActivitiesMarketData: Record<string, unknown>;
};

const defaultAccountLookup = async (args: unknown) => {
    const id = (args as { where?: { id?: string } })?.where?.id || 'acc-1';
    if (id === 'acc-A') return { id: 'acc-A', platformId: 'plat-1' };
    if (id === 'acc-B') return { id: 'acc-B', platformId: 'plat-2' };
    return { id, platformId: 'plat-1' };
};

const prismaDelegate: Record<string, unknown> = {
    account: {
        findUnique: async (...args: unknown[]) =>
            mockState.prisma?.account?.findUnique
                ? mockState.prisma.account.findUnique(...args)
                : defaultAccountLookup(args[0]),
    },
    platform: {
        findUnique: async (...args: unknown[]) =>
            mockState.prisma?.platform?.findUnique
                ? mockState.prisma.platform.findUnique(...args)
                : { id: 'plat-1' },
    },
    investment: {
        findUnique: async (...args: unknown[]) => mockState.prisma?.investment?.findUnique?.(...args) ?? null,
        upsert: async (args: unknown) => {
            mockState.investmentCreateCalls += 1;
            if (mockState.prisma?.investment?.upsert) {
                return mockState.prisma.investment.upsert(args);
            }
            const createData = (args as { create: Record<string, unknown> }).create;
            return mockState.prisma?.investment?.create?.({ data: createData }) ?? { id: 'inv-new', ...createData };
        },
        create: async (...args: unknown[]) => {
            mockState.investmentCreateCalls += 1;
            return mockState.prisma?.investment?.create?.(...args);
        },
        update: async (...args: unknown[]) => mockState.prisma?.investment?.update?.(...args),
    },
    currency: {
        findUnique: async (...args: unknown[]) =>
            mockState.prisma?.currency?.findUnique?.(...args) ?? { code: 'USD', rateToBase: 1 },
        upsert: async (args: unknown) =>
            mockState.prisma?.currency?.upsert?.(args) ?? { code: 'USD', rateToBase: 1 },
        create: async (...args: unknown[]) => mockState.prisma?.currency?.create?.(...args),
    },
    activity: {
        findMany: async (...args: unknown[]) => mockState.prisma?.activity?.findMany?.(...args) ?? [],
        create: async (args: unknown) => {
            const payload = (args as { data: Record<string, unknown> }).data;
            mockState.createdRecords.push(payload);
            return mockState.prisma?.activity?.create?.(args) ?? { id: 'act-new', ...payload };
        },
    },
    activityType: {
        findMany: async (...args: unknown[]) => mockState.prisma?.activityType?.findMany?.(...args) ?? [],
    },
};

prismaDelegate.$transaction = async (fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
    fn(prismaDelegate);

globalMocks.mockActivitiesPrisma = prismaDelegate;

globalMocks.mockActivitiesMarketData = {
    getPrice: async () => {
        mockState.getPriceCalls += 1;
        return { price: 100, currency: 'USD', name: 'Test Corp' };
    },
    refreshMarketData: async () => {},
};

const { POST } = await import('./route.ts');

function buildPostRequest(body: Record<string, unknown>, headers: Record<string, string> = {}) {
    return new Request('http://localhost/api/activities', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
    });
}

test('POST /api/activities', async (t) => {
    t.beforeEach(() => {
        mockState.prisma = null;
        mockState.getPriceCalls = 0;
        mockState.investmentCreateCalls = 0;
        mockState.createdRecords = [];
        globalMocks.mockActivitiesAuth = () => Promise.resolve({ user: { id: '1', role: 'ADMIN' } });
    });

    await t.test('enforces authentication and EDITOR/ADMIN role', async () => {
        globalMocks.mockActivitiesAuth = () => Promise.resolve(null);
        const unauthRes = await POST(buildPostRequest({ symbol: 'AAPL', type: 'BUY', date: '2026-01-01', quantity: 1, price: 10, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(unauthRes.status, 401);

        globalMocks.mockActivitiesAuth = () => Promise.resolve({ user: { id: '2', role: 'VIEWER' } });
        const viewerRes = await POST(buildPostRequest({ symbol: 'AAPL', type: 'BUY', date: '2026-01-01', quantity: 1, price: 10, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(viewerRes.status, 403);
    });

    await t.test('rejects invalid date, booleans/arrays, negative fee, or non-string metadata with 400', async () => {
        const badDate = await POST(buildPostRequest({ symbol: 'AAPL', type: 'BUY', date: 'not-a-date', quantity: 1, price: 10, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(badDate.status, 400);

        const rawNumDate = await POST(buildPostRequest({ symbol: 'AAPL', type: 'BUY', date: 123456, quantity: 1, price: 10, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(rawNumDate.status, 400);

        const boolQty = await POST(buildPostRequest({ symbol: 'AAPL', type: 'BUY', date: '2026-01-01', quantity: true, price: 10, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(boolQty.status, 400);

        const negFee = await POST(buildPostRequest({ symbol: 'AAPL', type: 'BUY', date: '2026-01-01', quantity: 1, price: 10, fee: -5, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(negFee.status, 400);

        const badName = await POST(buildPostRequest({ symbol: 'AAPL', name: { bad: true }, type: 'BUY', date: '2026-01-01', quantity: 1, price: 10, platformId: 'plat-1', currency: 'USD' }));
        assert.strictEqual(badName.status, 400);
    });

    await t.test('rejects mismatched accountId and platformId or nonexistent account with 400', async () => {
        mockState.prisma = {
            account: { findUnique: async () => ({ id: 'acc-1', platformId: 'plat-1' }) },
        };

        const mismatch = await POST(buildPostRequest({
            symbol: 'AAPL',
            type: 'BUY',
            date: '2026-01-15',
            quantity: 5,
            price: 150,
            platformId: 'plat-wrong',
            accountId: 'acc-1',
            currency: 'USD',
        }));
        assert.strictEqual(mismatch.status, 400);

        mockState.prisma = {
            account: { findUnique: async () => null },
        };
        const missing = await POST(buildPostRequest({
            symbol: 'AAPL',
            type: 'BUY',
            date: '2026-01-15',
            quantity: 5,
            price: 150,
            platformId: 'plat-1',
            accountId: 'missing-acc',
            currency: 'USD',
        }));
        assert.strictEqual(missing.status, 400);
    });

    await t.test('rejects SELL, DIVIDEND, and DRIP when symbol does not exist without creating investment or calling market data', async () => {
        for (const type of ['SELL', 'DIVIDEND', 'DRIP']) {
            mockState.getPriceCalls = 0;
            mockState.investmentCreateCalls = 0;
            mockState.prisma = {
                investment: { findUnique: async () => null },
            };

            const res = await POST(buildPostRequest({
                symbol: 'AAPL',
                type,
                date: '2026-01-15',
                quantity: 5,
                price: 150,
                platformId: 'plat-1',
                accountId: 'acc-1',
                currency: 'USD',
            }));
            assert.strictEqual(res.status, 400);
            const data = (await res.json()) as { code: string };
            assert.strictEqual(data.code, 'NOT_HELD_IN_PORTFOLIO');
            assert.strictEqual(mockState.getPriceCalls, 0);
            assert.strictEqual(mockState.investmentCreateCalls, 0);
        }
    });

    await t.test('rejects SELL, DIVIDEND, and DRIP when symbol position is exited (0 quantity)', async () => {
        for (const type of ['SELL', 'DIVIDEND', 'DRIP']) {
            mockState.prisma = {
                investment: { findUnique: async () => ({ id: 'inv-1', symbol: 'AAPL', name: 'Apple' }) },
                activity: {
                    findMany: async () => [
                        { id: '1', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-01-01') },
                        { id: '2', type: 'SELL', quantity: 10, accountId: 'acc-1', date: new Date('2025-06-01') },
                    ],
                },
                activityType: { findMany: async () => [] },
            };

            const res = await POST(buildPostRequest({
                symbol: 'AAPL',
                type,
                date: '2026-01-15',
                quantity: 1,
                price: 150,
                platformId: 'plat-1',
                accountId: 'acc-1',
                currency: 'USD',
            }));
            assert.strictEqual(res.status, 400);
            const data = (await res.json()) as { code: string };
            assert.strictEqual(data.code, 'NOT_HELD_IN_PORTFOLIO');
        }
    });

    await t.test('rejects SELL, DIVIDEND, and DRIP when held in Account A but submitted for Account B', async () => {
        for (const type of ['SELL', 'DIVIDEND', 'DRIP']) {
            mockState.prisma = {
                investment: { findUnique: async () => ({ id: 'inv-1', symbol: 'AAPL', name: 'Apple' }) },
                activity: {
                    findMany: async () => [
                        { id: '1', type: 'BUY', quantity: 10, accountId: 'acc-A', date: new Date('2025-01-01') },
                    ],
                },
                activityType: { findMany: async () => [] },
            };

            const res = await POST(buildPostRequest({
                symbol: 'AAPL',
                type,
                date: '2026-01-15',
                quantity: 2,
                price: 150,
                platformId: 'plat-2',
                accountId: 'acc-B',
                currency: 'USD',
            }));
            assert.strictEqual(res.status, 400);
            const data = (await res.json()) as { code: string };
            assert.strictEqual(data.code, 'NOT_HELD_IN_ACCOUNT');
        }
    });

    await t.test('rejects over-selling and backdated SELL before acquisition date', async () => {
        mockState.prisma = {
            investment: { findUnique: async () => ({ id: 'inv-1', symbol: 'AAPL', name: 'Apple' }) },
            activity: {
                findMany: async () => [
                    { id: '1', type: 'BUY', quantity: 10, accountId: 'acc-A', date: new Date('2026-03-01') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const oversellRes = await POST(buildPostRequest({
            symbol: 'AAPL',
            type: 'SELL',
            date: '2026-04-01',
            quantity: 25,
            price: 150,
            platformId: 'plat-1',
            accountId: 'acc-A',
            currency: 'USD',
        }));
        assert.strictEqual(oversellRes.status, 400);
        assert.strictEqual(((await oversellRes.json()) as { code: string }).code, 'EXCEEDS_HELD_QUANTITY');

        const backdatedRes = await POST(buildPostRequest({
            symbol: 'AAPL',
            type: 'SELL',
            date: '2026-01-01',
            quantity: 5,
            price: 150,
            platformId: 'plat-1',
            accountId: 'acc-A',
            currency: 'USD',
        }));
        assert.strictEqual(backdatedRes.status, 400);
        assert.strictEqual(((await backdatedRes.json()) as { code: string }).code, 'SELL_BEFORE_HOLDING');
    });

    await t.test('allows SELL, DIVIDEND, and DRIP when held in the selected account and canonicalizes type/currency', async () => {
        for (const [rawType, expectedType] of [
            ['sell', 'SELL'],
            ['DIVIDEND', 'DIVIDEND'],
            ['Dividend Reinvest', 'DRIP'],
        ] as const) {
            mockState.createdRecords = [];
            mockState.prisma = {
                investment: { findUnique: async () => ({ id: 'inv-1', symbol: 'AAPL', name: 'Apple' }) },
                activity: {
                    findMany: async () => [
                        { id: '1', type: 'BUY', quantity: 10, accountId: 'acc-A', date: new Date('2025-01-01') },
                    ],
                },
                activityType: { findMany: async () => [] },
            };

            const res = await POST(buildPostRequest({
                symbol: 'aapl',
                type: rawType,
                date: '2026-01-15',
                quantity: 4,
                price: 150,
                platformId: 'plat-1',
                accountId: 'acc-A',
                currency: 'usd',
            }));
            assert.strictEqual(res.status, 200);
            assert.strictEqual(mockState.createdRecords.length, 1);
            assert.strictEqual(mockState.createdRecords[0].type, expectedType);
            assert.strictEqual(mockState.createdRecords[0].currency, 'USD');
            assert.strictEqual(mockState.createdRecords[0].accountId, 'acc-A');
        }
    });

    await t.test('allows BUY for a brand-new unheld symbol', async () => {
        mockState.prisma = {
            investment: {
                findUnique: async () => null,
                create: async (args: unknown) => ({
                    id: 'inv-new',
                    ...(args as { data: Record<string, unknown> }).data,
                }),
            },
            currency: { findUnique: async () => ({ code: 'USD', rateToBase: 1 }) },
        };

        const res = await POST(buildPostRequest({
            symbol: 'msft',
            type: 'BUY',
            date: '2026-01-15',
            quantity: 5,
            price: 400,
            platformId: 'plat-1',
            accountId: 'acc-1',
            currency: 'USD',
        }));
        assert.strictEqual(res.status, 200);
        assert.strictEqual(mockState.investmentCreateCalls, 1);
        assert.strictEqual(mockState.createdRecords.length, 1);
        assert.strictEqual(mockState.createdRecords[0].type, 'BUY');
    });
});
