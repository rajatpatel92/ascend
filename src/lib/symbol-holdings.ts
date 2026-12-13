import { ACTIVE_QUANTITY_EPSILON, normalizeActivityType } from './activity-helpers.ts';
import { extractAmfiSchemeCode, formatAmfiSymbol } from './amfi.ts';
import { extractUlipSfinCode, formatUlipSymbol } from './ulip.ts';

export const HOLDING_REQUIRED_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
    'SELL',
    'DIVIDEND',
    'DRIP',
]);

export const MAX_SYMBOL_LENGTH = 64;
const QUANTITY_TOLERANCE = 1e-7;

export interface HoldingActivityLike {
    id?: string;
    type: string;
    date?: Date | string | null;
    quantity: number;
    accountId?: string | null;
    platformId?: string | null;
}

export interface AccountHoldingSummary {
    accountId: string;
    platformId: string | null;
    quantity: number;
}

export interface SymbolHoldingsSnapshot {
    quantity: number;
    byAccount: AccountHoldingSummary[];
    unassignedQuantity: number;
}

export type HoldingValidationCode =
    | 'NOT_HELD_IN_PORTFOLIO'
    | 'NOT_HELD_IN_ACCOUNT'
    | 'EXCEEDS_HELD_QUANTITY'
    | 'SELL_BEFORE_HOLDING';

export interface HoldingValidationResult {
    valid: boolean;
    code?: HoldingValidationCode;
    message?: string;
    heldInAccount: number;
    heldInPortfolio: number;
}

export interface HoldingAutofillResult {
    autoSelectAccount: { accountId: string; platformId: string } | null;
    heldInAccount: number;
    suggestedQuantity: string | null;
    heldSelectableAccounts: AccountHoldingSummary[];
}

/**
 * Returns true when an activity type requires an active holding in the portfolio and selected account.
 */
export function requiresExistingHolding(type: string): boolean {
    return HOLDING_REQUIRED_ACTIVITY_TYPES.has(normalizeActivityType(type));
}

/**
 * Returns true when the normalized activity type is SELL.
 */
export function isSellActivityType(type: string): boolean {
    return normalizeActivityType(type) === 'SELL';
}

/**
 * Parses a strict finite number from number or numeric string inputs, rejecting booleans, arrays, and non-numeric strings.
 */
export function parseStrictNumber(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
            return null;
        }
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

/**
 * Parses a strict activity date string within a sane calendar year range (1900-2100).
 */
export function parseStrictActivityDate(value: unknown): Date | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) return null;
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    const year = parsed.getUTCFullYear();
    if (year < 1900 || year > 2100) return null;
    return parsed;
}

/**
 * Canonicalizes a user-supplied symbol (including AMFI and ULIP identifiers) to the stored DB symbol.
 */
export function canonicalizeSymbolInput(rawSymbol: unknown): string {
    const trimmed = typeof rawSymbol === 'string' ? rawSymbol.trim() : '';
    if (!trimmed) return '';

    const amfiSchemeCode = extractAmfiSchemeCode(trimmed);
    if (amfiSchemeCode) {
        return formatAmfiSymbol(amfiSchemeCode);
    }

    const ulipSfinCode = extractUlipSfinCode(trimmed);
    if (ulipSfinCode) {
        return formatUlipSymbol(ulipSfinCode);
    }

    return trimmed.toUpperCase();
}

/**
 * Formats a positive held quantity for numeric input autofill, flooring at 8 decimals so autofill never exceeds actual shares held.
 */
export function formatQuantityForInput(quantity: number): string {
    if (!Number.isFinite(quantity) || quantity <= ACTIVE_QUANTITY_EPSILON) {
        return '';
    }
    const floored = Math.floor(quantity * 1e8 + 1e-9) / 1e8;
    if (floored <= ACTIVE_QUANTITY_EPSILON) {
        return '';
    }
    return floored.toFixed(8).replace(/\.?0+$/, '');
}

function getSafeDayKey(date: Date | string | null | undefined): string {
    if (!date) return 'no-date';
    const parsed = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(parsed.getTime())) return 'no-date';
    return parsed.toISOString().split('T')[0];
}

function getBehavior(type: string, behaviorMap: Map<string, string>): string {
    const normalizedType = normalizeActivityType(type);
    return behaviorMap.get(type) || behaviorMap.get(normalizedType) || 'NEUTRAL';
}

