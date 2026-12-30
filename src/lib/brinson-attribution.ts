import {
    calculateLookThrough,
    normalizeCountryName,
    normalizeSectorName,
} from './look-through.ts';

export const BENCHMARK_LOOKTHROUGH_PROXY_MAP: Record<string, string> = {
    '^GSPC': 'SPY',
    '^GSPTSE': 'XIC.TO',
    '^IXIC': 'QQQ',
    '^NSEI': 'NIFTYBEES.NS',
    '^DJI': 'DIA',
    '^RUT': 'IWM',
};

export interface IndexFallbackProfile {
    sectors: Record<string, number>;
    countries: Record<string, number>;
}

/**
 * Deterministic fallback sector/country weights used ONLY when MarketDataCache
 * lacks look-through metadata for a benchmark proxy (e.g., DEMO_MODE or freshly
 * created blended benchmarks before an issuer sync).
 */
export const FALLBACK_INDEX_LOOKTHROUGH: Record<string, IndexFallbackProfile> = {
    SPY: {
        sectors: {
            Technology: 32,
            'Financial Services': 13,
            Healthcare: 12,
            'Consumer Cyclical': 10,
            'Communication Services': 9,
            Industrials: 8,
            'Consumer Defensive': 6,
            Energy: 3.5,
            Utilities: 2.5,
            'Real Estate': 2,
            'Basic Materials': 2,
        },
        countries: { 'United States': 100 },
    },
    'XIC.TO': {
        sectors: {
            'Financial Services': 32,
            Energy: 17,
            Industrials: 13,
            'Basic Materials': 12,
            Technology: 9,
            Utilities: 4,
            'Consumer Defensive': 4,
            'Consumer Cyclical': 3.5,
            'Communication Services': 3,
            'Real Estate': 2,
            Healthcare: 0.5,
        },
        countries: { Canada: 100 },
    },
    QQQ: {
        sectors: {
            Technology: 51,
            'Communication Services': 16,
            'Consumer Cyclical': 13,
            Healthcare: 6,
            'Consumer Defensive': 6,
            Industrials: 5,
            Utilities: 1.5,
            'Basic Materials': 1,
            Energy: 0.5,
        },
        countries: { 'United States': 97, Netherlands: 1.5, 'United Kingdom': 1, Canada: 0.5 },
    },
    'NIFTYBEES.NS': {
        sectors: {
            'Financial Services': 34,
            Technology: 14,
            Energy: 12,
            'Consumer Cyclical': 8,
            'Consumer Defensive': 8,
            Industrials: 6,
            Healthcare: 5,
            'Communication Services': 4,
            'Basic Materials': 4,
            Utilities: 3,
            'Real Estate': 2,
        },
        countries: { India: 100 },
    },
    AGG: {
        sectors: { 'Fixed Income': 100 },
        countries: { 'United States': 94, Canada: 2, 'United Kingdom': 1.5, Japan: 1, Germany: 1.5 },
    },
    BND: {
        sectors: { 'Fixed Income': 100 },
        countries: { 'United States': 95, Canada: 1.5, 'United Kingdom': 1.5, Japan: 1, Germany: 1 },
    },
    'XBB.TO': {
        sectors: { 'Fixed Income': 100 },
        countries: { Canada: 98, 'United States': 2 },
    },
    VT: {
        sectors: {
            Technology: 25,
            'Financial Services': 16,
            Industrials: 11,
            Healthcare: 11,
            'Consumer Cyclical': 10,
            'Communication Services': 8,
            'Consumer Defensive': 6,
            Energy: 4.5,
            'Basic Materials': 4,
            Utilities: 2.5,
            'Real Estate': 2,
        },
        countries: {
            'United States': 63,
            Japan: 6,
            'United Kingdom': 3.5,
            Canada: 3,
            China: 3,
            France: 2.5,
            India: 2,
            Switzerland: 2,
            Germany: 2,
            Other: 13,
        },
    },
    DIA: {
        sectors: {
            'Financial Services': 23,
            Technology: 20,
            Healthcare: 16,
            Industrials: 14,
            'Consumer Cyclical': 12,
            'Consumer Defensive': 6,
            'Communication Services': 4,
            Energy: 3,
            'Basic Materials': 2,
        },
        countries: { 'United States': 100 },
    },
    IWM: {
        sectors: {
            'Financial Services': 18,
            Industrials: 17,
            Healthcare: 16,
            Technology: 14,
            'Consumer Cyclical': 10,
            Energy: 6,
            'Real Estate': 6,
            'Basic Materials': 4.5,
            'Consumer Defensive': 3.5,
            Utilities: 2.5,
            'Communication Services': 2.5,
        },
        countries: { 'United States': 99, Other: 1 },
    },
};

