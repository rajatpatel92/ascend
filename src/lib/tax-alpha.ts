import type {
    CostBasisMethod,
    OpenTaxLot,
    RealizedDisposalEvent,
} from './tax-lots.ts';
import {
    computeEffectiveCapGainsRatePct,
    resolveOwnerDefaultTaxRates,
} from './tax-proxy-defaults.ts';

export type TaxAlphaJurisdiction = 'CA' | 'US' | 'IN';
export type AccountTaxStatus = 'TAX_FREE' | 'TAX_DEFERRED' | 'TAXABLE';

export interface TaxProxySuggestion {
    proxySymbol: string;
    jurisdiction: TaxAlphaJurisdiction;
    reason: string | null;
    isOwnerSpecific: boolean;
}

export interface TaxAlphaOwnerMeta {
    id: string;
    name: string;
    taxJurisdiction: TaxAlphaJurisdiction;
    costBasisMethod: CostBasisMethod;
    marginalTaxRate?: number | null;
    capitalGainsInclusion?: number | null;
}

export interface TaxAlphaPriceQuote {
    price: number;
    currency: string;
    rateToDisplay: number; // asset native -> display currency
    dividendYield?: number | null; // decimal e.g. 0.025
    exDividendDate?: string | Date | null;
    fundDomicile?: string | null; // 'CA' | 'US' | 'IN' | 'IE' | etc.
    countryAllocations?: unknown;
}

export interface TaxAlphaActivityRecord {
    id?: string;
    date: Date | string;
    type: string;
    symbol: string;
    quantity: number;
    accountId: string | null;
    accountLabel: string;
    taxStatus: AccountTaxStatus;
    ownerName?: string | null;
}

export interface TaxLossCandidate {
    key: string;
    ownerId: string;
    ownerName: string;
    jurisdiction: TaxAlphaJurisdiction;
    methodUsed: CostBasisMethod;
    accountId: string | null;
    accountLabel: string;
    symbol: string;
    quantity: number;
    currentPriceNative: number;
    currentPriceDisplay: number;
    currency: string;
    costBasisNative: number;
    costBasisDisplay: number;
    marketValueNative: number;
    marketValueDisplay: number;
    unrealizedLossDisplay: number; // negative number
    localPriceLossDisplay: number;
    fxLossDisplay: number;
    shortTermLossDisplay: number;
    longTermLossDisplay: number;
    effectiveTaxRatePct: number;
    estimatedTaxSavingsDisplay: number;
    safeRebuyDate: string;
    hasDripHazard: boolean;
    dripHazardNote: string | null;
    washRiskNote: string;
    suggestedProxies: TaxProxySuggestion[];
    lotIds: string[];
}

export type WashConflictSeverity = 'PERMANENT_REGISTERED_DENIAL' | 'DEFERRED_ACB_ADJUSTMENT' | 'DRIP_HAZARD';

export interface WashConflictEvent {
    id: string;
    symbol: string;
    severity: WashConflictSeverity;
    lossSaleDate: string;
    conflictDate: string;
    safeRebuyDate: string;
    daysApart: number;
    lossAmountDisplay: number | null; // null when anonymized for restricted user
    conflictScopeLabel: string;
    isRegisteredPermanentDenial: boolean;
    isAnonymized: boolean;
    reason: string;
}

export interface ActiveCooldownItem {
    symbol: string;
    lossSaleDate: string;
    safeRebuyDate: string;
    daysRemaining: number;
    lossAmountDisplay: number | null;
    isAnonymized: boolean;
    jurisdiction: TaxAlphaJurisdiction;
    suggestedProxies: TaxProxySuggestion[];
    hasDripHazard: boolean;
    dripWarning: string | null;
}

export interface WashCheckResult {
    isHazard: boolean;
    severity: WashConflictSeverity | null;
    reason: string | null;
    safeRebuyDate: string | null;
    conflictScope: string | null;
    isRegisteredPermanentDenial: boolean;
    suggestedProxies: TaxProxySuggestion[];
}

export interface AssetLocationHoldingInput {
    symbol: string;
    name?: string | null;
    investmentType: string;
    accountId: string | null;
    accountLabel: string;
    accountType: string;
    taxStatus: AccountTaxStatus;
    ownerJurisdiction: TaxAlphaJurisdiction;
    valueDisplay: number;
    dividendYield: number; // decimal e.g. 0.02
    fundDomicile?: string | null;
    countryAllocations?: unknown;
}

export interface AssetLocationAuditItem {
    symbol: string;
    accountLabel: string;
    accountType: string;
    taxStatus: AccountTaxStatus;
    ownerJurisdiction: TaxAlphaJurisdiction;
    valueDisplay: number;
    dividendYieldPct: number;
    annualDividendDisplay: number;
    estimatedAnnualLeakDisplay: number;
    status: 'OPTIMAL' | 'SUBOPTIMAL' | 'LEAK';
    ruleCode: string;
    summary: string;
    recommendation: string;
}

