/**
 * Deterministic demo identities, curated multi-currency catalog, ETF look-through allocations,
 * price/FX history generators, intraday synthesis, and split un-adjustment helpers.
 *
 * NOTE: Compiled directly via `npx tsc prisma/seed.ts --outDir prisma --module commonjs --target es2017`
 * in Dockerfile & GitHub Actions, so DO NOT use `@/` aliases or `.ts` relative import extensions here.
 */

export const DEMO_USER_ID = '00000000-0000-4000-8000-000000000001';
export const DEMO_HOUSEHOLD_MEMBER_ID = '00000000-0000-4000-8000-000000000002';
export const DEMO_OWNER_ALEX_ID = '00000000-0000-4000-8000-000000000101';
export const DEMO_OWNER_JORDAN_ID = '00000000-0000-4000-8000-000000000102';
export const DEMO_HOUSEHOLD_MEMBER_USERNAME = 'jordan';
export const DEMO_HOUSEHOLD_MEMBER_NAME = 'Jordan Mercer';
export const DEMO_PRIMARY_DISPLAY_NAME = 'Alex Mercer';

export const DEMO_LAST_RESET_KEY = 'demo_last_reset_at';
export const DEMO_NEXT_RESET_KEY = 'demo_next_reset_at';
export const DEMO_FIRE_PROFILES_KEY = 'fire_profiles_v1';
export const DEMO_REBALANCER_PROFILES_KEY = 'rebalancer_profiles_v1';

export interface DemoHoldingEntry {
    symbol?: string;
    name: string;
    weight: number; // 0..1 fraction
    sector?: string;
    country?: string;
    source?: string;
}

export interface DemoSymbolSpec {
    symbol: string;
    name: string;
    exchange: string;
    quoteType: 'ETF' | 'EQUITY' | 'MUTUALFUND' | 'CRYPTOCURRENCY' | 'INDEX';
    investmentType: 'ETF' | 'Stock' | 'Mutual Fund' | 'Crypto' | 'Index';
    currency: string;
    price: number;
    changePercent: number;
    annualDrift: number;
    dailyVolatility: number;
    sector?: string;
    country?: string;
    sectorAllocations?: Array<Record<string, number>>;
    countryAllocations?: Array<Record<string, number>>;
    topHoldings?: DemoHoldingEntry[];
    dividendRate?: number;
    dividendYield?: number;
    estNextDividendAmount?: number;
    nextExDivDaysAhead?: number;
    expenseRatio?: number;
    fundDomicile?: string;
    inInitialPortfolio?: boolean;
}

export interface DemoFxSpec {
    currency: string;
    rateFromUsd: number; // USD -> currency (e.g. CAD=X = 1.39)
    annualDrift: number;
    dailyVolatility: number;
}

export interface DemoSplitSpec {
    symbol: string;
    monthsAgo: number;
    ratio: number;
}

/**
 * Splits represented in the seeded activity ledger.
 * History in MarketDataCache is split-adjusted (matching Yahoo Finance convention);
 * buildUnadjustedDemoHistory() multiplies pre-split daily closes by `ratio` so
 * Portfolio Unitization matches pre-split activity quantities seamlessly.
 */
export const DEMO_SPLIT_SPECS: readonly DemoSplitSpec[] = [
    { symbol: 'NVDA', monthsAgo: 20, ratio: 10 },
];

export const DEMO_FX_SPECS: readonly DemoFxSpec[] = [
    { currency: 'CAD', rateFromUsd: 1.39, annualDrift: 0.01, dailyVolatility: 0.0035 },
    { currency: 'INR', rateFromUsd: 84.6, annualDrift: 0.028, dailyVolatility: 0.0025 },
    { currency: 'EUR', rateFromUsd: 0.92, annualDrift: 0.005, dailyVolatility: 0.004 },
    { currency: 'GBP', rateFromUsd: 0.79, annualDrift: 0.003, dailyVolatility: 0.0045 },
    { currency: 'AUD', rateFromUsd: 1.53, annualDrift: 0.012, dailyVolatility: 0.005 },
    { currency: 'JPY', rateFromUsd: 151.4, annualDrift: 0.035, dailyVolatility: 0.0055 },
    { currency: 'CHF', rateFromUsd: 0.88, annualDrift: -0.015, dailyVolatility: 0.004 },
    { currency: 'CNY', rateFromUsd: 7.22, annualDrift: 0.01, dailyVolatility: 0.0025 },
    { currency: 'NZD', rateFromUsd: 1.68, annualDrift: 0.014, dailyVolatility: 0.0052 },
    { currency: 'SGD', rateFromUsd: 1.34, annualDrift: -0.004, dailyVolatility: 0.0022 },
];

