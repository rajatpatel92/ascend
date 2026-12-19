import { NextResponse } from 'next/server';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { auth } from '@/auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'market-data', 60, 60_000);
    if (rateLimited) return rateLimited;

    const { searchParams } = new URL(request.url);
    const symbol = searchParams.get('symbol');

    if (!symbol) {
        return NextResponse.json({ error: 'Symbol parameter is required' }, { status: 400 });
    }

    const data = await MarketDataService.getPrice(symbol);

    if (!data) {
        return NextResponse.json({ error: 'Symbol not found' }, { status: 404 });
    }

    return NextResponse.json(data);
}
