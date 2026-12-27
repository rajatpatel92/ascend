import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';

import { buildBehaviorMap } from '@/lib/activity-helpers';
import { buildActivityOwnerWhere, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { canonicalizeSymbolInput, computeSymbolHoldings } from '@/lib/symbol-holdings';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'holdings-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const canonicalSymbol = canonicalizeSymbolInput(searchParams.get('symbol'));
        const excludeActivityId = searchParams.get('excludeActivityId')?.trim() || undefined;

        if (!canonicalSymbol) {
            return NextResponse.json({ error: 'Symbol is required' }, { status: 400 });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const ownerWhere = buildActivityOwnerWhere(scope);

        // Fetch activities for the symbol (scoped to readable owners) and activity types
        const [activities, activityTypes] = await Promise.all([
            prisma.activity.findMany({
                where: {
                    investment: {
                        symbol: canonicalSymbol
                    },
                    ...(ownerWhere ? ownerWhere : {}),
                },
                select: {
                    id: true,
                    type: true,
                    date: true,
                    quantity: true,
                    accountId: true,
                    platformId: true,
                },
                orderBy: [
                    { date: 'asc' },
                    { createdAt: 'asc' },
                    { id: 'asc' }
                ]
            }),
            prisma.activityType.findMany(),
        ]);

        const behaviorMap = buildBehaviorMap(activityTypes);
        const holdings = computeSymbolHoldings(activities, behaviorMap, { excludeActivityId });

        return NextResponse.json({
            quantity: holdings.quantity,
            byAccount: holdings.byAccount,
            unassignedQuantity: holdings.unassignedQuantity,
        });

    } catch (error) {
        console.error('Error fetching holdings:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
