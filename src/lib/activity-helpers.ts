export const ACTIVE_QUANTITY_EPSILON = 0.00001;

const DRIP_ALIASES = new Set([
    'DRIP',
    'REINVEST',
    'REINVESTMENT',
    'REINVESTED',
    'DIVIDEND REINVEST',
    'DIVIDEND REINVESTMENT',
    'DIVIDEND REINV',
    'DIV REINVEST',
    'DIV REINVESTMENT',
    'DIV REINV',
    'REINVEST DIVIDEND',
    'REINVESTED DIVIDEND',
    'DIVIDEND REINVESTING'
]);

const STANDARD_TYPE_ALIASES: Record<string, string> = {
    'DIV': 'DIVIDEND',
    'DIVIDENDS': 'DIVIDEND',
    'CASH DIVIDEND': 'DIVIDEND',
    'STOCK SPLIT': 'STOCK_SPLIT',
    'TRANSFER IN': 'TRANSFER_IN',
    'TRANSFER OUT': 'TRANSFER_OUT',
    'ROC': 'RETURN_OF_CAPITAL',
    'RETURN OF CAPITAL': 'RETURN_OF_CAPITAL',
    'PHANTOM DIST': 'PHANTOM_DIST',
    'PHANTOM DISTRIBUTION': 'PHANTOM_DIST',
    'REINVESTED CAPITAL GAIN': 'PHANTOM_DIST',
    'CAPITAL GAIN DISTRIBUTION REINVESTED': 'PHANTOM_DIST',
    'CASH INTEREST': 'INTEREST',
    'CREDIT INTEREST': 'INTEREST',
    'MANAGEMENT FEE': 'ACCOUNT_FEE',
    'CUSTODY FEE': 'ACCOUNT_FEE',
    'ACCOUNT FEE': 'ACCOUNT_FEE',
    'WITHHOLDING TAX': 'TAX_WITHHELD',
    'NON RESIDENT TAX': 'TAX_WITHHELD',
    'NRT': 'TAX_WITHHELD',
    'FOREX': 'FX_CONVERSION',
    'FX TRADE': 'FX_CONVERSION',
    'CURRENCY CONVERSION': 'FX_CONVERSION',
    'FX CONVERSION': 'FX_CONVERSION',
};

export const PURE_CASH_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
    'DEPOSIT',
    'WITHDRAWAL',
    'INTEREST',
    'ACCOUNT_FEE',
    'TAX_WITHHELD',
    'FX_CONVERSION',
]);

/**
 * Normalizes raw activity type labels (e.g. from brokerage CSV imports)
 * into Ascend's canonical activity type names.
 */
export function normalizeActivityType(rawType: unknown): string {
    const trimmed = String(rawType ?? '').trim();
    if (!trimmed) return '';

    const upper = trimmed.toUpperCase();
    // Collapse underscores, hyphens, and repeated whitespace so variants like
    // "Dividend_Reinvest" or "DIVIDEND-REINVESTMENT" normalize uniformly.
    const spaced = upper.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

    if (DRIP_ALIASES.has(spaced)) {
        return 'DRIP';
    }

    if (STANDARD_TYPE_ALIASES[spaced]) {
        return STANDARD_TYPE_ALIASES[spaced];
    }

    return upper;
}

/**
 * Returns true when a raw type string is a non-canonical alias that maps to DRIP.
 */
export function isDripAlias(rawType: unknown): boolean {
    const rawUpper = String(rawType ?? '').trim().toUpperCase();
    return rawUpper !== 'DRIP' && normalizeActivityType(rawType) === 'DRIP';
}

/**
 * Returns true when a raw type string normalizes to a stock split activity type.
 */
export function isSplitActivityType(rawType: unknown): boolean {
    const normalized = normalizeActivityType(rawType);
    return normalized === 'STOCK_SPLIT' || normalized === 'SPLIT';
}

/**
 * Returns true when an activity type can represent a pure cash ledger entry without an investmentId.
 */
export function isCashLedgerActivityType(rawType: unknown): boolean {
    return PURE_CASH_ACTIVITY_TYPES.has(normalizeActivityType(rawType));
}

