import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

interface MockControl {
    authResult: { user?: { id: string; role: string }; error?: { status: number; message: string } };
    investment: Record<string, unknown> | null;
    activityTypes: Array<{ name: string; behavior: string }>;
    historicalPrices: Record<string, number>;
    marketData: Record<string, unknown> | null;
    dividendEvents: Array<Record<string, unknown>>;
}

const g = globalThis as typeof globalThis & { __analysisRouteMock?: MockControl };

const projectRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../../../'
);
const rootUrl = pathToFileURL(projectRoot + path.sep).href;

const loaderCode = `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_URL = ${JSON.stringify(rootUrl)};
const ROOT_DIR = fileURLToPath(ROOT_URL);

function resolveTsFile(candidatePath) {
    if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
        return pathToFileURL(candidatePath).href;
    }
    if (fs.existsSync(candidatePath + '.ts')) {
        return pathToFileURL(candidatePath + '.ts').href;
    }
    if (fs.existsSync(candidatePath + '.tsx')) {
        return pathToFileURL(candidatePath + '.tsx').href;
    }
    return null;
}

export async function resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
        return { url: 'data:text/javascript,' + encodeURIComponent(\`
            export const NextResponse = {
                json: (body, init = {}) => ({
                    status: init.status ?? 200,
                    json: async () => body
                })
            };
        \`), shortCircuit: true };
    }
    if (specifier === '@/lib/api-auth') {
        return { url: 'data:text/javascript,' + encodeURIComponent(\`
            export async function requireAuth() {
                const ctrl = globalThis.__analysisRouteMock;
                if (ctrl?.authResult?.error) {
                    const { NextResponse } = await import('next/server');
                    return {
                        authorized: false,
                        response: NextResponse.json(
                            { error: ctrl.authResult.error.message },
                            { status: ctrl.authResult.error.status }
                        )
                    };
                }
                const userObj = ctrl?.authResult?.user ?? { id: 'u1', role: 'ADMIN' };
                return {
                    authorized: true,
                    user: userObj,
                    auth: {
                        userId: userObj.id ?? 'u1',
                        role: userObj.role ?? 'ADMIN',
                    },
                    session: {
                        userId: userObj.id ?? 'u1',
                        role: userObj.role ?? 'ADMIN',
                        user: userObj
                    }
                };
            }
        \`), shortCircuit: true };
    }
    if (specifier === '@/lib/prisma') {
        return { url: 'data:text/javascript,' + encodeURIComponent(\`
            const makeProxy = (fn) => new Proxy({}, {
                get(_t, prop) {
                    return async (...args) => fn(String(prop), ...args);
                }
            });
            export const prisma = {
                investment: {
                    findUnique: async () => globalThis.__analysisRouteMock?.investment ?? null,
                    findFirst: async () => globalThis.__analysisRouteMock?.investment ?? null,
                    findMany: async () => globalThis.__analysisRouteMock?.investment ? [globalThis.__analysisRouteMock.investment] : [],
                    update: async ({ data }) => data,
                },
                activityType: {
                    findMany: async () => globalThis.__analysisRouteMock?.activityTypes ?? [],
                },
                dividendEvent: {
                    findMany: async () => globalThis.__analysisRouteMock?.dividendEvents ?? [],
                },
                marketDataCache: makeProxy(() => null),
            };
        \`), shortCircuit: true };
    }
    if (specifier === '@/lib/market-data') {
        return { url: 'data:text/javascript,' + encodeURIComponent(\`
            export const MarketDataService = {
                getHistoricalPrices: async () => globalThis.__analysisRouteMock?.historicalPrices ?? {},
                getMarketData: async () => globalThis.__analysisRouteMock?.marketData ?? null,
                getQuote: async () => globalThis.__analysisRouteMock?.marketData ?? null,
                getQuoteWithFallback: async () => globalThis.__analysisRouteMock?.marketData ?? null,
                getPrice: async () => globalThis.__analysisRouteMock?.marketData ?? null,
                getDailyHistory: async () => globalThis.__analysisRouteMock?.historicalPrices ?? {},
            };
        \`), shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
        const rel = specifier.slice(2);
        const resolved = resolveTsFile(path.join(ROOT_DIR, 'src', rel));
        if (resolved) {
            return { url: resolved, shortCircuit: true };
        }
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith(ROOT_URL)) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const resolved = resolveTsFile(path.resolve(parentDir, specifier));
        if (resolved) {
            return { url: resolved, shortCircuit: true };
        }
    }
    return nextResolve(specifier, context);
}
`;