export interface AssetLocationAuditResult {
    efficiencyScore: number; // 0..100 dollar-weighted
    totalAuditedValue: number;
    optimalValue: number;
    totalAnnualLeakDisplay: number;
    items: AssetLocationAuditItem[];
    playbook: AssetLocationAuditItem[];
}

export interface DbTaxProxyPair {
    id?: string;
    ownerId?: string | null;
    sourceSymbol: string;
    proxySymbol: string;
    jurisdiction: string;
    reason?: string | null;
}

const DAY_MS = 86_400_000;

function toUtcDay(raw: Date | string): string {
    if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) {
        return raw.slice(0, 10);
    }
    const d = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
    return d.toISOString().slice(0, 10);
}

function addUtcDays(isoDay: string, days: number): string {
    const dt = new Date(`${isoDay}T00:00:00.000Z`);
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
}

function diffUtcDays(aIso: string, bIso: string): number {
    const a = Date.parse(`${aIso}T00:00:00.000Z`);
    const b = Date.parse(`${bIso}T00:00:00.000Z`);
    return Math.round((a - b) / DAY_MS);
}

export function normalizeJurisdiction(raw?: string | null): TaxAlphaJurisdiction {
    const upper = String(raw || 'CA').trim().toUpperCase();
    if (upper === 'US') return 'US';
    if (upper === 'IN') return 'IN';
    return 'CA';
}

export function resolveProxySuggestionsForSymbol(
    symbol: string,
    ownerId: string | null,
    jurisdiction: TaxAlphaJurisdiction,
    pairs: readonly DbTaxProxyPair[]
): TaxProxySuggestion[] {
    const upperSym = symbol.trim().toUpperCase();
    const matched = pairs.filter(
        (p) =>
            p.sourceSymbol.trim().toUpperCase() === upperSym &&
            (ownerId ? !p.ownerId || p.ownerId === ownerId : !p.ownerId)
    );
    // Prioritize owner-specific pairs first, then matching jurisdiction
    matched.sort((a, b) => {
        const aOwner = a.ownerId === ownerId && Boolean(ownerId) ? 0 : 1;
        const bOwner = b.ownerId === ownerId && Boolean(ownerId) ? 0 : 1;
        if (aOwner !== bOwner) return aOwner - bOwner;
        const aJur = normalizeJurisdiction(a.jurisdiction) === jurisdiction ? 0 : 1;
        const bJur = normalizeJurisdiction(b.jurisdiction) === jurisdiction ? 0 : 1;
        return aJur - bJur;
    });

    const seen = new Set<string>();
    const out: TaxProxySuggestion[] = [];
    for (const p of matched) {
        const proxy = p.proxySymbol.trim().toUpperCase();
        if (!proxy || proxy === upperSym || seen.has(proxy)) continue;
        seen.add(proxy);
        out.push({
            proxySymbol: proxy,
            jurisdiction: normalizeJurisdiction(p.jurisdiction),
            reason: p.reason ?? null,
            isOwnerSpecific: Boolean(p.ownerId && p.ownerId === ownerId),
        });
    }
    return out;
}

function detectDripHazard(
    symbol: string,
    quote: TaxAlphaPriceQuote | undefined,
    historicalDripSymbols: ReadonlySet<string>,
    asOfIso: string
): { hasHazard: boolean; note: string | null } {
    const upper = symbol.trim().toUpperCase();
    if (!historicalDripSymbols.has(upper)) {
        return { hasHazard: false, note: null };
    }
    if (quote?.exDividendDate) {
        const exDay = toUtcDay(quote.exDividendDate);
        const daysAway = diffUtcDays(exDay, asOfIso);
        if (daysAway >= -2 && daysAway <= 30) {
            return {
                hasHazard: true,
                note: `Prior DRIP detected and ex-dividend date (${exDay}) is within 30 days — pause automatic DRIP before selling at a loss.`,
            };
        }
    }
    return {
        hasHazard: true,
        note: 'Prior DRIP activity detected in your household for this ticker — verify automatic dividend reinvestment is paused for 30 days.',
    };
}

/**
 * Scans open TAXABLE tax lots for Tax-Loss Harvesting opportunities.
 * Pools by (ownerId, symbol) for CRA_ACB; per (ownerId, accountId, symbol) for lot-based methods.
 */