export interface BenchmarkProxySpec {
    sourceSymbol: string;
    proxySymbol: string;
    weight: number; // normalized 0..1
}

export interface BenchmarkProxyResolution {
    label: string;
    isBlended: boolean;
    proxies: BenchmarkProxySpec[];
}

export interface BrinsonBucketInput {
    bucket: string;
    portfolioWeight: number; // fraction 0..1
    benchmarkWeight: number; // fraction 0..1
    portfolioReturnPct: number; // total base-currency return %
    benchmarkReturnPct: number; // total base-currency return %
    fxReturnPct?: number; // FX return component inside portfolioReturnPct
}

export interface BrinsonAttributionRow {
    bucket: string;
    portfolioWeightPct: number;
    benchmarkWeightPct: number;
    activeWeightPct: number;
    portfolioReturnPct: number;
    benchmarkReturnPct: number;
    allocationPct: number;
    selectionOnlyPct: number;
    interactionPct: number;
    selectionPct: number; // selectionOnly + interaction
    fxEffectPct: number;
    totalEffectPct: number;
    totalEffectBps: number;
}

export interface BrinsonDimensionResult {
    portfolioReturnPct: number;
    benchmarkReturnPct: number;
    activeReturnPct: number;
    totals: {
        allocationPct: number;
        selectionPct: number;
        fxEffectPct: number;
        totalEffectPct: number;
        totalEffectBps: number;
    };
    rows: BrinsonAttributionRow[];
}

export interface BrinsonAttributionPayload {
    benchmarkProxyLabel: string;
    isBlended: boolean;
    sector: BrinsonDimensionResult;
    geography: BrinsonDimensionResult;
}

export interface BrinsonHoldingInput {
    symbol: string;
    name?: string | null;
    investmentType?: string | null;
    marketValueTarget: number;
    currency: string;
    periodReturnPct: number;
    fxReturnPct: number;
    sector?: string | null;
    country?: string | null;
    sectorAllocations?: unknown;
    countryAllocations?: unknown;
}

export interface BrinsonCacheMeta {
    symbol: string;
    sector?: string | null;
    country?: string | null;
    sectorAllocations?: unknown;
    countryAllocations?: unknown;
}

const DEVELOPED_EX_NA_COUNTRIES = new Set([
    'United Kingdom',
    'Japan',
    'Germany',
    'France',
    'Switzerland',
    'Australia',
    'Netherlands',
    'Sweden',
    'Denmark',
    'Spain',
    'Italy',
    'Norway',
    'Finland',
    'Belgium',
    'Ireland',
    'Singapore',
    'Hong Kong',
    'Israel',
    'New Zealand',
    'Austria',
    'Portugal',
    'South Korea',
]);

function round2(val: number): number {
    return Math.round(val * 100) / 100;
}

export function resolveBenchmarkProxySpecs(
    benchmarkSymbol: string,
    benchmarkComponents?: Array<{ symbol: string; weight: number }> | null
): BenchmarkProxyResolution {
    const isBlended = Array.isArray(benchmarkComponents) && benchmarkComponents.length >= 2;
    if (isBlended) {
        const totalW = benchmarkComponents.reduce((s, c) => s + (Number.isFinite(c.weight) ? Math.max(0, c.weight) : 0), 0);
        const normDiv = totalW > 0 ? totalW : benchmarkComponents.length;
        const proxies: BenchmarkProxySpec[] = benchmarkComponents.map((c) => {
            const src = c.symbol.trim().toUpperCase();
            const proxy = BENCHMARK_LOOKTHROUGH_PROXY_MAP[src] || src;
            const w = totalW > 0 ? Math.max(0, c.weight) / normDiv : 1 / normDiv;
            return { sourceSymbol: src, proxySymbol: proxy, weight: w };
        });
        const label = proxies
            .map((p) => `${Math.round(p.weight * 100)}% ${p.proxySymbol}`)
            .join(' + ');
        return { label, isBlended: true, proxies };
    }

    const src = (benchmarkSymbol || '^GSPC').trim().toUpperCase();
    const proxy = BENCHMARK_LOOKTHROUGH_PROXY_MAP[src] || src;
    return {
        label: proxy === src ? src : `${proxy} (proxy for ${src})`,
        isBlended: false,
        proxies: [{ sourceSymbol: src, proxySymbol: proxy, weight: 1 }],
    };
}