export const DEMO_SUPPORTED_CURRENCY_CODES: readonly string[] = [
    'USD',
    ...DEMO_FX_SPECS.map((f) => f.currency),
];

export const DEMO_SYMBOL_CATALOG: readonly DemoSymbolSpec[] = [
    // --- Initial Portfolio Holdings (12 symbols spanning CAD, USD, INR, Crypto, ETFs, AMFI MF) ---
    {
        symbol: 'XEQT.TO',
        name: 'iShares Core Equity ETF Portfolio',
        exchange: 'TSX',
        quoteType: 'ETF',
        investmentType: 'ETF',
        currency: 'CAD',
        price: 34.85,
        changePercent: 0.72,
        annualDrift: 0.11,
        dailyVolatility: 0.0085,
        dividendRate: 0.68,
        dividendYield: 0.0195,
        estNextDividendAmount: 0.17,
        nextExDivDaysAhead: 24,
        expenseRatio: 0.0020,
        fundDomicile: 'CA',
        inInitialPortfolio: true,
        sectorAllocations: [
            { Technology: 0.24 },
            { 'Financial Services': 0.20 },
            { Industrials: 0.13 },
            { 'Consumer Cyclical': 0.10 },
            { Healthcare: 0.09 },
            { 'Communication Services': 0.07 },
            { Energy: 0.06 },
            { 'Consumer Defensive': 0.05 },
            { 'Basic Materials': 0.04 },
            { Utilities: 0.02 },
        ],
        countryAllocations: [
            { 'United States': 0.45 },
            { Canada: 0.25 },
            { Japan: 0.06 },
            { 'United Kingdom': 0.04 },
            { France: 0.03 },
            { Germany: 0.03 },
            { Switzerland: 0.03 },
            { India: 0.03 },
            { Taiwan: 0.02 },
            { Netherlands: 0.02 },
            { Australia: 0.02 },
            { 'South Korea': 0.02 },
        ],
        topHoldings: [
            { symbol: 'AAPL', name: 'Apple Inc.', weight: 0.031, sector: 'Technology', country: 'United States', source: 'ishares' },
            { symbol: 'MSFT', name: 'Microsoft Corporation', weight: 0.029, sector: 'Technology', country: 'United States', source: 'ishares' },
            { symbol: 'NVDA', name: 'NVIDIA Corporation', weight: 0.028, sector: 'Technology', country: 'United States', source: 'ishares' },
            { symbol: 'AMZN', name: 'Amazon.com Inc.', weight: 0.018, sector: 'Consumer Cyclical', country: 'United States', source: 'ishares' },
            { symbol: 'RY.TO', name: 'Royal Bank of Canada', weight: 0.017, sector: 'Financial Services', country: 'Canada', source: 'ishares' },
            { symbol: 'TD.TO', name: 'Toronto-Dominion Bank', weight: 0.013, sector: 'Financial Services', country: 'Canada', source: 'ishares' },
            { symbol: 'SHOP.TO', name: 'Shopify Inc.', weight: 0.012, sector: 'Technology', country: 'Canada', source: 'ishares' },
            { symbol: 'GOOGL', name: 'Alphabet Inc. Class A', weight: 0.011, sector: 'Communication Services', country: 'United States', source: 'ishares' },
            { symbol: 'META', name: 'Meta Platforms Inc.', weight: 0.010, sector: 'Communication Services', country: 'United States', source: 'ishares' },
            { symbol: 'ENB.TO', name: 'Enbridge Inc.', weight: 0.010, sector: 'Energy', country: 'Canada', source: 'ishares' },
            { symbol: 'CNR.TO', name: 'Canadian National Railway', weight: 0.009, sector: 'Industrials', country: 'Canada', source: 'ishares' },
            { symbol: 'ASML', name: 'ASML Holding N.V.', weight: 0.008, sector: 'Technology', country: 'Netherlands', source: 'ishares' },
            { symbol: 'TSM', name: 'Taiwan Semiconductor Mfg.', weight: 0.008, sector: 'Technology', country: 'Taiwan', source: 'ishares' },
            { symbol: 'NESN.SW', name: 'Nestle S.A.', weight: 0.006, sector: 'Consumer Defensive', country: 'Switzerland', source: 'ishares' },
            { symbol: 'JPM', name: 'JPMorgan Chase & Co.', weight: 0.006, sector: 'Financial Services', country: 'United States', source: 'ishares' },
            { symbol: 'SAP', name: 'SAP SE', weight: 0.005, sector: 'Technology', country: 'Germany', source: 'ishares' },
        ],
    },
    {
        symbol: 'VFV.TO',
        name: 'Vanguard S&P 500 Index ETF',
        exchange: 'TSX',
        quoteType: 'ETF',
        investmentType: 'ETF',
        currency: 'CAD',
        price: 146.20,
        changePercent: 0.88,
        annualDrift: 0.135,
        dailyVolatility: 0.0095,
        dividendRate: 1.72,
        dividendYield: 0.0118,
        estNextDividendAmount: 0.43,
        nextExDivDaysAhead: 31,
        expenseRatio: 0.0009,
        fundDomicile: 'CA',
        inInitialPortfolio: true,
        sectorAllocations: [
            { Technology: 0.32 },
            { 'Financial Services': 0.13 },
            { Healthcare: 0.11 },
            { 'Consumer Cyclical': 0.10 },
            { 'Communication Services': 0.09 },
            { Industrials: 0.08 },
            { 'Consumer Defensive': 0.06 },
            { Energy: 0.04 },
            { Utilities: 0.03 },
            { 'Real Estate': 0.02 },
            { 'Basic Materials': 0.02 },
        ],
        countryAllocations: [{ 'United States': 1.0 }],
        topHoldings: [
            { symbol: 'AAPL', name: 'Apple Inc.', weight: 0.071, sector: 'Technology', country: 'United States', source: 'vanguard' },
            { symbol: 'MSFT', name: 'Microsoft Corporation', weight: 0.065, sector: 'Technology', country: 'United States', source: 'vanguard' },
            { symbol: 'NVDA', name: 'NVIDIA Corporation', weight: 0.062, sector: 'Technology', country: 'United States', source: 'vanguard' },
            { symbol: 'AMZN', name: 'Amazon.com Inc.', weight: 0.038, sector: 'Consumer Cyclical', country: 'United States', source: 'vanguard' },
            { symbol: 'META', name: 'Meta Platforms Inc.', weight: 0.026, sector: 'Communication Services', country: 'United States', source: 'vanguard' },
            { symbol: 'GOOGL', name: 'Alphabet Inc. Class A', weight: 0.022, sector: 'Communication Services', country: 'United States', source: 'vanguard' },
            { symbol: 'BRK-B', name: 'Berkshire Hathaway Inc.', weight: 0.017, sector: 'Financial Services', country: 'United States', source: 'vanguard' },
            { symbol: 'JPM', name: 'JPMorgan Chase & Co.', weight: 0.014, sector: 'Financial Services', country: 'United States', source: 'vanguard' },
            { symbol: 'JNJ', name: 'Johnson & Johnson', weight: 0.011, sector: 'Healthcare', country: 'United States', source: 'vanguard' },
        ],
    },
    {
        symbol: 'SCHD',
        name: 'Schwab U.S. Dividend Equity ETF',
        exchange: 'PCX',
        quoteType: 'ETF',
        investmentType: 'ETF',
        currency: 'USD',
        price: 28.94,
        changePercent: 0.31,
        annualDrift: 0.082,
        dailyVolatility: 0.0072,
        dividendRate: 1.04,
        dividendYield: 0.0359,
        estNextDividendAmount: 0.26,
        nextExDivDaysAhead: 18,
        expenseRatio: 0.0006,
        fundDomicile: 'US',
        inInitialPortfolio: true,
        sectorAllocations: [
            { 'Financial Services': 0.19 },
            { Healthcare: 0.16 },
            { 'Consumer Defensive': 0.14 },
            { Industrials: 0.14 },
            { Energy: 0.12 },
            { 'Consumer Cyclical': 0.10 },
            { Technology: 0.09 },
            { 'Communication Services': 0.04 },
            { 'Basic Materials': 0.02 },
        ],
        countryAllocations: [{ 'United States': 1.0 }],
        topHoldings: [
            { symbol: 'ABBV', name: 'AbbVie Inc.', weight: 0.044, sector: 'Healthcare', country: 'United States', source: 'yahoo' },
            { symbol: 'HD', name: 'Home Depot Inc.', weight: 0.042, sector: 'Consumer Cyclical', country: 'United States', source: 'yahoo' },
            { symbol: 'CVX', name: 'Chevron Corporation', weight: 0.041, sector: 'Energy', country: 'United States', source: 'yahoo' },
            { symbol: 'PEP', name: 'PepsiCo Inc.', weight: 0.039, sector: 'Consumer Defensive', country: 'United States', source: 'yahoo' },
            { symbol: 'KO', name: 'Coca-Cola Company', weight: 0.038, sector: 'Consumer Defensive', country: 'United States', source: 'yahoo' },
            { symbol: 'CSCO', name: 'Cisco Systems Inc.', weight: 0.036, sector: 'Technology', country: 'United States', source: 'yahoo' },
        ],
    },
    {
        symbol: 'VXUS',
        name: 'Vanguard Total International Stock ETF',
        exchange: 'NMS',
        quoteType: 'ETF',
        investmentType: 'ETF',
        currency: 'USD',
        price: 64.12,
        changePercent: 0.45,
        annualDrift: 0.075,
        dailyVolatility: 0.0082,
        dividendRate: 2.02,
        dividendYield: 0.0315,
        estNextDividendAmount: 0.505,
        nextExDivDaysAhead: 27,
        inInitialPortfolio: true,
        sectorAllocations: [
            { 'Financial Services': 0.22 },
            { Industrials: 0.15 },
            { Technology: 0.13 },
            { 'Consumer Cyclical': 0.11 },
            { Healthcare: 0.09 },
            { 'Basic Materials': 0.07 },
            { 'Consumer Defensive': 0.07 },
            { Energy: 0.06 },
            { 'Communication Services': 0.05 },
            { Utilities: 0.03 },
            { 'Real Estate': 0.02 },
        ],
        countryAllocations: [
            { Japan: 0.16 },
            { 'United Kingdom': 0.10 },
            { Canada: 0.08 },
            { India: 0.07 },
            { China: 0.07 },
            { France: 0.06 },
            { Switzerland: 0.06 },
            { Germany: 0.06 },
            { Taiwan: 0.05 },
            { Australia: 0.05 },
            { Netherlands: 0.04 },
            { 'South Korea': 0.04 },
            { Sweden: 0.02 },
            { Denmark: 0.02 },
            { Other: 0.12 },
        ],
        topHoldings: [
            { symbol: 'TSM', name: 'Taiwan Semiconductor Mfg.', weight: 0.024, sector: 'Technology', country: 'Taiwan', source: 'vanguard' },
            { symbol: 'ASML', name: 'ASML Holding N.V.', weight: 0.015, sector: 'Technology', country: 'Netherlands', source: 'vanguard' },
            { symbol: 'NOVO-B', name: 'Novo Nordisk A/S', weight: 0.014, sector: 'Healthcare', country: 'Denmark', source: 'vanguard' },
            { symbol: 'NESN.SW', name: 'Nestle S.A.', weight: 0.012, sector: 'Consumer Defensive', country: 'Switzerland', source: 'vanguard' },
            { symbol: '7203.T', name: 'Toyota Motor Corp.', weight: 0.011, sector: 'Consumer Cyclical', country: 'Japan', source: 'vanguard' },
            { symbol: 'SAP', name: 'SAP SE', weight: 0.011, sector: 'Technology', country: 'Germany', source: 'vanguard' },
            { symbol: 'RY.TO', name: 'Royal Bank of Canada', weight: 0.009, sector: 'Financial Services', country: 'Canada', source: 'vanguard' },
            { symbol: 'HDFCBANK.NS', name: 'HDFC Bank Limited', weight: 0.008, sector: 'Financial Services', country: 'India', source: 'vanguard' },
        ],
    },
    {
        symbol: 'MSFT',
        name: 'Microsoft Corporation',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 448.30,
        changePercent: 1.14,
        annualDrift: 0.175,
        dailyVolatility: 0.0135,
        sector: 'Technology',
        country: 'United States',
        dividendRate: 3.32,
        dividendYield: 0.0074,
        estNextDividendAmount: 0.83,
        nextExDivDaysAhead: 42,
        inInitialPortfolio: true,
    },
    {
        symbol: 'AAPL',
        name: 'Apple Inc.',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 242.65,
        changePercent: 0.56,
        annualDrift: 0.145,
        dailyVolatility: 0.0128,
        sector: 'Technology',
        country: 'United States',
        dividendRate: 1.0,
        dividendYield: 0.0041,
        estNextDividendAmount: 0.25,
        nextExDivDaysAhead: 36,
        inInitialPortfolio: true,
    },
    {
        symbol: 'NVDA',
        name: 'NVIDIA Corporation',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 141.80,
        changePercent: 2.35,
        annualDrift: 0.42,
        dailyVolatility: 0.024,
        sector: 'Technology',
        country: 'United States',
        dividendRate: 0.04,
        dividendYield: 0.0003,
        estNextDividendAmount: 0.01,
        nextExDivDaysAhead: 51,
        inInitialPortfolio: true,
    },
    {
        symbol: 'RY.TO',
        name: 'Royal Bank of Canada',
        exchange: 'TSX',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'CAD',
        price: 176.40,
        changePercent: 0.48,
        annualDrift: 0.115,
        dailyVolatility: 0.0095,
        dividendRate: 5.92,
        dividendYield: 0.0336,
        estNextDividendAmount: 1.48,
        nextExDivDaysAhead: 29,
        inInitialPortfolio: true,
    },
    {
        symbol: 'ENB.TO',
        name: 'Enbridge Inc.',
        exchange: 'TSX',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'CAD',
        price: 61.15,
        changePercent: -0.24,
        annualDrift: 0.075,
        dailyVolatility: 0.0102,
        dividendRate: 3.77,
        dividendYield: 0.0616,
        estNextDividendAmount: 0.9425,
        nextExDivDaysAhead: 21,
        inInitialPortfolio: true,
    },
    {
        symbol: 'ASML',
        name: 'ASML Holding N.V.',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 785.50,
        changePercent: 1.42,
        annualDrift: 0.15,
        dailyVolatility: 0.0185,
        sector: 'Technology',
        country: 'Netherlands',
        dividendRate: 6.40,
        dividendYield: 0.0081,
        estNextDividendAmount: 1.60,
        nextExDivDaysAhead: 46,
        inInitialPortfolio: true,
    },
    {
        symbol: 'BTC-USD',
        name: 'Bitcoin USD',
        exchange: 'CCC',
        quoteType: 'CRYPTOCURRENCY',
        investmentType: 'Crypto',
        currency: 'USD',
        price: 96450.0,
        changePercent: 2.85,
        annualDrift: 0.34,
        dailyVolatility: 0.029,
        inInitialPortfolio: true,
    },
    {
        symbol: '122639.AMFI',
        name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
        exchange: 'AMFI',
        quoteType: 'MUTUALFUND',
        investmentType: 'Mutual Fund',
        currency: 'INR',
        price: 89.42,
        changePercent: 0.41,
        annualDrift: 0.165,
        dailyVolatility: 0.0088,
        inInitialPortfolio: true,
        sectorAllocations: [
            { 'Financial Services': 0.31 },
            { Technology: 0.24 },
            { 'Communication Services': 0.11 },
            { Energy: 0.09 },
            { 'Consumer Cyclical': 0.09 },
            { Healthcare: 0.07 },
            { 'Consumer Defensive': 0.05 },
            { Industrials: 0.04 },
        ],
        countryAllocations: [
            { India: 0.72 },
            { 'United States': 0.24 },
            { Other: 0.04 },
        ],
        topHoldings: [
            { symbol: 'HDFCBANK.NS', name: 'HDFC Bank Limited', weight: 0.081, sector: 'Financial Services', country: 'India', source: 'amfi' },
            { symbol: 'BAJFINANCE.NS', name: 'Bajaj Finance Limited', weight: 0.068, sector: 'Financial Services', country: 'India', source: 'amfi' },
            { symbol: 'GOOGL', name: 'Alphabet Inc. Class A', weight: 0.062, sector: 'Communication Services', country: 'United States', source: 'amfi' },
            { symbol: 'MSFT', name: 'Microsoft Corporation', weight: 0.058, sector: 'Technology', country: 'United States', source: 'amfi' },
            { symbol: 'COALINDIA.NS', name: 'Coal India Limited', weight: 0.054, sector: 'Energy', country: 'India', source: 'amfi' },
            { symbol: 'ITC.NS', name: 'ITC Limited', weight: 0.049, sector: 'Consumer Defensive', country: 'India', source: 'amfi' },
            { symbol: 'META', name: 'Meta Platforms Inc.', weight: 0.046, sector: 'Communication Services', country: 'United States', source: 'amfi' },
        ],
    },

    // --- Extra Pre-Cached Searchable Symbols (for testing + Add Activity with zero egress) ---
    {
        symbol: 'GOOGL',
        name: 'Alphabet Inc.',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 194.20,
        changePercent: 0.94,
        annualDrift: 0.16,
        dailyVolatility: 0.0155,
        sector: 'Communication Services',
        country: 'United States',
        dividendRate: 0.80,
        dividendYield: 0.0041,
    },
    {
        symbol: 'AMZN',
        name: 'Amazon.com Inc.',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 226.15,
        changePercent: 1.28,
        annualDrift: 0.17,
        dailyVolatility: 0.0165,
        sector: 'Consumer Cyclical',
        country: 'United States',
    },
    {
        symbol: 'META',
        name: 'Meta Platforms Inc.',
        exchange: 'NMS',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 618.40,
        changePercent: 0.67,
        annualDrift: 0.21,
        dailyVolatility: 0.019,
        sector: 'Communication Services',
        country: 'United States',
        dividendRate: 2.0,
        dividendYield: 0.0032,
    },
    {
        symbol: 'JNJ',
        name: 'Johnson & Johnson',
        exchange: 'NYQ',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'USD',
        price: 158.75,
        changePercent: 0.18,
        annualDrift: 0.06,
        dailyVolatility: 0.0085,
        sector: 'Healthcare',
        country: 'United States',
        dividendRate: 4.96,
        dividendYield: 0.0312,
    },
    {
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        exchange: 'PCX',
        quoteType: 'ETF',
        investmentType: 'ETF',
        currency: 'USD',
        price: 556.80,
        changePercent: 0.86,
        annualDrift: 0.13,
        dailyVolatility: 0.009,
        dividendRate: 7.04,
        dividendYield: 0.0126,
        countryAllocations: [{ 'United States': 1.0 }],
        sectorAllocations: [
            { Technology: 0.32 },
            { 'Financial Services': 0.13 },
            { Healthcare: 0.11 },
            { 'Consumer Cyclical': 0.10 },
            { 'Communication Services': 0.09 },
            { Industrials: 0.08 },
            { Other: 0.17 },
        ],
    },
    {
        symbol: 'QQQ',
        name: 'Invesco QQQ Trust',
        exchange: 'NMS',
        quoteType: 'ETF',
        investmentType: 'ETF',
        currency: 'USD',
        price: 524.10,
        changePercent: 1.32,
        annualDrift: 0.165,
        dailyVolatility: 0.0125,
        dividendRate: 3.10,
        dividendYield: 0.0059,
        countryAllocations: [{ 'United States': 0.96 }, { Netherlands: 0.04 }],
        sectorAllocations: [
            { Technology: 0.51 },
            { 'Communication Services': 0.16 },
            { 'Consumer Cyclical': 0.13 },
            { Healthcare: 0.06 },
            { 'Consumer Defensive': 0.06 },
            { Industrials: 0.05 },
            { Other: 0.03 },
        ],
    },
    {
        symbol: 'TD.TO',
        name: 'Toronto-Dominion Bank',
        exchange: 'TSX',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'CAD',
        price: 78.60,
        changePercent: 0.35,
        annualDrift: 0.075,
        dailyVolatility: 0.0105,
        sector: 'Financial Services',
        country: 'Canada',
        dividendRate: 4.20,
        dividendYield: 0.0534,
    },
    {
        symbol: 'CNR.TO',
        name: 'Canadian National Railway Company',
        exchange: 'TSX',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'CAD',
        price: 151.30,
        changePercent: 0.22,
        annualDrift: 0.085,
        dailyVolatility: 0.011,
        sector: 'Industrials',
        country: 'Canada',
        dividendRate: 3.38,
        dividendYield: 0.0223,
    },
    {
        symbol: 'SHOP.TO',
        name: 'Shopify Inc.',
        exchange: 'TSX',
        quoteType: 'EQUITY',
        investmentType: 'Stock',
        currency: 'CAD',
        price: 149.80,
        changePercent: 1.95,
        annualDrift: 0.22,
        dailyVolatility: 0.026,
        sector: 'Technology',
        country: 'Canada',
    },
    {
        symbol: 'ETH-USD',
        name: 'Ethereum USD',
        exchange: 'CCC',
        quoteType: 'CRYPTOCURRENCY',
        investmentType: 'Crypto',
        currency: 'USD',
        price: 3420.0,
        changePercent: 1.82,
        annualDrift: 0.26,
        dailyVolatility: 0.031,
    },

    // --- System Benchmarks ---
    {
        symbol: '^GSPC',
        name: 'S&P 500',
        exchange: 'SNP',
        quoteType: 'INDEX',
        investmentType: 'Index',
        currency: 'USD',
        price: 6045.20,
        changePercent: 0.84,
        annualDrift: 0.125,
        dailyVolatility: 0.0088,
    },
    {
        symbol: '^IXIC',
        name: 'NASDAQ Composite',
        exchange: 'NIM',
        quoteType: 'INDEX',
        investmentType: 'Index',
        currency: 'USD',
        price: 19820.40,
        changePercent: 1.18,
        annualDrift: 0.155,
        dailyVolatility: 0.0115,
    },
    {
        symbol: '^GSPTSE',
        name: 'S&P/TSX Composite',
        exchange: 'TOR',
        quoteType: 'INDEX',
        investmentType: 'Index',
        currency: 'CAD',
        price: 25410.60,
        changePercent: 0.51,
        annualDrift: 0.092,
        dailyVolatility: 0.0076,
    },
];