export function scanTaxLossCandidates(params: {
    openLots: OpenTaxLot[];
    ownersById: Map<string, TaxAlphaOwnerMeta>;
    quotesBySymbol: Map<string, TaxAlphaPriceQuote>;
    proxyPairs: readonly DbTaxProxyPair[];
    historicalDripSymbols: ReadonlySet<string>;
    minLossDisplay?: number;
    taxRateOverridePct?: number | null;
    asOfDate?: Date | string;
}): TaxLossCandidate[] {
    const {
        openLots,
        ownersById,
        quotesBySymbol,
        proxyPairs,
        historicalDripSymbols,
    } = params;
    const minLossDisplay = typeof params.minLossDisplay === 'number' && Number.isFinite(params.minLossDisplay)
        ? Math.max(0, params.minLossDisplay)
        : 250;
    const asOfIso = toUtcDay(params.asOfDate ?? new Date());
    const safeRebuyDate = addUtcDays(asOfIso, 31);

    interface GroupAccum {
        ownerId: string;
        ownerName: string;
        jurisdiction: TaxAlphaJurisdiction;
        methodUsed: CostBasisMethod;
        accountId: string | null;
        accountLabel: string;
        symbol: string;
        quantity: number;
        costBasisNative: number;
        costBasisDisplay: number;
        shortTermQty: number;
        longTermQty: number;
        lotIds: string[];
    }

    const groups = new Map<string, GroupAccum>();

    for (const lot of openLots) {
        if (lot.remainingQuantity <= 1e-8) continue;
        // Strict invariant: NEVER harvest inside registered/tax-sheltered accounts
        if ((lot.taxBucket || '').toUpperCase() !== 'TAXABLE') continue;

        const ownerMeta = ownersById.get(lot.ownerId);
        const jurisdiction = normalizeJurisdiction(ownerMeta?.taxJurisdiction);
        const methodUsed = lot.methodUsed;
        const poolAcrossAccounts = methodUsed === 'CRA_ACB';
        const groupKey = poolAcrossAccounts
            ? `${lot.ownerId}::ACB::${lot.symbol.toUpperCase()}`
            : `${lot.ownerId}::${lot.accountId || 'unassigned'}::${lot.symbol.toUpperCase()}`;

        let g = groups.get(groupKey);
        if (!g) {
            g = {
                ownerId: lot.ownerId,
                ownerName: lot.ownerName || ownerMeta?.name || 'Owner',
                jurisdiction,
                methodUsed,
                accountId: poolAcrossAccounts ? null : lot.accountId,
                accountLabel: poolAcrossAccounts ? 'Pooled Taxable (CRA ACB)' : lot.accountLabel,
                symbol: lot.symbol.toUpperCase(),
                quantity: 0,
                costBasisNative: 0,
                costBasisDisplay: 0,
                shortTermQty: 0,
                longTermQty: 0,
                lotIds: [],
            };
            groups.set(groupKey, g);
        }

        g.quantity += lot.remainingQuantity;
        g.costBasisNative += lot.totalCostNative;
        g.costBasisDisplay += lot.totalCostDisplay;
        if (lot.holdingTerm === 'SHORT_TERM') g.shortTermQty += lot.remainingQuantity;
        else g.longTermQty += lot.remainingQuantity;
        g.lotIds.push(lot.lotId);
    }

    const candidates: TaxLossCandidate[] = [];

    for (const [key, g] of groups.entries()) {
        const quote = quotesBySymbol.get(g.symbol);
        if (!quote || quote.price <= 0 || g.quantity <= 1e-8) continue;

        const rateToDisplay = quote.rateToDisplay > 0 ? quote.rateToDisplay : 1;
        const currentPriceNative = quote.price;
        const currentPriceDisplay = currentPriceNative * rateToDisplay;
        const marketValueNative = g.quantity * currentPriceNative;
        const marketValueDisplay = g.quantity * currentPriceDisplay;
        const unrealizedLossDisplay = marketValueDisplay - g.costBasisDisplay;

        if (unrealizedLossDisplay >= -minLossDisplay || unrealizedLossDisplay >= -0.01) continue;

        // Decompose Local Price P&L vs FX P&L using average acquisition FX rate
        const localPriceGainNative = marketValueNative - g.costBasisNative;
        const localPriceLossDisplay = localPriceGainNative * rateToDisplay;
        const fxLossDisplay = unrealizedLossDisplay - localPriceLossDisplay;

        const stShare = g.quantity > 0 ? g.shortTermQty / g.quantity : 0;
        const ltShare = 1 - stShare;
        const shortTermLossDisplay = unrealizedLossDisplay * stShare;
        const longTermLossDisplay = unrealizedLossDisplay * ltShare;

        const ownerMeta = ownersById.get(g.ownerId);
        let effectiveTaxRatePct: number;
        let estimatedTaxSavingsDisplay: number;

        if (
            typeof params.taxRateOverridePct === 'number' &&
            Number.isFinite(params.taxRateOverridePct) &&
            params.taxRateOverridePct >= 0 &&
            params.taxRateOverridePct <= 100
        ) {
            effectiveTaxRatePct = params.taxRateOverridePct;
            estimatedTaxSavingsDisplay = Math.abs(unrealizedLossDisplay) * (effectiveTaxRatePct / 100);
        } else if (g.jurisdiction === 'US') {
            const ltRate = computeEffectiveCapGainsRatePct({
                taxJurisdiction: 'US',
                marginalTaxRate: ownerMeta?.marginalTaxRate ?? resolveOwnerDefaultTaxRates('US').marginalTaxRate,
                capitalGainsInclusion: ownerMeta?.capitalGainsInclusion ?? 100,
            });
            const stRate = 37;
            estimatedTaxSavingsDisplay =
                Math.abs(shortTermLossDisplay) * (stRate / 100) +
                Math.abs(longTermLossDisplay) * (ltRate / 100);
            effectiveTaxRatePct =
                Math.abs(unrealizedLossDisplay) > 0
                    ? (estimatedTaxSavingsDisplay / Math.abs(unrealizedLossDisplay)) * 100
                    : ltRate;
        } else if (g.jurisdiction === 'IN') {
            const ltRate = computeEffectiveCapGainsRatePct({
                taxJurisdiction: 'IN',
                marginalTaxRate: ownerMeta?.marginalTaxRate ?? resolveOwnerDefaultTaxRates('IN').marginalTaxRate,
                capitalGainsInclusion: ownerMeta?.capitalGainsInclusion ?? 100,
            });
            const stRate = 20;
            estimatedTaxSavingsDisplay =
                Math.abs(shortTermLossDisplay) * (stRate / 100) +
                Math.abs(longTermLossDisplay) * (ltRate / 100);
            effectiveTaxRatePct =
                Math.abs(unrealizedLossDisplay) > 0
                    ? (estimatedTaxSavingsDisplay / Math.abs(unrealizedLossDisplay)) * 100
                    : ltRate;
        } else {
            effectiveTaxRatePct = computeEffectiveCapGainsRatePct({
                taxJurisdiction: 'CA',
                marginalTaxRate: ownerMeta?.marginalTaxRate ?? resolveOwnerDefaultTaxRates('CA').marginalTaxRate,
                capitalGainsInclusion: ownerMeta?.capitalGainsInclusion ?? 50,
            });
            estimatedTaxSavingsDisplay = Math.abs(unrealizedLossDisplay) * (effectiveTaxRatePct / 100);
        }

        const drip = detectDripHazard(g.symbol, quote, historicalDripSymbols, asOfIso);
        const washRiskNote =
            g.jurisdiction === 'IN'
                ? 'India has no statutory 30-day wash-sale rule; avoid same-day circular trades under GAAR prudence.'
                : g.jurisdiction === 'US'
                  ? `IRS 30-day Wash-Sale rule applies across household & IRA accounts. Safe re-buy on or after ${safeRebuyDate}.`
                  : `CRA 30-day Superficial Loss rule applies across owner, spouse & TFSA/RRSP. Safe re-buy on or after ${safeRebuyDate}.`;

        candidates.push({
            key,
            ownerId: g.ownerId,
            ownerName: g.ownerName,
            jurisdiction: g.jurisdiction,
            methodUsed: g.methodUsed,
            accountId: g.accountId,
            accountLabel: g.accountLabel,
            symbol: g.symbol,
            quantity: g.quantity,
            currentPriceNative,
            currentPriceDisplay,
            currency: quote.currency,
            costBasisNative: g.costBasisNative,
            costBasisDisplay: g.costBasisDisplay,
            marketValueNative,
            marketValueDisplay,
            unrealizedLossDisplay,
            localPriceLossDisplay,
            fxLossDisplay,
            shortTermLossDisplay,
            longTermLossDisplay,
            effectiveTaxRatePct: Math.round(effectiveTaxRatePct * 100) / 100,
            estimatedTaxSavingsDisplay: Math.round(estimatedTaxSavingsDisplay * 100) / 100,
            safeRebuyDate,
            hasDripHazard: drip.hasHazard,
            dripHazardNote: drip.note,
            washRiskNote,
            suggestedProxies: resolveProxySuggestionsForSymbol(g.symbol, g.ownerId, g.jurisdiction, proxyPairs),
            lotIds: g.lotIds,
        });
    }

    return candidates.sort((a, b) => b.estimatedTaxSavingsDisplay - a.estimatedTaxSavingsDisplay);
}

