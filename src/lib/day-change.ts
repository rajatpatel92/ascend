import { ACTIVE_QUANTITY_EPSILON } from './activity-helpers.ts';

export interface DayChangeActivityLike {
    type: string;
    date: Date | string;
    quantity: number;
    price: number;
}

export interface HoldingDayChangeInput {
    quantity: number;
    price: number;
    regularMarketChange: number;
    regularMarketTime?: Date | string | null;
    activities: DayChangeActivityLike[];
    behaviorMap: Map<string, string>;
    now?: Date;
}

const FLOAT_EPSILON = 1e-9;

function parseValidDate(raw: Date | string | null | undefined): Date | null {
    if (!raw) return null;
    const d = raw instanceof Date ? raw : new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
}

function toUtcDayKey(d: Date): string {
    return d.toISOString().slice(0, 10);
}

/**
 * Checks whether a same-day purchase price is positive and within the day's
 * price movement around the current market price (i.e. |price - purchasePrice| <= |regularMarketChange|).
 *
 * This covers both purchases executed strictly between previous close and current price
 * as well as intraday overshoots/dips within the day's movement magnitude, while rejecting
 * zero-cost transfers or stale/off-market prices.
 */
export function isPurchasePriceWithinDayMovement(
    purchasePrice: number,
    currentPrice: number,
    regularMarketChange: number
): boolean {
    if (
        !Number.isFinite(purchasePrice) ||
        purchasePrice <= 0 ||
        !Number.isFinite(currentPrice) ||
        currentPrice <= 0 ||
        !Number.isFinite(regularMarketChange) ||
        regularMarketChange === 0
    ) {
        return false;
    }

    return Math.abs(currentPrice - purchasePrice) <= Math.abs(regularMarketChange) + FLOAT_EPSILON;
}

/**
 * Calculates the true 1D portfolio dollar impact (in native currency) for an active holding.
 *
 * - Shares held prior to the quote's trading day earn the full `regularMarketChange`.
 * - Shares purchased on the quote's trading day whose purchase price is within the day's
 *   movement earn `(price - purchasePrice)` instead of `regularMarketChange`.
 * - Shares purchased after the quote's trading day (e.g. pre-market entries before quotes
 *   roll over) contribute 0 to that trading day's change.
 *
 * Fast-paths in O(n) with zero allocations when no activities occur on or after the trading day.
 */
export function calculateHoldingDayChange(input: HoldingDayChangeInput): number {
    const {
        quantity,
        price,
        regularMarketChange,
        regularMarketTime,
        activities,
        behaviorMap,
        now,
    } = input;

    if (
        !Number.isFinite(quantity) ||
        quantity <= ACTIVE_QUANTITY_EPSILON ||
        !Number.isFinite(price) ||
        price <= 0 ||
        !Number.isFinite(regularMarketChange) ||
        regularMarketChange === 0
    ) {
        return 0;
    }

    if (!activities || activities.length === 0) {
        return quantity * regularMarketChange;
    }

    const refDate = parseValidDate(regularMarketTime) ?? now ?? new Date();
    const tradingDayKey = toUtcDayKey(refDate);

    // Fast path: check if any ADD/REMOVE/SPLIT activity occurs on or after tradingDayKey
    let onOrAfterActivities: Array<{
        dayKey: string;
        behavior: string;
        qty: number;
        price: number;
    }> | null = null;

    for (let i = 0; i < activities.length; i++) {
        const act = activities[i];
        const actDate = parseValidDate(act.date);
        if (!actDate) continue;

        const dayKey = toUtcDayKey(actDate);
        if (dayKey < tradingDayKey) continue;

        const behavior = behaviorMap.get(act.type) || 'NEUTRAL';
        if (behavior === 'SPLIT') {
            // Same-day split alters share count and price basis; fall back safely
            return quantity * regularMarketChange;
        }
        if (behavior !== 'ADD' && behavior !== 'REMOVE') continue;

        const absQty = Math.abs(Number(act.quantity) || 0);
        if (absQty <= FLOAT_EPSILON) continue;

        if (!onOrAfterActivities) {
            onOrAfterActivities = [];
        }
        onOrAfterActivities.push({
            dayKey,
            behavior,
            qty: absQty,
            price: Number(act.price),
        });
    }

    if (!onOrAfterActivities) {
        return quantity * regularMarketChange;
    }

    // Derive shares held before tradingDayKey from the already split-adjusted current quantity
    let netOnOrAfterQty = 0;
    for (let i = 0; i < onOrAfterActivities.length; i++) {
        const entry = onOrAfterActivities[i];
        if (entry.behavior === 'ADD') {
            netOnOrAfterQty += entry.qty;
        } else {
            netOnOrAfterQty -= entry.qty;
        }
    }

    let remainingPriorQty = Math.max(0, quantity - netOnOrAfterQty);
    const todayLots: Array<{ qty: number; price: number }> = [];
    let futureQty = 0;

    for (let i = 0; i < onOrAfterActivities.length; i++) {
        const entry = onOrAfterActivities[i];
        if (entry.behavior === 'ADD') {
            if (entry.dayKey === tradingDayKey) {
                todayLots.push({ qty: entry.qty, price: entry.price });
            } else {
                futureQty += entry.qty;
            }
        } else {
            // Deduct sells FIFO: prior shares first, then today's lots, then future lots
            let toRemove = entry.qty;
            if (remainingPriorQty > 0) {
                const deduct = Math.min(remainingPriorQty, toRemove);
                remainingPriorQty -= deduct;
                toRemove -= deduct;
            }
            for (let j = 0; j < todayLots.length && toRemove > FLOAT_EPSILON; j++) {
                if (todayLots[j].qty <= 0) continue;
                const deduct = Math.min(todayLots[j].qty, toRemove);
                todayLots[j].qty -= deduct;
                toRemove -= deduct;
            }
            if (toRemove > FLOAT_EPSILON && futureQty > 0) {
                futureQty = Math.max(0, futureQty - toRemove);
            }
        }
    }

    // Reconcile against authoritative current quantity in case historical oversells were clamped
    let todayLotsTotal = 0;
    for (let i = 0; i < todayLots.length; i++) {
        todayLotsTotal += todayLots[i].qty;
    }

    const simulatedTotal = remainingPriorQty + todayLotsTotal + futureQty;
    if (simulatedTotal > quantity + FLOAT_EPSILON && simulatedTotal > 0) {
        const scale = quantity / simulatedTotal;
        remainingPriorQty *= scale;
        for (let i = 0; i < todayLots.length; i++) {
            todayLots[i].qty *= scale;
        }
    }

    let dayChange = remainingPriorQty * regularMarketChange;

    for (let i = 0; i < todayLots.length; i++) {
        const lot = todayLots[i];
        if (lot.qty <= FLOAT_EPSILON) continue;

        const perShareChange = isPurchasePriceWithinDayMovement(
            lot.price,
            price,
            regularMarketChange
        )
            ? price - lot.price
            : regularMarketChange;

        dayChange += lot.qty * perShareChange;
    }

    return Math.abs(dayChange) < FLOAT_EPSILON ? 0 : dayChange;
}
