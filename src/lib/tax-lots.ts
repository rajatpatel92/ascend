import { ACTIVE_QUANTITY_EPSILON, buildBehaviorMap, normalizeActivityType } from './activity-helpers.ts';
import { resolveHistoricalPairRate, toIsoDayKey, type FxLookupTable } from './fx-historical.ts';

export type CostBasisMethod = 'CRA_ACB' | 'FIFO' | 'HIFO' | 'LIFO' | 'SPEC_ID' | 'INDIA_FIFO';
export type TaxJurisdiction = 'CA' | 'US' | 'IN';
export type HoldingTerm = 'SHORT_TERM' | 'LONG_TERM' | 'MIXED' | 'ACB_POOLED';

export const VALID_COST_BASIS_METHODS: readonly CostBasisMethod[] = [
    'CRA_ACB',
    'FIFO',
    'HIFO',
    'LIFO',
    'SPEC_ID',
    'INDIA_FIFO',
] as const;

export const VALID_TAX_JURISDICTIONS: readonly TaxJurisdiction[] = ['CA', 'US', 'IN'] as const;

export interface LotSelectionEntry {
    lotId: string;
    quantity: number;
}

export interface TaxLotOwnerShare {
    ownerId: string;
    ownerName: string;
    ownershipPercent: number;
    costBasisMethod?: CostBasisMethod | string | null;
    taxJurisdiction?: TaxJurisdiction | string | null;
}

export interface TaxLotAccountMeta {
    id: string;
    name: string;
    displayName?: string | null;
    type: string;
    currency: string;
    taxStatus?: 'TAX_FREE' | 'TAX_DEFERRED' | 'TAXABLE' | string;
    costBasisMethodOverride?: CostBasisMethod | string | null;
    ownerships?: TaxLotOwnerShare[];
}

export interface TaxLotActivityInput {
    id?: string;
    type: string;
    date: Date | string;
    quantity: number;
    price: number;
    fee?: number | null;
    currency?: string | null;
    accountId?: string | null;
    platformId?: string | null;
    platform?: { name?: string | null } | null;
    account?: TaxLotAccountMeta | null;
    investment?: { symbol: string; currencyCode?: string | null; currency?: string | null } | null;
    fxRateToUsd?: number | null;
    fxRateSource?: string | null;
    lotSelection?: unknown;
}

export interface OpenTaxLot {
    lotId: string;
    sourceActivityId: string;
    accountId: string | null;
    accountLabel: string;
    ownerId: string;
    ownerName: string;
    symbol: string;
    taxBucket: string;
    acquiredDate: string;
    originalQuantity: number;
    remainingQuantity: number;
    unitCostNative: number;
    totalCostNative: number;
    fxRateAtAcquisitionToDisplay: number;
    totalCostDisplay: number;
    holdingDays: number;
    holdingTerm: Exclude<HoldingTerm, 'MIXED'>;
    isDrip: boolean;
    methodUsed: CostBasisMethod;
}

export interface RealizedDisposalEvent {
    activityId: string;
    date: string;
    accountId: string | null;
    accountLabel: string;
    ownerId: string;
    ownerName: string;
    symbol: string;
    quantitySold: number;
    proceedsNative: number;
    proceedsDisplay: number;
    costBasisRemovedNative: number;
    costBasisRemovedDisplay: number;
    realizedGainNative: number;
    localPriceGainDisplay: number;
    fxGainDisplay: number;
    totalRealizedGainDisplay: number;
    shortTermGainDisplay: number;
    longTermGainDisplay: number;
    holdingTerm: HoldingTerm;
    methodUsed: CostBasisMethod;
    notes?: string;
}

export interface NegativeAcbGainEvent {
    activityId: string;
    date: string;
    ownerId: string;
    ownerName: string;
    symbol: string;
    excessRocDisplay: number;
    excessRocNative: number;
}

export interface AcbAuditEvent {
    activityId: string;
    date: string;
    type: 'RETURN_OF_CAPITAL' | 'PHANTOM_DIST' | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'NEGATIVE_ACB_GAIN';
    ownerId: string;
    ownerName: string;
    accountId: string | null;
    symbol: string;
    amountNative: number;
    amountDisplay: number;
    resultingAcbDisplay: number;
    resultingQuantity: number;
    note?: string;
}

export interface SymbolFxReturnSummary {
    quantity: number;
    costBasisNative: number;
    costBasisDisplay: number;
    currentValueNative: number;
    currentValueDisplay: number;
    localGainDisplay: number;
    fxGainDisplay: number;
    totalGainDisplay: number;
    realizedGainNative: number;
    realizedGainDisplay: number;
    realizedLocalGainDisplay: number;
    realizedFxGainDisplay: number;
    avgAcqFxToDisplay: number;
    openLotCount: number;
    primaryMethod: CostBasisMethod;
    openLots: OpenTaxLot[];
    realizedDisposals: RealizedDisposalEvent[];
    negativeAcbGains: NegativeAcbGainEvent[];
    acbAuditEvents: AcbAuditEvent[];
}

export interface ReplayTaxLotsResult {
    bySymbol: Map<string, SymbolFxReturnSummary>;
    openLots: OpenTaxLot[];
    realizedDisposals: RealizedDisposalEvent[];
    negativeAcbGains: NegativeAcbGainEvent[];
    acbAuditEvents: AcbAuditEvent[];
    accountCostBySymbolAccount: Map<string, { costBasisDisplay: number; costBasisNative: number }>;
}

interface InternalLot {
    lotId: string;
    sourceActivityId: string;
    sequence: number;
    accountId: string | null;
    accountLabel: string;
    ownerId: string;
    ownerName: string;
    symbol: string;
    taxBucket: string;
    acquiredDate: string;
    originalQuantity: number;
    remainingQuantity: number;
    totalCostNative: number;
    totalCostDisplay: number;
    isDrip: boolean;
    methodUsed: CostBasisMethod;
}

interface InternalAcbPool {
    ownerId: string;
    ownerName: string;
    taxBucket: string;
    symbol: string;
    quantity: number;
    acbNative: number;
    acbDisplay: number;
}

const MS_PER_DAY = 86_400_000;
const DUST_EPS = 1e-9;

