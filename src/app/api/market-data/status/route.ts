import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/api-auth';
import { getMarketSyncStatus } from '@/lib/market-sync';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'market-data-status', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const status = await getMarketSyncStatus();
        return NextResponse.json(status);
    } catch (error) {
        console.error('Error fetching market sync status:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