function hashString(input: string): number {
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function createMulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function toIsoDate(date: Date): string {
    return date.toISOString().split('T')[0];
}

function roundPrice(value: number, decimals = 4): number {
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
}

function getTradingWeekdays(endDate: Date, yearsBack = 5): string[] {
    const endUtc = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
    const startUtc = new Date(endUtc);
    startUtc.setUTCFullYear(startUtc.getUTCFullYear() - yearsBack);

    const dates: string[] = [];
    const cursor = new Date(startUtc);
    while (cursor <= endUtc) {
        const day = cursor.getUTCDay();
        if (day !== 0 && day !== 6) {
            dates.push(toIsoDate(cursor));
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    // Always ensure today's ISO date is present as the latest anchor
    const endIso = toIsoDate(endUtc);
    if (dates.length === 0 || dates[dates.length - 1] !== endIso) {
        dates.push(endIso);
    }
    return dates;
}

/**
 * Generates deterministic weekday closing prices anchored so the final trading day matches
 * `currentPrice` and the prior trading day matches `currentPrice / (1 + changePercent / 100)`.
 * Includes Ascend's period snapshot keys ('1W', '1M', '1Y', 'YTD').
 */
export function generateDemoPriceHistory(
    symbol: string,
    currentPrice: number,
    changePercent: number,
    annualDrift: number,
    dailyVolatility: number,
    now: Date = new Date(),
    yearsBack = 5
): Record<string, number> {
    const dates = getTradingWeekdays(now, yearsBack);
    const rng = createMulberry32(hashString(`ascend-demo:${symbol}`));
    const n = dates.length;
    const prevPrice = changePercent > -95 ? currentPrice / (1 + changePercent / 100) : currentPrice;
    const dailyDrift = annualDrift / 252;

    const pricesArr = new Array<number>(n);
    pricesArr[n - 1] = roundPrice(currentPrice, currentPrice >= 50 ? 2 : 4);
    if (n >= 2) {
        pricesArr[n - 2] = roundPrice(prevPrice, prevPrice >= 50 ? 2 : 4);
    }

    // Walk backward deterministically from prevPrice using bounded Box-Muller returns
    for (let i = n - 3; i >= 0; i--) {
        const u1 = Math.max(1e-6, rng());
        const u2 = rng();
        const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        const clampedZ = Math.max(-2.6, Math.min(2.6, z));
        const dailyRet = dailyDrift + dailyVolatility * clampedZ;
        const stepFactor = Math.max(0.85, Math.min(1.18, 1 + dailyRet));
        const nextVal = pricesArr[i + 1] / stepFactor;
        pricesArr[i] = roundPrice(Math.max(0.01, nextVal), nextVal >= 50 ? 2 : 4);
    }

    const history: Record<string, number> = {};
    for (let i = 0; i < n; i++) {
        history[dates[i]] = pricesArr[i];
    }

    const lookupAtOrBefore = (target: Date): number => {
        const targetIso = toIsoDate(target);
        let best = pricesArr[0];
        for (let i = 0; i < n; i++) {
            if (dates[i] <= targetIso) {
                best = pricesArr[i];
            } else {
                break;
            }
        }
        return best;
    };

    const oneWeek = new Date(now);
    oneWeek.setUTCDate(oneWeek.getUTCDate() - 7);
    const oneMonth = new Date(now);
    oneMonth.setUTCMonth(oneMonth.getUTCMonth() - 1);
    const oneYear = new Date(now);
    oneYear.setUTCFullYear(oneYear.getUTCFullYear() - 1);
    const ytd = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));

    history['1W'] = lookupAtOrBefore(oneWeek);
    history['1M'] = lookupAtOrBefore(oneMonth);
    history['1Y'] = lookupAtOrBefore(oneYear);
    history['YTD'] = lookupAtOrBefore(ytd);

    return history;
}

/**
 * Returns a date offset relative to `now` normalized to UTC midnight.
 */
export function getDemoRelativeDate(monthsAgo: number, dayOfMonth = 15, now: Date = new Date()): Date {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1));
    const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(dayOfMonth, lastDay));
    // Push weekend dates to Monday for realism
    const dow = d.getUTCDay();
    if (dow === 6) d.setUTCDate(d.getUTCDate() + 2);
    if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
    // Clamp to today if offset yields a future date
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    if (d > todayUtc) return todayUtc;
    return d;
}