function getSameDayRank(type: string, behavior: string): number {
    if (behavior === 'ADD') {
        return normalizeActivityType(type) === 'DRIP' ? 1 : 0;
    }
    if (behavior === 'SPLIT') return 2;
    return 3;
}

function sortActivitiesChronologically(
    activities: HoldingActivityLike[],
    behaviorMap: Map<string, string>
): HoldingActivityLike[] {
    if (activities.length <= 1) return activities;
    const allDated = activities.every((item) => getSafeDayKey(item.date) !== 'no-date');
    if (!allDated) return activities;

    return activities
        .map((item, idx) => ({
            item,
            idx,
            dayKey: getSafeDayKey(item.date),
            rank: getSameDayRank(item.type, getBehavior(item.type, behaviorMap)),
        }))
        .sort((a, b) => {
            if (a.dayKey !== b.dayKey) return a.dayKey.localeCompare(b.dayKey);
            if (a.rank !== b.rank) return a.rank - b.rank;
            return a.idx - b.idx;
        })
        .map((entry) => entry.item);
}

/**
 * Computes total and per-account held share quantities for a symbol from its ledger activities.
 */
export function computeSymbolHoldings(
    activities: HoldingActivityLike[],
    behaviorMap: Map<string, string>,
    options?: { excludeActivityId?: string; asOfDate?: Date | string | null }
): SymbolHoldingsSnapshot {
    const excludeId = options?.excludeActivityId;
    const asOfDay = options?.asOfDate ? getSafeDayKey(options.asOfDate) : 'no-date';

    const filtered = activities.filter((a) => {
        if (excludeId && a.id === excludeId) return false;
        if (asOfDay !== 'no-date') {
            const actDay = getSafeDayKey(a.date);
            if (actDay !== 'no-date' && actDay > asOfDay) return false;
        }
        return true;
    });

    const ordered = sortActivitiesChronologically(filtered, behaviorMap);

    const qtyByAccount = new Map<string, number>();
    const platformByAccount = new Map<string, string | null>();
    const appliedSplits = new Set<string>();

    for (const activity of ordered) {
        const behavior = getBehavior(activity.type, behaviorMap);
        const absQty = Math.abs(Number(activity.quantity));
        if (!Number.isFinite(absQty)) continue;

        const accKey = activity.accountId || '__unassigned__';
        if (activity.accountId && activity.platformId) {
            platformByAccount.set(activity.accountId, activity.platformId);
        }

        if (behavior === 'ADD') {
            qtyByAccount.set(accKey, (qtyByAccount.get(accKey) || 0) + absQty);
        } else if (behavior === 'REMOVE') {
            const nextQty = Math.max(0, (qtyByAccount.get(accKey) || 0) - absQty);
            qtyByAccount.set(accKey, nextQty < 1e-9 ? 0 : nextQty);
        } else if (behavior === 'SPLIT' && absQty > 0) {
            const dayKey = getSafeDayKey(activity.date);
            if (activity.accountId) {
                const splitKey = `${dayKey}:${activity.accountId}:${absQty}`;
                if (!appliedSplits.has(splitKey)) {
                    appliedSplits.add(splitKey);
                    const prev = qtyByAccount.get(activity.accountId) || 0;
                    if (prev > 0) {
                        qtyByAccount.set(activity.accountId, prev * absQty);
                    }
                }
            } else if ((qtyByAccount.get('__unassigned__') || 0) > ACTIVE_QUANTITY_EPSILON) {
                const splitKey = `${dayKey}:__unassigned__:${absQty}`;
                if (!appliedSplits.has(splitKey)) {
                    appliedSplits.add(splitKey);
                    qtyByAccount.set(
                        '__unassigned__',
                        (qtyByAccount.get('__unassigned__') || 0) * absQty
                    );
                }
            } else {
                for (const [k, q] of qtyByAccount.entries()) {
                    const splitKey = `${dayKey}:${k}:${absQty}`;
                    if (!appliedSplits.has(splitKey)) {
                        appliedSplits.add(splitKey);
                        if (q > 0) {
                            qtyByAccount.set(k, q * absQty);
                        }
                    }
                }
            }
        }
    }

    const byAccount: AccountHoldingSummary[] = [];
    let unassignedQuantity = 0;
    let quantity = 0;

    for (const [accKey, q] of qtyByAccount.entries()) {
        if (q <= ACTIVE_QUANTITY_EPSILON) continue;
        quantity += q;
        if (accKey === '__unassigned__') {
            unassignedQuantity = q;
        } else {
            byAccount.push({
                accountId: accKey,
                platformId: platformByAccount.get(accKey) ?? null,
                quantity: q,
            });
        }
    }

    byAccount.sort((a, b) =>
        b.quantity !== a.quantity
            ? b.quantity - a.quantity
            : a.accountId.localeCompare(b.accountId)
    );

    if (quantity <= ACTIVE_QUANTITY_EPSILON) {
        quantity = 0;
    }

    return {
        quantity,
        byAccount,
        unassignedQuantity,
    };
}

