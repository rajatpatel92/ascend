import test from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/auth") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const auth = () => globalThis.mockBatchAddDivAuth();")
    };
  }
  if (specifier === "@/lib/prisma" || specifier === "./prisma" || specifier === "@prisma/client") {
    return {
      shortCircuit: true,
      url: "data:text/javascript," + encodeURIComponent("export const prisma = globalThis.mockBatchAddDivPrisma; export class PrismaClient {}")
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

const mockState: {
    investments: Array<Record<string, unknown>>;
    accounts: Array<Record<string, unknown>>;
    activities: Array<Record<string, unknown>>;
    createdData: Array<Record<string, unknown>>;
} = {
    investments: [],
    accounts: [],
    activities: [],
    createdData: [],
};

const globalMocks = globalThis as unknown as {
    mockBatchAddDivAuth: () => Promise<{ user: { id: string; role: string } } | null>;
    mockBatchAddDivPrisma: Record<string, unknown>;
};

globalMocks.mockBatchAddDivPrisma = {
    investment: { findMany: async () => mockState.investments },
    account: { findMany: async () => mockState.accounts },
    activityType: { findMany: async () => [] },
    activity: {
        findMany: async () => mockState.activities,
        createMany: async (args: unknown) => {
            const data = (args as { data: Array<Record<string, unknown>> }).data;
            mockState.createdData.push(...data);
            return { count: data.length };
        },
    },
};

const { POST } = await import('./route.ts');

test('POST /api/dividends/batch-add', async (t) => {
    t.beforeEach(() => {
        mockState.investments = [{ id: 'inv-1', symbol: 'AAPL', currencyCode: 'USD' }];
        mockState.accounts = [
            { id: 'acc-1', platformId: 'plat-1' },
            { id: 'acc-2', platformId: 'plat-2' },
        ];
        mockState.activities = [
            { id: 'b1', investmentId: 'inv-1', type: 'BUY', date: new Date('2025-01-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1' },
        ];
        mockState.createdData = [];
        globalMocks.mockBatchAddDivAuth = () => Promise.resolve({ user: { id: '1', role: 'ADMIN' } });
    });

    await t.test('skips entries where symbol is not held in the target account on the dividend date and inserts held ones', async () => {
        const res = await POST(new Request('http://localhost/api/dividends/batch-add', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                dividends: [
                    { symbol: 'AAPL', date: '2025-06-01', quantity: 10, rate: 0.25, currency: 'USD', accountId: 'acc-2' },
                    { symbol: 'AAPL', date: '2024-06-01', quantity: 10, rate: 0.25, currency: 'USD', accountId: 'acc-1' },
                    { symbol: 'AAPL', date: '2025-06-01', quantity: 10, rate: 0.25, currency: 'USD', accountId: 'acc-1', reinvest: true, price: 200, amount: 2.5 },
                ],
            }),
        }));

        assert.strictEqual(res.status, 200);
        const body = (await res.json()) as { results: Array<{ status: string }> };
        assert.strictEqual(body.results[0].status, 'error');
        assert.strictEqual(body.results[1].status, 'error');
        assert.strictEqual(body.results[2].status, 'success');
        assert.strictEqual(mockState.createdData.length, 2);
        assert.strictEqual(mockState.createdData[0].type, 'DIVIDEND');
        assert.strictEqual(mockState.createdData[1].type, 'DRIP');
    });

    await t.test('allows historical dividend on an exited position when shares were held on the dividend date', async () => {
        mockState.activities = [
            { id: 'b1', investmentId: 'inv-1', type: 'BUY', date: new Date('2025-01-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1' },
            { id: 's1', investmentId: 'inv-1', type: 'SELL', date: new Date('2025-06-01'), quantity: 10, accountId: 'acc-1', platformId: 'plat-1' },
        ];

        const res = await POST(new Request('http://localhost/api/dividends/batch-add', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                dividends: [
                    { symbol: 'AAPL', date: '2025-03-01', quantity: 10, rate: 0.25, currency: 'USD', accountId: 'acc-1' },
                ],
            }),
        }));

        assert.strictEqual(res.status, 200);
        const body = (await res.json()) as { results: Array<{ status: string }> };
        assert.strictEqual(body.results[0].status, 'success');
        assert.strictEqual(mockState.createdData.length, 1);
    });
});