const REACQUISITION_TYPES = new Set(['BUY', 'DRIP', 'TRANSFER_IN', 'ADD']);

/**
 * Scans [-30, +30] calendar days around every taxable loss disposal across ALL household accounts.
 * Strictly anonymizes account labels and loss amounts when an account is outside `accessibleAccountIds`.
 */
export function scanHouseholdWashAndSuperficialEvents(params: {
    realizedDisposals: RealizedDisposalEvent[];
    allHouseholdActivities: TaxAlphaActivityRecord[];
    accountTaxStatusById: Map<string, AccountTaxStatus>;
    accessibleAccountIds: Set<string> | null; // null = unrestricted (ADMIN / full access)
    quotesBySymbol: Map<string, TaxAlphaPriceQuote>;
    proxyPairs: readonly DbTaxProxyPair[];
    historicalDripSymbols: ReadonlySet<string>;
    ownerJurisdiction?: TaxAlphaJurisdiction;
    visibleSymbols?: ReadonlySet<string> | null;
    asOfDate?: Date | string;
}): {
    conflicts: WashConflictEvent[];
    activeCooldowns: ActiveCooldownItem[];
    dripHazards: Array<{ symbol: string; note: string; exDividendDate: string | null }>;
} {
    const {
        realizedDisposals,
        allHouseholdActivities,
        accountTaxStatusById,
        accessibleAccountIds,
        quotesBySymbol,
        proxyPairs,
        historicalDripSymbols,
        visibleSymbols = null,
    } = params;
    const jurisdiction = params.ownerJurisdiction ?? 'CA';
    const asOfIso = toUtcDay(params.asOfDate ?? new Date());

    const isAccessible = (accountId: string | null): boolean => {
        if (accessibleAccountIds === null) return true;
        if (!accountId) return false;
        return accessibleAccountIds.has(accountId);
    };

    const isSymbolVisible = (sym: string): boolean => {
        if (accessibleAccountIds === null || visibleSymbols === null) return true;
        return visibleSymbols.has(sym.trim().toUpperCase());
    };

    const taxableLosses = realizedDisposals.filter((d) => {
        if (d.totalRealizedGainDisplay >= -0.01) return false;
        const taxStatus = d.accountId ? accountTaxStatusById.get(d.accountId) : 'TAXABLE';
        return (taxStatus || 'TAXABLE') === 'TAXABLE';
    });

    const conflicts: WashConflictEvent[] = [];
    const cooldownBySymbol = new Map<string, ActiveCooldownItem>();

    // Index reacquisition activities by upper-case symbol
    const reacqsBySymbol = new Map<string, TaxAlphaActivityRecord[]>();
    for (const act of allHouseholdActivities) {
        const upperType = String(act.type || '').trim().toUpperCase();
        if (!REACQUISITION_TYPES.has(upperType)) continue;
        const sym = act.symbol.trim().toUpperCase();
        if (!sym) continue;
        let list = reacqsBySymbol.get(sym);
        if (!list) {
            list = [];
            reacqsBySymbol.set(sym, list);
        }
        list.push(act);
    }

    for (const disposal of taxableLosses) {
        const sym = disposal.symbol.trim().toUpperCase();
        if (!isSymbolVisible(sym)) continue;
        const saleDay = toUtcDay(disposal.date);
        const safeRebuyDate = addUtcDays(saleDay, 31);
        const daysRemaining = diffUtcDays(safeRebuyDate, asOfIso);
        const disposalAccessible = isAccessible(disposal.accountId);

        if (daysRemaining > 0 && jurisdiction !== 'IN') {
            const existing = cooldownBySymbol.get(sym);
            const drip = detectDripHazard(sym, quotesBySymbol.get(sym), historicalDripSymbols, asOfIso);
            if (!existing || safeRebuyDate > existing.safeRebuyDate) {
                cooldownBySymbol.set(sym, {
                    symbol: sym,
                    lossSaleDate: saleDay,
                    safeRebuyDate,
                    daysRemaining,
                    lossAmountDisplay: disposalAccessible ? disposal.totalRealizedGainDisplay : null,
                    isAnonymized: !disposalAccessible,
                    jurisdiction,
                    suggestedProxies: resolveProxySuggestionsForSymbol(sym, null, jurisdiction, proxyPairs),
                    hasDripHazard: drip.hasHazard,
                    dripWarning: drip.note,
                });
            }
        }

        if (jurisdiction === 'IN') continue;

        const reacqs = reacqsBySymbol.get(sym) || [];
        for (const buy of reacqs) {
            const buyDay = toUtcDay(buy.date);
            const daysApart = Math.abs(diffUtcDays(buyDay, saleDay));
            if (daysApart > 30) continue;

            const isRegistered = buy.taxStatus === 'TAX_FREE' || buy.taxStatus === 'TAX_DEFERRED';
            const buyAccessible = isAccessible(buy.accountId);
            const anonymized = !buyAccessible || !disposalAccessible;

            const conflictScopeLabel = buyAccessible
                ? buy.accountLabel
                : isRegistered
                  ? 'Affiliated household registered account'
                  : 'Affiliated household taxable account';

            conflicts.push({
                id: `${disposal.activityId}::${buy.id || buyDay}::${sym}`,
                symbol: sym,
                severity: isRegistered ? 'PERMANENT_REGISTERED_DENIAL' : 'DEFERRED_ACB_ADJUSTMENT',
                lossSaleDate: saleDay,
                conflictDate: buyDay,
                safeRebuyDate,
                daysApart,
                lossAmountDisplay: disposalAccessible ? disposal.totalRealizedGainDisplay : null,
                conflictScopeLabel,
                isRegisteredPermanentDenial: isRegistered,
                isAnonymized: anonymized,
                reason: isRegistered
                    ? `Loss sale (${saleDay}) matched by ${buy.type} on ${buyDay} in ${conflictScopeLabel}. Loss may be PERMANENTLY DENIED under CRA ITA s.40(2)(g)(i) / IRS Rev. Rul. 2008-5.`
                    : `Loss sale (${saleDay}) matched by ${buy.type} on ${buyDay} in ${conflictScopeLabel} (${daysApart}d apart). Loss is deferred and added to replacement lot cost basis.`,
            });
        }
    }

    const dripHazards: Array<{ symbol: string; note: string; exDividendDate: string | null }> = [];
    for (const sym of historicalDripSymbols) {
        if (!isSymbolVisible(sym)) continue;
        const quote = quotesBySymbol.get(sym);
        if (quote?.exDividendDate) {
            const exDay = toUtcDay(quote.exDividendDate);
            const delta = diffUtcDays(exDay, asOfIso);
            if (delta >= -2 && delta <= 30) {
                dripHazards.push({
                    symbol: sym,
                    exDividendDate: exDay,
                    note: `Automatic DRIP hazard: ex-dividend on ${exDay} (${delta >= 0 ? `in ${delta}d` : 'recent'}). Disable DRIP before harvesting losses.`,
                });
            }
        }
    }

    conflicts.sort((a, b) => {
        if (a.isRegisteredPermanentDenial !== b.isRegisteredPermanentDenial) {
            return a.isRegisteredPermanentDenial ? -1 : 1;
        }
        return b.conflictDate.localeCompare(a.conflictDate);
    });

    const activeCooldowns = Array.from(cooldownBySymbol.values()).sort(
        (a, b) => b.daysRemaining - a.daysRemaining
    );

    return { conflicts, activeCooldowns, dripHazards };
}

