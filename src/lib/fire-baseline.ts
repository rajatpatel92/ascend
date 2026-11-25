import { ACTIVE_QUANTITY_EPSILON } from './activity-helpers.ts';

export interface FireFilterOptions {
    accountTypes: string[];
    investmentTypes: string[];
}

export interface FireConstituentAccount {
    accountType?: string | null;
    quantity?: number;
    valueNative?: number;
}

export interface FirePortfolioConstituent {
    symbol?: string;
    type?: string | null;
    quantity?: number;
    price?: number;
    conversionRate?: number;
    accountsBreakdown?: Record<string, FireConstituentAccount> | null;
}

export interface FirePortfolioSnapshot {
    totalValue: number;
    constituents?: FirePortfolioConstituent[];
}

/**
 * Computes the FIRE simulation starting baseline in the active currency after applying
 * account-type and investment-type filters across portfolio constituents.
 */
export function calculateFilteredFireBaseline(
    portfolio: FirePortfolioSnapshot | null | undefined,
    filters: FireFilterOptions | null | undefined
): number {
    if (!portfolio) return 0;

    const fallbackTotal =
        typeof portfolio.totalValue === 'number' && Number.isFinite(portfolio.totalValue)
            ? Math.max(0, portfolio.totalValue)
            : 0;

    if (!filters || !Array.isArray(portfolio.constituents)) {
        return fallbackTotal;
    }

    const allowedInvTypes = new Set(filters.investmentTypes || []);
    const allowedAccTypes = new Set(filters.accountTypes || []);

    if (allowedInvTypes.size === 0 || allowedAccTypes.size === 0) {
        return 0;
    }

    let filteredTotal = 0;

    for (const item of portfolio.constituents) {
        if (!item) continue;

        const invType = item.type || '';
        if (!allowedInvTypes.has(invType)) continue;

        const itemQty =
            typeof item.quantity === 'number' && Number.isFinite(item.quantity) ? item.quantity : 0;
        if (itemQty <= ACTIVE_QUANTITY_EPSILON) continue;

        const conversionRate =
            typeof item.conversionRate === 'number' && Number.isFinite(item.conversionRate)
                ? item.conversionRate
                : 1;
        const unitPrice =
            typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : 0;

        if (item.accountsBreakdown && typeof item.accountsBreakdown === 'object') {
            for (const acc of Object.values(item.accountsBreakdown)) {
                if (!acc) continue;
                const accQty =
                    typeof acc.quantity === 'number' && Number.isFinite(acc.quantity)
                        ? acc.quantity
                        : 0;
                if (accQty <= ACTIVE_QUANTITY_EPSILON) continue;

                const accType = acc.accountType || 'Unassigned';
                if (!allowedAccTypes.has(accType)) continue;

                const nativeVal =
                    typeof acc.valueNative === 'number' && Number.isFinite(acc.valueNative)
                        ? acc.valueNative
                        : accQty * unitPrice;
                const targetVal = nativeVal * conversionRate;
                if (Number.isFinite(targetVal) && targetVal > 0) {
                    filteredTotal += targetVal;
                }
            }
        }
    }

    return Math.max(0, filteredTotal);
}
