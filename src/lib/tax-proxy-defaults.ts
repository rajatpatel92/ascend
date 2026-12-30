export interface TaxProxyPairDefault {
    sourceSymbol: string;
    proxySymbol: string;
    jurisdiction: 'CA' | 'US' | 'IN';
    reason: string;
}

export const VALID_TAX_PROXY_JURISDICTIONS = ['CA', 'US', 'IN'] as const;
export type TaxProxyJurisdiction = (typeof VALID_TAX_PROXY_JURISDICTIONS)[number];

/**
 * Curated different-index ETF proxy pairs for Tax-Loss Harvesting.
 * Each pair tracks a distinct underlying index provider to reduce the risk of
 * CRA "identical property" / IRS "substantially identical" disqualification.
 */
export const DEFAULT_TAX_PROXY_PAIRS: readonly TaxProxyPairDefault[] = [
    // Canada (Priority 1)
    {
        sourceSymbol: 'VUN.TO',
        proxySymbol: 'XUU.TO',
        jurisdiction: 'CA',
        reason: 'CRSP US Total Market → S&P Total Market (different index provider)',
    },
    {
        sourceSymbol: 'XUU.TO',
        proxySymbol: 'VUN.TO',
        jurisdiction: 'CA',
        reason: 'S&P Total Market → CRSP US Total Market (different index provider)',
    },
    {
        sourceSymbol: 'VEQT.TO',
        proxySymbol: 'XEQT.TO',
        jurisdiction: 'CA',
        reason: 'FTSE Global All Cap → S&P/MSCI All-Equity (different index family & weights)',
    },
    {
        sourceSymbol: 'XEQT.TO',
        proxySymbol: 'VEQT.TO',
        jurisdiction: 'CA',
        reason: 'S&P/MSCI All-Equity → FTSE Global All Cap (different index family & weights)',
    },
    {
        sourceSymbol: 'VFV.TO',
        proxySymbol: 'ZSP.TO',
        jurisdiction: 'CA',
        reason: 'Alternative S&P 500 CAD wrapper (verify tax advisor comfort before use)',
    },
    {
        sourceSymbol: 'VFV.TO',
        proxySymbol: 'VUN.TO',
        jurisdiction: 'CA',
        reason: 'S&P 500 → CRSP US Total Market (distinct broad US index)',
    },
    {
        sourceSymbol: 'XIC.TO',
        proxySymbol: 'VCN.TO',
        jurisdiction: 'CA',
        reason: 'S&P/TSX Capped Composite → FTSE Canada All Cap',
    },
    {
        sourceSymbol: 'VCN.TO',
        proxySymbol: 'XIC.TO',
        jurisdiction: 'CA',
        reason: 'FTSE Canada All Cap → S&P/TSX Capped Composite',
    },
    {
        sourceSymbol: 'XEF.TO',
        proxySymbol: 'VIU.TO',
        jurisdiction: 'CA',
        reason: 'MSCI EAFE IMI → FTSE Developed All Cap ex North America',
    },
    {
        sourceSymbol: 'VIU.TO',
        proxySymbol: 'XEF.TO',
        jurisdiction: 'CA',
        reason: 'FTSE Developed All Cap ex NA → MSCI EAFE IMI',
    },
    {
        sourceSymbol: 'ZAG.TO',
        proxySymbol: 'XBB.TO',
        jurisdiction: 'CA',
        reason: 'BMO Aggregate Bond → iShares Core Canadian Universe Bond',
    },
    {
        sourceSymbol: 'XBB.TO',
        proxySymbol: 'VAB.TO',
        jurisdiction: 'CA',
        reason: 'iShares Core Universe Bond → Vanguard Canadian Aggregate Bond',
    },
    // United States (Priority 2)
    {
        sourceSymbol: 'VTI',
        proxySymbol: 'SCHB',
        jurisdiction: 'US',
        reason: 'CRSP US Total Market → Dow Jones U.S. Broad Stock Market',
    },
    {
        sourceSymbol: 'SCHB',
        proxySymbol: 'ITOT',
        jurisdiction: 'US',
        reason: 'Dow Jones U.S. Broad → S&P Total Market',
    },
    {
        sourceSymbol: 'VOO',
        proxySymbol: 'ITOT',
        jurisdiction: 'US',
        reason: 'S&P 500 → S&P Total Market (broader index exposure)',
    },
    {
        sourceSymbol: 'VOO',
        proxySymbol: 'SCHB',
        jurisdiction: 'US',
        reason: 'S&P 500 → Dow Jones U.S. Broad Stock Market',
    },
    {
        sourceSymbol: 'VXUS',
        proxySymbol: 'IXUS',
        jurisdiction: 'US',
        reason: 'FTSE Global All Cap ex US → MSCI ACWI ex USA IMI',
    },
    {
        sourceSymbol: 'IXUS',
        proxySymbol: 'VXUS',
        jurisdiction: 'US',
        reason: 'MSCI ACWI ex USA IMI → FTSE Global All Cap ex US',
    },
    {
        sourceSymbol: 'QQQ',
        proxySymbol: 'SCHG',
        jurisdiction: 'US',
        reason: 'Nasdaq-100 → Dow Jones U.S. Large-Cap Growth',
    },
    {
        sourceSymbol: 'BND',
        proxySymbol: 'AGG',
        jurisdiction: 'US',
        reason: 'Bloomberg US Aggregate Float-Adjusted → Core US Aggregate',
    },
    // India (Priority 3)
    {
        sourceSymbol: 'NIFTYBEES.NS',
        proxySymbol: 'JUNIORBEES.NS',
        jurisdiction: 'IN',
        reason: 'Nifty 50 → Nifty Next 50 (distinct Indian equity index)',
    },
] as const;