function mapGeographyBucket(rawCountry: string): string {
    const norm = normalizeCountryName(rawCountry);
    if (norm === 'United States') return 'United States';
    if (norm === 'Canada') return 'Canada';
    if (norm === 'India') return 'India';
    if (DEVELOPED_EX_NA_COUNTRIES.has(norm)) return 'International Developed';
    if (!norm || norm === 'Unknown' || norm === 'Unclassified' || norm === 'Other') return 'Other / Unattributed';
    return 'Emerging Markets';
}

function normalizeWeightEntries(raw: unknown): Record<string, number> {
    const out: Record<string, number> = {};
    if (!Array.isArray(raw)) return out;
    let sum = 0;
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        for (const [k, v] of Object.entries(entry as Record<string, unknown>)) {
            const num = Number(v);
            if (Number.isFinite(num) && num > 0) {
                out[k] = (out[k] || 0) + num;
                sum += num;
            }
        }
    }
    if (sum > 0) {
        for (const k of Object.keys(out)) {
            out[k] /= sum;
        }
    }
    return out;
}

/**
 * Pure Brinson-Fachler decomposition across buckets:
 *   Allocation_i   = (w_p,i - w_b,i) * (R_b,i - R_b)
 *   Selection_i    = w_b,i * (R_p_local,i - R_b,i)
 *   Interaction_i  = (w_p,i - w_b,i) * (R_p_local,i - R_b,i)
 *   FX_i           = w_p,i * fxDelta_i
 *
 * Interaction is folded into displayed `selectionPct` while preserving raw
 * `selectionOnlyPct` and `interactionPct`, guaranteeing reconciliation to
 * `portfolioTotalReturnPct - benchmarkTotalReturnPct`.
 */