export function getDemoSplitDate(symbol: string, now: Date = new Date()): { date: Date; ratio: number } | null {
    const spec = DEMO_SPLIT_SPECS.find((s) => s.symbol === symbol.toUpperCase());
    if (!spec) return null;
    return { date: getDemoRelativeDate(spec.monthsAgo, 10, now), ratio: spec.ratio };
}

/**
 * Converts a split-adjusted demo history into an unadjusted daily price series so
 * PortfolioAnalytics unitization lines up with pre-split activity quantities & STOCK_SPLIT rows.
 */
export function buildUnadjustedDemoHistory(
    symbol: string,
    adjustedHistory: Record<string, number>,
    now: Date = new Date()
): Record<string, number> {
    const splitInfo = getDemoSplitDate(symbol, now);
    const out: Record<string, number> = {};
    const splitIso = splitInfo ? toIsoDate(splitInfo.date) : null;

    for (const [key, val] of Object.entries(adjustedHistory)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
        if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) continue;
        if (splitInfo && splitIso && key < splitIso) {
            out[key] = roundPrice(val * splitInfo.ratio, 4);
        } else {
            out[key] = val;
        }
    }
    return out;
}

/**
 * Synthesizes deterministic 15-minute intraday points for the most recent trading session
 * anchored from previous close to current price (zero outbound network requests).
 */