register(`data:text/javascript,${encodeURIComponent(loaderCode)}`);

const { GET } = await import('./route.ts');

function setDefaultMock(overrides: Partial<MockControl> = {}) {
    g.__analysisRouteMock = {
        authResult: { user: { id: 'user-1', role: 'ADMIN' } },
        investment: null,
        activityTypes: [
            { name: 'BUY', behavior: 'ADD' },
            { name: 'SELL', behavior: 'REMOVE' },
            { name: 'DIVIDEND', behavior: 'DIVIDEND' },
            { name: 'DRIP', behavior: 'ADD' },
            { name: 'STOCK_SPLIT', behavior: 'SPLIT' },
            { name: 'SPLIT', behavior: 'SPLIT' },
            { name: 'TRANSFER_IN', behavior: 'ADD' },
            { name: 'TRANSFER_OUT', behavior: 'REMOVE' },
        ],
        historicalPrices: {},
        marketData: { price: 130, currency: 'USD', name: 'Apple Inc.' },
        dividendEvents: [],
        ...overrides,
    };
}

// Keep unused fs import referenced cleanly
void fs;

test('/api/analysis/[symbol] GET', async (t) => {
    await t.test('returns 401 when request is unauthenticated', async () => {
        setDefaultMock({
            authResult: { error: { status: 401, message: 'Unauthorized' } },
        });
        const req = new Request('http://localhost/api/analysis/AAPL');
        const res = await GET(req, { params: Promise.resolve({ symbol: 'AAPL' }) });
        assert.strictEqual(res.status, 401);
        const body = await res.json();
        assert.strictEqual(body.error, 'Unauthorized');
    });

    await t.test('computes and returns positionHistory with splits, multi-account transfers, and dividends alongside historical', async () => {
        setDefaultMock({
            historicalPrices: {
                '2024-02-01': 100,
                '2024-04-01': 110,
                '2024-06-10': 120,
                '2024-12-31': 130,
                '1Y': 100, // market-data snapshot shorthand should be ignored cleanly
            },
            marketData: { price: 130, currency: 'USD', name: 'Apple Inc.' },
            investment: {
                id: 'inv-1',
                symbol: 'AAPL',
                name: 'Apple Inc.',
                type: 'EQUITY',
                currency: 'USD',
                targetAllocation: null,
                activities: [
                    {
                        id: 'a1',
                        type: 'BUY',
                        date: new Date('2024-02-01T00:00:00.000Z'),
                        quantity: 5,
                        price: 1000,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                    {
                        id: 'a2',
                        type: 'BUY',
                        date: new Date('2024-02-01T00:00:00.000Z'),
                        quantity: 5,
                        price: 1000,
                        fee: 0,
                        accountId: 'acc-2',
                        platformId: 'p1',
                        account: { id: 'acc-2', name: 'RRSP' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                    {
                        id: 'a3',
                        type: 'STOCK_SPLIT',
                        date: new Date('2024-06-10T00:00:00.000Z'),
                        quantity: 10,
                        price: 0,
                        fee: 0,
                        accountId: null,
                        platformId: null,
                        account: null,
                        platform: null,
                    },
                    {
                        id: 'a4',
                        type: 'DIVIDEND',
                        date: new Date('2024-12-31T00:00:00.000Z'),
                        quantity: 100,
                        price: 1,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                ],
            },
        });

        const req = new Request('http://localhost/api/analysis/AAPL');
        const res = await GET(req, { params: Promise.resolve({ symbol: 'AAPL' }) });
        assert.strictEqual(res.status, 200);
        const body = await res.json();

        assert.strictEqual(body.symbol, 'AAPL');
        assert.ok(Array.isArray(body.positionHistory));
        assert.strictEqual(body.positionHistory.length, 4);

        const first = body.positionHistory[0];
        assert.strictEqual(first.date, '2024-02-01');
        assert.strictEqual(first.shares, 100);
        assert.strictEqual(first.marketValue, 10000);
        assert.strictEqual(first.totalPL, 0);

        const last = body.positionHistory[body.positionHistory.length - 1];
        assert.strictEqual(last.date, '2024-12-31');
        assert.strictEqual(last.shares, 100);
        assert.strictEqual(last.marketValue, 13000);
        assert.strictEqual(last.cumDividends, 100);
        // $13,000 + $100 dividend - $10,000 external inflow = $3,100
        assert.strictEqual(last.totalPL, 3100);
        for (const pt of body.positionHistory) {
            assert.ok(Number.isFinite(pt.marketValue));
            assert.ok(Number.isFinite(pt.totalPL));
        }
    });

    await t.test('returns empty positionHistory when investment has no activities', async () => {
        setDefaultMock({
            historicalPrices: {
                '2025-01-02': 100,
                '2025-01-03': 105,
            },
            marketData: { price: 105, currency: 'USD', name: 'Microsoft' },
            investment: {
                id: 'inv-2',
                symbol: 'MSFT',
                name: 'Microsoft',
                type: 'EQUITY',
                currency: 'USD',
                targetAllocation: null,
                activities: [],
            },
        });

        const req = new Request('http://localhost/api/analysis/MSFT');
        const res = await GET(req, { params: Promise.resolve({ symbol: 'MSFT' }) });
        assert.strictEqual(res.status, 200);
        const body = await res.json();
        assert.deepStrictEqual(body.positionHistory, []);
    });

    await t.test('safely ignores invalid or out-of-range activity dates without throwing RangeError', async () => {
        setDefaultMock({
            historicalPrices: {
                '2025-01-02': 100,
                '2025-01-03': 105,
            },
            marketData: { price: 105, currency: 'USD', name: 'Apple Inc.' },
            investment: {
                id: 'inv-3',
                symbol: 'AAPL',
                name: 'Apple Inc.',
                type: 'EQUITY',
                currency: 'USD',
                targetAllocation: null,
                activities: [
                    {
                        type: 'BUY',
                        date: new Date('invalid'),
                        quantity: 10,
                        price: 100,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                    {
                        type: 'BUY',
                        date: '2024-02-01Tinvalid',
                        quantity: 10,
                        price: 100,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                    {
                        type: 'BUY',
                        date: '2023-02-29',
                        quantity: 10,
                        price: 100,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                    {
                        type: 'BUY',
                        date: new Date(1e16),
                        quantity: 10,
                        price: 100,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                    {
                        type: 'BUY',
                        date: new Date('2025-01-02T12:00:00Z'),
                        quantity: 10,
                        price: 100,
                        fee: 0,
                        accountId: 'acc-1',
                        platformId: 'p1',
                        account: { id: 'acc-1', name: 'TFSA' },
                        platform: { id: 'p1', name: 'Questrade' },
                    },
                ],
            },
        });

        const req = new Request('http://localhost/api/analysis/AAPL');
        const res = await GET(req, { params: Promise.resolve({ symbol: 'AAPL' }) });
        assert.strictEqual(res.status, 200);
        const body = await res.json();
        assert.strictEqual(body.positionHistory.length, 2);
        assert.strictEqual(body.positionHistory[0].date, '2025-01-02');
        assert.strictEqual(body.positionHistory[1].marketValue, 1050);
    });
});
