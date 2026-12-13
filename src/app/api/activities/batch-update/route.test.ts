import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';
import type { NextRequest } from 'next/server';

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => globalThis.mockBatchUpdateAuth();")
    };
  }
  if (specifier === "@/lib/prisma" || specifier === "./prisma" || specifier === "@prisma/client") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.mockBatchUpdatePrisma; export class PrismaClient {}")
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
      url: "data:text/javascript," + encodeURIComponent("export class NextResponse extends Response { static json(data, init) { return new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } }); } } export class NextRequest extends Request {}")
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

interface MockBatchUpdatePrisma {
    account?: {
        findUnique?: (...args: unknown[]) => Promise<{ id: string; platformId: string } | null>;
    };
    platform?: {
        findUnique?: (...args: unknown[]) => Promise<{ id: string } | null>;
    };
    activity?: {
        findMany?: (...args: unknown[]) => Promise<Array<Record<string, unknown>>>;
        updateMany?: (...args: unknown[]) => Promise<unknown>;
    };
    activityType?: {
        findMany?: (...args: unknown[]) => Promise<unknown[]>;
    };
    investment?: {
        updateMany?: (...args: unknown[]) => Promise<unknown>;
    };
}

const mockState: {
    prisma: MockBatchUpdatePrisma | null;
    updateManyCalls: number;
} = {
    prisma: null,
    updateManyCalls: 0,
};

const globalMocks = globalThis as unknown as {
    mockBatchUpdateAuth: () => Promise<{ user: { id: string; role: string } } | null>;
    mockBatchUpdatePrisma: Record<string, unknown>;
};

const prismaDelegate: Record<string, unknown> = {
    account: {
        findUnique: async (...args: unknown[]) =>
            mockState.prisma?.account?.findUnique
                ? mockState.prisma.account.findUnique(...args)
                : { id: 'acc-2', platformId: 'plat-2' },
    },
    platform: {
        findUnique: async (...args: unknown[]) =>
            mockState.prisma?.platform?.findUnique
                ? mockState.prisma.platform.findUnique(...args)
                : { id: 'plat-1' },
    },
    activity: {
        findMany: async (args: unknown) => {
            const where = (args as { where?: { id?: unknown; investmentId?: unknown } })?.where;
            const rows = (await mockState.prisma?.activity?.findMany?.(args)) ?? [];
            if (where?.id) {
                const inIds = (where.id as { in: string[] }).in;
                return rows.filter((r) => inIds.includes(r.id as string));
            }
            return rows;
        },
        updateMany: async (...args: unknown[]) => {
            mockState.updateManyCalls += 1;
            return mockState.prisma?.activity?.updateMany?.(...args) ?? { count: 1 };
        },
    },
    activityType: {
        findMany: async (...args: unknown[]) => mockState.prisma?.activityType?.findMany?.(...args) ?? [],
    },
    investment: {
        updateMany: async (...args: unknown[]) => mockState.prisma?.investment?.updateMany?.(...args) ?? { count: 1 },
    },
};

prismaDelegate.$transaction = async (fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
    fn(prismaDelegate);

globalMocks.mockBatchUpdatePrisma = prismaDelegate;

const { POST } = await import('./route.ts');

function buildBatchRequest(body: Record<string, unknown>): NextRequest {
    return new Request('http://localhost/api/activities/batch-update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    }) as unknown as NextRequest;
}

test('POST /api/activities/batch-update', async (t) => {
    t.beforeEach(() => {
        mockState.prisma = null;
        mockState.updateManyCalls = 0;
        globalMocks.mockBatchUpdateAuth = () => Promise.resolve({ user: { id: '1', role: 'ADMIN' } });
    });

    await t.test('rejects moving a SELL/DIVIDEND/DRIP activity to an account that does not hold the symbol', async () => {
        mockState.prisma = {
            account: { findUnique: async () => ({ id: 'acc-2', platformId: 'plat-2' }) },
            activity: {
                findMany: async () => [
                    { id: 'b1', investmentId: 'inv-1', type: 'BUY', date: new Date('2025-01-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1', investment: { symbol: 'AAPL' } },
                    { id: 'd1', investmentId: 'inv-1', type: 'DIVIDEND', date: new Date('2025-03-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1', investment: { symbol: 'AAPL' } },
                ],
            },
        };

        const res = await POST(buildBatchRequest({
            ids: ['d1'],
            updates: { accountId: 'acc-2' },
        }));
        assert.strictEqual(res.status, 400);
        assert.strictEqual(mockState.updateManyCalls, 0);
        assert.strictEqual(((await res.json()) as { code: string }).code, 'NOT_HELD_IN_ACCOUNT');
    });

    await t.test('allows moving BUY + DIVIDEND together to a new account', async () => {
        mockState.prisma = {
            account: { findUnique: async () => ({ id: 'acc-2', platformId: 'plat-2' }) },
            activity: {
                findMany: async () => [
                    { id: 'b1', investmentId: 'inv-1', type: 'BUY', date: new Date('2025-01-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1', account: { platformId: 'plat-1' }, investment: { symbol: 'AAPL' } },
                    { id: 'd1', investmentId: 'inv-1', type: 'DIVIDEND', date: new Date('2025-03-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1', account: { platformId: 'plat-1' }, investment: { symbol: 'AAPL' } },
                ],
            },
        };

        const res = await POST(buildBatchRequest({
            ids: ['b1', 'd1'],
            updates: { accountId: 'acc-2' },
        }));
        assert.strictEqual(res.status, 200);
        assert.strictEqual(mockState.updateManyCalls, 1);
    });

    await t.test('rejects updating platformId without accountId when a selected activity belongs to an account on a different platform', async () => {
        mockState.prisma = {
            platform: { findUnique: async () => ({ id: 'plat-2' }) },
            activity: {
                findMany: async () => [
                    { id: 'b1', investmentId: 'inv-1', type: 'BUY', date: new Date('2025-01-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1', account: { platformId: 'plat-1' }, investment: { symbol: 'AAPL' } },
                ],
            },
        };

        const res = await POST(buildBatchRequest({
            ids: ['b1'],
            updates: { platformId: 'plat-2' },
        }));
        assert.strictEqual(res.status, 400);
        assert.strictEqual(mockState.updateManyCalls, 0);
    });
});
