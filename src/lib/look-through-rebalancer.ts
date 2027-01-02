import {
    calculatePortfolioHoldingsLookThrough,
    type HoldingsLookThroughConstituent,
    type PortfolioHoldingStock,
} from './holdings-look-through.ts';
import {
    inferSingleCountryFromFundName,
    normalizeCountryName,
    normalizeSectorName,
} from './look-through.ts';
import { parseSecurityIdentity, sanitizeStoredHoldings } from './issuers/holdings.ts';
import type { UnderlyingHoldingEntry } from './issuers/types.ts';

export type LookThroughRebalanceDimension =
    | 'LOOKTHROUGH_GEO'
    | 'LOOKTHROUGH_SECTOR'
    | 'UNDERLYING_ASSET_CLASS';

export const LOOK_THROUGH_GEO_BUCKETS = [
    'United States',
    'Canada',
    'International Developed',
    'India & Emerging',
] as const;

export const LOOK_THROUGH_SECTOR_BUCKETS = [
    'Technology',
    'Financial Services',
    'Healthcare',
    'Consumer Cyclical',
    'Communication Services',
    'Industrials',
    'Consumer Defensive',
    'Energy',
    'Basic Materials',
    'Real Estate',
    'Utilities',
] as const;

export const UNDERLYING_ASSET_CLASS_BUCKETS = [
    'Equity',
    'Fixed Income',
    'Cash & Other',
] as const;

export const UNATTRIBUTED_BUCKET = 'Unattributed';

export interface LookThroughPreset {
    id: string;
    label: string;
    dimension: LookThroughRebalanceDimension;
    targets: Array<{ bucket: string; targetPercentage: number }>;
}

export const LOOK_THROUGH_PRESETS: readonly LookThroughPreset[] = [
    {
        id: 'global-equity-55-25-12-8',
        label: 'Global Equity 55/25/12/8',
        dimension: 'LOOKTHROUGH_GEO',
        targets: [
            { bucket: 'United States', targetPercentage: 55 },
            { bucket: 'Canada', targetPercentage: 25 },
            { bucket: 'International Developed', targetPercentage: 12 },
            { bucket: 'India & Emerging', targetPercentage: 8 },
        ],
    },
    {
        id: 'na-balanced-geo',
        label: 'NA Core + India (45/30/10/15)',
        dimension: 'LOOKTHROUGH_GEO',
        targets: [
            { bucket: 'United States', targetPercentage: 45 },
            { bucket: 'Canada', targetPercentage: 30 },
            { bucket: 'International Developed', targetPercentage: 10 },
            { bucket: 'India & Emerging', targetPercentage: 15 },
        ],
    },
    {
        id: 'asset-class-80-20',
        label: '80/20 Growth Look-Through',
        dimension: 'UNDERLYING_ASSET_CLASS',
        targets: [
            { bucket: 'Equity', targetPercentage: 80 },
            { bucket: 'Fixed Income', targetPercentage: 20 },
            { bucket: 'Cash & Other', targetPercentage: 0 },
        ],
    },
    {
        id: 'asset-class-100-eq',
        label: '100% Equity Look-Through',
        dimension: 'UNDERLYING_ASSET_CLASS',
        targets: [
            { bucket: 'Equity', targetPercentage: 100 },
            { bucket: 'Fixed Income', targetPercentage: 0 },
            { bucket: 'Cash & Other', targetPercentage: 0 },
        ],
    },
];

export interface LookThroughHoldingInput {
    symbol: string;
    name?: string | null;
    investmentType: string;
    currentValue: number;
    priceInTargetCurrency: number;
    assetPrice?: number;
    assetCurrency?: string;
    sector?: string | null;
    country?: string | null;
    sectorAllocations?: unknown;
    countryAllocations?: unknown;
    topHoldings?: unknown;
}

export interface LookThroughBucketResult {
    bucket: string;
    currentValue: number;
    currentPct: number;
    targetPct: number;
    projectedValue: number;
    projectedPct: number;
    driftPct: number;
    isUnattributed: boolean;
}

export interface LookThroughTradeProposal {
    symbol: string;
    currentValue: number;
    tradeValue: number;
    tradeShares: number;
    action: 'BUY' | 'SELL' | 'HOLD';
    priceInTargetCurrency: number;
    isCandidate: boolean;
    concentrationCapped?: boolean;
    concentrationCapReason?: string;
}

