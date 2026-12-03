const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

export interface PortfolioCagrInput {
    totalCostBasis: number;
    totalGrowth: number;
    firstBuyDate: Date | string | null | undefined;
    now?: Date;
}

/**
 * Calculates the Compound Annual Growth Rate (CAGR) as a decimal (e.g. 0.125 for 12.5%)
 * from total cost basis, all-time total growth, and portfolio inception date.
 *
 * Returns null if the portfolio is younger than 1 year, cost basis is non-positive,
 * inception date is invalid, or ending wealth ratio is non-positive.
 */
export function calculatePortfolioCAGR({
    totalCostBasis,
    totalGrowth,
    firstBuyDate,
    now = new Date(),
}: PortfolioCagrInput): number | null {
    if (
        !Number.isFinite(totalCostBasis) ||
        totalCostBasis <= 0 ||
        !Number.isFinite(totalGrowth) ||
        !firstBuyDate
    ) {
        return null;
    }

    const startDate = firstBuyDate instanceof Date ? firstBuyDate : new Date(firstBuyDate);
    if (Number.isNaN(startDate.getTime())) {
        return null;
    }

    const elapsedMs = now.getTime() - startDate.getTime();
    const years = elapsedMs / MS_PER_YEAR;
    if (!Number.isFinite(years) || years < 1) {
        return null;
    }

    const endingRatio = 1 + totalGrowth / totalCostBasis;
    if (!Number.isFinite(endingRatio) || endingRatio <= 0) {
        return null;
    }

    const cagr = Math.pow(endingRatio, 1 / years) - 1;
    return Number.isFinite(cagr) ? cagr : null;
}