export function generateDemoIntradaySeries(
    symbol: string,
    currentPrice: number,
    change: number,
    now: Date = new Date()
): Array<{ date: string; value: number }> {
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return [];

    const sessionDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    while (sessionDate.getUTCDay() === 0 || sessionDate.getUTCDay() === 6) {
        sessionDate.setUTCDate(sessionDate.getUTCDate() - 1);
    }

    const startPrice = currentPrice - (Number.isFinite(change) ? change : 0);
    const rng = createMulberry32(hashString(`intraday:${symbol}:${toIsoDate(sessionDate)}`));

    // 27 intervals covering 09:30–16:00 ET (represented in UTC 14:30–21:00 for clean chart spacing)
    const steps = 27;
    const points: Array<{ date: string; value: number }> = [];
    const safeStart = startPrice > 0 ? startPrice : currentPrice;

    for (let i = 0; i < steps; i++) {
        const progress = i / (steps - 1);
        const ts = new Date(sessionDate);
        ts.setUTCHours(14, 30 + i * 15, 0, 0);

        let value: number;
        if (i === 0) {
            value = safeStart;
        } else if (i === steps - 1) {
            value = currentPrice;
        } else {
            const baseline = safeStart + (currentPrice - safeStart) * progress;
            const wave = Math.sin(progress * Math.PI * 2.5) * 0.0025 + (rng() - 0.5) * 0.004;
            value = Math.max(0.01, baseline * (1 + wave));
        }

        points.push({
            date: ts.toISOString(),
            value: roundPrice(value, currentPrice >= 50 ? 2 : 4),
        });
    }

    return points;
}