/**
 * Narrowing type guard ensuring an activity references an actual security Investment.
 */
export function isSecurityActivity<
    T extends {
        investmentId?: string | null;
        investment?: { symbol: string } | null;
    }
>(activity: T): activity is T & { investmentId: string; investment: NonNullable<T['investment']> } {
    return Boolean(
        activity &&
        typeof activity.investmentId === 'string' &&
        activity.investmentId.trim().length > 0 &&
        activity.investment &&
        typeof activity.investment.symbol === 'string' &&
        activity.investment.symbol.trim().length > 0
    );
}

/**
 * Resolves the effective behavior for an activity, handling legacy DEPOSIT/WITHDRAWAL rows
 * that carry an investmentId as ADD/REMOVE while pure-cash rows resolve to CASH_IN/CASH_OUT.
 */
export function resolveActivityBehavior(
    activity: { type: string; investmentId?: string | null; investment?: { symbol?: string } | null },
    behaviorMap: Map<string, string>
): string {
    const normalized = normalizeActivityType(activity.type);
    const hasInvestmentId = typeof activity.investmentId === 'string' && activity.investmentId.trim().length > 0;
    const hasInvestmentSymbol =
        typeof activity.investment?.symbol === 'string' && activity.investment.symbol.trim().length > 0;
    const hasInvestment = hasInvestmentId || hasInvestmentSymbol;

    if (normalized === 'DEPOSIT') {
        return hasInvestment ? (behaviorMap.get('DEPOSIT') || 'ADD') : 'CASH_IN';
    }
    if (normalized === 'WITHDRAWAL') {
        return hasInvestment ? (behaviorMap.get('WITHDRAWAL') || 'REMOVE') : 'CASH_OUT';
    }
    if (normalized === 'INTEREST') {
        return hasInvestment ? (behaviorMap.get('INTEREST') || 'NEUTRAL') : 'CASH_IN';
    }

    return behaviorMap.get(activity.type) || behaviorMap.get(normalized) || 'NEUTRAL';
}

/**
 * Builds a complete activity-type-to-behavior map with standard defaults.
 */
export function buildBehaviorMap(activityTypes: Array<{ name: string; behavior: string }> = []): Map<string, string> {
    const behaviorMap = new Map<string, string>();
    for (const t of activityTypes) {
        behaviorMap.set(t.name, t.behavior);
    }

    if (!behaviorMap.has('BUY')) behaviorMap.set('BUY', 'ADD');
    if (!behaviorMap.has('DRIP')) behaviorMap.set('DRIP', 'ADD');
    if (!behaviorMap.has('SELL')) behaviorMap.set('SELL', 'REMOVE');
    if (!behaviorMap.has('DIVIDEND')) behaviorMap.set('DIVIDEND', 'NEUTRAL');
    if (!behaviorMap.has('STOCK_SPLIT')) behaviorMap.set('STOCK_SPLIT', 'SPLIT');
    if (!behaviorMap.has('SPLIT')) behaviorMap.set('SPLIT', 'SPLIT');
    if (!behaviorMap.has('TRANSFER_IN')) behaviorMap.set('TRANSFER_IN', 'ADD');
    if (!behaviorMap.has('TRANSFER_OUT')) behaviorMap.set('TRANSFER_OUT', 'REMOVE');
    if (!behaviorMap.has('RETURN_OF_CAPITAL')) behaviorMap.set('RETURN_OF_CAPITAL', 'ROC');
    if (!behaviorMap.has('PHANTOM_DIST')) behaviorMap.set('PHANTOM_DIST', 'PHANTOM_DIST');
    if (!behaviorMap.has('ACCOUNT_FEE')) behaviorMap.set('ACCOUNT_FEE', 'CASH_OUT');
    if (!behaviorMap.has('TAX_WITHHELD')) behaviorMap.set('TAX_WITHHELD', 'CASH_OUT');
    if (!behaviorMap.has('FX_CONVERSION')) behaviorMap.set('FX_CONVERSION', 'FX_CONVERSION');

    return behaviorMap;
}
