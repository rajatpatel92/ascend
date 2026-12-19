import { NextResponse } from 'next/server';
import { MarketDataService } from '@/lib/market-data';
import { auth } from '@/auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export async function GET(request: Request) {
    const session = await auth();
    if (!session) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = checkDemoRateLimit(request, 'search', 60, 60_000);
    if (rateLimited) return rateLimited;

    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');

    if (!query) {
        return NextResponse.json({ error: 'Query parameter "q" is required' }, { status: 400 });
    }

    const results = await MarketDataService.searchSymbols(query.slice(0, 64));
    return NextResponse.json(results);
}