export const DEFAULT_OWNER_TAX_RATES: Record<
    TaxProxyJurisdiction,
    { marginalTaxRate: number; capitalGainsInclusion: number; label: string }
> = {
    CA: {
        marginalTaxRate: 53.53,
        capitalGainsInclusion: 50,
        label: 'Canada (50% inclusion × 53.53% marginal = 26.77% eff.)',
    },
    US: {
        marginalTaxRate: 23.8,
        capitalGainsInclusion: 100,
        label: 'US Long-Term (20% LTCG + 3.8% NIIT = 23.8% eff.)',
    },
    IN: {
        marginalTaxRate: 12.5,
        capitalGainsInclusion: 100,
        label: 'India Equity LTCG (12.5% above ₹1.25L annual exemption)',
    },
};

export function normalizeProxySymbol(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.trim().toUpperCase().slice(0, 32);
}

export function resolveOwnerDefaultTaxRates(jurisdiction?: string | null): {
    marginalTaxRate: number;
    capitalGainsInclusion: number;
} {
    const key = (jurisdiction || 'CA').trim().toUpperCase();
    if (key === 'US') return DEFAULT_OWNER_TAX_RATES.US;
    if (key === 'IN') return DEFAULT_OWNER_TAX_RATES.IN;
    return DEFAULT_OWNER_TAX_RATES.CA;
}

export function computeEffectiveCapGainsRatePct(input: {
    taxJurisdiction?: string | null;
    marginalTaxRate?: number | null;
    capitalGainsInclusion?: number | null;
}): number {
    const defaults = resolveOwnerDefaultTaxRates(input.taxJurisdiction);
    const marginal =
        typeof input.marginalTaxRate === 'number' && Number.isFinite(input.marginalTaxRate)
            ? Math.min(100, Math.max(0, input.marginalTaxRate))
            : defaults.marginalTaxRate;
    const inclusion =
        typeof input.capitalGainsInclusion === 'number' && Number.isFinite(input.capitalGainsInclusion)
            ? Math.min(100, Math.max(0, input.capitalGainsInclusion))
            : defaults.capitalGainsInclusion;
    return Math.round(marginal * (inclusion / 100) * 100) / 100;
}

export const SYSTEM_BLENDED_BENCHMARKS = [
    {
        symbol: 'BLEND:CCP',
        name: 'Canadian Couch Potato (30/50/20)',
        components: [
            { symbol: '^GSPTSE', weight: 30 },
            { symbol: '^GSPC', weight: 50 },
            { symbol: 'XBB.TO', weight: 20 },
        ],
    },
    {
        symbol: 'BLEND:6040',
        name: '60/40 Global Blend',
        components: [
            { symbol: '^GSPC', weight: 60 },
            { symbol: 'AGG', weight: 40 },
        ],
    },
    {
        symbol: 'BLEND:NA_IN',
        name: 'NA + India Growth (55/25/20)',
        components: [
            { symbol: '^GSPC', weight: 55 },
            { symbol: '^GSPTSE', weight: 25 },
            { symbol: '^NSEI', weight: 20 },
        ],
    },
] as const;