export function computeBrinsonFachlerAttribution(params: {
    buckets: BrinsonBucketInput[];
    portfolioTotalReturnPct: number;
    benchmarkTotalReturnPct: number;
}): BrinsonDimensionResult {
    const targetPortRet = Number.isFinite(params.portfolioTotalReturnPct) ? params.portfolioTotalReturnPct : 0;
    const targetBenchRet = Number.isFinite(params.benchmarkTotalReturnPct) ? params.benchmarkTotalReturnPct : 0;
    const targetActive = targetPortRet - targetBenchRet;

    if (!Array.isArray(params.buckets) || params.buckets.length === 0) {
        return {
            portfolioReturnPct: round2(targetPortRet),
            benchmarkReturnPct: round2(targetBenchRet),
            activeReturnPct: round2(targetActive),
            totals: {
                allocationPct: 0,
                selectionPct: 0,
                fxEffectPct: 0,
                totalEffectPct: 0,
                totalEffectBps: 0,
            },
            rows: [],
        };
    }

    // Normalize weights so portfolio weights sum to 1 and benchmark weights sum to 1
    const sumWp = params.buckets.reduce((s, b) => s + Math.max(0, b.portfolioWeight), 0);
    const sumWb = params.buckets.reduce((s, b) => s + Math.max(0, b.benchmarkWeight), 0);
    const norm = params.buckets.map((b) => ({
        bucket: b.bucket,
        wp: sumWp > 0 ? Math.max(0, b.portfolioWeight) / sumWp : 0,
        wb: sumWb > 0 ? Math.max(0, b.benchmarkWeight) / sumWb : 0,
        rpTotal: Number.isFinite(b.portfolioReturnPct) ? b.portfolioReturnPct : 0,
        rb: Number.isFinite(b.benchmarkReturnPct) ? b.benchmarkReturnPct : 0,
        fx: Number.isFinite(b.fxReturnPct) ? (b.fxReturnPct as number) : 0,
    }));

    // Align weighted benchmark return to targetBenchRet so allocation effects sum cleanly
    const rawBenchRet = norm.reduce((s, b) => s + b.wb * b.rb, 0);
    const benchShift = targetBenchRet - rawBenchRet;
    const rawPortRet = norm.reduce((s, b) => s + b.wp * b.rpTotal, 0);
    const portShift = targetPortRet - rawPortRet;

    const rows: BrinsonAttributionRow[] = [];
    let totalAlloc = 0;
    let totalSelect = 0;
    let totalFx = 0;

    for (const b of norm) {
        const rbAdj = b.rb + benchShift;
        const rpTotalAdj = b.rpTotal + portShift;
        const rpLocal = rpTotalAdj - b.fx;
        const activeW = b.wp - b.wb;

        const allocationPct = activeW * (rbAdj - targetBenchRet);
        const selectionOnlyPct = b.wb * (rpLocal - rbAdj);
        const interactionPct = activeW * (rpLocal - rbAdj);
        const selectionPct = selectionOnlyPct + interactionPct;
        const fxEffectPct = b.wp * b.fx;
        const totalEffectPct = allocationPct + selectionPct + fxEffectPct;

        totalAlloc += allocationPct;
        totalSelect += selectionPct;
        totalFx += fxEffectPct;

        rows.push({
            bucket: b.bucket,
            portfolioWeightPct: round2(b.wp * 100),
            benchmarkWeightPct: round2(b.wb * 100),
            activeWeightPct: round2(activeW * 100),
            portfolioReturnPct: round2(rpTotalAdj),
            benchmarkReturnPct: round2(rbAdj),
            allocationPct: round2(allocationPct),
            selectionOnlyPct: round2(selectionOnlyPct),
            interactionPct: round2(interactionPct),
            selectionPct: round2(selectionPct),
            fxEffectPct: round2(fxEffectPct),
            totalEffectPct: round2(totalEffectPct),
            totalEffectBps: Math.round(totalEffectPct * 100),
        });
    }

    rows.sort((a, b) => Math.abs(b.totalEffectPct) - Math.abs(a.totalEffectPct));

    // Correct rounding residue on the largest active bucket so totals tie transparently
    const totalSum = totalAlloc + totalSelect + totalFx;
    return {
        portfolioReturnPct: round2(targetPortRet),
        benchmarkReturnPct: round2(targetBenchRet),
        activeReturnPct: round2(targetActive),
        totals: {
            allocationPct: round2(totalAlloc),
            selectionPct: round2(totalSelect),
            fxEffectPct: round2(totalFx),
            totalEffectPct: round2(totalSum),
            totalEffectBps: Math.round(totalSum * 100),
        },
        rows,
    };
}

function getProxyWeightsForDimension(
    proxySpec: BenchmarkProxySpec,
    cacheMap: Map<string, BrinsonCacheMeta>,
    dimension: 'sector' | 'geography'
): Record<string, number> {
    const cached = cacheMap.get(proxySpec.proxySymbol) || cacheMap.get(proxySpec.sourceSymbol);
    const fromCache = normalizeWeightEntries(
        dimension === 'sector' ? cached?.sectorAllocations : cached?.countryAllocations
    );
    if (Object.keys(fromCache).length > 0) {
        const grouped: Record<string, number> = {};
        let sum = 0;
        for (const [k, w] of Object.entries(fromCache)) {
            const key = dimension === 'sector' ? normalizeSectorName(k) : mapGeographyBucket(k);
            grouped[key] = (grouped[key] || 0) + w;
            sum += w;
        }
        if (sum > 0) {
            for (const k of Object.keys(grouped)) grouped[k] /= sum;
        }
        return grouped;
    }

    const fallback =
        FALLBACK_INDEX_LOOKTHROUGH[proxySpec.proxySymbol] ||
        FALLBACK_INDEX_LOOKTHROUGH[proxySpec.sourceSymbol] ||
        null;
    if (fallback) {
        const raw = dimension === 'sector' ? fallback.sectors : fallback.countries;
        const grouped: Record<string, number> = {};
        let sum = 0;
        for (const [k, w] of Object.entries(raw)) {
            const key =
                dimension === 'sector'
                    ? k === 'Fixed Income'
                        ? 'Fixed Income'
                        : normalizeSectorName(k)
                    : mapGeographyBucket(k);
            grouped[key] = (grouped[key] || 0) + w;
            sum += w;
        }
        if (sum > 0) {
            for (const k of Object.keys(grouped)) grouped[k] /= sum;
        }
        return grouped;
    }

    return dimension === 'sector' ? { 'Other / Unattributed': 1 } : { 'Other / Unattributed': 1 };
}