/**
 * Replays a symbol's activities chronologically and verifies no SELL exceeds held shares in any account at any point in time.
 */
export function validateLedgerNoOversell(
    activities: HoldingActivityLike[],
    behaviorMap: Map<string, string>,
    symbol: string,
    options?: { targetAccountIds?: ReadonlySet<string> }
): { valid: boolean; code?: HoldingValidationCode; message?: string } {
    const ordered = sortActivitiesChronologically(activities, behaviorMap);
    const qtyByAccount = new Map<string, number>();
    const appliedSplits = new Set<string>();
    const symbolLabel = symbol.trim() || 'This symbol';

    for (const activity of ordered) {
        const behavior = getBehavior(activity.type, behaviorMap);
        const absQty = Math.abs(Number(activity.quantity));
        if (!Number.isFinite(absQty)) continue;

        const accKey = activity.accountId || '__unassigned__';
        const shouldCheck =
            !options?.targetAccountIds || options.targetAccountIds.has(accKey);

        if (behavior === 'ADD') {
            const current = qtyByAccount.get(accKey) || 0;
            if (
                shouldCheck &&
                normalizeActivityType(activity.type) === 'DRIP' &&
                current <= ACTIVE_QUANTITY_EPSILON
            ) {
                const day = getSafeDayKey(activity.date);
                return {
                    valid: false,
                    code: 'NOT_HELD_IN_ACCOUNT',
                    message: `${symbolLabel} would have no held shares on ${day === 'no-date' ? 'the transaction date' : day} for an existing DRIP activity.`,
                };
            }
            qtyByAccount.set(accKey, current + absQty);
        } else if (behavior === 'REMOVE') {
            const current = qtyByAccount.get(accKey) || 0;
            if (
                shouldCheck &&
                isSellActivityType(activity.type) &&
                absQty > current + QUANTITY_TOLERANCE
            ) {
                const day = getSafeDayKey(activity.date);
                return {
                    valid: false,
                    code: 'EXCEEDS_HELD_QUANTITY',
                    message: `Cannot record/keep SELL of ${formatQuantityForInput(absQty) || absQty} shares of ${symbolLabel}${day !== 'no-date' ? ` on ${day}` : ''}; only ${formatQuantityForInput(current) || '0'} shares are available in the selected account.`,
                };
            }
            const nextQty = Math.max(0, current - absQty);
            qtyByAccount.set(accKey, nextQty < 1e-9 ? 0 : nextQty);
        } else if (behavior === 'SPLIT' && absQty > 0) {
            const dayKey = getSafeDayKey(activity.date);
            if (activity.accountId) {
                const splitKey = `${dayKey}:${activity.accountId}:${absQty}`;
                if (!appliedSplits.has(splitKey)) {
                    appliedSplits.add(splitKey);
                    const prev = qtyByAccount.get(activity.accountId) || 0;
                    if (prev > 0) qtyByAccount.set(activity.accountId, prev * absQty);
                }
            } else if ((qtyByAccount.get('__unassigned__') || 0) > ACTIVE_QUANTITY_EPSILON) {
                const splitKey = `${dayKey}:__unassigned__:${absQty}`;
                if (!appliedSplits.has(splitKey)) {
                    appliedSplits.add(splitKey);
                    qtyByAccount.set(
                        '__unassigned__',
                        (qtyByAccount.get('__unassigned__') || 0) * absQty
                    );
                }
            } else {
                for (const [k, q] of qtyByAccount.entries()) {
                    const splitKey = `${dayKey}:${k}:${absQty}`;
                    if (!appliedSplits.has(splitKey)) {
                        appliedSplits.add(splitKey);
                        if (q > 0) qtyByAccount.set(k, q * absQty);
                    }
                }
            }
        } else if (
            shouldCheck &&
            normalizeActivityType(activity.type) === 'DIVIDEND' &&
            (qtyByAccount.get(accKey) || 0) <= ACTIVE_QUANTITY_EPSILON
        ) {
            const day = getSafeDayKey(activity.date);
            return {
                valid: false,
                code: 'NOT_HELD_IN_ACCOUNT',
                message: `${symbolLabel} would have no held shares on ${day === 'no-date' ? 'the transaction date' : day} for an existing DIVIDEND activity.`,
            };
        }
    }

    return { valid: true };
}

