import {
    clusterBySecurityIdentity,
    parseSecurityIdentity,
    sanitizeStoredHoldings,
    type ParsedSecurityIdentity,
} from './issuers/holdings.ts';
import type { UnderlyingHoldingEntry } from './issuers/types.ts';

export interface EtfOverlapConstituent {
    symbol: string;
    name?: string | null;
    type?: string | null;
    value: number;
    expenseRatio?: number | null; // decimal (e.g. 0.0020 for 0.20%)
    expenseRatioSource?: 'OVERRIDE' | 'AUTO' | null;
    fundDomicile?: string | null;
    topHoldings?: UnderlyingHoldingEntry[] | null;
}

export interface SharedUnderlyingStock {
    key: string;
    name: string;
    ticker?: string;
    weightA: number; // 0..100
    weightB: number; // 0..100
    overlapContributionPct: number; // min(weightA, weightB)
}

export interface EtfOverlapPair {
    symbolA: string;
    symbolB: string;
    nameA: string;
    nameB: string;
    overlapPct: number; // 0..100
    sharedCount: number;
    topShared: SharedUnderlyingStock[];
    merA: number | null;
    merB: number | null;
}

export interface ConsolidationHint {
    symbolA: string;
    symbolB: string;
    keepSymbol: string;
    reduceSymbol: string;
    overlapPct: number;
    merDiffBps: number;
    estimatedAnnualSavings: number;
    rationale: string;
}

export interface FundFeeRow {
    symbol: string;
    name: string;
    value: number;
    portfolioWeightPct: number;
    expenseRatio: number | null; // decimal
    expenseRatioPct: number | null; // percent
    expenseRatioSource: 'OVERRIDE' | 'AUTO' | null;
    annualFeeCost: number;
    fundDomicile: string | null;
    holdingsCount: number;
}

export interface EtfOverlapAnalysisResult {
    funds: FundFeeRow[];
    matrixSymbols: string[];
    matrix: number[][]; // overlapPct (0..100), diagonal = 100
    pairs: EtfOverlapPair[];
    consolidationHints: ConsolidationHint[];
    summary: {
        totalPortfolioValue: number;
        totalFundValue: number;
        weightedFundMerPct: number; // funds only
        blendedPortfolioMerPct: number; // includes 0%-MER direct stocks
        annualFeeDrag: number;
        tenYearFeeDrag: number;
        expectedReturnPct: number;
        fundsWithHoldingsCount: number;
        fundsMissingMerCount: number;
    };
}

const FUND_TYPES = new Set(['ETF', 'MUTUALFUND', 'FUND']);

function isFund(c: EtfOverlapConstituent): boolean {
    const upper = (c.type || '').trim().toUpperCase();
    if (FUND_TYPES.has(upper)) return true;
    if (upper === 'EQUITY' || upper === 'CASH' || upper === 'CRYPTO' || upper === 'COMMODITY' || upper === 'BOND') {
        return false;
    }
    return Array.isArray(c.topHoldings) && c.topHoldings.length > 0;
}

export function calculateCompoundedFeeDrag(
    portfolioValue: number,
    blendedMerDecimal: number,
    expectedAnnualReturnDecimal: number = 0.07,
    years: number = 10
): number {
    if (!Number.isFinite(portfolioValue) || portfolioValue <= 0) return 0;
    if (!Number.isFinite(blendedMerDecimal) || blendedMerDecimal <= 0) return 0;
    const r = Number.isFinite(expectedAnnualReturnDecimal) ? expectedAnnualReturnDecimal : 0.07;
    const gross = Math.pow(1 + r, years);
    const net = Math.pow(Math.max(0, 1 + r - blendedMerDecimal), years);
    return Math.max(0, portfolioValue * (gross - net));
}

/**
 * Computes pairwise ETF overlap using dual-class-preserving identity clustering,
 * weighted/blended portfolio MER, 10-year compounded fee drag, and consolidation hints.
 */
