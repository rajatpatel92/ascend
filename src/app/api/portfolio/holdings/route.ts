import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { getCacheVersions } from '@/lib/cache-invalidation';
import { sanitizeStoredHoldings } from '@/lib/issuers/holdings';
import type { UnderlyingHoldingEntry } from '@/lib/issuers/types';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

interface HoldingsCacheEntry {
    timestamp: number;
    data: {
        holdingsBySymbol: Record<string, UnderlyingHoldingEntry[]>;
        marketDataVersion: number;
    };
}

const HOLDINGS_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_HOLDINGS_CACHE_ENTRIES = 8;

function getHoldingsCache(): Map<string, HoldingsCacheEntry> {
    const g = globalThis as typeof globalThis & {
        _portfolioHoldingsCache?: Map<string, HoldingsCacheEntry>;
    };
    if (!g._portfolioHoldingsCache) {
        g._portfolioHoldingsCache = new Map<string, HoldingsCacheEntry>();
    }
    return g._portfolioHoldingsCache;
}

/**
 * Lightweight endpoint serving cached ETF/fund underlying `topHoldings` keyed by symbol.
 * Decoupled from `/api/portfolio` so initial Allocation page loads do not block on ~5MB+ JSON payloads.
 */
export async function GET(request: NextRequest) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'portfolio-holdings-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawSymbols = (searchParams.get('symbols') || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        const uniqueSymbols = Array.from(new Set(rawSymbols)).sort();

        const { marketDataVersion, portfolioMutationVersion } = getCacheVersions();
        const cacheKey = `${uniqueSymbols.join(',')}|v${marketDataVersion}_${portfolioMutationVersion}`;
        const cache = getHoldingsCache();
        const cached = cache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < HOLDINGS_CACHE_TTL_MS) {
            return NextResponse.json(cached.data);
        }

        const rows = await prisma.marketDataCache.findMany({
            where: uniqueSymbols.length > 0 ? { symbol: { in: uniqueSymbols } } : undefined,
            select: {
                symbol: true,
                topHoldings: true,
            },
        });

        const holdingsBySymbol: Record<string, UnderlyingHoldingEntry[]> = {};
        for (const row of rows || []) {
            if (!row?.symbol || !Array.isArray(row.topHoldings) || row.topHoldings.length === 0) {
                continue;
            }
            const sanitized = sanitizeStoredHoldings(row.topHoldings);
            if (sanitized.length > 0) {
                holdingsBySymbol[row.symbol] = sanitized;
            }
        }

        const payload = {
            holdingsBySymbol,
            marketDataVersion,
        };

        if (cache.size >= MAX_HOLDINGS_CACHE_ENTRIES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey) cache.delete(oldestKey);
        }
        cache.set(cacheKey, { timestamp: Date.now(), data: payload });

        return NextResponse.json(payload);
    } catch (error) {
        console.error('Error loading portfolio underlying holdings:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