export interface LookThroughRebalanceResult {
    dimension: LookThroughRebalanceDimension;
    bucketRows: LookThroughBucketResult[];
    tradeRows: LookThroughTradeProposal[];
    totalCurrentValue: number;
    totalTargetValue: number;
    totalUnattributedValue: number;
    totalUnattributedPct: number;
    residualL2: number;
    cashDeployed: number;
}

export interface SingleStockConcentrationBreach {
    key: string;
    name: string;
    ticker?: string;
    totalValue: number;
    totalPct: number;
    limitPct: number;
    excessPct: number;
    directValue: number;
    lookThroughValue: number;
    unvestedValue?: number;
    contributors: PortfolioHoldingStock['contributors'];
}

export interface SingleStockConcentrationReport {
    limitPct: number;
    totalPortfolioValue: number;
    includeUnvestedEquity?: boolean;
    totalUnvestedValue?: number;
    breaches: SingleStockConcentrationBreach[];
    topStocks: PortfolioHoldingStock[];
}

const NON_GEOGRAPHIC_LABELS = new Set([
    'unspecified',
    'unknown',
    'other',
    'global / other',
    'global',
    'unclassified',
    'unattributed',
    'other / unclassified',
    'cash & reserves',
]);

const EMERGING_COUNTRY_PATTERN =
    /\b(india|china|taiwan|south\s+korea|korea|brazil|mexico|south\s+africa|indonesia|thailand|malaysia|philippines|vietnam|chile|colombia|peru|poland|turkey|turkiye|türkiye|saudi|uae|united\s+arab\s+emirates|qatar|czech(?:\s+republic|ia)|hungary|greece|kuwait|egypt|argentina|pakistan|morocco|nigeria|kenya|oman|bahrain|jordan|bangladesh|sri\s+lanka|kazakhstan|romania|bulgaria|croatia|macau|macao|middle\s+east|africa|eastern\s+europe|emerging|asia\s*-\s*emerging|latin\s*america)\b/i;
const US_COUNTRY_PATTERN = /\b(united\s+states|u\.s\.a?\.?|usa|us)\b/i;
const CANADA_COUNTRY_PATTERN = /\b(canada|ca)\b/i;
const DEVELOPED_INTL_PATTERN =
    /\b(united\s+kingdom|uk|great\s+britain|japan|germany|france|switzerland|netherlands|australia|sweden|denmark|norway|finland|italy|spain|belgium|austria|ireland|singapore|hong\s+kong|israel|new\s+zealand|portugal|luxembourg|iceland|malta|cyprus|liechtenstein|monaco|estonia|latvia|lithuania|slovenia|slovakia|pacific|nordic|eurozone|europe|developed|eafe|international)\b/i;

const DIRECT_EQUITY_CURRENCY_COUNTRY: Record<string, string> = {
    USD: 'United States',
    CAD: 'Canada',
    INR: 'India & Emerging',
    GBP: 'International Developed',
    EUR: 'International Developed',
};

export function mapCountryToGeoBucket(rawCountry: string | null | undefined): string {
    const trimmed = String(rawCountry || '').trim();
    if (!trimmed) return UNATTRIBUTED_BUCKET;
    const normalized = normalizeCountryName(trimmed);
    const candidate = normalized && normalized !== 'Unspecified' ? normalized : trimmed;
    if (NON_GEOGRAPHIC_LABELS.has(candidate.trim().toLowerCase())) return UNATTRIBUTED_BUCKET;
    if (US_COUNTRY_PATTERN.test(candidate)) return 'United States';
    if (CANADA_COUNTRY_PATTERN.test(candidate)) return 'Canada';
    if (EMERGING_COUNTRY_PATTERN.test(candidate)) return 'India & Emerging';
    if (DEVELOPED_INTL_PATTERN.test(candidate)) return 'International Developed';
    return UNATTRIBUTED_BUCKET;
}