export function normalizeCostBasisMethod(raw: unknown, fallback: CostBasisMethod = 'CRA_ACB'): CostBasisMethod {
    const upper = String(raw ?? '').trim().toUpperCase();
    if ((VALID_COST_BASIS_METHODS as readonly string[]).includes(upper)) {
        return upper as CostBasisMethod;
    }
    return fallback;
}

function classifyTaxBucket(account: TaxLotAccountMeta | null | undefined, accountId: string | null, method: CostBasisMethod): { bucket: string; isTaxable: boolean } {
    const taxStatus = String(account?.taxStatus || '').trim().toUpperCase();
    const accTypeUpper = String(account?.type || '').trim().toUpperCase();
    const isSheltered =
        taxStatus === 'TAX_FREE' ||
        taxStatus === 'TAX_DEFERRED' ||
        [
            'TFSA',
            'RRSP',
            'RRIF',
            'FHSA',
            'RESP',
            'RDSP',
            'LIRA',
            'LIF',
            'ROTH IRA',
            '401(K)',
            '403(B)',
            'TRADITIONAL IRA',
            'SEP IRA',
            'SIMPLE IRA',
            'HSA',
            'ISA',
            'PPF',
            'EPF',
            'NPS',
            'NRE',
        ].includes(accTypeUpper);

    if (isSheltered) {
        return { bucket: `SHELTERED:${accountId || 'unassigned'}`, isTaxable: false };
    }
    if (method === 'CRA_ACB') {
        // CRA mandates identical-property pooling across ALL taxable accounts of the same beneficial owner
        return { bucket: 'TAXABLE', isTaxable: true };
    }
    // US lot accounting & India Demat FIFO track lots per account
    return { bucket: `TAXABLE:${accountId || 'unassigned'}`, isTaxable: true };
}

function parseLotSelection(raw: unknown): LotSelectionEntry[] {
    if (!Array.isArray(raw)) return [];
    const result: LotSelectionEntry[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue;
        const lotId = typeof (entry as { lotId?: unknown }).lotId === 'string'
            ? (entry as { lotId: string }).lotId.trim()
            : '';
        const qty = Number((entry as { quantity?: unknown }).quantity);
        if (lotId && Number.isFinite(qty) && qty > 0) {
            result.push({ lotId, quantity: qty });
        }
    }
    return result;
}

function daysBetweenIso(startIso: string, endIso: string): number {
    if (!startIso || !endIso) return 0;
    const s = Date.parse(`${startIso}T00:00:00Z`);
    const e = Date.parse(`${endIso}T00:00:00Z`);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
    return Math.max(0, Math.floor((e - s) / MS_PER_DAY));
}

function getSameDaySortRank(type: string, behavior: string): number {
    const norm = normalizeActivityType(type);
    if (norm === 'TRANSFER_OUT') return 5;
    if (norm === 'TRANSFER_IN') return 6;
    if (behavior === 'ADD') return norm === 'DRIP' ? 1 : 0;
    if (behavior === 'SPLIT') return 2;
    if (behavior === 'PHANTOM_DIST') return 3;
    if (behavior === 'ROC') return 4;
    if (behavior === 'REMOVE') return 7;
    return 8;
}

function decomposeGain(params: {
    qty: number;
    endUnitNativeNet: number;
    costBasisNative: number;
    costBasisDisplay: number;
    endTotalDisplay: number;
    currentFxToDisplay: number;
}): { localGainDisplay: number; fxGainDisplay: number; totalGainDisplay: number; avgAcqFx: number } {
    const { qty, endUnitNativeNet, costBasisNative, costBasisDisplay, endTotalDisplay, currentFxToDisplay } = params;
    const totalGainDisplay = endTotalDisplay - costBasisDisplay;
    const avgAcqFx = costBasisNative > DUST_EPS ? costBasisDisplay / costBasisNative : currentFxToDisplay;
    const avgAcqUnitNative = qty > DUST_EPS ? costBasisNative / qty : 0;
    const localGainDisplay = qty > DUST_EPS ? (endUnitNativeNet - avgAcqUnitNative) * qty * avgAcqFx : 0;
    const fxGainDisplay = totalGainDisplay - localGainDisplay;
    return {
        localGainDisplay,
        fxGainDisplay,
        totalGainDisplay,
        avgAcqFx,
    };
}

/**
 * Pure, deterministic O(N log N) multi-jurisdiction tax-lot & trade-date FX replay engine.
 * Priority: Canada (CRA_ACB cross-account taxable pooling + ROC/PHANTOM_DIST),
 * United States (FIFO/HIFO/LIFO/SPEC_ID with ST/LT clocks), India (INDIA_FIFO per-account).
 */
