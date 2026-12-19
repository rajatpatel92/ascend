import { NextResponse } from 'next/server';
import { MarketDataService } from '@/lib/market-data';
import { auth } from '@/auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const session = await auth();
    if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = checkDemoRateLimit(request, 'market-intraday', 60, 60_000);
    if (rateLimited) return rateLimited;

    const { searchParams } = new URL(request.url);
    const symbol = searchParams.get('symbol');

    if (!symbol) {
        return NextResponse.json({ error: 'Symbol is required' }, { status: 400 });
    }

    try {
        const data = await MarketDataService.getIntradayPrices(symbol);
        return NextResponse.json(data);
    } catch (error) {
        console.error('Error in intraday API:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