/**
 * Lightweight pre-trade check called by AddActivityForm and Rebalancer 30-Day Shield.
 */
export function checkProposedTradeWashHazard(params: {
    symbol: string;
    date: string;
    type: string;
    accountId: string | null;
    accountTaxStatus: AccountTaxStatus;
    realizedDisposals: RealizedDisposalEvent[];
    accountTaxStatusById: Map<string, AccountTaxStatus>;
    accessibleAccountIds: Set<string> | null;
    proxyPairs: readonly DbTaxProxyPair[];
    ownerJurisdiction?: TaxAlphaJurisdiction;
}): WashCheckResult {
    const upperType = String(params.type || '').trim().toUpperCase();
    const sym = String(params.symbol || '').trim().toUpperCase();
    const jurisdiction = params.ownerJurisdiction ?? 'CA';

    if (!sym || !REACQUISITION_TYPES.has(upperType) || jurisdiction === 'IN') {
        return {
            isHazard: false,
            severity: null,
            reason: null,
            safeRebuyDate: null,
            conflictScope: null,
            isRegisteredPermanentDenial: false,
            suggestedProxies: [],
        };
    }

    const tradeDay = toUtcDay(params.date);
    const matchingLoss = params.realizedDisposals
        .filter((d) => {
            if (d.symbol.trim().toUpperCase() !== sym) return false;
            if (d.totalRealizedGainDisplay >= -0.01) return false;
            const taxStatus = d.accountId ? params.accountTaxStatusById.get(d.accountId) : 'TAXABLE';
            if ((taxStatus || 'TAXABLE') !== 'TAXABLE') return false;
            const lossDay = toUtcDay(d.date);
            return Math.abs(diffUtcDays(tradeDay, lossDay)) <= 30;
        })
        .sort((a, b) => b.date.localeCompare(a.date))[0];

    if (!matchingLoss) {
        return {
            isHazard: false,
            severity: null,
            reason: null,
            safeRebuyDate: null,
            conflictScope: null,
            isRegisteredPermanentDenial: false,
            suggestedProxies: [],
        };
    }

    const lossDay = toUtcDay(matchingLoss.date);
    const safeRebuyDate = addUtcDays(lossDay, 31);
    const isRegistered = params.accountTaxStatus === 'TAX_FREE' || params.accountTaxStatus === 'TAX_DEFERRED';
    const isLossAccessible =
        params.accessibleAccountIds === null ||
        (matchingLoss.accountId ? params.accessibleAccountIds.has(matchingLoss.accountId) : false);
    const conflictScope = isLossAccessible
        ? matchingLoss.accountLabel
        : 'Affiliated household taxable account';

    return {
        isHazard: true,
        severity: isRegistered ? 'PERMANENT_REGISTERED_DENIAL' : 'DEFERRED_ACB_ADJUSTMENT',
        reason: isRegistered
            ? `${sym} was sold at a loss on ${lossDay} (${conflictScope}). Buying in a registered account within 30 days risks PERMANENT loss denial. Safe re-buy: ${safeRebuyDate}.`
            : `${sym} was sold at a loss on ${lossDay} (${conflictScope}). Buying back before ${safeRebuyDate} triggers superficial/wash-sale deferral (loss added to ACB).`,
        safeRebuyDate,
        conflictScope,
        isRegisteredPermanentDenial: isRegistered,
        suggestedProxies: resolveProxySuggestionsForSymbol(sym, null, jurisdiction, params.proxyPairs),
    };
}

