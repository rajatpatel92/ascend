import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { buildActivityOwnerWhere, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'investments-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const symbol = searchParams.get('symbol');
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const ownerWhere = buildActivityOwnerWhere(scope);

        const where: Record<string, unknown> = symbol ? { symbol } : {};

        // Only return investments that have at least one activity accessible to the caller
        where.activities = {
            some: ownerWhere ? ownerWhere : {}
        };

        const investments = await prisma.investment.findMany({
            where,
            select: {
                symbol: true,
                name: true,
                type: true
            },
            distinct: ['symbol'],
            orderBy: {
                symbol: 'asc'
            }
        });

        return NextResponse.json(investments);

    } catch (error) {
        console.error('Error fetching investments:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