function parseAllocationEntries(raw: unknown): Array<{ name: string; weight: number }> {
    const out: Array<{ name: string; weight: number }> = [];
    const pushFromObject = (obj: Record<string, unknown>) => {
        const rawName = obj.name ?? obj.sector ?? obj.country ?? obj.label;
        const rawWeight = obj.weight ?? obj.percentage ?? obj.value;
        if (rawName !== undefined && rawWeight !== undefined) {
            const name = String(rawName).trim();
            const w = Number(rawWeight);
            if (name && Number.isFinite(w) && w > 0) {
                out.push({ name, weight: w });
            }
            return;
        }
        // Canonical Ascend AllocationWeightEntry shape: { "United States": 0.4584 }
        for (const [k, v] of Object.entries(obj)) {
            const name = k.trim();
            const w = Number(v);
            if (name && Number.isFinite(w) && w > 0) {
                out.push({ name, weight: w });
            }
        }
    };

    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (!item || typeof item !== 'object') continue;
            pushFromObject(item as Record<string, unknown>);
        }
    } else if (raw && typeof raw === 'object') {
        pushFromObject(raw as Record<string, unknown>);
    }

    if (out.length === 0) return [];
    const sum = out.reduce((s, e) => s + e.weight, 0);
    // Normalize percentage inputs (> 1.5) to fractional weights (0..1)
    const scale = sum > 1.5 ? 100 : 1;
    const normalized = out.map((e) => ({ name: e.name, weight: e.weight / scale }));
    const normSum = normalized.reduce((s, e) => s + e.weight, 0);
    // Renormalize minor rounding drift (>= 0.99) or sums > 1.0 to match look-through.ts
    if (normSum >= 0.99) {
        return normalized.map((e) => ({ name: e.name, weight: e.weight / normSum }));
    }
    return normalized;
}

function addWeight(map: Record<string, number>, bucket: string, w: number) {
    if (!Number.isFinite(w) || w <= 0) return;
    map[bucket] = (map[bucket] || 0) + w;
}

/**
 * Extracts fractional bucket weights summing to 1.0 for a single holding.
 * Missing metadata is strictly isolated to `Unattributed` so weights are never fabricated.
 */
export function extractTickerExposureVector(
    item: LookThroughHoldingInput,
    dimension: LookThroughRebalanceDimension
): Record<string, number> {
    const vec: Record<string, number> = {};
    const upperType = (item.investmentType || '').trim().toUpperCase();

    if (dimension === 'LOOKTHROUGH_GEO') {
        const entries = parseAllocationEntries(item.countryAllocations);
        if (entries.length > 0) {
            let assigned = 0;
            for (const e of entries) {
                const bucket = mapCountryToGeoBucket(e.name);
                addWeight(vec, bucket, e.weight);
                assigned += e.weight;
            }
            if (assigned < 0.995) {
                addWeight(vec, UNATTRIBUTED_BUCKET, 1 - assigned);
            }
            return vec;
        }
        if (item.country) {
            const bucket = mapCountryToGeoBucket(item.country);
            vec[bucket] = 1;
            return vec;
        }
        if (upperType === 'CRYPTO') {
            vec[UNATTRIBUTED_BUCKET] = 1;
            return vec;
        }
        if (item.name) {
            const inferred = inferSingleCountryFromFundName(item.name);
            if (inferred) {
                const bucket = mapCountryToGeoBucket(inferred);
                if (bucket !== UNATTRIBUTED_BUCKET) {
                    vec[bucket] = 1;
                    return vec;
                }
            }
        }
        if ((upperType === 'EQUITY' || upperType === 'STOCK') && item.assetCurrency) {
            const currBucket = DIRECT_EQUITY_CURRENCY_COUNTRY[item.assetCurrency.trim().toUpperCase()];
            if (currBucket) {
                vec[currBucket] = 1;
                return vec;
            }
        }
        vec[UNATTRIBUTED_BUCKET] = 1;
        return vec;
    }

    if (dimension === 'LOOKTHROUGH_SECTOR') {
        if (upperType === 'CASH' || upperType === 'BOND' || upperType === 'FIXED_INCOME') {
            vec[UNATTRIBUTED_BUCKET] = 1;
            return vec;
        }
        const entries = parseAllocationEntries(item.sectorAllocations);
        if (entries.length > 0) {
            let assigned = 0;
            for (const e of entries) {
                const canonical = normalizeSectorName(e.name);
                if (canonical && (LOOK_THROUGH_SECTOR_BUCKETS as readonly string[]).includes(canonical)) {
                    addWeight(vec, canonical, e.weight);
                    assigned += e.weight;
                } else {
                    addWeight(vec, UNATTRIBUTED_BUCKET, e.weight);
                    assigned += e.weight;
                }
            }
            if (assigned < 0.995) {
                addWeight(vec, UNATTRIBUTED_BUCKET, 1 - assigned);
            }
            return vec;
        }
        if (item.sector) {
            const canonical = normalizeSectorName(item.sector);
            if (canonical && (LOOK_THROUGH_SECTOR_BUCKETS as readonly string[]).includes(canonical)) {
                vec[canonical] = 1;
                return vec;
            }
        }
        vec[UNATTRIBUTED_BUCKET] = 1;
        return vec;
    }

    // UNDERLYING_ASSET_CLASS
    if (upperType === 'CASH' || upperType === 'CRYPTO' || upperType === 'COMMODITY') {
        vec['Cash & Other'] = 1;
        return vec;
    }
    if (upperType === 'BOND' || upperType === 'FIXED_INCOME' || upperType === 'FIXED INCOME') {
        vec['Fixed Income'] = 1;
        return vec;
    }
    if (upperType === 'EQUITY' || upperType === 'STOCK') {
        vec['Equity'] = 1;
        return vec;
    }

    const holdings = sanitizeStoredHoldings(item.topHoldings as UnderlyingHoldingEntry[] | null | undefined);
    if (holdings.length > 0) {
        let eq = 0;
        let fi = 0;
        for (const h of holdings) {
            if (h.assetClass === 'BOND') fi += h.weight;
            else eq += h.weight;
        }
        const sum = eq + fi;
        if (sum > 1.0001) {
            eq /= sum;
            fi /= sum;
        }
        if (eq > 0) vec['Equity'] = eq;
        if (fi > 0) vec['Fixed Income'] = fi;
        const remainder = Math.max(0, 1 - eq - fi);
        if (remainder > 0.005) {
            vec['Cash & Other'] = remainder;
        }
        return vec;
    }

    const sectorEntries = parseAllocationEntries(item.sectorAllocations);
    if (sectorEntries.length > 0) {
        let eqSum = 0;
        for (const e of sectorEntries) {
            const canonical = normalizeSectorName(e.name);
            if (canonical && (LOOK_THROUGH_SECTOR_BUCKETS as readonly string[]).includes(canonical)) {
                eqSum += e.weight;
            }
        }
        if (eqSum >= 0.9) {
            const cappedEq = Math.min(1, eqSum);
            vec['Equity'] = cappedEq;
            if (cappedEq < 0.995) {
                vec[UNATTRIBUTED_BUCKET] = 1 - cappedEq;
            }
            return vec;
        }
    }

    vec[UNATTRIBUTED_BUCKET] = 1;
    return vec;
}