function isUsEquityDomiciled(h: AssetLocationHoldingInput): boolean {
    if ((h.fundDomicile || '').toUpperCase() === 'US') return true;
    const sym = h.symbol.toUpperCase();
    return !sym.includes('.') && h.investmentType.toUpperCase() !== 'CRYPTO';
}

function holdsSignificantUsOrIntl(h: AssetLocationHoldingInput): { usPct: number; intlPct: number } {
    const entries: Array<{ name: string; weight: number }> = [];
    const pushObjEntries = (obj: Record<string, unknown>) => {
        const rawName = obj.name ?? obj.country;
        const rawWeight = obj.weight ?? obj.percentage;
        if (rawName !== undefined && rawWeight !== undefined) {
            const name = String(rawName).trim().toLowerCase();
            const w = Number(rawWeight);
            if (name && Number.isFinite(w) && w > 0) {
                entries.push({ name, weight: w });
            }
            return;
        }
        for (const [k, v] of Object.entries(obj)) {
            const name = k.trim().toLowerCase();
            const w = Number(v);
            if (name && Number.isFinite(w) && w > 0) {
                entries.push({ name, weight: w });
            }
        }
    };

    if (Array.isArray(h.countryAllocations)) {
        for (const item of h.countryAllocations) {
            if (!item || typeof item !== 'object') continue;
            pushObjEntries(item as Record<string, unknown>);
        }
    } else if (h.countryAllocations && typeof h.countryAllocations === 'object') {
        pushObjEntries(h.countryAllocations as Record<string, unknown>);
    }

    if (entries.length === 0) return { usPct: 0, intlPct: 0 };

    const totalSum = entries.reduce((s, e) => s + e.weight, 0);
    const scale = totalSum > 1.5 ? 1 : 100;

    let usPct = 0;
    let intlPct = 0;
    for (const e of entries) {
        const pct = e.weight * scale;
        if (/\b(united states|u\.s\.a?\.?|usa|us)\b/.test(e.name)) {
            usPct += pct;
        } else if (
            !/\b(canada|ca)\b/.test(e.name) &&
            !/\b(unspecified|unknown|other|cash)\b/.test(e.name)
        ) {
            intlPct += pct;
        }
    }
    return { usPct, intlPct };
}