/**
 * Searches the pre-baked demo catalog with zero outbound HTTP calls.
 */
export function searchDemoCatalog(query: string): Array<{
    symbol: string;
    name: string;
    exchange: string;
    type: string;
}> {
    const trimmed = (query || '').trim().toLowerCase();
    if (!trimmed) return [];

    return DEMO_SYMBOL_CATALOG.filter(
        (item) =>
            item.quoteType !== 'INDEX' &&
            (item.symbol.toLowerCase().includes(trimmed) || item.name.toLowerCase().includes(trimmed))
    )
        .slice(0, 12)
        .map((item) => ({
            symbol: item.symbol,
            name: item.name,
            exchange: item.exchange,
            type: item.quoteType,
        }));
}

export function lookupDemoPriceAtDate(history: Record<string, number>, targetDate: Date): number | null {
    const targetIso = toIsoDate(targetDate);
    let bestDate = '';
    let bestPrice: number | null = null;

    for (const [key, val] of Object.entries(history)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
        if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) continue;
        if (key <= targetIso && key >= bestDate) {
            bestDate = key;
            bestPrice = val;
        }
    }

    if (bestPrice !== null) return bestPrice;

    // Fallback to earliest available date if target precedes history window
    let earliestDate = '9999-99-99';
    let earliestPrice: number | null = null;
    for (const [key, val] of Object.entries(history)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
        if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) continue;
        if (key < earliestDate) {
            earliestDate = key;
            earliestPrice = val;
        }
    }
    return earliestPrice;
}

/**
 * Computes the next UTC cron-aligned reset timestamp for an hourly or every-N-hours
 * UTC schedule (interval N clamped to [1, 24]).
 */
export function computeNextDemoResetAt(now: Date = new Date(), intervalHours = 1): Date {
    const parsed = Number.isFinite(intervalHours) ? Math.floor(intervalHours) : 1;
    const safeInterval = Math.min(24, Math.max(1, parsed));

    const candidate = new Date(Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        now.getUTCHours(),
        0,
        0,
        0
    ));

    // Advance by 1-hour increments until strictly after `now` and aligned with `0 */N * * *`
    for (let step = 0; step < 48; step++) {
        candidate.setUTCHours(candidate.getUTCHours() + 1);
        if (candidate.getTime() > now.getTime() && candidate.getUTCHours() % safeInterval === 0) {
            return candidate;
        }
    }

    return new Date(now.getTime() + safeInterval * 3_600_000);
}