/**
 * Validates that a symbol is held in the portfolio and selected account (and not oversold or backdated before holding) for SELL, DIVIDEND, and DRIP activities.
 */
export function validateHoldingForActivity(params: {
    symbol: string;
    type: string;
    accountId?: string | null;
    holdings: SymbolHoldingsSnapshot;
    quantity?: number;
    date?: Date | string | null;
    activities?: HoldingActivityLike[];
    behaviorMap?: Map<string, string>;
    excludeActivityId?: string;
}): HoldingValidationResult {
    const normalizedType = normalizeActivityType(params.type);
    const heldInPortfolio = params.holdings.quantity;
    const heldInAccount = params.accountId
        ? (params.holdings.byAccount.find((a) => a.accountId === params.accountId)?.quantity ?? 0)
        : params.holdings.unassignedQuantity;

    if (!requiresExistingHolding(normalizedType)) {
        return {
            valid: true,
            heldInAccount,
            heldInPortfolio,
        };
    }

    const symbolLabel = params.symbol.trim() || 'This symbol';

    if (heldInPortfolio <= ACTIVE_QUANTITY_EPSILON) {
        const message =
            normalizedType === 'SELL'
                ? `${symbolLabel} is not currently held in your portfolio. You can only record a SELL activity for a symbol you hold.`
                : `${symbolLabel} is not currently held in your portfolio. You cannot add a ${normalizedType} activity for a symbol you do not hold.`;
        return {
            valid: false,
            code: 'NOT_HELD_IN_PORTFOLIO',
            message,
            heldInAccount: 0,
            heldInPortfolio,
        };
    }

    if (params.accountId) {
        if (heldInAccount <= ACTIVE_QUANTITY_EPSILON) {
            const message =
                normalizedType === 'SELL'
                    ? `${symbolLabel} is not currently held in the selected account. Select an account that holds ${symbolLabel} to record a SELL activity.`
                    : `${symbolLabel} is not currently held in the selected account. Select an account that holds ${symbolLabel} to add a ${normalizedType} activity.`;
            return {
                valid: false,
                code: 'NOT_HELD_IN_ACCOUNT',
                message,
                heldInAccount: 0,
                heldInPortfolio,
            };
        }
    } else if (params.holdings.unassignedQuantity <= ACTIVE_QUANTITY_EPSILON) {
        return {
            valid: false,
            code: 'NOT_HELD_IN_ACCOUNT',
            message: `Please select an account that holds ${symbolLabel} to add a ${normalizedType} activity.`,
            heldInAccount: 0,
            heldInPortfolio,
        };
    }

    // Over-sell validation against current account balance
    if (
        normalizedType === 'SELL' &&
        params.quantity !== undefined &&
        Number.isFinite(params.quantity) &&
        params.quantity > 0
    ) {
        const sellQty = params.quantity;
        if (sellQty > heldInAccount + QUANTITY_TOLERANCE) {
            return {
                valid: false,
                code: 'EXCEEDS_HELD_QUANTITY',
                message: `Cannot sell ${formatQuantityForInput(sellQty) || sellQty} shares of ${symbolLabel}; only ${formatQuantityForInput(heldInAccount) || '0'} shares are held in the selected account.`,
                heldInAccount,
                heldInPortfolio,
            };
        }
    }

    // Chronological as-of-date and timeline validation when full ledger activities are available
    if (params.activities && params.behaviorMap && params.date) {
        const dayKey = getSafeDayKey(params.date);
        if (dayKey !== 'no-date') {
            const asOfHoldings = computeSymbolHoldings(params.activities, params.behaviorMap, {
                excludeActivityId: params.excludeActivityId,
                asOfDate: params.date,
            });
            const heldAsOfDate = params.accountId
                ? (asOfHoldings.byAccount.find((a) => a.accountId === params.accountId)?.quantity ?? 0)
                : asOfHoldings.unassignedQuantity;

            if (normalizedType === 'SELL') {
                const candidateQty =
                    params.quantity !== undefined && Number.isFinite(params.quantity)
                        ? Math.abs(params.quantity)
                        : 0;
                if (heldAsOfDate <= ACTIVE_QUANTITY_EPSILON) {
                    return {
                        valid: false,
                        code: 'SELL_BEFORE_HOLDING',
                        message: `${symbolLabel} was not held in the selected account on ${dayKey}. Select a date on or after your acquisition date.`,
                        heldInAccount,
                        heldInPortfolio,
                    };
                }
                if (candidateQty > heldAsOfDate + QUANTITY_TOLERANCE) {
                    return {
                        valid: false,
                        code: 'SELL_BEFORE_HOLDING',
                        message: `Cannot sell ${formatQuantityForInput(candidateQty) || candidateQty} shares of ${symbolLabel} on ${dayKey}; only ${formatQuantityForInput(heldAsOfDate) || '0'} shares were held in the selected account on that date.`,
                        heldInAccount,
                        heldInPortfolio,
                    };
                }

                if (params.quantity !== undefined && Number.isFinite(params.quantity)) {
                    const sellQty = Math.abs(params.quantity);
                    const baseActivities = params.excludeActivityId
                        ? params.activities.filter((a) => a.id !== params.excludeActivityId)
                        : params.activities;
                    const accKey = params.accountId || '__unassigned__';
                    const timelineResult = validateLedgerNoOversell(
                        [
                            ...baseActivities,
                            {
                                id: params.excludeActivityId || '__candidate__',
                                type: normalizedType,
                                date: params.date,
                                quantity: sellQty,
                                accountId: params.accountId || null,
                            },
                        ],
                        params.behaviorMap,
                        symbolLabel,
                        { targetAccountIds: new Set([accKey]) }
                    );
                    if (!timelineResult.valid) {
                        return {
                            valid: false,
                            code: timelineResult.code,
                            message: timelineResult.message,
                            heldInAccount,
                            heldInPortfolio,
                        };
                    }
                }
            } else if (heldAsOfDate <= ACTIVE_QUANTITY_EPSILON) {
                return {
                    valid: false,
                    code: 'NOT_HELD_IN_ACCOUNT',
                    message: `${symbolLabel} was not held in the selected account on ${dayKey}. Select a date on or after your acquisition date to record a ${normalizedType} activity.`,
                    heldInAccount,
                    heldInPortfolio,
                };
            }
        }
    }

    return {
        valid: true,
        heldInAccount,
        heldInPortfolio,
    };
}

