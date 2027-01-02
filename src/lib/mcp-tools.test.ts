import test from 'node:test';
import assert from 'node:assert/strict';
import { MCP_TOOL_CATALOG, McpToolError, executeMcpTool } from './mcp-tools.ts';

test('MCP_TOOL_CATALOG exposes all 10 analytical READ tools + 2 core READ + 1 WRITE tool', () => {
    const names = MCP_TOOL_CATALOG.map((t) => t.name);
    const expected = [
        'get_tax_lots',
        'scan_tax_loss_harvest_candidates',
        'check_wash_sale_window',
        'get_lookthrough_overlap',
        'audit_fwt_and_fee_drag',
        'simulate_rebalance_plan',
        'get_fx_return_attribution',
        'get_upcoming_vests_and_maturities',
        'run_fire_montecarlo',
        'generate_tax_summary',
        'get_holdings',
        'get_accounts',
        'add_activity',
    ];
    for (const e of expected) {
        assert.ok(names.includes(e), `Missing MCP tool: ${e}`);
    }
    assert.equal(MCP_TOOL_CATALOG.filter((t) => t.scope === 'WRITE').length, 1);
    assert.equal(MCP_TOOL_CATALOG.filter((t) => t.scope === 'READ').length, 12);
});

test('READ-scope API key is strictly blocked from invoking WRITE tool add_activity with -32003', async () => {
    await assert.rejects(
        () =>
            executeMcpTool(
                'add_activity',
                { symbol: 'VFV.TO', type: 'BUY', date: '2027-01-02', quantity: 10, price: 140, currency: 'CAD' },
                {
                    auth: { role: 'VIEWER', isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: null },
                    scope: { unrestricted: true, allowedOwnerIds: null, writableOwnerIds: new Set(), scopeKey: 'ALL|R' },
                    prismaClient: {},
                }
            ),
        (err: unknown) => err instanceof McpToolError && err.code === -32003
    );
});

test('scoped API key blocks out-of-scope ownerId with -32003 and executes run_fire_montecarlo cleanly', async () => {
    const scoped = {
        unrestricted: false,
        allowedOwnerIds: new Set(['owner-1']),
        writableOwnerIds: new Set<string>(),
        scopeKey: 'APIKEY:owner-1|W:',
    };
    await assert.rejects(
        () =>
            executeMcpTool(
                'get_tax_lots',
                { ownerId: 'owner-2' },
                {
                    auth: { role: 'VIEWER', isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: ['owner-1'] },
                    scope: scoped,
                    prismaClient: {},
                }
            ),
        (err: unknown) => err instanceof McpToolError && err.code === -32003
    );

    const mc = (await executeMcpTool(
        'run_fire_montecarlo',
        { startingBalance: 1_000_000, monthlySpend: 4500, paths: 200 },
        {
            auth: { role: 'VIEWER', isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: ['owner-1'] },
            scope: scoped,
            prismaClient: {},
        }
    )) as { pathsRun: number; successRatePct: number };
    assert.equal(mc.pathsRun, 200);
    assert.ok(mc.successRatePct >= 0 && mc.successRatePct <= 100);
});

test('add_activity blocks restricted WRITE keys omitting accountId and rejects disallowed activity types', async () => {
    const scopedWrite = {
        unrestricted: false,
        allowedOwnerIds: new Set(['owner-1']),
        writableOwnerIds: new Set(['owner-1']),
        scopeKey: 'APIKEY:owner-1|W:owner-1',
    };
    await assert.rejects(
        () =>
            executeMcpTool(
                'add_activity',
                { symbol: 'VFV.TO', type: 'BUY', date: '2027-01-02', quantity: 5, price: 140, currency: 'CAD' },
                {
                    auth: { role: 'ADMIN', isApiKey: true, apiKeyScope: 'WRITE', apiKeyOwnerIds: ['owner-1'] },
                    scope: scopedWrite,
                    prismaClient: {},
                }
            ),
        (err: unknown) => err instanceof McpToolError && err.code === -32003
    );

    await assert.rejects(
        () =>
            executeMcpTool(
                'add_activity',
                { symbol: 'VFV.TO', type: 'DELETE_ALL', date: '2027-01-02', quantity: 5, price: 140, currency: 'CAD', accountId: 'acc-1' },
                {
                    auth: { role: 'ADMIN', isApiKey: true, apiKeyScope: 'WRITE', apiKeyOwnerIds: ['owner-1'] },
                    scope: scopedWrite,
                    prismaClient: {},
                }
            ),
        (err: unknown) => err instanceof McpToolError && err.code === -32602
    );
});

test('get_upcoming_vests_and_maturities filters strictly to allowedOwnerIds and fails closed on empty owner list', async () => {
    let seenGrantWhere: Record<string, unknown> | null = null;
    const mockPrisma = {
        account: {
            findMany: async () => [{ id: 'acc-1', ownerships: [{ ownerId: 'owner-1', ownershipPercent: 100 }] }],
        },
        equityGrant: {
            findMany: async ({ where }: { where: Record<string, unknown> }) => {
                seenGrantWhere = where;
                return [];
            },
        },
        fixedIncomeInstrument: { findMany: async () => [] },
        optionContract: { findMany: async () => [] },
        targetAllocation: { findMany: async () => [] },
        activity: { findMany: async () => [] },
        marketDataCache: { findMany: async () => [] },
    };

    await executeMcpTool(
        'get_upcoming_vests_and_maturities',
        {},
        {
            auth: { role: 'VIEWER', isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: ['owner-1'] },
            scope: {
                unrestricted: false,
                allowedOwnerIds: new Set(['owner-1']),
                writableOwnerIds: new Set(),
                scopeKey: 'APIKEY:owner-1|W:',
            },
            prismaClient: mockPrisma,
        }
    );
    assert.deepEqual(seenGrantWhere, { ownerId: { in: ['owner-1'] } });

    const emptyRes = (await executeMcpTool(
        'get_upcoming_vests_and_maturities',
        {},
        {
            auth: { role: 'VIEWER', isApiKey: true, apiKeyScope: 'READ', apiKeyOwnerIds: [] },
            scope: {
                unrestricted: false,
                allowedOwnerIds: new Set(),
                writableOwnerIds: new Set(),
                scopeKey: 'OWNER:NONE',
            },
            prismaClient: mockPrisma,
        }
    )) as { openGrantCount: number; upcomingVests: unknown[] };
    assert.equal(emptyRes.openGrantCount, 0);
    assert.equal(emptyRes.upcomingVests.length, 0);
});