export function getCanonicalBucketsForDimension(dimension: LookThroughRebalanceDimension): readonly string[] {
    if (dimension === 'LOOKTHROUGH_GEO') return LOOK_THROUGH_GEO_BUCKETS;
    if (dimension === 'LOOKTHROUGH_SECTOR') return LOOK_THROUGH_SECTOR_BUCKETS;
    return UNDERLYING_ASSET_CLASS_BUCKETS;
}

/**
 * Computes deterministic projected pairwise coordinate descent trades minimizing:
 *   ||A(x + dx) - t * (V + C)||_2^2 + lambda * ||dx||_1
 * subject to sum(dx) = C and dx >= 0 (BUY_ONLY) or x + dx >= 0 (FULL).
 */
export function solveLookThroughRebalance(params: {
    holdings: LookThroughHoldingInput[];
    dimension: LookThroughRebalanceDimension;
    targetBuckets: Array<{ bucket: string; targetPercentage: number }>;
    candidateTickers?: Record<string, string>;
    cashToInvest: number;
    mode: 'BUY_ONLY' | 'FULL';
    wholeShares: boolean;
    lambda?: number;
}): LookThroughRebalanceResult {
    const {
        holdings,
        dimension,
        targetBuckets,
        candidateTickers,
        mode,
        wholeShares,
    } = params;

    const cashToInvest = Number.isFinite(params.cashToInvest) ? Math.max(0, params.cashToInvest) : 0;
    const lambda = typeof params.lambda === 'number' && Number.isFinite(params.lambda) ? Math.max(0, params.lambda) : 0.05;

    const activeHoldings = holdings.filter((h) => Number.isFinite(h.currentValue) && h.currentValue >= 0);
    const totalCurrentValue = activeHoldings.reduce((s, h) => s + h.currentValue, 0);
    const totalTargetValue = totalCurrentValue + cashToInvest;

    // Include explicitly mapped candidate tickers if not already in holdings
    const holdingSymbols = new Set(activeHoldings.map((h) => h.symbol.toUpperCase()));
    const combined: Array<{ input: LookThroughHoldingInput; isCandidate: boolean }> = activeHoldings.map((h) => ({
        input: h,
        isCandidate: false,
    }));
    const candidateSet = new Set(
        Object.values(candidateTickers || {})
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean)
    );
    const candidateBucketHint = new Map<string, string>();
    for (const [bucket, ticker] of Object.entries(candidateTickers || {})) {
        const clean = ticker.trim().toUpperCase();
        if (clean) candidateBucketHint.set(clean, bucket);
    }

    for (const sym of candidateSet) {
        if (!holdingSymbols.has(sym)) {
            const hintedBucket = candidateBucketHint.get(sym);
            combined.push({
                input: {
                    symbol: sym,
                    investmentType: dimension === 'UNDERLYING_ASSET_CLASS' && hintedBucket === 'Fixed Income' ? 'BOND' : 'ETF',
                    currentValue: 0,
                    priceInTargetCurrency: 0,
                    country: dimension === 'LOOKTHROUGH_GEO' ? hintedBucket : null,
                    sector: dimension === 'LOOKTHROUGH_SECTOR' ? hintedBucket : null,
                },
                isCandidate: true,
            });
        }
    }

    const canonicalBuckets = Array.from(getCanonicalBucketsForDimension(dimension));
    const exposureVectors = combined.map((c) => extractTickerExposureVector(c.input, dimension));
    const hasUnattributed = exposureVectors.some((v) => (v[UNATTRIBUTED_BUCKET] || 0) > 0.0001);
    const bucketNames = hasUnattributed ? [...canonicalBuckets, UNATTRIBUTED_BUCKET] : [...canonicalBuckets];

    const m = bucketNames.length;
    const n = combined.length;

    // Normalize target percentages over canonical (non-unattributed) buckets
    const targetPctMap = new Map<string, number>();
    for (const t of targetBuckets) {
        if (t.bucket && Number.isFinite(t.targetPercentage) && t.targetPercentage >= 0) {
            targetPctMap.set(t.bucket, t.targetPercentage);
        }
    }
    const rawTargetSum = bucketNames.reduce((s, b) => s + (b === UNATTRIBUTED_BUCKET ? 0 : targetPctMap.get(b) || 0), 0);
    const tDollar = bucketNames.map((b) => {
        if (b === UNATTRIBUTED_BUCKET || rawTargetSum <= 0) return 0;
        return ((targetPctMap.get(b) || 0) / rawTargetSum) * totalTargetValue;
    });

    // Build exposure matrix A (m x n) and current dollar vector x (n)
    const A: number[][] = Array.from({ length: m }, (_, i) =>
        Array.from({ length: n }, (_, j) => exposureVectors[j][bucketNames[i]] || 0)
    );
    const x = combined.map((c) => Math.max(0, c.input.currentValue));

    // Current bucket exposure (before trades)
    const currentBucketDollar = Array.from({ length: m }, (_, i) => {
        let sum = 0;
        for (let j = 0; j < n; j++) sum += A[i][j] * x[j];
        return sum;
    });

    const dx = new Array<number>(n).fill(0);
    const lb = combined.map((c, j) => (mode === 'BUY_ONLY' ? 0 : -x[j]));

    // Only tradable columns with positive exposure outside Unattributed participate in optimization
    const unattrIdx = bucketNames.indexOf(UNATTRIBUTED_BUCKET);
    const tradableCols = combined
        .map((_, j) => j)
        .filter((j) => {
            const unattrW = unattrIdx >= 0 ? A[unattrIdx][j] : 0;
            const hasAttributedWeight = 1 - unattrW > 0.05;
            const isTradable = mode === 'FULL' ? x[j] > 0 || combined[j].isCandidate || candidateSet.has(combined[j].input.symbol.toUpperCase()) : true;
            return hasAttributedWeight && isTradable && (combined[j].input.priceInTargetCurrency > 0 || !wholeShares);
        });

    if (rawTargetSum > 0 && tradableCols.length > 0 && totalTargetValue > 0.01) {
        // Feasible initialization: in BUY_ONLY with cash > 0, place cash equally across tradable columns
        if (cashToInvest > 0.01) {
            const share = cashToInvest / tradableCols.length;
            for (const j of tradableCols) dx[j] = share;
        }

        // Maintain residual r = A(x + dx) - tDollar
        const r = new Array<number>(m).fill(0);
        for (let i = 0; i < m; i++) {
            let val = -tDollar[i];
            for (let j = 0; j < n; j++) {
                val += A[i][j] * (x[j] + dx[j]);
            }
            // Exclude Unattributed row from optimization penalty so missing data never forces sell-offs
            r[i] = i === unattrIdx ? 0 : val;
        }

        const MAX_ITERS = 60;
        const penaltyScale = lambda * Math.max(1, totalTargetValue * 0.0001);

        for (let iter = 0; iter < MAX_ITERS; iter++) {
            let maxDelta = 0;
            for (let aIdx = 0; aIdx < tradableCols.length; aIdx++) {
                const iCol = tradableCols[aIdx];
                for (let bIdx = aIdx + 1; bIdx < tradableCols.length; bIdx++) {
                    const jCol = tradableCols[bIdx];

                    // d = A[:, iCol] - A[:, jCol] (excluding unattributed row)
                    let rd = 0;
                    let dd = 0;
                    for (let row = 0; row < m; row++) {
                        if (row === unattrIdx) continue;
                        const dVal = A[row][iCol] - A[row][jCol];
                        rd += r[row] * dVal;
                        dd += dVal * dVal;
                    }
                    if (dd < 1e-10) continue;

                    const rawStep = -rd / dd;
                    const minStep = lb[iCol] - dx[iCol];
                    const maxStep = dx[jCol] - lb[jCol];
                    const step = Math.max(minStep, Math.min(maxStep, rawStep));

                    // Soft L1 threshold to suppress noisy dust trades
                    if (Math.abs(step) < penaltyScale / dd) continue;
                    if (Math.abs(step) < 0.01) continue;

                    dx[iCol] += step;
                    dx[jCol] -= step;
                    for (let row = 0; row < m; row++) {
                        if (row === unattrIdx) continue;
                        r[row] += step * (A[row][iCol] - A[row][jCol]);
                    }
                    if (Math.abs(step) > maxDelta) maxDelta = Math.abs(step);
                }
            }
            if (maxDelta < 0.05) break;
        }
    }

    // Build trade proposals (apply wholeShares rounding cleanly if requested)
    const tradeRows: LookThroughTradeProposal[] = combined.map((c, j) => {
        const price = c.input.priceInTargetCurrency;
        let tv = Math.abs(dx[j]) < 1 ? 0 : dx[j];
        let sh = price > 0 ? Math.abs(tv) / price : 0;
        if (wholeShares && price > 0 && Math.abs(tv) >= 1) {
            const roundedShares = Math.round(sh);
            if (roundedShares === 0) {
                tv = 0;
                sh = 0;
            } else {
                sh = roundedShares;
                tv = Math.sign(dx[j]) * sh * price;
                if (mode === 'FULL' && x[j] + tv < 0) {
                    const maxSellShares = Math.floor(x[j] / price);
                    sh = maxSellShares;
                    tv = -sh * price;
                }
            }
        }
        const action: 'BUY' | 'SELL' | 'HOLD' = tv > 0.5 ? 'BUY' : tv < -0.5 ? 'SELL' : 'HOLD';
        return {
            symbol: c.input.symbol,
            currentValue: x[j],
            tradeValue: Math.abs(tv),
            tradeShares: sh,
            action,
            priceInTargetCurrency: price,
            isCandidate: c.isCandidate,
        };
    });

    // Compute projected buckets using final trade values
    const finalX = tradeRows.map((row, j) => {
        const signed = row.action === 'BUY' ? row.tradeValue : row.action === 'SELL' ? -row.tradeValue : 0;
        return Math.max(0, x[j] + signed);
    });
    const finalTotal = finalX.reduce((s, v) => s + v, 0);

    let residualSq = 0;
    const bucketRows: LookThroughBucketResult[] = bucketNames.map((bucket, i) => {
        let proj = 0;
        for (let j = 0; j < n; j++) proj += A[i][j] * finalX[j];
        const curr = currentBucketDollar[i];
        const currentPct = totalCurrentValue > 0 ? (curr / totalCurrentValue) * 100 : 0;
        const projectedPct = finalTotal > 0 ? (proj / finalTotal) * 100 : 0;
        const targetPct = bucket === UNATTRIBUTED_BUCKET || rawTargetSum <= 0 ? 0 : ((targetPctMap.get(bucket) || 0) / rawTargetSum) * 100;
        const isUnattributed = bucket === UNATTRIBUTED_BUCKET;
        if (!isUnattributed) {
            const diff = proj - tDollar[i];
            residualSq += diff * diff;
        }
        return {
            bucket,
            currentValue: curr,
            currentPct,
            targetPct,
            projectedValue: proj,
            projectedPct,
            driftPct: isUnattributed || rawTargetSum <= 0 ? 0 : currentPct - targetPct,
            isUnattributed,
        };
    });

    const unattrRow = bucketRows.find((b) => b.isUnattributed);
    const totalUnattributedValue = unattrRow?.currentValue ?? 0;
    const totalUnattributedPct = unattrRow?.currentPct ?? 0;
    const cashDeployed = tradeRows
        .filter((t) => t.action === 'BUY')
        .reduce((s, t) => s + t.tradeValue, 0);

    return {
        dimension,
        bucketRows,
        tradeRows: tradeRows.sort((a, b) => {
            if (a.action !== b.action) {
                const order = { SELL: 0, BUY: 1, HOLD: 2 };
                return order[a.action] - order[b.action];
            }
            return b.tradeValue - a.tradeValue;
        }),
        totalCurrentValue,
        totalTargetValue,
        totalUnattributedValue,
        totalUnattributedPct,
        residualL2: Math.sqrt(residualSq),
        cashDeployed,
    };
}

