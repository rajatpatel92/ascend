import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => globalThis.mockActivityByIdAuth();")
    };
  }
  if (specifier === "@/lib/prisma" || specifier === "./prisma" || specifier === "@prisma/client") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.mockActivityByIdPrisma; export class PrismaClient {} export const Prisma = { DbNull: null, JsonNull: null };")
    };
  }
  if (specifier === "@/lib/cache-invalidation") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const invalidatePortfolioMutationCaches = () => {};")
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

interface MockByIdPrisma {
    account?: {
        findUnique?: (...args: unknown[]) => Promise<{ id: string; platformId: string } | null>;
    };
    platform?: {
        findUnique?: (...args: unknown[]) => Promise<{ id: string } | null>;
    };
    activity?: {
        findUnique?: (...args: unknown[]) => Promise<unknown>;
        findMany?: (...args: unknown[]) => Promise<unknown[]>;
        update?: (...args: unknown[]) => Promise<unknown>;
        delete?: (...args: unknown[]) => Promise<unknown>;
    };
    activityType?: {
        findMany?: (...args: unknown[]) => Promise<unknown[]>;
    };
}

const mockState: {
    prisma: MockByIdPrisma | null;
    updatedData: Record<string, unknown> | null;
} = {
    prisma: null,
    updatedData: null,
};

const globalMocks = globalThis as unknown as {
    mockActivityByIdAuth: () => Promise<{ user: { id: string; role: string } } | null>;
    mockActivityByIdPrisma: Record<string, unknown>;
};

const defaultAccountLookup = async (args: unknown) => {
    const id = (args as { where?: { id?: string } })?.where?.id || 'acc-1';
    if (id === 'acc-2') return { id: 'acc-2', platformId: 'plat-2' };
    if (id === 'acc-3') return { id: 'acc-3', platformId: 'plat-3' };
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
    activity: {
        findUnique: async (...args: unknown[]) => mockState.prisma?.activity?.findUnique?.(...args) ?? null,
        findMany: async (...args: unknown[]) => mockState.prisma?.activity?.findMany?.(...args) ?? [],
        update: async (args: unknown) => {
            mockState.updatedData = (args as { data: Record<string, unknown> }).data;
            return mockState.prisma?.activity?.update?.(args) ?? { id: 'act-1', ...mockState.updatedData };
        },
        delete: async (...args: unknown[]) => mockState.prisma?.activity?.delete?.(...args),
    },
    activityType: {
        findMany: async (...args: unknown[]) => mockState.prisma?.activityType?.findMany?.(...args) ?? [],
    },
};

