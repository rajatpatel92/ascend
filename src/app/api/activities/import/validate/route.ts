import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import Papa from 'papaparse';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import {
    buildAccountOwnerWhere,
    buildActivityOwnerWhere,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import { isSplitActivityType } from '@/lib/activity-helpers';
import { validateImportRows, type ExistingSymbolActivityHint } from '@/lib/activity-import';
import {
    DEMO_ENTITY_LIMITS,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export async function POST(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'activities-import-validate', 10, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ csvContent?: unknown }>(req, 128 * 1024);
        if (!bounded.ok) return bounded.response;
        const { csvContent } = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (!csvContent || typeof csvContent !== 'string') {
            return NextResponse.json({ error: 'No CSV content provided' }, { status: 400 });
        }

        const demo = isDemoMode();
        const maxRows = demo
            ? DEMO_ENTITY_LIMITS.maxImportRowsDemo
            : DEMO_ENTITY_LIMITS.maxImportRowsProd;

        if (demo && csvContent.length > 65_536) {
            return NextResponse.json(
                { error: 'Demo mode limits CSV imports to 64 KB per request.' },
                { status: 400 }
            );
        }

        // Parse CSV (bounded preview avoids materializing huge payloads in memory)
        const parseResult = Papa.parse(csvContent, {
            header: true,
            skipEmptyLines: true,
            preview: maxRows + 1,
            transformHeader: (h) => h.trim() // Handle potential whitespace in headers
        });

        if (parseResult.errors.length > 0) {
            return NextResponse.json({
                valid: false,
                errors: parseResult.errors.map(e => ({ row: e.row, message: e.message }))
            }, { status: 400 });
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows = parseResult.data as any[];
        if (rows.length > maxRows) {
            return NextResponse.json(
                { error: `CSV import exceeds maximum of ${maxRows} rows per request.` },
                { status: 400 }
            );
        }

        // Validate Symbols
        const uniqueSymbols = Array.from(new Set(rows.map(r => r.Symbol?.toString().trim()).filter(s => s)));
        if (isDemoMode() && uniqueSymbols.length > DEMO_ENTITY_LIMITS.maxImportSymbolsDemo) {
            return NextResponse.json(
                { error: `Demo mode limits CSV imports to ${DEMO_ENTITY_LIMITS.maxImportSymbolsDemo} unique symbols per request.` },
                { status: 400 }
            );
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const accountWhere = buildAccountOwnerWhere(scope);
        const activityWhere = buildActivityOwnerWhere(scope);

        // Fetch reference data for validation in parallel (scoped to accessible accounts)
        const [accounts, platforms] = await Promise.all([
            prisma.account.findMany(accountWhere ? { where: accountWhere } : undefined),
            prisma.platform.findMany()
        ]);

        const invalidSymbols = new Set<string>();

        await Promise.all(uniqueSymbols.map(async (symbol) => {
            const data = await MarketDataService.getPrice(symbol);
            if (!data) {
                invalidSymbols.add(symbol);
            }
        }));

        // If any split rows omit Platform, fetch existing symbol activities to aid account disambiguation
        const unplatformedSplitSymbols = Array.from(new Set(
            rows
                .filter(r => isSplitActivityType(r?.Type) && (!r?.Platform || String(r.Platform).trim() === ''))
                .map(r => r?.Symbol?.toString().trim())
                .filter((s): s is string => Boolean(s))
        ));

        let existingSymbolActivities: ExistingSymbolActivityHint[] = [];
        if (unplatformedSplitSymbols.length > 0) {
            const existing = await prisma.activity.findMany({
                where: {
                    investment: { symbol: { in: unplatformedSplitSymbols } },
                    accountId: { not: null },
                    ...(activityWhere ? activityWhere : {}),
                },
                select: {
                    accountId: true,
                    date: true,
                    investment: { select: { symbol: true } }
                }
            });
            existingSymbolActivities = existing
                .filter((a): a is typeof a & { investment: NonNullable<typeof a.investment> } => Boolean(a.investment))
                .map(a => ({
                    symbol: a.investment.symbol,
                    accountId: a.accountId,
                    date: a.date
                }));
        }

        const result = validateImportRows({
            rows,
            accounts,
            platforms,
            invalidSymbols,
            existingSymbolActivities
        });

        return NextResponse.json(result);

    } catch (error) {
        console.error('Validation error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