export function replayTaxLotsAndCostBasis(params: {
    activities: TaxLotActivityInput[];
    displayCurrency: string;
    fxLookup: FxLookupTable;
    currentPricesBySymbol?: Map<string, { price: number; currency: string }>;
    spotUsdToDisplay?: number;
    spotFromToUsdByCurrency?: Record<string, number>;
    currentRatesByCurrency?: Map<string, number>;
    behaviorMap?: Map<string, string>;
    accountMetaById?: Map<string, TaxLotAccountMeta>;
    defaultCostBasisMethod?: CostBasisMethod;
    asOfDate?: Date | string;
}): ReplayTaxLotsResult {
    const {
        activities,
        fxLookup,
        currentPricesBySymbol = new Map(),
        spotUsdToDisplay = 1,
        spotFromToUsdByCurrency = {},
        currentRatesByCurrency,
        behaviorMap = buildBehaviorMap([]),
        accountMetaById = new Map(),
        defaultCostBasisMethod = 'CRA_ACB',
    } = params;

    const displayCurrency = String(params.displayCurrency || 'USD').trim().toUpperCase() || 'USD';
    const asOfIso = params.asOfDate ? toIsoDayKey(params.asOfDate) : toIsoDayKey(new Date());

    // Filter to valid security activities and sort deterministically
    const prepared = activities
        .filter((a) => Boolean(a?.investment?.symbol))
        .map((act, idx) => {
            const normType = normalizeActivityType(act.type);
            const behavior = behaviorMap.get(act.type) || behaviorMap.get(normType) || 'NEUTRAL';
            const isoDate = toIsoDayKey(act.date);
            return {
                act,
                idx,
                normType,
                behavior,
                isoDate,
                rank: getSameDaySortRank(act.type, behavior),
            };
        })
        .sort((a, b) => {
            if (a.isoDate !== b.isoDate) return a.isoDate.localeCompare(b.isoDate);
            if (a.rank !== b.rank) return a.rank - b.rank;
            return a.idx - b.idx;
        });

    const acbPools = new Map<string, InternalAcbPool>();
    const lotsByBucket = new Map<string, InternalLot[]>();
    const appliedSplits = new Set<string>();
    const usedLotIds = new Set<string>();
    const pendingTransfers = new Map<string, Array<{
        quantity: number;
        totalCostNative: number;
        totalCostDisplay: number;
        acquiredDate: string;
        isDrip: boolean;
    }>>();
    const allDisposals: RealizedDisposalEvent[] = [];
    const negativeAcbGains: NegativeAcbGainEvent[] = [];
    const acbAuditEvents: AcbAuditEvent[] = [];
    const primaryMethodBySymbol = new Map<string, CostBasisMethod>();

    const makeDeterministicLotId = (actId: string, ownerId: string): string => {
        const base = `${actId}:${ownerId}`;
        if (!usedLotIds.has(base)) {
            usedLotIds.add(base);
            return base;
        }
        let suffix = 2;
        while (usedLotIds.has(`${base}:${suffix}`)) suffix += 1;
        const unique = `${base}:${suffix}`;
        usedLotIds.add(unique);
        return unique;
    };

    const resolveOwnersForActivity = (act: TaxLotActivityInput): TaxLotOwnerShare[] => {
        const meta = (act.accountId ? accountMetaById.get(act.accountId) : undefined) || act.account;
        if (meta?.ownerships && meta.ownerships.length > 0) {
            return meta.ownerships.filter((o: TaxLotOwnerShare) => Number.isFinite(o.ownershipPercent) && o.ownershipPercent > 0);
        }
        const fallbackName = (meta?.name || 'Unassigned').trim() || 'Unassigned';
        return [
            {
                ownerId: fallbackName.toLowerCase(),
                ownerName: fallbackName,
                ownershipPercent: 100,
                costBasisMethod: meta?.costBasisMethodOverride || defaultCostBasisMethod,
            },
        ];
    };

    const resolveMethod = (meta: TaxLotAccountMeta | null | undefined, owner: TaxLotOwnerShare): CostBasisMethod => {
        if (meta?.costBasisMethodOverride) {
            return normalizeCostBasisMethod(meta.costBasisMethodOverride, defaultCostBasisMethod);
        }
        if (owner.costBasisMethod) {
            return normalizeCostBasisMethod(owner.costBasisMethod, defaultCostBasisMethod);
        }
        return defaultCostBasisMethod;
    };

    let lotSeq = 0;

    for (const entry of prepared) {
        const { act, normType, behavior, isoDate } = entry;
        const symbol = act.investment!.symbol;
        const actId = act.id || `act-${entry.idx}`;
        const accMeta = (act.accountId ? accountMetaById.get(act.accountId) : undefined) || act.account || null;
        const accountLabel = (accMeta?.displayName || accMeta?.name || 'Unassigned').trim() || 'Unassigned';
        const activityCurrency = String(act.currency || act.investment?.currencyCode || act.investment?.currency || 'USD')
            .trim()
            .toUpperCase();
        const quoteCurrency = String(
            currentPricesBySymbol.get(symbol)?.currency || act.investment?.currencyCode || act.investment?.currency || activityCurrency
        )
            .trim()
            .toUpperCase();
        const fxToDisplay = resolveHistoricalPairRate(activityCurrency, displayCurrency, isoDate, fxLookup, {
            persistedFromToUsd: act.fxRateToUsd,
            spotFromToUsd: spotFromToUsdByCurrency[activityCurrency],
            spotUsdToTarget: spotUsdToDisplay,
        });
        const fxToQuote = resolveHistoricalPairRate(activityCurrency, quoteCurrency, isoDate, fxLookup, {
            persistedFromToUsd: act.fxRateToUsd,
            spotFromToUsd: spotFromToUsdByCurrency[activityCurrency],
            spotUsdToTarget: quoteCurrency === 'USD' ? 1 : (spotFromToUsdByCurrency[quoteCurrency] ? 1 / spotFromToUsdByCurrency[quoteCurrency] : undefined),
        });

        const absQty = Math.abs(Number(act.quantity) || 0);
        const unitPrice = Number(act.price) || 0;
        const fee = Number(act.fee) || 0;
        const owners = resolveOwnersForActivity(act);

        // Track split per owner+account+day+ratio so global + account-scoped splits never compound ratio^2
        if (behavior === 'SPLIT') {
            if (!Number.isFinite(absQty) || absQty <= 0) continue;
            for (const owner of owners) {
                const method = resolveMethod(accMeta, owner);
                const { bucket } = classifyTaxBucket(accMeta, act.accountId || null, method);
                const poolKey = `${owner.ownerId}|${bucket}|${symbol}`;
                const pool = acbPools.get(poolKey);
                const lots = lotsByBucket.get(poolKey) || [];
                const hasUnassignedLots = !act.accountId && lots.some((l) => !l.accountId && l.remainingQuantity > DUST_EPS);

                let addedQty = 0;
                for (const lot of lots) {
                    if (lot.remainingQuantity <= DUST_EPS) continue;
                    if (act.accountId && lot.accountId !== act.accountId) continue;
                    if (hasUnassignedLots && lot.accountId) continue;
                    const lotSplitKey = `${isoDate}|${owner.ownerId}|${lot.accountId || 'unassigned'}|${symbol}|${absQty}|${lot.lotId}`;
                    if (appliedSplits.has(lotSplitKey)) continue;
                    appliedSplits.add(lotSplitKey);
                    const delta = lot.remainingQuantity * (absQty - 1);
                    lot.remainingQuantity *= absQty;
                    lot.originalQuantity *= absQty;
                    addedQty += delta;
                }
                if (pool && Math.abs(addedQty) > 0) {
                    pool.quantity = Math.max(0, pool.quantity + addedQty);
                } else if (pool && lots.length === 0 && pool.quantity > DUST_EPS) {
                    const poolSplitKey = `${isoDate}|${owner.ownerId}|${act.accountId || 'unassigned'}|${symbol}|${absQty}|pool`;
                    if (!appliedSplits.has(poolSplitKey)) {
                        appliedSplits.add(poolSplitKey);
                        pool.quantity *= absQty;
                    }
                }
            }
            continue;
        }

        const totalOwnershipPct = owners.reduce((s, o) => s + o.ownershipPercent, 0) || 100;

        for (const owner of owners) {
            const shareFactor = owner.ownershipPercent / totalOwnershipPct;
            const scaledQty = absQty * shareFactor;
            const scaledFee = fee * shareFactor;
            const method = resolveMethod(accMeta, owner);
            if (!primaryMethodBySymbol.has(symbol)) {
                primaryMethodBySymbol.set(symbol, method);
            }
            const { bucket, isTaxable } = classifyTaxBucket(accMeta, act.accountId || null, method);
            const poolKey = `${owner.ownerId}|${bucket}|${symbol}`;
            const transferKey = `${owner.ownerId}|${symbol}`;

            let pool = acbPools.get(poolKey);
            if (!pool) {
                pool = {
                    ownerId: owner.ownerId,
                    ownerName: owner.ownerName,
                    taxBucket: bucket,
                    symbol,
                    quantity: 0,
                    acbNative: 0,
                    acbDisplay: 0,
                };
                acbPools.set(poolKey, pool);
            }

            let lots = lotsByBucket.get(poolKey);
            if (!lots) {
                lots = [];
                lotsByBucket.set(poolKey, lots);
            }

            if (behavior === 'ADD') {
                const isTransferIn = normType === 'TRANSFER_IN';
                if (isTransferIn) {
                    const pending = pendingTransfers.get(transferKey) || [];
                    let remToReceive = scaledQty;
                    let receivedNative = 0;
                    let receivedDisplay = 0;

                    while (remToReceive > DUST_EPS && pending.length > 0) {
                        const slice = pending[0];
                        const take = Math.min(slice.quantity, remToReceive);
                        const frac = slice.quantity > DUST_EPS ? take / slice.quantity : 1;
                        const sliceNative = slice.totalCostNative * frac;
                        const sliceDisplay = slice.totalCostDisplay * frac;
                        slice.quantity -= take;
                        slice.totalCostNative -= sliceNative;
                        slice.totalCostDisplay -= sliceDisplay;
                        if (slice.quantity <= DUST_EPS) pending.shift();

                        pool.quantity += take;
                        pool.acbNative += sliceNative;
                        pool.acbDisplay += sliceDisplay;
                        receivedNative += sliceNative;
                        receivedDisplay += sliceDisplay;
                        lotSeq += 1;
                        lots.push({
                            lotId: makeDeterministicLotId(actId, owner.ownerId),
                            sourceActivityId: actId,
                            sequence: lotSeq,
                            accountId: act.accountId || null,
                            accountLabel,
                            ownerId: owner.ownerId,
                            ownerName: owner.ownerName,
                            symbol,
                            taxBucket: bucket,
                            acquiredDate: slice.acquiredDate,
                            originalQuantity: take,
                            remainingQuantity: take,
                            totalCostNative: sliceNative,
                            totalCostDisplay: sliceDisplay,
                            isDrip: slice.isDrip,
                            methodUsed: method,
                        });
                        remToReceive -= take;
                    }

                    if (remToReceive > DUST_EPS) {
                        // External broker TRANSFER_IN with no matching prior TRANSFER_OUT
                        const rawCost = remToReceive * unitPrice + (scaledQty > DUST_EPS ? scaledFee * (remToReceive / scaledQty) : 0);
                        const fallbackNative = rawCost * fxToQuote;
                        const fallbackDisplay = rawCost * fxToDisplay;
                        pool.quantity += remToReceive;
                        pool.acbNative += fallbackNative;
                        pool.acbDisplay += fallbackDisplay;
                        receivedNative += fallbackNative;
                        receivedDisplay += fallbackDisplay;
                        lotSeq += 1;
                        lots.push({
                            lotId: makeDeterministicLotId(actId, owner.ownerId),
                            sourceActivityId: actId,
                            sequence: lotSeq,
                            accountId: act.accountId || null,
                            accountLabel,
                            ownerId: owner.ownerId,
                            ownerName: owner.ownerName,
                            symbol,
                            taxBucket: bucket,
                            acquiredDate: isoDate,
                            originalQuantity: remToReceive,
                            remainingQuantity: remToReceive,
                            totalCostNative: fallbackNative,
                            totalCostDisplay: fallbackDisplay,
                            isDrip: false,
                            methodUsed: method,
                        });
                    }

                    acbAuditEvents.push({
                        activityId: actId,
                        date: isoDate,
                        type: 'TRANSFER_IN',
                        ownerId: owner.ownerId,
                        ownerName: owner.ownerName,
                        accountId: act.accountId || null,
                        symbol,
                        amountNative: receivedNative,
                        amountDisplay: receivedDisplay,
                        resultingAcbDisplay: pool.acbDisplay,
                        resultingQuantity: pool.quantity,
                        note: 'In-kind transfer preserves original cost basis, trade-date FX, and holding period',
                    });
                    continue;
                }

                const costRaw = scaledQty * unitPrice + scaledFee;
                const costNative = costRaw * fxToQuote;
                const costDisplay = costRaw * fxToDisplay;

                pool.quantity += scaledQty;
                pool.acbNative += costNative;
                pool.acbDisplay += costDisplay;

                lotSeq += 1;
                lots.push({
                    lotId: makeDeterministicLotId(actId, owner.ownerId),
                    sourceActivityId: actId,
                    sequence: lotSeq,
                    accountId: act.accountId || null,
                    accountLabel,
                    ownerId: owner.ownerId,
                    ownerName: owner.ownerName,
                    symbol,
                    taxBucket: bucket,
                    acquiredDate: isoDate,
                    originalQuantity: scaledQty,
                    remainingQuantity: scaledQty,
                    totalCostNative: costNative,
                    totalCostDisplay: costDisplay,
                    isDrip: normType === 'DRIP',
                    methodUsed: method,
                });
            } else if (behavior === 'PHANTOM_DIST') {
                const distRaw = Math.max(0, scaledQty * unitPrice);
                const distNative = distRaw * fxToQuote;
                const distDisplay = distRaw * fxToDisplay;
                pool.acbNative += distNative;
                pool.acbDisplay += distDisplay;

                const openTotalQty = lots.reduce((s, l) => s + l.remainingQuantity, 0);
                if (openTotalQty > DUST_EPS) {
                    for (const lot of lots) {
                        if (lot.remainingQuantity <= DUST_EPS) continue;
                        const weight = lot.remainingQuantity / openTotalQty;
                        lot.totalCostNative += distNative * weight;
                        lot.totalCostDisplay += distDisplay * weight;
                    }
                }

                acbAuditEvents.push({
                    activityId: actId,
                    date: isoDate,
                    type: 'PHANTOM_DIST',
                    ownerId: owner.ownerId,
                    ownerName: owner.ownerName,
                    accountId: act.accountId || null,
                    symbol,
                    amountNative: distNative,
                    amountDisplay: distDisplay,
                    resultingAcbDisplay: pool.acbDisplay,
                    resultingQuantity: pool.quantity,
                    note: 'Increases ACB without changing share quantity',
                });
            } else if (behavior === 'ROC') {
                const rocRaw = Math.max(0, scaledQty * unitPrice);
                const rocNative = rocRaw * fxToQuote;
                const rocDisplay = rocRaw * fxToDisplay;

                // Water-fill reduction across positive-basis lots so lot basis sum stays equal to pool ACB
                let remRocNative = rocNative;
                let remRocDisplay = rocDisplay;
                const activeLots = lots
                    .filter((l) => l.remainingQuantity > DUST_EPS && (l.totalCostDisplay > DUST_EPS || l.totalCostNative > DUST_EPS))
                    .sort((a, b) => a.acquiredDate.localeCompare(b.acquiredDate) || a.sequence - b.sequence);

                let iterGuard = 0;
                while ((remRocDisplay > DUST_EPS || remRocNative > DUST_EPS) && iterGuard < activeLots.length + 2) {
                    iterGuard += 1;
                    const eligible = activeLots.filter((l) => l.totalCostDisplay > DUST_EPS || l.totalCostNative > DUST_EPS);
                    if (eligible.length === 0) break;
                    const eligibleQty = eligible.reduce((s, l) => s + l.remainingQuantity, 0);
                    if (eligibleQty <= DUST_EPS) break;
                    let absorbedDisplay = 0;
                    let absorbedNative = 0;
                    for (const lot of eligible) {
                        const weight = lot.remainingQuantity / eligibleQty;
                        const takeD = Math.min(lot.totalCostDisplay, remRocDisplay * weight);
                        const takeN = Math.min(lot.totalCostNative, remRocNative * weight);
                        lot.totalCostDisplay = Math.max(0, lot.totalCostDisplay - takeD);
                        lot.totalCostNative = Math.max(0, lot.totalCostNative - takeN);
                        absorbedDisplay += takeD;
                        absorbedNative += takeN;
                    }
                    remRocDisplay = Math.max(0, remRocDisplay - absorbedDisplay);
                    remRocNative = Math.max(0, remRocNative - absorbedNative);
                    if (absorbedDisplay <= DUST_EPS && absorbedNative <= DUST_EPS) break;
                }

                pool.acbNative -= rocNative;
                pool.acbDisplay -= rocDisplay;

                if (pool.acbDisplay < -1e-6) {
                    const excessDisplay = Math.abs(pool.acbDisplay);
                    const excessNative = pool.acbNative < 0 ? Math.abs(pool.acbNative) : excessDisplay / (fxToDisplay || 1) * fxToQuote;
                    pool.acbDisplay = 0;
                    pool.acbNative = 0;

                    if (isTaxable) {
                        const oldestOpen = lots
                            .filter((l) => l.remainingQuantity > DUST_EPS)
                            .sort((a, b) => a.acquiredDate.localeCompare(b.acquiredDate) || a.sequence - b.sequence)[0];
                        const holdDays = oldestOpen ? daysBetweenIso(oldestOpen.acquiredDate, isoDate) : 0;
                        const isCra = method === 'CRA_ACB';
                        const negTerm: HoldingTerm = isCra ? 'ACB_POOLED' : holdDays > 365 ? 'LONG_TERM' : 'SHORT_TERM';
                        negativeAcbGains.push({
                            activityId: actId,
                            date: isoDate,
                            ownerId: owner.ownerId,
                            ownerName: owner.ownerName,
                            symbol,
                            excessRocDisplay: excessDisplay,
                            excessRocNative: excessNative,
                        });
                        allDisposals.push({
                            activityId: actId,
                            date: isoDate,
                            accountId: act.accountId || null,
                            accountLabel,
                            ownerId: owner.ownerId,
                            ownerName: owner.ownerName,
                            symbol,
                            quantitySold: 0,
                            proceedsNative: excessNative,
                            proceedsDisplay: excessDisplay,
                            costBasisRemovedNative: 0,
                            costBasisRemovedDisplay: 0,
                            realizedGainNative: excessNative,
                            localPriceGainDisplay: excessDisplay,
                            fxGainDisplay: 0,
                            totalRealizedGainDisplay: excessDisplay,
                            shortTermGainDisplay: !isCra && negTerm === 'SHORT_TERM' ? excessDisplay : 0,
                            longTermGainDisplay: !isCra && negTerm === 'LONG_TERM' ? excessDisplay : 0,
                            holdingTerm: negTerm,
                            methodUsed: method,
                            notes: isCra
                                ? 'CRA Subsection 40(3) negative ACB capital gain from Return of Capital'
                                : 'Excess Return of Capital exceeded cost basis; basis reset to 0',
                        });
                        acbAuditEvents.push({
                            activityId: actId,
                            date: isoDate,
                            type: 'NEGATIVE_ACB_GAIN',
                            ownerId: owner.ownerId,
                            ownerName: owner.ownerName,
                            accountId: act.accountId || null,
                            symbol,
                            amountNative: excessNative,
                            amountDisplay: excessDisplay,
                            resultingAcbDisplay: 0,
                            resultingQuantity: pool.quantity,
                            note: isCra
                                ? 'Excess ROC triggered immediate capital gain; ACB reset to 0'
                                : 'Excess ROC exceeded cost basis; basis reset to 0',
                        });
                    } else {
                        acbAuditEvents.push({
                            activityId: actId,
                            date: isoDate,
                            type: 'RETURN_OF_CAPITAL',
                            ownerId: owner.ownerId,
                            ownerName: owner.ownerName,
                            accountId: act.accountId || null,
                            symbol,
                            amountNative: rocNative,
                            amountDisplay: rocDisplay,
                            resultingAcbDisplay: 0,
                            resultingQuantity: pool.quantity,
                            note: 'Sheltered account — basis reduced to 0 with no taxable capital gain',
                        });
                    }
                } else {
                    if (pool.acbNative < 0) pool.acbNative = 0;
                    if (pool.acbDisplay < 0) pool.acbDisplay = 0;
                    acbAuditEvents.push({
                        activityId: actId,
                        date: isoDate,
                        type: 'RETURN_OF_CAPITAL',
                        ownerId: owner.ownerId,
                        ownerName: owner.ownerName,
                        accountId: act.accountId || null,
                        symbol,
                        amountNative: rocNative,
                        amountDisplay: rocDisplay,
                        resultingAcbDisplay: pool.acbDisplay,
                        resultingQuantity: pool.quantity,
                    });
                }
            } else if (behavior === 'REMOVE') {
                const isTransferOut = normType === 'TRANSFER_OUT';
                const proceedsRaw = Math.max(0, scaledQty * unitPrice - scaledFee);
                const proceedsNative = proceedsRaw * fxToQuote;
                const proceedsDisplay = proceedsRaw * fxToDisplay;

                let removedNative = 0;
                let removedDisplay = 0;
                let shortTermGainDisplay = 0;
                let longTermGainDisplay = 0;
                let sawShort = false;
                let sawLong = false;
                const transferredSlices: Array<{
                    quantity: number;
                    totalCostNative: number;
                    totalCostDisplay: number;
                    acquiredDate: string;
                    isDrip: boolean;
                }> = [];

                if (method === 'CRA_ACB') {
                    const proportion = pool.quantity > DUST_EPS ? Math.min(1, scaledQty / pool.quantity) : 0;
                    removedNative = pool.acbNative * proportion;
                    removedDisplay = pool.acbDisplay * proportion;
                    pool.quantity = Math.max(0, pool.quantity - scaledQty);
                    pool.acbNative = Math.max(0, pool.acbNative - removedNative);
                    pool.acbDisplay = Math.max(0, pool.acbDisplay - removedDisplay);
                    if (pool.quantity < DUST_EPS) {
                        pool.quantity = 0;
                        pool.acbNative = 0;
                        pool.acbDisplay = 0;
                    }

                    // Consume informational open lots FIFO to keep lot inspector aligned with pool quantity
                    let remToDrain = scaledQty;
                    let earliestDate = isoDate;
                    let drainedAny = false;
                    const drainLots = (candidates: InternalLot[]) => {
                        for (const lot of candidates) {
                            if (remToDrain <= DUST_EPS) break;
                            const take = Math.min(lot.remainingQuantity, remToDrain);
                            const frac = take / lot.remainingQuantity;
                            if (!drainedAny || lot.acquiredDate < earliestDate) {
                                earliestDate = lot.acquiredDate;
                                drainedAny = true;
                            }
                            lot.remainingQuantity = Math.max(0, lot.remainingQuantity - take);
                            lot.totalCostNative = Math.max(0, lot.totalCostNative * (1 - frac));
                            lot.totalCostDisplay = Math.max(0, lot.totalCostDisplay * (1 - frac));
                            remToDrain -= take;
                        }
                    };

                    drainLots(
                        lots
                            .filter((l) => l.remainingQuantity > DUST_EPS && (!act.accountId || l.accountId === act.accountId))
                            .sort((a, b) => a.acquiredDate.localeCompare(b.acquiredDate) || a.sequence - b.sequence)
                    );
                    if (remToDrain > DUST_EPS) {
                        drainLots(
                            lots
                                .filter((l) => l.remainingQuantity > DUST_EPS)
                                .sort((a, b) => a.acquiredDate.localeCompare(b.acquiredDate) || a.sequence - b.sequence)
                        );
                    }

                    if (isTransferOut && scaledQty > DUST_EPS) {
                        transferredSlices.push({
                            quantity: scaledQty,
                            totalCostNative: removedNative,
                            totalCostDisplay: removedDisplay,
                            acquiredDate: earliestDate,
                            isDrip: false,
                        });
                    }
                } else {
                    // Per-lot queue matching: FIFO, LIFO, HIFO, SPEC_ID, INDIA_FIFO
                    const openLots = lots.filter((l) => l.remainingQuantity > DUST_EPS);
                    let remainingToClose = scaledQty;

                    const consumeLot = (lot: InternalLot, qtyToTake: number) => {
                        const take = Math.min(lot.remainingQuantity, qtyToTake);
                        if (take <= DUST_EPS) return;
                        const frac = take / lot.remainingQuantity;
                        const sliceCostNative = lot.totalCostNative * frac;
                        const sliceCostDisplay = lot.totalCostDisplay * frac;
                        const sliceProceedsDisplay = scaledQty > DUST_EPS ? proceedsDisplay * (take / scaledQty) : 0;
                        const sliceGain = sliceProceedsDisplay - sliceCostDisplay;
                        const holdDays = daysBetweenIso(lot.acquiredDate, isoDate);
                        if (holdDays > 365) {
                            sawLong = true;
                            longTermGainDisplay += sliceGain;
                        } else {
                            sawShort = true;
                            shortTermGainDisplay += sliceGain;
                        }

                        if (isTransferOut) {
                            transferredSlices.push({
                                quantity: take,
                                totalCostNative: sliceCostNative,
                                totalCostDisplay: sliceCostDisplay,
                                acquiredDate: lot.acquiredDate,
                                isDrip: lot.isDrip,
                            });
                        }

                        removedNative += sliceCostNative;
                        removedDisplay += sliceCostDisplay;
                        lot.remainingQuantity = Math.max(0, lot.remainingQuantity - take);
                        lot.totalCostNative = Math.max(0, lot.totalCostNative - sliceCostNative);
                        lot.totalCostDisplay = Math.max(0, lot.totalCostDisplay - sliceCostDisplay);
                        remainingToClose -= take;
                    };

                    if (method === 'SPEC_ID') {
                        const selections = parseLotSelection(act.lotSelection);
                        const lotById = new Map(openLots.map((l) => [l.lotId, l]));
                        const lotBySourceId = new Map(openLots.map((l) => [l.sourceActivityId, l]));
                        for (const sel of selections) {
                            if (remainingToClose <= DUST_EPS) break;
                            const exactLot = lotById.get(sel.lotId);
                            if (exactLot && exactLot.remainingQuantity > DUST_EPS) {
                                // Exact lotId already targets one specific owner lot; do not multiply by shareFactor
                                consumeLot(exactLot, Math.min(remainingToClose, sel.quantity));
                                continue;
                            }
                            const sourceLot = lotBySourceId.get(sel.lotId);
                            if (sourceLot && sourceLot.remainingQuantity > DUST_EPS) {
                                consumeLot(sourceLot, Math.min(remainingToClose, sel.quantity * shareFactor));
                            }
                        }
                    }

                    if (remainingToClose > DUST_EPS) {
                        const sorted = openLots
                            .filter((l) => l.remainingQuantity > DUST_EPS)
                            .sort((a, b) => {
                                if (method === 'LIFO') {
                                    return b.acquiredDate.localeCompare(a.acquiredDate) || b.sequence - a.sequence;
                                }
                                if (method === 'HIFO') {
                                    const unitA = a.totalCostDisplay / a.remainingQuantity;
                                    const unitB = b.totalCostDisplay / b.remainingQuantity;
                                    if (Math.abs(unitB - unitA) > 1e-9) return unitB - unitA;
                                }
                                return a.acquiredDate.localeCompare(b.acquiredDate) || a.sequence - b.sequence;
                            });
                        for (const lot of sorted) {
                            if (remainingToClose <= DUST_EPS) break;
                            consumeLot(lot, remainingToClose);
                        }
                    }

                    pool.quantity = Math.max(0, pool.quantity - scaledQty);
                    pool.acbNative = Math.max(0, pool.acbNative - removedNative);
                    pool.acbDisplay = Math.max(0, pool.acbDisplay - removedDisplay);
                    if (pool.quantity < DUST_EPS) {
                        pool.quantity = 0;
                        pool.acbNative = 0;
                        pool.acbDisplay = 0;
                    }
                }

                if (isTransferOut) {
                    if (transferredSlices.length > 0) {
                        const existingQueue = pendingTransfers.get(transferKey) || [];
                        existingQueue.push(...transferredSlices);
                        pendingTransfers.set(transferKey, existingQueue);
                    }
                    acbAuditEvents.push({
                        activityId: actId,
                        date: isoDate,
                        type: 'TRANSFER_OUT',
                        ownerId: owner.ownerId,
                        ownerName: owner.ownerName,
                        accountId: act.accountId || null,
                        symbol,
                        amountNative: removedNative,
                        amountDisplay: removedDisplay,
                        resultingAcbDisplay: pool.acbDisplay,
                        resultingQuantity: pool.quantity,
                        note: 'In-kind transfer preserves cost basis without realizing gain',
                    });
                    continue;
                }

                const sellUnitNet = scaledQty > DUST_EPS ? proceedsNative / scaledQty : unitPrice * fxToQuote;
                const decomp = decomposeGain({
                    qty: scaledQty,
                    endUnitNativeNet: sellUnitNet,
                    costBasisNative: removedNative,
                    costBasisDisplay: removedDisplay,
                    endTotalDisplay: proceedsDisplay,
                    currentFxToDisplay: fxToDisplay / (fxToQuote || 1),
                });

                const holdingTerm: HoldingTerm =
                    method === 'CRA_ACB'
                        ? 'ACB_POOLED'
                        : sawShort && sawLong
                          ? 'MIXED'
                          : sawLong
                            ? 'LONG_TERM'
                            : 'SHORT_TERM';

                allDisposals.push({
                    activityId: actId,
                    date: isoDate,
                    accountId: act.accountId || null,
                    accountLabel,
                    ownerId: owner.ownerId,
                    ownerName: owner.ownerName,
                    symbol,
                    quantitySold: scaledQty,
                    proceedsNative,
                    proceedsDisplay,
                    costBasisRemovedNative: removedNative,
                    costBasisRemovedDisplay: removedDisplay,
                    realizedGainNative: proceedsNative - removedNative,
                    localPriceGainDisplay: decomp.localGainDisplay,
                    fxGainDisplay: decomp.fxGainDisplay,
                    totalRealizedGainDisplay: decomp.totalGainDisplay,
                    shortTermGainDisplay: method === 'CRA_ACB' ? 0 : shortTermGainDisplay,
                    longTermGainDisplay: method === 'CRA_ACB' ? 0 : longTermGainDisplay,
                    holdingTerm,
                    methodUsed: method,
                });
            }
        }
    }

    // Aggregate per-symbol outputs and open lots (dust clamp at symbol total so Joint 50/50 holdings aren't dropped)
    const bySymbol = new Map<string, SymbolFxReturnSummary>();
    const allOpenLots: OpenTaxLot[] = [];

    const ensureSymbolSummary = (symbol: string): SymbolFxReturnSummary => {
        let existing = bySymbol.get(symbol);
        if (!existing) {
            existing = {
                quantity: 0,
                costBasisNative: 0,
                costBasisDisplay: 0,
                currentValueNative: 0,
                currentValueDisplay: 0,
                localGainDisplay: 0,
                fxGainDisplay: 0,
                totalGainDisplay: 0,
                realizedGainNative: 0,
                realizedGainDisplay: 0,
                realizedLocalGainDisplay: 0,
                realizedFxGainDisplay: 0,
                avgAcqFxToDisplay: 1,
                openLotCount: 0,
                primaryMethod: primaryMethodBySymbol.get(symbol) || defaultCostBasisMethod,
                openLots: [],
                realizedDisposals: [],
                negativeAcbGains: [],
                acbAuditEvents: [],
            };
            bySymbol.set(symbol, existing);
        }
        return existing;
    };

    for (const pool of acbPools.values()) {
        if (pool.quantity <= DUST_EPS) continue;
        const symSummary = ensureSymbolSummary(pool.symbol);
        symSummary.quantity += pool.quantity;
        symSummary.costBasisNative += pool.acbNative;
        symSummary.costBasisDisplay += pool.acbDisplay;
    }

    for (const symSummary of bySymbol.values()) {
        if (symSummary.quantity <= ACTIVE_QUANTITY_EPSILON) {
            symSummary.quantity = 0;
            symSummary.costBasisNative = 0;
            symSummary.costBasisDisplay = 0;
        }
    }

    const accountCostBySymbolAccount = new Map<string, { costBasisDisplay: number; costBasisNative: number }>();
    for (const [poolKey, lots] of lotsByBucket.entries()) {
        const pool = acbPools.get(poolKey);
        const symActive = (bySymbol.get(pool?.symbol || '')?.quantity ?? 0) > ACTIVE_QUANTITY_EPSILON;
        if (pool && symActive && pool.quantity > DUST_EPS) {
            const totalLotQty = lots.reduce((s, l) => s + (l.remainingQuantity > DUST_EPS ? l.remainingQuantity : 0), 0);
            if (totalLotQty > DUST_EPS) {
                const qtyByAcc = new Map<string, number>();
                for (const l of lots) {
                    if (l.remainingQuantity <= DUST_EPS) continue;
                    const accIdKey = l.accountId || '__unassigned__';
                    qtyByAcc.set(accIdKey, (qtyByAcc.get(accIdKey) || 0) + l.remainingQuantity);
                }
                for (const [accIdKey, accQty] of qtyByAcc.entries()) {
                    const share = accQty / totalLotQty;
                    const mapKey = `${pool.symbol}|${accIdKey}`;
                    const prev = accountCostBySymbolAccount.get(mapKey) || { costBasisDisplay: 0, costBasisNative: 0 };
                    accountCostBySymbolAccount.set(mapKey, {
                        costBasisDisplay: prev.costBasisDisplay + pool.acbDisplay * share,
                        costBasisNative: prev.costBasisNative + pool.acbNative * share,
                    });
                }
            }
        }

        for (const lot of lots) {
            if (lot.remainingQuantity <= DUST_EPS) continue;
            if (!symActive && lot.remainingQuantity <= ACTIVE_QUANTITY_EPSILON) continue;
            const holdingDays = daysBetweenIso(lot.acquiredDate, asOfIso);
            const holdingTerm: Exclude<HoldingTerm, 'MIXED'> =
                lot.methodUsed === 'CRA_ACB'
                    ? 'ACB_POOLED'
                    : holdingDays > 365
                      ? 'LONG_TERM'
                      : 'SHORT_TERM';
            const openLot: OpenTaxLot = {
                lotId: lot.lotId,
                sourceActivityId: lot.sourceActivityId,
                accountId: lot.accountId,
                accountLabel: lot.accountLabel,
                ownerId: lot.ownerId,
                ownerName: lot.ownerName,
                symbol: lot.symbol,
                taxBucket: lot.taxBucket,
                acquiredDate: lot.acquiredDate,
                originalQuantity: lot.originalQuantity,
                remainingQuantity: lot.remainingQuantity,
                unitCostNative: lot.totalCostNative / lot.remainingQuantity,
                totalCostNative: lot.totalCostNative,
                fxRateAtAcquisitionToDisplay:
                    lot.totalCostNative > DUST_EPS ? lot.totalCostDisplay / lot.totalCostNative : 1,
                totalCostDisplay: lot.totalCostDisplay,
                holdingDays,
                holdingTerm,
                isDrip: lot.isDrip,
                methodUsed: lot.methodUsed,
            };
            allOpenLots.push(openLot);
            const symSummary = ensureSymbolSummary(lot.symbol);
            symSummary.openLots.push(openLot);
            symSummary.openLotCount += 1;
        }
    }

    for (const disp of allDisposals) {
        const symSummary = ensureSymbolSummary(disp.symbol);
        symSummary.realizedDisposals.push(disp);
        symSummary.realizedGainNative += disp.realizedGainNative;
        symSummary.realizedGainDisplay += disp.totalRealizedGainDisplay;
        symSummary.realizedLocalGainDisplay += disp.localPriceGainDisplay;
        symSummary.realizedFxGainDisplay += disp.fxGainDisplay;
    }

    for (const neg of negativeAcbGains) {
        ensureSymbolSummary(neg.symbol).negativeAcbGains.push(neg);
    }

    for (const audit of acbAuditEvents) {
        ensureSymbolSummary(audit.symbol).acbAuditEvents.push(audit);
    }

    // Finalize unrealized Price vs FX decomposition per symbol
    for (const [symbol, summary] of bySymbol.entries()) {
        if (summary.quantity > ACTIVE_QUANTITY_EPSILON) {
            const quote = currentPricesBySymbol.get(symbol);
            const price = quote?.price || 0;
            const quoteCur = String(quote?.currency || 'USD').trim().toUpperCase();
            const overrideCurrentRate = currentRatesByCurrency?.get(quoteCur);
            const currentFxToDisplay =
                typeof overrideCurrentRate === 'number' && Number.isFinite(overrideCurrentRate) && overrideCurrentRate > 0
                    ? overrideCurrentRate
                    : resolveHistoricalPairRate(quoteCur, displayCurrency, asOfIso, fxLookup, {
                          spotFromToUsd: spotFromToUsdByCurrency[quoteCur],
                          spotUsdToTarget: spotUsdToDisplay,
                      });
            summary.currentValueNative = summary.quantity * price;
            summary.currentValueDisplay = summary.currentValueNative * currentFxToDisplay;

            const decomp = decomposeGain({
                qty: summary.quantity,
                endUnitNativeNet: price,
                costBasisNative: summary.costBasisNative,
                costBasisDisplay: summary.costBasisDisplay,
                endTotalDisplay: summary.currentValueDisplay,
                currentFxToDisplay,
            });
            summary.localGainDisplay = decomp.localGainDisplay;
            summary.fxGainDisplay = decomp.fxGainDisplay;
            summary.totalGainDisplay = decomp.totalGainDisplay;
            summary.avgAcqFxToDisplay = decomp.avgAcqFx;
        }
        summary.openLots.sort((a, b) => a.acquiredDate.localeCompare(b.acquiredDate));
    }

    allOpenLots.sort((a, b) => a.acquiredDate.localeCompare(b.acquiredDate));

    return {
        bySymbol,
        openLots: allOpenLots,
        realizedDisposals: allDisposals,
        negativeAcbGains,
        acbAuditEvents,
        accountCostBySymbolAccount,
    };
}