prismaDelegate.$transaction = async (fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
    fn(prismaDelegate);

globalMocks.mockActivityByIdPrisma = prismaDelegate;

const { PUT } = await import('./[id]/route.ts');

function buildPutRequest(body: Record<string, unknown>) {
    return new Request('http://localhost/api/activities/act-1', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
}

test('PUT /api/activities/[id]', async (t) => {
    t.beforeEach(() => {
        mockState.prisma = null;
        mockState.updatedData = null;
        globalMocks.mockActivityByIdAuth = () => Promise.resolve({ user: { id: '1', role: 'ADMIN' } });
    });

    await t.test('returns 404 when activity does not exist', async () => {
        mockState.prisma = {
            activity: { findUnique: async () => null },
        };

        const res = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'BUY',
                quantity: 5,
                price: 100,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'missing-id' }) }
        );
        assert.strictEqual(res.status, 404);
    });

    await t.test('rejects accountId/platformId mismatch with 400', async () => {
        const res = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'BUY',
                quantity: 5,
                price: 100,
                currency: 'USD',
                platformId: 'plat-wrong',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'act-1' }) }
        );
        assert.strictEqual(res.status, 400);
    });

    await t.test('allows editing price/fee on an existing SELL in a closed position and canonicalizes type/currency', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'act-sell',
                    investmentId: 'inv-1',
                    type: 'SELL',
                    date: new Date('2026-01-10'),
                    quantity: 10,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'b1', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-01-01') },
                    { id: 'act-sell', type: 'SELL', quantity: 10, accountId: 'acc-1', date: new Date('2026-01-10') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const res = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'sell',
                quantity: 10,
                price: 185,
                fee: 4.95,
                currency: 'usd',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'act-sell' }) }
        );
        assert.strictEqual(res.status, 200);
        assert.ok(mockState.updatedData);
        assert.strictEqual(mockState.updatedData.type, 'SELL');
        assert.strictEqual(mockState.updatedData.currency, 'USD');
    });

    await t.test('rejects over-selling and backdating when editing an existing SELL without changing type or account', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'act-sell',
                    investmentId: 'inv-1',
                    type: 'SELL',
                    date: new Date('2026-01-10'),
                    quantity: 10,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'b1', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-06-01') },
                    { id: 'act-sell', type: 'SELL', quantity: 10, accountId: 'acc-1', date: new Date('2026-01-10') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const oversellRes = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'SELL',
                quantity: 500,
                price: 185,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'act-sell' }) }
        );
        assert.strictEqual(oversellRes.status, 400);
        assert.strictEqual(((await oversellRes.json()) as { code: string }).code, 'EXCEEDS_HELD_QUANTITY');

        const backdateRes = await PUT(
            buildPutRequest({
                date: '2025-01-01',
                type: 'SELL',
                quantity: 5,
                price: 185,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'act-sell' }) }
        );
        assert.strictEqual(backdateRes.status, 400);
        assert.strictEqual(((await backdateRes.json()) as { code: string }).code, 'SELL_BEFORE_HOLDING');
    });

    await t.test('rejects editing a BUY if reducing quantity or moving account orphans a downstream SELL', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'b1',
                    investmentId: 'inv-1',
                    type: 'BUY',
                    date: new Date('2025-01-01'),
                    quantity: 10,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'b1', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-01-01') },
                    { id: 's1', type: 'SELL', quantity: 10, accountId: 'acc-1', date: new Date('2025-06-01') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const reduceRes = await PUT(
            buildPutRequest({
                date: '2025-01-01',
                type: 'BUY',
                quantity: 2,
                price: 150,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'b1' }) }
        );
        assert.strictEqual(reduceRes.status, 400);
        assert.strictEqual(((await reduceRes.json()) as { code: string }).code, 'EXCEEDS_HELD_QUANTITY');
    });

    await t.test('rejects changing BUY to SELL when no other holdings exist', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'act-buy',
                    investmentId: 'inv-1',
                    type: 'BUY',
                    date: new Date('2025-01-01'),
                    quantity: 10,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'act-buy', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-01-01') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const res = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'SELL',
                quantity: 10,
                price: 185,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'act-buy' }) }
        );
        assert.strictEqual(res.status, 400);
        const data = (await res.json()) as { code: string };
        assert.strictEqual(data.code, 'NOT_HELD_IN_PORTFOLIO');
    });

    await t.test('rejects moving SELL/DIVIDEND/DRIP to an unheld account and allows moving to another held account', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'act-sell',
                    investmentId: 'inv-1',
                    type: 'SELL',
                    date: new Date('2025-02-01'),
                    quantity: 2,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'b1', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-01-01') },
                    { id: 'b2', type: 'BUY', quantity: 5, accountId: 'acc-2', date: new Date('2025-01-02') },
                    { id: 'act-sell', type: 'SELL', quantity: 2, accountId: 'acc-1', date: new Date('2025-02-01') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const badMove = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'SELL',
                quantity: 2,
                price: 185,
                currency: 'USD',
                platformId: 'plat-3',
                accountId: 'acc-3',
            }),
            { params: Promise.resolve({ id: 'act-sell' }) }
        );
        assert.strictEqual(badMove.status, 400);
        assert.strictEqual(((await badMove.json()) as { code: string }).code, 'NOT_HELD_IN_ACCOUNT');

        const goodMove = await PUT(
            buildPutRequest({
                date: '2026-01-10',
                type: 'SELL',
                quantity: 2,
                price: 185,
                currency: 'USD',
                platformId: 'plat-2',
                accountId: 'acc-2',
            }),
            { params: Promise.resolve({ id: 'act-sell' }) }
        );
        assert.strictEqual(goodMove.status, 200);
    });

    await t.test('allows editing historical DIVIDEND date on an exited position when shares were held on the new date', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'd1',
                    investmentId: 'inv-1',
                    type: 'DIVIDEND',
                    date: new Date('2025-03-01'),
                    quantity: 10,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'b1', type: 'BUY', quantity: 10, accountId: 'acc-1', date: new Date('2025-01-01') },
                    { id: 'd1', type: 'DIVIDEND', quantity: 10, accountId: 'acc-1', date: new Date('2025-03-01') },
                    { id: 's1', type: 'SELL', quantity: 10, accountId: 'acc-1', date: new Date('2025-06-01') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const res = await PUT(
            buildPutRequest({
                date: '2025-03-02',
                type: 'DIVIDEND',
                quantity: 10,
                price: 0.25,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'd1' }) }
        );
        assert.strictEqual(res.status, 200);
    });

    await t.test('rejects converting DRIP to DIVIDEND if removing the DRIP shares causes a downstream SELL to oversell', async () => {
        mockState.prisma = {
            activity: {
                findUnique: async () => ({
                    id: 'drip-1',
                    investmentId: 'inv-1',
                    type: 'DRIP',
                    date: new Date('2025-03-01'),
                    quantity: 1,
                    accountId: 'acc-1',
                    investment: { symbol: 'AAPL' },
                }),
                findMany: async () => [
                    { id: 'b1', type: 'BUY', quantity: 9, accountId: 'acc-1', date: new Date('2025-01-01') },
                    { id: 'drip-1', type: 'DRIP', quantity: 1, accountId: 'acc-1', date: new Date('2025-03-01') },
                    { id: 's1', type: 'SELL', quantity: 9.5, accountId: 'acc-1', date: new Date('2025-06-01') },
                    { id: 'b2', type: 'BUY', quantity: 5, accountId: 'acc-1', date: new Date('2026-01-01') },
                ],
            },
            activityType: { findMany: async () => [] },
        };

        const res = await PUT(
            buildPutRequest({
                date: '2025-03-01',
                type: 'DIVIDEND',
                quantity: 9,
                price: 0.25,
                currency: 'USD',
                platformId: 'plat-1',
                accountId: 'acc-1',
            }),
            { params: Promise.resolve({ id: 'drip-1' }) }
        );
        assert.strictEqual(res.status, 400);
        assert.strictEqual(((await res.json()) as { code: string }).code, 'EXCEEDS_HELD_QUANTITY');
    });
});