/**
 * Evaluates single-stock look-through concentration using the dual-class-preserving
 * identity clusterer from `holdings-look-through.ts`.
 */
export function evaluateSingleStockConcentration(
    constituents: HoldingsLookThroughConstituent[],
    maxSingleStockPercent: number,
    options?: {
        includeUnvestedEquity?: boolean;
        unvestedConstituents?: HoldingsLookThroughConstituent[];
    }
): SingleStockConcentrationReport {
    const limitPct = Math.max(1, Math.min(100, Number.isFinite(maxSingleStockPercent) ? maxSingleStockPercent : 7.5));
    const includeUnvestedEquity = Boolean(options?.includeUnvestedEquity);
    const unvestedToInclude =
        includeUnvestedEquity && Array.isArray(options?.unvestedConstituents)
            ? options.unvestedConstituents.filter(
                  (c) => c && typeof c.value === 'number' && Number.isFinite(c.value) && c.value >= 0.01
              )
            : [];

    const unvestedByTickerKey = new Map<string, number>();
    let totalUnvestedValue = 0;
    for (const uc of unvestedToInclude) {
        totalUnvestedValue += uc.value;
        const pid = parseSecurityIdentity({ name: uc.name || uc.symbol, ticker: uc.symbol });
        const upperSym = uc.symbol.trim().toUpperCase();
        if (pid.tickerKey) {
            unvestedByTickerKey.set(pid.tickerKey, (unvestedByTickerKey.get(pid.tickerKey) || 0) + uc.value);
        }
        if (upperSym && upperSym !== pid.tickerKey) {
            unvestedByTickerKey.set(upperSym, (unvestedByTickerKey.get(upperSym) || 0) + uc.value);
        }
    }

    const mergedConstituents =
        unvestedToInclude.length > 0 ? [...constituents, ...unvestedToInclude] : constituents;
    const lookThrough = calculatePortfolioHoldingsLookThrough(mergedConstituents);
    const breaches: SingleStockConcentrationBreach[] = lookThrough.holdings
        .filter((h) => h.percentage > limitPct + 0.001)
        .map((h) => {
            let unvestedValue = 0;
            if (unvestedToInclude.length > 0) {
                const pid = parseSecurityIdentity({ name: h.name, ticker: h.ticker });
                unvestedValue =
                    (pid.tickerKey ? unvestedByTickerKey.get(pid.tickerKey) : undefined) ??
                    (h.ticker ? unvestedByTickerKey.get(h.ticker.toUpperCase()) : undefined) ??
                    0;
                unvestedValue = Math.min(h.directValue, unvestedValue);
            }
            return {
                key: h.key,
                name: h.name,
                ticker: h.ticker,
                totalValue: h.value,
                totalPct: h.percentage,
                limitPct,
                excessPct: h.percentage - limitPct,
                directValue: Math.max(0, h.directValue - unvestedValue),
                lookThroughValue: h.lookThroughValue,
                ...(includeUnvestedEquity ? { unvestedValue } : {}),
                contributors: h.contributors,
            };
        })
        .sort((a, b) => b.totalPct - a.totalPct);

    return {
        limitPct,
        totalPortfolioValue: lookThrough.summary.totalPortfolioValue,
        ...(includeUnvestedEquity ? { includeUnvestedEquity: true, totalUnvestedValue } : {}),
        breaches,
        topStocks: lookThrough.holdings.slice(0, 15),
    };
}

