
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { PortfolioAnalytics } from '@/lib/portfolio-analytics';
import { requireAuth } from '@/lib/api-auth';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(req, 'analytics-benchmark', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            timeRange?: string;
            benchmarkSymbol?: string;
            filters?: Record<string, unknown> | null;
            currency?: unknown;
        }>(req, 64 * 1024);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const { timeRange, benchmarkSymbol, filters, currency } = body;
        const targetCurrency = typeof currency === 'string' && currency.trim() ? currency : 'CAD';

        // Build Filter Query
        const whereClause: Record<string, unknown> = {
            investment: { not: undefined } // Ensure linked investment
        };

        if (filters !== undefined && filters !== null) {
            if (typeof filters !== 'object' || Array.isArray(filters)) {
                return NextResponse.json({ error: 'Invalid filters object' }, { status: 400 });
            }
            const parseStringArray = (val: unknown): string[] | null => {
                if (val === undefined || val === null) return [];
                if (!Array.isArray(val) || val.length > 200) return null;
                if (!val.every((entry) => typeof entry === 'string' && entry.trim() && entry.length <= 128)) {
                    return null;
                }
                return val as string[];
            };
            const accountIds = parseStringArray(filters.accountIds);
            const accountTypes = parseStringArray(filters.accountTypes);
            const investmentTypes = parseStringArray(filters.investmentTypes);
            if (!accountIds || !accountTypes || !investmentTypes) {
                return NextResponse.json({ error: 'Invalid filter array' }, { status: 400 });
            }
            if (accountIds.length > 0) {
                whereClause.accountId = { in: accountIds };
            }
            if (accountTypes.length > 0) {
                whereClause.account = { type: { in: accountTypes } };
            }
            if (investmentTypes.length > 0) {
                whereClause.investment = {
                    type: { in: investmentTypes }
                };
            }
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            const ownerAccountFilter = {
                ownerships: {
                    some: {
                        ownerId: { in: Array.from(scope.allowedOwnerIds || []) },
                        ownershipPercent: { gt: 0 },
                    },
                },
            };
            whereClause.account = whereClause.account && typeof whereClause.account === 'object'
                ? { ...(whereClause.account as Record<string, unknown>), ...ownerAccountFilter }
                : ownerAccountFilter;
        }

        // Determine Start Date using UTC midnight so ISO date partitioning stays exact
        const now = new Date();
        let startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        if (timeRange === 'ALL') {
            const firstActivity = await prisma.activity.findFirst({
                where: whereClause,
                orderBy: { date: 'asc' },
                select: { date: true }
            });
            if (firstActivity) {
                const d = new Date(firstActivity.date);
                startDate = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
            } else {
                startDate.setUTCFullYear(startDate.getUTCFullYear() - 1); // Default if no data
            }
        } else {
            switch (timeRange) {
                case '1M': startDate.setUTCMonth(startDate.getUTCMonth() - 1); break;
                case '6M': startDate.setUTCMonth(startDate.getUTCMonth() - 6); break;
                case 'YTD': startDate.setUTCMonth(0, 1); break;
                case '1Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 1); break;
                case '2Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 2); break;
                case '3Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 3); break;
                case '5Y': startDate.setUTCFullYear(startDate.getUTCFullYear() - 5); break;
                default: startDate.setUTCFullYear(startDate.getUTCFullYear() - 1);
            }
        }

        // Fetch Activities
        const activities = await prisma.activity.findMany({
            where: whereClause,
            include: {
                investment: true,
                account: true
            },
            orderBy: { date: 'asc' }
        });

        const formattedActivities = activities.map((a) => ({
            ...a,
            investment: a.investment
                ? { ...a.investment, currency: a.investment.currencyCode }
                : a.investment
        }));

        // Run Calculation
        const result = await PortfolioAnalytics.calculateComparisonHistory(
            formattedActivities as Parameters<typeof PortfolioAnalytics.calculateComparisonHistory>[0],
            benchmarkSymbol || '^GSPC',
            startDate,
            targetCurrency
        );

        return NextResponse.json(result);

    } catch (error) {
        console.error('Benchmark Analytics Error', error);
        return NextResponse.json({ error: 'Failed to calculate analytics' }, { status: 500 });
    }
}