export function analyzeEtfOverlapAndFees(
    constituents: EtfOverlapConstituent[],
    options: { expectedReturnPct?: number; minOverlapForHintPct?: number; minMerDiffBps?: number } = {}
): EtfOverlapAnalysisResult {
    const expectedReturnPct =
        typeof options.expectedReturnPct === 'number' && Number.isFinite(options.expectedReturnPct)
            ? options.expectedReturnPct
            : 7;
    const minOverlapForHintPct = options.minOverlapForHintPct ?? 40;
    const minMerDiffBps = options.minMerDiffBps ?? 8; // 0.08%

    const active = (Array.isArray(constituents) ? constituents : []).filter(
        (c) => c && Number.isFinite(c.value) && c.value > 0.01
    );
    const totalPortfolioValue = active.reduce((s, c) => s + c.value, 0);

    const fundConstituents = active.filter(isFund).sort((a, b) => b.value - a.value);
    const totalFundValue = fundConstituents.reduce((s, c) => s + c.value, 0);

    let weightedMerFundNumerator = 0;
    let totalAnnualFeeDrag = 0;
    let fundsMissingMerCount = 0;

    const funds: FundFeeRow[] = fundConstituents.map((c) => {
        const mer =
            typeof c.expenseRatio === 'number' && Number.isFinite(c.expenseRatio) && c.expenseRatio >= 0
                ? c.expenseRatio
                : null;
        if (mer === null) fundsMissingMerCount++;
        const annualFeeCost = mer !== null ? c.value * mer : 0;
        if (mer !== null) {
            weightedMerFundNumerator += c.value * mer;
            totalAnnualFeeDrag += annualFeeCost;
        }
        const sanitized = sanitizeStoredHoldings(c.topHoldings);
        return {
            symbol: c.symbol,
            name: c.name || c.symbol,
            value: c.value,
            portfolioWeightPct: totalPortfolioValue > 0 ? (c.value / totalPortfolioValue) * 100 : 0,
            expenseRatio: mer,
            expenseRatioPct: mer !== null ? mer * 100 : null,
            expenseRatioSource: c.expenseRatioSource ?? null,
            annualFeeCost,
            fundDomicile: c.fundDomicile ?? null,
            holdingsCount: sanitized.length,
        };
    });

    const weightedFundMerDecimal = totalFundValue > 0 ? weightedMerFundNumerator / totalFundValue : 0;
    const blendedMerDecimal = totalPortfolioValue > 0 ? totalAnnualFeeDrag / totalPortfolioValue : 0;
    const tenYearFeeDrag = calculateCompoundedFeeDrag(
        totalPortfolioValue,
        blendedMerDecimal,
        expectedReturnPct / 100,
        10
    );

    // Build shared identity clusters across all holdings of all funds with disclosures
    interface Obs {
        fundIdx: number;
        identity: ParsedSecurityIdentity;
        ticker?: string;
        weight: number; // 0..1
    }

    const fundsWithHoldings = fundConstituents.filter((c) => sanitizeStoredHoldings(c.topHoldings).length > 0);
    const observations: Obs[] = [];

    fundsWithHoldings.forEach((fund, fundIdx) => {
        const rows = sanitizeStoredHoldings(fund.topHoldings);
        for (const h of rows) {
            if (h.weight <= 0) continue;
            const identity = parseSecurityIdentity({
                name: h.name,
                ticker: h.ticker,
                isin: h.isin,
                country: h.country,
            });
            observations.push({
                fundIdx,
                identity,
                ticker: h.ticker,
                weight: h.weight,
            });
        }
    });

    const roots = clusterBySecurityIdentity(observations.map((obs) => obs.identity));
    const groupedClusters = new Map<number, Obs[]>();
    for (let idx = 0; idx < observations.length; idx++) {
        const root = roots[idx];
        let bucket = groupedClusters.get(root);
        if (!bucket) {
            bucket = [];
            groupedClusters.set(root, bucket);
        }
        bucket.push(observations[idx]);
    }
    const mCount = fundsWithHoldings.length;
    const matrix: number[][] = Array.from({ length: mCount }, (_, i) =>
        Array.from({ length: mCount }, (_, j) => (i === j ? 100 : 0))
    );

    // Map pair key "i:j" -> shared items
    const pairSharedMap = new Map<string, SharedUnderlyingStock[]>();

    for (const cluster of groupedClusters.values()) {
        // Aggregate weights per fund inside this cluster
        const weightByFund = new Map<number, number>();
        let bestName = cluster[0].identity.cleanDisplayName || cluster[0].ticker || 'Unknown';
        let bestTicker = cluster[0].ticker;
        let clusterKey = cluster[0].identity.isin
            ? `isin:${cluster[0].identity.isin}`
            : cluster[0].identity.tickerKey || cluster[0].identity.nameKey || bestName;

        for (const obs of cluster) {
            weightByFund.set(obs.fundIdx, (weightByFund.get(obs.fundIdx) || 0) + obs.weight);
            if (!bestTicker && obs.ticker) bestTicker = obs.ticker;
            if (obs.identity.cleanDisplayName && obs.identity.cleanDisplayName.length > bestName.length) {
                bestName = obs.identity.cleanDisplayName;
            }
            if (obs.identity.isin) {
                clusterKey = `isin:${obs.identity.isin}`;
            }
        }

        const activeFundIndices = Array.from(weightByFund.keys()).sort((a, b) => a - b);
        for (let x = 0; x < activeFundIndices.length; x++) {
            const i = activeFundIndices[x];
            const wi = Math.min(1, weightByFund.get(i) || 0);
            for (let y = x + 1; y < activeFundIndices.length; y++) {
                const j = activeFundIndices[y];
                const wj = Math.min(1, weightByFund.get(j) || 0);
                const contrib = Math.min(wi, wj) * 100;
                if (contrib < 0.0001) continue;

                matrix[i][j] += contrib;
                matrix[j][i] += contrib;

                const pk = `${i}:${j}`;
                let list = pairSharedMap.get(pk);
                if (!list) {
                    list = [];
                    pairSharedMap.set(pk, list);
                }
                list.push({
                    key: clusterKey,
                    name: bestName,
                    ticker: bestTicker,
                    weightA: wi * 100,
                    weightB: wj * 100,
                    overlapContributionPct: contrib,
                });
            }
        }
    }

    // Clamp pairwise matrix cells to [0, 100] and build pair summary list
    const pairs: EtfOverlapPair[] = [];
    const consolidationHints: ConsolidationHint[] = [];

    for (let i = 0; i < mCount; i++) {
        for (let j = i + 1; j < mCount; j++) {
            const overlapPct = Math.min(100, Math.round(matrix[i][j] * 100) / 100);
            matrix[i][j] = overlapPct;
            matrix[j][i] = overlapPct;

            const shared = (pairSharedMap.get(`${i}:${j}`) || []).sort(
                (a, b) => b.overlapContributionPct - a.overlapContributionPct
            );
            const fundA = fundsWithHoldings[i];
            const fundB = fundsWithHoldings[j];
            const merA = typeof fundA.expenseRatio === 'number' ? fundA.expenseRatio : null;
            const merB = typeof fundB.expenseRatio === 'number' ? fundB.expenseRatio : null;

            pairs.push({
                symbolA: fundA.symbol,
                symbolB: fundB.symbol,
                nameA: fundA.name || fundA.symbol,
                nameB: fundB.name || fundB.symbol,
                overlapPct,
                sharedCount: shared.length,
                topShared: shared.slice(0, 15),
                merA,
                merB,
            });

            if (overlapPct >= minOverlapForHintPct && merA !== null && merB !== null) {
                const diffBps = Math.round(Math.abs(merA - merB) * 10_000);
                if (diffBps >= minMerDiffBps) {
                    const keepFund = merA <= merB ? fundA : fundB;
                    const reduceFund = merA <= merB ? fundB : fundA;
                    const estimatedAnnualSavings = reduceFund.value * Math.abs(merA - merB);
                    consolidationHints.push({
                        symbolA: fundA.symbol,
                        symbolB: fundB.symbol,
                        keepSymbol: keepFund.symbol,
                        reduceSymbol: reduceFund.symbol,
                        overlapPct,
                        merDiffBps: diffBps,
                        estimatedAnnualSavings,
                        rationale: `${overlapPct.toFixed(0)}% holdings overlap. Redirecting future buys from ${reduceFund.symbol} (${(Math.max(merA, merB) * 100).toFixed(2)}%) into ${keepFund.symbol} (${(Math.min(merA, merB) * 100).toFixed(2)}%) saves ~${diffBps} bps/yr.`,
                    });
                }
            }
        }
    }

    pairs.sort((a, b) => b.overlapPct - a.overlapPct);
    consolidationHints.sort((a, b) => b.estimatedAnnualSavings - a.estimatedAnnualSavings);

    return {
        funds,
        matrixSymbols: fundsWithHoldings.map((f) => f.symbol),
        matrix,
        pairs,
        consolidationHints,
        summary: {
            totalPortfolioValue,
            totalFundValue,
            weightedFundMerPct: weightedFundMerDecimal * 100,
            blendedPortfolioMerPct: blendedMerDecimal * 100,
            annualFeeDrag: totalAnnualFeeDrag,
            tenYearFeeDrag,
            expectedReturnPct,
            fundsWithHoldingsCount: fundsWithHoldings.length,
            fundsMissingMerCount,
        },
    };
}