/**
 * Resolves single-account auto-selection and quantity autofill suggestions for holding-dependent activities.
 */
export function resolveHoldingAutofill(input: {
    type: string;
    accountId: string;
    holdings: SymbolHoldingsSnapshot | null;
    selectableAccounts: Array<{ id: string; platformId: string }>;
    allowAccountAutoSelect: boolean;
}): HoldingAutofillResult {
    const normalizedType = normalizeActivityType(input.type);

    if (!input.holdings || !requiresExistingHolding(normalizedType)) {
        return {
            autoSelectAccount: null,
            heldInAccount: 0,
            suggestedQuantity: null,
            heldSelectableAccounts: [],
        };
    }

    const selectableMap = new Map(input.selectableAccounts.map((acc) => [acc.id, acc]));
    const heldSelectableAccounts = input.holdings.byAccount.filter((h) =>
        selectableMap.has(h.accountId)
    );

    let autoSelectAccount: { accountId: string; platformId: string } | null = null;
    if (
        input.allowAccountAutoSelect &&
        !input.accountId &&
        heldSelectableAccounts.length === 1
    ) {
        const matched = selectableMap.get(heldSelectableAccounts[0].accountId);
        if (matched) {
            autoSelectAccount = {
                accountId: matched.id,
                platformId: matched.platformId,
            };
        }
    }

    const effectiveAccountId = input.accountId || autoSelectAccount?.accountId || '';
    const heldInAccount = effectiveAccountId
        ? (input.holdings.byAccount.find((h) => h.accountId === effectiveAccountId)?.quantity ?? 0)
        : 0;

    // DRIP quantity represents newly reinvested shares, not total shares held.
    const shouldAutofillQty = normalizedType === 'SELL' || normalizedType === 'DIVIDEND';
    const suggestedQuantity =
        shouldAutofillQty && heldInAccount > ACTIVE_QUANTITY_EPSILON
            ? formatQuantityForInput(heldInAccount)
            : null;

    return {
        autoSelectAccount,
        heldInAccount,
        suggestedQuantity,
        heldSelectableAccounts,
    };
}