/**
 * Pure Asset Location & Foreign Withholding Tax (FWT) Leak Auditor (CA -> US -> IN).
 */
export function auditAssetLocationAndFwt(holdings: AssetLocationHoldingInput[]): AssetLocationAuditResult {
    const active = holdings.filter((h) => h.valueDisplay > 1 && h.investmentType.toUpperCase() !== 'CASH');
    const items: AssetLocationAuditItem[] = [];

    let totalAuditedValue = 0;
    let optimalValue = 0;
    let totalAnnualLeakDisplay = 0;

    for (const h of active) {
        totalAuditedValue += h.valueDisplay;
        const yieldDec = Math.max(0, Number.isFinite(h.dividendYield) ? h.dividendYield : 0);
        const annualDiv = h.valueDisplay * yieldDec;
        const upperType = h.accountType.trim().toUpperCase();
        const invUpper = h.investmentType.trim().toUpperCase();
        const isBondOrReit = invUpper === 'BOND' || invUpper === 'REIT' || invUpper === 'FIXED_INCOME';
        const isCanadianListed = /\.(TO|V|NE|CN)$/i.test(h.symbol);
        const isUsListed = isUsEquityDomiciled(h);
        const { usPct, intlPct } = holdsSignificantUsOrIntl(h);

        let status: AssetLocationAuditItem['status'] = 'OPTIMAL';
        let ruleCode = 'OPTIMAL';
        let estimatedAnnualLeakDisplay = 0;
        let summary = 'Well-placed for current account wrapper.';
        let recommendation = 'No action required.';

        if (h.ownerJurisdiction === 'CA') {
            if (isUsListed && (upperType === 'RRSP' || upperType === 'LIRA' || upperType === 'RRIF')) {
                ruleCode = 'CA_RRSP_TREATY_XXI_EXEMPT';
                summary = 'US-listed holding inside RRSP/LIRA enjoys 0% IRS withholding under Canada–US Tax Treaty Article XXI.';
                recommendation = 'Keep in RRSP/LIRA.';
            } else if (isUsListed && (upperType === 'TFSA' || upperType === 'FHSA' || upperType === 'RESP')) {
                status = 'LEAK';
                ruleCode = 'CA_TFSA_US_FWT_LEAK';
                estimatedAnnualLeakDisplay = annualDiv * 0.15;
                summary = '15% unrecoverable IRS Foreign Withholding Tax (FWT) on US dividends inside TFSA/FHSA/RESP.';
                recommendation = 'Redirect new US-dividend purchases to RRSP (0% Treaty XXI) or hold lower-yield growth assets here.';
            } else if (isCanadianListed && (upperType === 'RRSP' || upperType === 'LIRA') && usPct >= 50) {
                status = 'LEAK';
                ruleCode = 'CA_WRAPPER_IN_RRSP_L1_FWT';
                estimatedAnnualLeakDisplay = annualDiv * (usPct / 100) * 0.15;
                summary = 'Canadian-listed US equity wrapper inside RRSP loses 15% Level-1 US withholding tax (Treaty XXI does not apply to CA wrappers).';
                recommendation = 'For large balances, consider directing new RRSP contributions into US-listed equivalents (e.g., VOO/VTI via Norbert’s Gambit).';
            } else if (isCanadianListed && h.taxStatus !== 'TAXABLE' && intlPct >= 40) {
                status = 'SUBOPTIMAL';
                ruleCode = 'CA_TWO_TIER_INTL_FWT';
                estimatedAnnualLeakDisplay = annualDiv * (intlPct / 100) * 0.15;
                summary = 'Potential 2-tier foreign withholding drag if Canadian ETF wraps a US-listed international ETF.';
                recommendation = 'Prefer direct Canadian-domiciled ETFs holding international equities directly when adding new contributions.';
            } else if (isBondOrReit && h.taxStatus === 'TAXABLE') {
                status = 'SUBOPTIMAL';
                ruleCode = 'CA_HIGH_INCOME_IN_TAXABLE';
                estimatedAnnualLeakDisplay = annualDiv * 0.2;
                summary = 'Interest / REIT distributions in Non-Registered accounts are taxed at full marginal income rates.';
                recommendation = 'Direct future fixed-income/REIT contributions into TFSA or RRSP first.';
            }
        } else if (h.ownerJurisdiction === 'US') {
            if (isBondOrReit && h.taxStatus === 'TAXABLE') {
                status = 'SUBOPTIMAL';
                ruleCode = 'US_BONDS_IN_TAXABLE';
                estimatedAnnualLeakDisplay = annualDiv * 0.15;
                summary = 'Taxable bonds/REITs generate ordinary income taxed above qualified-dividend/LTCG rates.';
                recommendation = 'Locate bonds/REITs inside 401(k) or Traditional IRA with new contributions.';
            } else if (intlPct >= 50 && h.taxStatus !== 'TAXABLE') {
                status = 'SUBOPTIMAL';
                ruleCode = 'US_INTL_NO_FTC_IN_IRA';
                estimatedAnnualLeakDisplay = annualDiv * 0.1;
                summary = 'Foreign Tax Credit (FTC) cannot be claimed inside IRA/Roth/401(k) accounts.';
                recommendation = 'When room permits, favor international ETFs (e.g., VXUS) in taxable accounts to recover FWT.';
            }
        } else if (h.ownerJurisdiction === 'IN') {
            if (isBondOrReit && h.taxStatus === 'TAXABLE') {
                status = 'SUBOPTIMAL';
                ruleCode = 'IN_DEBT_SLAB_RATE';
                estimatedAnnualLeakDisplay = annualDiv * 0.2;
                summary = 'Indian debt/high-coupon interest is taxed at marginal slab rate (and NRO accounts carry 30% TDS).';
                recommendation = 'Compare NRE (tax-exempt interest) or equity-oriented tax-efficient wrappers for new contributions.';
            }
        }

        if (status === 'OPTIMAL') {
            optimalValue += h.valueDisplay;
        }
        totalAnnualLeakDisplay += estimatedAnnualLeakDisplay;

        items.push({
            symbol: h.symbol,
            accountLabel: h.accountLabel,
            accountType: h.accountType,
            taxStatus: h.taxStatus,
            ownerJurisdiction: h.ownerJurisdiction,
            valueDisplay: h.valueDisplay,
            dividendYieldPct: yieldDec * 100,
            annualDividendDisplay: annualDiv,
            estimatedAnnualLeakDisplay: Math.round(estimatedAnnualLeakDisplay * 100) / 100,
            status,
            ruleCode,
            summary,
            recommendation,
        });
    }

    const efficiencyScore = totalAuditedValue > 0 ? Math.round((optimalValue / totalAuditedValue) * 100) : 100;
    const playbook = items
        .filter((i) => i.status !== 'OPTIMAL')
        .sort((a, b) => b.estimatedAnnualLeakDisplay - a.estimatedAnnualLeakDisplay);

    return {
        efficiencyScore,
        totalAuditedValue,
        optimalValue,
        totalAnnualLeakDisplay: Math.round(totalAnnualLeakDisplay * 100) / 100,
        items: items.sort((a, b) => b.estimatedAnnualLeakDisplay - a.estimatedAnnualLeakDisplay),
        playbook,
    };
}