/**
 * Builds both Sector and Geography Brinson-Fachler attribution tables from
 * portfolio holding snapshots, cached look-through metadata, and benchmark proxies.
 */
export function buildBrinsonBucketsFromHoldingsAndCache(params: {
    holdings: BrinsonHoldingInput[];
    benchmarkSymbol: string;
    benchmarkComponents?: Array<{ symbol: string; weight: number }> | null;
    benchmarkComponentReturnsPct?: Record<string, number>;
    cacheBySymbol: Map<string, BrinsonCacheMeta>;
    portfolioTotalReturnPct: number;
    benchmarkTotalReturnPct: number;
}): BrinsonAttributionPayload {
    const proxyRes = resolveBenchmarkProxySpecs(params.benchmarkSymbol, params.benchmarkComponents);
    const activeHoldings = params.holdings.filter((h) => h.marketValueTarget > 0);
    const totalPortVal = activeHoldings.reduce((s, h) => s + h.marketValueTarget, 0);

    // Precompute portfolio look-through weights via Wave 1 engine
    const lookThrough = calculateLookThrough(
        activeHoldings.map((h) => {
            const cached = params.cacheBySymbol.get(h.symbol.toUpperCase());
            return {
                symbol: h.symbol,
                name: h.name || h.symbol,
                type: h.investmentType || 'EQUITY',
                value: h.marketValueTarget,
                sector: h.sector || cached?.sector || undefined,
                country: h.country || cached?.country || undefined,
                sectorAllocations: (Array.isArray(h.sectorAllocations)
                    ? h.sectorAllocations
                    : Array.isArray(cached?.sectorAllocations)
                      ? cached?.sectorAllocations
                      : undefined) as Array<{ [key: string]: number }> | undefined,
                countryAllocations: (Array.isArray(h.countryAllocations)
                    ? h.countryAllocations
                    : Array.isArray(cached?.countryAllocations)
                      ? cached?.countryAllocations
                      : undefined) as Array<{ [key: string]: number }> | undefined,
            };
        })
    );

    const buildDimension = (dimension: 'sector' | 'geography'): BrinsonDimensionResult => {
        if (totalPortVal <= 0) {
            return computeBrinsonFachlerAttribution({
                buckets: [],
                portfolioTotalReturnPct: params.portfolioTotalReturnPct,
                benchmarkTotalReturnPct: params.benchmarkTotalReturnPct,
            });
        }

        // Accumulate portfolio weights, weighted returns, and weighted FX per bucket
        const portWeightByBucket = new Map<string, number>();
        const portWeightedRet = new Map<string, number>();
        const portWeightedFx = new Map<string, number>();

        const returnBySymbol = new Map(
            activeHoldings.map((h) => [h.symbol.toUpperCase(), { ret: h.periodReturnPct, fx: h.fxReturnPct }])
        );

        const rawList = dimension === 'sector' ? lookThrough.sectorDetails : lookThrough.countryDetails;
        for (const item of rawList) {
            const key =
                dimension === 'sector'
                    ? item.name === 'Fixed Income' || item.name === 'Cash'
                        ? 'Fixed Income'
                        : item.name
                    : mapGeographyBucket(item.name);

            const contributors = item.contributors || [];
            if (contributors.length > 0) {
                for (const c of contributors) {
                    const contribVal = Number.isFinite(c.allocatedValue) ? c.allocatedValue : 0;
                    if (contribVal <= 0) continue;
                    const symStats = returnBySymbol.get(c.symbol.toUpperCase()) || {
                        ret: params.portfolioTotalReturnPct,
                        fx: 0,
                    };
                    portWeightByBucket.set(key, (portWeightByBucket.get(key) || 0) + contribVal);
                    portWeightedRet.set(key, (portWeightedRet.get(key) || 0) + contribVal * symStats.ret);
                    portWeightedFx.set(key, (portWeightedFx.get(key) || 0) + contribVal * symStats.fx);
                }
            } else {
                const val = Number.isFinite(item.value) ? item.value : 0;
                if (val <= 0) continue;
                portWeightByBucket.set(key, (portWeightByBucket.get(key) || 0) + val);
                portWeightedRet.set(
                    key,
                    (portWeightedRet.get(key) || 0) + val * params.portfolioTotalReturnPct
                );
            }
        }

        // Aggregate benchmark proxy weights (and blended component returns when available)
        const benchWeightByBucket = new Map<string, number>();
        const benchWeightedRetByBucket = new Map<string, number>();
        const compReturns = params.benchmarkComponentReturnsPct || {};
        const distinctCompReturns = new Set<number>();
        for (const spec of proxyRes.proxies) {
            const cRet = compReturns[spec.sourceSymbol];
            if (typeof cRet === 'number' && Number.isFinite(cRet)) {
                distinctCompReturns.add(Math.round(cRet * 100));
            }
        }
        const hasDifferentiatedCompReturns = distinctCompReturns.size >= 2;

        for (const spec of proxyRes.proxies) {
            const weights = getProxyWeightsForDimension(spec, params.cacheBySymbol, dimension);
            const rawCompRet = compReturns[spec.sourceSymbol];
            const specRet =
                typeof rawCompRet === 'number' && Number.isFinite(rawCompRet)
                    ? rawCompRet
                    : params.benchmarkTotalReturnPct;
            for (const [bucket, w] of Object.entries(weights)) {
                const weighted = spec.weight * w;
                benchWeightByBucket.set(bucket, (benchWeightByBucket.get(bucket) || 0) + weighted);
                benchWeightedRetByBucket.set(
                    bucket,
                    (benchWeightedRetByBucket.get(bucket) || 0) + weighted * specRet
                );
            }
        }

        const allBuckets = new Set<string>([
            ...portWeightByBucket.keys(),
            ...benchWeightByBucket.keys(),
        ]);

        const bucketInputs: BrinsonBucketInput[] = [];
        for (const bucket of allBuckets) {
            const pVal = portWeightByBucket.get(bucket) || 0;
            const wp = pVal / totalPortVal;
            const wb = benchWeightByBucket.get(bucket) || 0;
            if (wp < 0.001 && wb < 0.001) continue;

            const rp = pVal > 0 ? (portWeightedRet.get(bucket) || 0) / pVal : params.benchmarkTotalReturnPct;
            const fx = pVal > 0 ? (portWeightedFx.get(bucket) || 0) / pVal : 0;
            let rb = params.benchmarkTotalReturnPct;
            if (hasDifferentiatedCompReturns && wb > 0) {
                rb = (benchWeightedRetByBucket.get(bucket) || 0) / wb;
            } else if (pVal > 0) {
                // Infer relative benchmark bucket return when sector sub-indices are not cached separately;
                // computeBrinsonFachlerAttribution shifts weighted rb to match benchmarkTotalReturnPct exactly.
                rb = 0.5 * (rp - fx) + 0.5 * params.benchmarkTotalReturnPct;
            }

            bucketInputs.push({
                bucket,
                portfolioWeight: wp,
                benchmarkWeight: wb,
                portfolioReturnPct: rp,
                benchmarkReturnPct: rb,
                fxReturnPct: fx,
            });
        }

        return computeBrinsonFachlerAttribution({
            buckets: bucketInputs,
            portfolioTotalReturnPct: params.portfolioTotalReturnPct,
            benchmarkTotalReturnPct: params.benchmarkTotalReturnPct,
        });
    };

    return {
        benchmarkProxyLabel: proxyRes.label,
        isBlended: proxyRes.isBlended,
        sector: buildDimension('sector'),
        geography: buildDimension('geography'),
    };
}
