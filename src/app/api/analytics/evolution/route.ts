import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { PortfolioAnalytics } from '@/lib/portfolio-analytics';
import { buildActivityOwnerWhere, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

const MAX_FILTER_ITEMS = 200;

function parseStringArrayFilter(value: unknown, fieldName: string): { ok: true; items: string[] } | { ok: false; error: string } {
    if (value === undefined || value === null) {
        return { ok: true, items: [] };
    }
    if (!Array.isArray(value) || value.length > MAX_FILTER_ITEMS) {
        return { ok: false, error: `Invalid filter '${fieldName}': expected an array` };
    }
    const items: string[] = [];
    for (const entry of value) {
        if (typeof entry !== 'string' || !entry.trim() || entry.length > 128) {
            return { ok: false, error: `Invalid filter '${fieldName}': entries must be non-empty strings` };
        }
        items.push(entry);
    }
    return { ok: true, items };
}

function finiteOrZero(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export async function POST(req: Request) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(req, 'analytics-evolution', 60, 60_000);
    if (rateLimited) return rateLimited;

    let body: unknown;
    try {
        const bounded = await readDemoBoundedJson(req, 64 * 1024);
        if (!bounded.ok) return bounded.response;
        body = bounded.data;
    } catch {
        return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }

    const rawBody = body as Record<string, unknown>;
    const rawMode = rawBody.mode;
    if (rawMode !== undefined && rawMode !== null && rawMode !== 'flows' && rawMode !== 'evolution') {
        return NextResponse.json({ error: "Invalid mode: expected 'flows' or 'evolution'" }, { status: 400 });
    }
    const mode = typeof rawMode === 'string' ? rawMode : undefined;

    let targetCurrency = 'CAD';
    if (rawBody.currency !== undefined && rawBody.currency !== null && rawBody.currency !== '') {
        if (typeof rawBody.currency !== 'string') {
            return NextResponse.json({ error: 'Invalid currency code' }, { status: 400 });
        }
        const normalizedCurrency = rawBody.currency.trim().toUpperCase();
        if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
            return NextResponse.json({ error: 'Invalid currency code: expected 3-letter ISO code' }, { status: 400 });
        }
        targetCurrency = normalizedCurrency;
    }

    const rawFilters = rawBody.filters;
    if (rawFilters !== undefined && rawFilters !== null && (typeof rawFilters !== 'object' || Array.isArray(rawFilters))) {
        return NextResponse.json({ error: 'Invalid filters object' }, { status: 400 });
    }
    const filterObj = (rawFilters || {}) as Record<string, unknown>;

    const accountIdsRes = parseStringArrayFilter(filterObj.accountIds, 'accountIds');
    if (!accountIdsRes.ok) return NextResponse.json({ error: accountIdsRes.error }, { status: 400 });

    const assetClassesRes = parseStringArrayFilter(filterObj.assetClasses, 'assetClasses');
    if (!assetClassesRes.ok) return NextResponse.json({ error: assetClassesRes.error }, { status: 400 });

    const accountTypesRes = parseStringArrayFilter(filterObj.accountTypes, 'accountTypes');
    if (!accountTypesRes.ok) return NextResponse.json({ error: accountTypesRes.error }, { status: 400 });

    const accountNamesRes = parseStringArrayFilter(filterObj.accountNames, 'accountNames');
    if (!accountNamesRes.ok) return NextResponse.json({ error: accountNamesRes.error }, { status: 400 });

    const assetsRes = parseStringArrayFilter(filterObj.assets, 'assets');
    if (!assetsRes.ok) return NextResponse.json({ error: assetsRes.error }, { status: 400 });

    const validatedFilters = {
        accountIds: accountIdsRes.items,
        assetClasses: assetClassesRes.items,
        accountTypes: accountTypesRes.items,
        accountNames: accountNamesRes.items,
        assets: assetsRes.items,
    };

    try {
        // Build base query
        const where: Record<string, unknown> = {};

        if (validatedFilters.accountIds.length > 0) {
            where.accountId = { in: validatedFilters.accountIds };
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const ownerWhere = buildActivityOwnerWhere(scope);
        if (ownerWhere) {
            Object.assign(where, ownerWhere);
        }

        const activities = await prisma.activity.findMany({
            where,
            include: {
                investment: true,
                account: true
            },
            orderBy: { date: 'asc' }
        });

        // 2. Apply granular filters
        // # Reason: Match /api/portfolio and /api/portfolio/history by retaining unassigned
        // activities unless an account-level filter is explicitly applied.
        const filteredActivities = activities.filter(
            (a): a is typeof a & { investment: NonNullable<typeof a.investment> } => {
                if (!a.investment || a.investmentId === null) return false;
                if (validatedFilters.assetClasses.length > 0) {
                    if (!validatedFilters.assetClasses.includes(a.investment.type)) return false;
                }
                if (validatedFilters.accountTypes.length > 0) {
                    if (!a.account || !validatedFilters.accountTypes.includes(a.account.type)) return false;
                }
                if (validatedFilters.accountNames.length > 0) {
                    if (!a.account || !validatedFilters.accountNames.includes(a.account.name)) return false;
                }
                if (validatedFilters.assets.length > 0) {
                    if (!validatedFilters.assets.includes(a.investment.symbol)) return false;
                }
                return true;
            }
        ).map(a => ({
            ...a,
            investment: {
                ...a.investment,
                currency: a.investment.currencyCode
            }
        }));

        console.log(`[Evolution API] Total Activities: ${activities.length}`);
        console.log(`[Evolution API] Filtered Activities: ${filteredActivities.length}`);

        const response: Record<string, unknown> = {};

        // Mode Handling
        // 'flows': Contributions and Dividends (Fast)
        // 'evolution': Portfolio Value History (Slow)

        if (!mode || mode === 'flows') {
            const { contributions, dividends } = await PortfolioAnalytics.calculateFlows(
                filteredActivities,
                targetCurrency
            );
            response.contributions = contributions;
            response.dividends = dividends;
        }

        if (!mode || mode === 'evolution') {
            const startDate = new Date();
            // Determine start date based on Range or Data
            if (filteredActivities.length > 0) {
                startDate.setTime(new Date(filteredActivities[0].date).getTime());
            } else {
                startDate.setFullYear(startDate.getFullYear() - 1);
            }

            const { portfolio } = await PortfolioAnalytics.calculateComparisonHistory(
                filteredActivities,
                '^GSPC', // Dummy
                startDate, // Calc from inception (or first activity) for accuracy
                targetCurrency,
                { skipBenchmark: true }
            );

            // Map to HistoryPoint format with finite numeric sanitization
            let cumulativeInvested = 0;
            const evolutionWithInvested = portfolio.map(p => {
                cumulativeInvested += finiteOrZero(p.netFlow);
                return {
                    date: p.date,
                    value: finiteOrZero(p.marketValue),
                    invested: finiteOrZero(cumulativeInvested),
                    nav: finiteOrZero(p.nav),
                    dividend: finiteOrZero(p.dividend),
                    unreinvestedDividend: finiteOrZero(p.unreinvestedDividends)
                };
            });
            response.evolution = evolutionWithInvested;
        }

        return NextResponse.json(response);

    } catch (error) {
        console.error('Evolution API Error:', error);
        return new NextResponse('Internal Server Error', { status: 500 });
    }
}