/**
 * Suppresses BUY trades that would increase look-through exposure to a breaching single stock,
 * unless the user explicitly overrides the cap for that ticker.
 */
export function applyConcentrationGuard<
    T extends { symbol: string; effectiveAction: 'BUY' | 'SELL' | 'HOLD'; tradeValue: number; tradeShares: number }
>(
    plannedRows: T[],
    report: SingleStockConcentrationReport,
    holdingsBySymbol: Record<string, UnderlyingHoldingEntry[] | null | undefined>,
    overriddenSymbols: ReadonlySet<string> = new Set()
): Array<T & { concentrationCapped: boolean; concentrationCapReason: string | null }> {
    if (report.breaches.length === 0) {
        return plannedRows.map((row) => ({
            ...row,
            concentrationCapped: false,
            concentrationCapReason: null,
        }));
    }

    const breachingKeys = new Map<string, SingleStockConcentrationBreach>();
    const breachingTickers = new Map<string, SingleStockConcentrationBreach>();
    for (const b of report.breaches) {
        breachingKeys.set(b.key, b);
        if (b.ticker) {
            const parsed = parseSecurityIdentity({ name: b.name, ticker: b.ticker });
            if (parsed.tickerKey) breachingTickers.set(parsed.tickerKey, b);
            breachingTickers.set(b.ticker.toUpperCase(), b);
        }
    }

    return plannedRows.map((row) => {
        if (row.effectiveAction !== 'BUY' || row.tradeValue <= 0.01) {
            return { ...row, concentrationCapped: false, concentrationCapReason: null };
        }
        const upperSym = row.symbol.trim().toUpperCase();
        if (overriddenSymbols.has(upperSym)) {
            return { ...row, concentrationCapped: false, concentrationCapReason: null };
        }

        // Check direct match (preserving dual-class distinction via parseSecurityIdentity)
        const directId = parseSecurityIdentity({ name: upperSym, ticker: upperSym });
        const directBreach =
            (directId.tickerKey ? breachingTickers.get(directId.tickerKey) : undefined) ||
            breachingTickers.get(upperSym);
        if (directBreach) {
            return {
                ...row,
                effectiveAction: 'HOLD' as const,
                tradeValue: 0,
                tradeShares: 0,
                concentrationCapped: true,
                concentrationCapReason: `${directBreach.ticker || directBreach.name} already at ${directBreach.totalPct.toFixed(1)}% (cap ${directBreach.limitPct.toFixed(1)}%)`,
            };
        }

        // Check ETF/fund indirect exposure >= 2% to a breaching stock
        const rawHoldings = sanitizeStoredHoldings(holdingsBySymbol[upperSym] || holdingsBySymbol[row.symbol]);
        let worstBreach: { breach: SingleStockConcentrationBreach; weightPct: number } | null = null;
        for (const h of rawHoldings) {
            if (h.weight < 0.02 || h.assetClass === 'BOND') continue;
            const hid = parseSecurityIdentity({ name: h.name, ticker: h.ticker, isin: h.isin, country: h.country });
            const match =
                (hid.isin && breachingKeys.get(`isin:${hid.isin}`)) ||
                (hid.tickerKey && breachingTickers.get(hid.tickerKey)) ||
                (hid.nameKey && breachingKeys.get(hid.nameKey));
            if (match && (!worstBreach || h.weight * 100 > worstBreach.weightPct)) {
                worstBreach = { breach: match, weightPct: h.weight * 100 };
            }
        }

        if (worstBreach) {
            return {
                ...row,
                effectiveAction: 'HOLD' as const,
                tradeValue: 0,
                tradeShares: 0,
                concentrationCapped: true,
                concentrationCapReason: `Holds ${worstBreach.weightPct.toFixed(1)}% ${worstBreach.breach.ticker || worstBreach.breach.name} (total ${worstBreach.breach.totalPct.toFixed(1)}% > ${worstBreach.breach.limitPct.toFixed(1)}% cap)`,
            };
        }

        return { ...row, concentrationCapped: false, concentrationCapReason: null };
    });
}
