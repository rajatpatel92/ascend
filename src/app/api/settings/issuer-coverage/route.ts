import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import {
    ISSUER_ADAPTER_METADATA,
    REGISTERED_ISSUER_ADAPTERS,
} from '@/lib/issuers';

export const dynamic = 'force-dynamic';

function isFundAsset(symbol: string, type: string | null | undefined): boolean {
    const upperSym = symbol.toUpperCase();
    const upperType = String(type || '').toUpperCase();
    if (upperSym.endsWith('.AMFI') || upperSym.endsWith('.ULIP')) return true;
    return /ETF|FUND|MUTUAL|INDEX|TRUST|BOND/.test(upperType);
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'issuer-coverage', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const investments = await prisma.investment.findMany({
            select: {
                symbol: true,
                name: true,
                type: true,
                currencyCode: true,
            },
            orderBy: { symbol: 'asc' },
        });

        const fundInvestments = investments.filter((inv) => isFundAsset(inv.symbol, inv.type));
        const fundSymbols = fundInvestments.map((inv) => inv.symbol.toUpperCase());

        const cacheRows =
            fundSymbols.length > 0
                ? await prisma.marketDataCache.findMany({
                      where: { symbol: { in: fundSymbols } },
                      select: {
                          symbol: true,
                          countryAllocations: true,
                          sectorAllocations: true,
                          topHoldings: true,
                      },
                  })
                : [];

        const cacheBySymbol = new Map(cacheRows.map((r) => [r.symbol.toUpperCase(), r]));
        const matchedCountByAdapter = new Map<string, number>();
        const uncoveredFunds: Array<{ symbol: string; name: string; type: string }> = [];
        let coveredFundCount = 0;

        for (const inv of fundInvestments) {
            const sym = inv.symbol.toUpperCase();
            const ctx = {
                symbol: sym,
                fundName: inv.name,
                quoteType: inv.type,
                currency: inv.currencyCode,
            };
            const matchedAdapter = REGISTERED_ISSUER_ADAPTERS.find((a) => a.canHandle(ctx));
            const cached = cacheBySymbol.get(sym);
            const hasCachedLookThrough =
                (Array.isArray(cached?.countryAllocations) && cached.countryAllocations.length > 0) ||
                (Array.isArray(cached?.topHoldings) && cached.topHoldings.length > 0);

            if (matchedAdapter) {
                matchedCountByAdapter.set(
                    matchedAdapter.id,
                    (matchedCountByAdapter.get(matchedAdapter.id) || 0) + 1
                );
            }

            if (matchedAdapter || hasCachedLookThrough) {
                coveredFundCount += 1;
            } else {
                uncoveredFunds.push({
                    symbol: sym,
                    name: inv.name || sym,
                    type: inv.type || 'FUND',
                });
            }
        }

        const adapters = ISSUER_ADAPTER_METADATA.map((meta) => ({
            ...meta,
            matchedFundCount: matchedCountByAdapter.get(meta.id) || 0,
        }));

        const heldFundCount = fundInvestments.length;
        const coveragePct =
            heldFundCount > 0 ? Math.round((coveredFundCount / heldFundCount) * 100) : 100;

        return NextResponse.json({
            totalAdapters: REGISTERED_ISSUER_ADAPTERS.length,
            heldFundCount,
            coveredFundCount,
            coveragePct,
            adapters,
            uncoveredFunds,
        });
    } catch (error) {
        console.error('Issuer Coverage API Error:', error);
        return NextResponse.json({ error: 'Failed to inspect issuer coverage.' }, { status: 500 });
    }
}
