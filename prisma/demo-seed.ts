/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import {
    DEMO_FIRE_PROFILES_KEY,
    DEMO_FX_SPECS,
    DEMO_HOUSEHOLD_MEMBER_ID,
    DEMO_HOUSEHOLD_MEMBER_NAME,
    DEMO_HOUSEHOLD_MEMBER_USERNAME,
    DEMO_LAST_RESET_KEY,
    DEMO_NEXT_RESET_KEY,
    DEMO_OWNER_ALEX_ID,
    DEMO_OWNER_JORDAN_ID,
    DEMO_PRIMARY_DISPLAY_NAME,
    DEMO_REBALANCER_PROFILES_KEY,
    DEMO_SUPPORTED_CURRENCY_CODES,
    DEMO_SYMBOL_CATALOG,
    DEMO_USER_ID,
    computeNextDemoResetAt,
    generateDemoPriceHistory,
    getDemoRelativeDate,
    getDemoSplitDate,
} from './demo-seed-data';

const DEMO_ADVISORY_LOCK_ID = 72839104;

export interface ResetDemoOptions {
    onlyIfEmpty?: boolean;
    resetIntervalHours?: number;
    demoUsername?: string;
    demoPassword?: string;
    now?: Date;
}

export interface ResetDemoResult {
    resetPerformed: boolean;
    lastResetAt: string;
    nextResetAt: string;
    stats?: {
        activities: number;
        investments: number;
        marketRows: number;
    };
}

function getDemoEnvUsername(): string {
    return (process.env.DEMO_USERNAME || '').trim() || 'demo';
}

function getDemoEnvPassword(): string {
    return (process.env.DEMO_PASSWORD || '').trim() || 'AscendDemo2026!';
}

function getDemoEnvIntervalHours(): number {
    const raw = (process.env.DEMO_RESET_INTERVAL_HOURS || '').trim();
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return 1;
    return Math.min(parsed, 24);
}

/**
 * Seeds master reference tables (Yahoo types, Investment types, Account types, Activity types, Benchmarks).
 * Shared between normal seeding and demo resets so schema defaults stay consistent.
 */
export async function seedMasterReferenceData(
    client: any,
    includeDefaultRates = true,
    resetAccountTypeTaxStatus = false
): Promise<void> {
    if (includeDefaultRates) {
        const rates = [
            { symbol: 'INR=X', price: 89.43, currency: 'INR' },
            { symbol: 'CAD=X', price: 1.40, currency: 'CAD' },
            { symbol: 'CADUSD=X', price: 0.71, currency: 'USD' },
            { symbol: 'INRUSD=X', price: 0.011, currency: 'USD' },
        ];

        for (const rate of rates) {
            await client.marketDataCache.upsert({
                where: { symbol: rate.symbol },
                update: {},
                create: {
                    symbol: rate.symbol,
                    price: rate.price,
                    change: 0,
                    changePercent: 0,
                    currency: rate.currency,
                    lastUpdated: new Date(0),
                },
            });
        }
    }

    const yahooTypes = [
        'EQUITY', 'ETF', 'MUTUALFUND', 'CRYPTOCURRENCY', 'FUTURE', 'INDEX', 'OPTION', 'CURRENCY', 'BOND',
    ];
    for (const name of yahooTypes) {
        await client.yahooInvestmentType.upsert({
            where: { name },
            update: {},
            create: { name },
        });
    }

    const yahooRows = await client.yahooInvestmentType.findMany();
    const yahooIdByName = new Map<string, string>(
        yahooRows.map((yt: { id: string; name: string }) => [yt.name, yt.id])
    );

    const investmentTypes = [
        { name: 'Stock', yahooType: 'EQUITY' },
        { name: 'ETF', yahooType: 'ETF' },
        { name: 'Mutual Fund', yahooType: 'MUTUALFUND' },
        { name: 'Crypto', yahooType: 'CRYPTOCURRENCY' },
        { name: 'Bond', yahooType: 'BOND' },
        { name: 'GIC', yahooType: null },
        { name: 'REIT', yahooType: 'EQUITY' },
        { name: 'Cash', yahooType: 'CURRENCY' },
    ];

    for (const type of investmentTypes) {
        const yahooTypeId = type.yahooType ? (yahooIdByName.get(type.yahooType) ?? null) : null;
        const existing = await client.investmentType.findUnique({ where: { name: type.name } });
        if (!existing) {
            await client.investmentType.create({
                data: { name: type.name, yahooInvestmentTypeId: yahooTypeId },
            });
        } else if (existing.yahooInvestmentTypeId === null && yahooTypeId) {
            await client.investmentType.update({
                where: { id: existing.id },
                data: { yahooInvestmentTypeId: yahooTypeId },
            });
        }
    }

    const accountTypes = [
        // Canada
        { name: 'TFSA', currency: 'CAD', taxStatus: 'TAX_FREE' },
        { name: 'RRSP', currency: 'CAD', taxStatus: 'TAX_DEFERRED' },
        { name: 'FHSA', currency: 'CAD', taxStatus: 'TAX_FREE' },
        { name: 'RESP', currency: 'CAD', taxStatus: 'TAX_DEFERRED' },
        { name: 'LIRA', currency: 'CAD', taxStatus: 'TAX_DEFERRED' },
        { name: 'Non-Registered', currency: 'CAD', taxStatus: 'TAXABLE' },
        { name: 'Margin', currency: 'CAD', taxStatus: 'TAXABLE' },
        // India
        { name: 'Demat', currency: 'INR', taxStatus: 'TAXABLE' },
        { name: 'PPF', currency: 'INR', taxStatus: 'TAX_FREE' },
        { name: 'EPF', currency: 'INR', taxStatus: 'TAX_DEFERRED' },
        { name: 'NPS', currency: 'INR', taxStatus: 'TAX_DEFERRED' },
        { name: 'Savings', currency: 'INR', taxStatus: 'TAXABLE' },
        { name: 'NRE', currency: 'INR', taxStatus: 'TAX_FREE' },
        { name: 'NRO', currency: 'INR', taxStatus: 'TAXABLE' },
        // US
        { name: '401(k)', currency: 'USD', taxStatus: 'TAX_DEFERRED' },
        { name: 'Roth IRA', currency: 'USD', taxStatus: 'TAX_FREE' },
        { name: 'Traditional IRA', currency: 'USD', taxStatus: 'TAX_DEFERRED' },
        { name: 'Brokerage', currency: 'USD', taxStatus: 'TAXABLE' },
    ];
    for (const type of accountTypes) {
        await client.accountType.upsert({
            where: { name_currency: { name: type.name, currency: type.currency } },
            update: resetAccountTypeTaxStatus ? { taxStatus: type.taxStatus } : {},
            create: { name: type.name, currency: type.currency, taxStatus: type.taxStatus },
        });
    }

    const activityTypes = [
        { name: 'BUY', behavior: 'ADD', isSystem: true },
        { name: 'DRIP', behavior: 'ADD', isSystem: true },
        { name: 'SELL', behavior: 'REMOVE', isSystem: true },
        { name: 'DIVIDEND', behavior: 'NEUTRAL', isSystem: true },
        { name: 'INTEREST', behavior: 'NEUTRAL', isSystem: true },
        { name: 'STOCK_SPLIT', behavior: 'SPLIT', isSystem: true },
        { name: 'RETURN_OF_CAPITAL', behavior: 'ROC', isSystem: true },
        { name: 'PHANTOM_DIST', behavior: 'PHANTOM_DIST', isSystem: true },
        { name: 'ACCOUNT_FEE', behavior: 'CASH_OUT', isSystem: true },
        { name: 'TAX_WITHHELD', behavior: 'CASH_OUT', isSystem: true },
        { name: 'FX_CONVERSION', behavior: 'FX_CONVERSION', isSystem: true },
        { name: 'DEPOSIT', behavior: 'ADD', isSystem: true },
        { name: 'WITHDRAWAL', behavior: 'REMOVE', isSystem: true },
        { name: 'TRANSFER_IN', behavior: 'ADD', isSystem: true },
        { name: 'TRANSFER_OUT', behavior: 'REMOVE', isSystem: true },
    ];
    for (const type of activityTypes) {
        await client.activityType.upsert({
            where: { name: type.name },
            update: { behavior: type.behavior, isSystem: type.isSystem },
            create: { name: type.name, behavior: type.behavior, isSystem: type.isSystem },
        });
    }

    const benchmarks = [
        { symbol: '^GSPC', name: 'S&P 500', isSystem: true, components: undefined },
        { symbol: '^IXIC', name: 'NASDAQ Composite', isSystem: true, components: undefined },
        { symbol: '^GSPTSE', name: 'S&P/TSX Composite', isSystem: true, components: undefined },
        { symbol: 'BTC-USD', name: 'Bitcoin', isSystem: true, components: undefined },
        { symbol: 'XEQT.TO', name: 'iShares Core Equity (XEQT)', isSystem: true, components: undefined },
        {
            symbol: 'BLEND:CCP',
            name: 'Canadian Couch Potato (30/50/20)',
            isSystem: true,
            components: [
                { symbol: '^GSPTSE', weight: 30 },
                { symbol: '^GSPC', weight: 50 },
                { symbol: 'XBB.TO', weight: 20 },
            ],
        },
        {
            symbol: 'BLEND:6040',
            name: '60/40 Global Blend',
            isSystem: true,
            components: [
                { symbol: '^GSPC', weight: 60 },
                { symbol: 'AGG', weight: 40 },
            ],
        },
        {
            symbol: 'BLEND:NA_IN',
            name: 'NA + India Growth (55/25/20)',
            isSystem: true,
            components: [
                { symbol: '^GSPC', weight: 55 },
                { symbol: '^GSPTSE', weight: 25 },
                { symbol: '^NSEI', weight: 20 },
            ],
        },
    ];
    for (const b of benchmarks) {
        await client.benchmark.upsert({
            where: { symbol: b.symbol },
            update: b.components ? { components: b.components } : {},
            create: b.components
                ? { symbol: b.symbol, name: b.name, isSystem: b.isSystem, components: b.components }
                : { symbol: b.symbol, name: b.name, isSystem: b.isSystem },
        });
    }

    if (client.taxProxyPair?.upsert) {
        const defaultProxies = [
            { id: 'tp-ca-vun-xuu', sourceSymbol: 'VUN.TO', proxySymbol: 'XUU.TO', jurisdiction: 'CA', reason: 'CRSP US Total Market → S&P Total Market (different index provider)' },
            { id: 'tp-ca-xuu-vun', sourceSymbol: 'XUU.TO', proxySymbol: 'VUN.TO', jurisdiction: 'CA', reason: 'S&P Total Market → CRSP US Total Market (different index provider)' },
            { id: 'tp-ca-veqt-xeqt', sourceSymbol: 'VEQT.TO', proxySymbol: 'XEQT.TO', jurisdiction: 'CA', reason: 'FTSE Global All Cap → S&P/MSCI All-Equity (different index family & weights)' },
            { id: 'tp-ca-xeqt-veqt', sourceSymbol: 'XEQT.TO', proxySymbol: 'VEQT.TO', jurisdiction: 'CA', reason: 'S&P/MSCI All-Equity → FTSE Global All Cap (different index family & weights)' },
            { id: 'tp-ca-vfv-zsp', sourceSymbol: 'VFV.TO', proxySymbol: 'ZSP.TO', jurisdiction: 'CA', reason: 'Alternative S&P 500 CAD wrapper (verify tax advisor comfort before use)' },
            { id: 'tp-ca-vfv-vun', sourceSymbol: 'VFV.TO', proxySymbol: 'VUN.TO', jurisdiction: 'CA', reason: 'S&P 500 → CRSP US Total Market (distinct broad US index)' },
            { id: 'tp-ca-xic-vcn', sourceSymbol: 'XIC.TO', proxySymbol: 'VCN.TO', jurisdiction: 'CA', reason: 'S&P/TSX Capped Composite → FTSE Canada All Cap' },
            { id: 'tp-ca-vcn-xic', sourceSymbol: 'VCN.TO', proxySymbol: 'XIC.TO', jurisdiction: 'CA', reason: 'FTSE Canada All Cap → S&P/TSX Capped Composite' },
            { id: 'tp-ca-xef-viu', sourceSymbol: 'XEF.TO', proxySymbol: 'VIU.TO', jurisdiction: 'CA', reason: 'MSCI EAFE IMI → FTSE Developed All Cap ex North America' },
            { id: 'tp-ca-viu-xef', sourceSymbol: 'VIU.TO', proxySymbol: 'XEF.TO', jurisdiction: 'CA', reason: 'FTSE Developed All Cap ex NA → MSCI EAFE IMI' },
            { id: 'tp-ca-zag-xbb', sourceSymbol: 'ZAG.TO', proxySymbol: 'XBB.TO', jurisdiction: 'CA', reason: 'BMO Aggregate Bond → iShares Core Canadian Universe Bond' },
            { id: 'tp-ca-xbb-vab', sourceSymbol: 'XBB.TO', proxySymbol: 'VAB.TO', jurisdiction: 'CA', reason: 'iShares Core Universe Bond → Vanguard Canadian Aggregate Bond' },
            { id: 'tp-us-vti-schb', sourceSymbol: 'VTI', proxySymbol: 'SCHB', jurisdiction: 'US', reason: 'CRSP US Total Market → Dow Jones U.S. Broad Stock Market' },
            { id: 'tp-us-schb-itot', sourceSymbol: 'SCHB', proxySymbol: 'ITOT', jurisdiction: 'US', reason: 'Dow Jones U.S. Broad → S&P Total Market' },
            { id: 'tp-us-voo-itot', sourceSymbol: 'VOO', proxySymbol: 'ITOT', jurisdiction: 'US', reason: 'S&P 500 → S&P Total Market (broader index exposure)' },
            { id: 'tp-us-voo-schb', sourceSymbol: 'VOO', proxySymbol: 'SCHB', jurisdiction: 'US', reason: 'S&P 500 → Dow Jones U.S. Broad Stock Market' },
            { id: 'tp-us-vxus-ixus', sourceSymbol: 'VXUS', proxySymbol: 'IXUS', jurisdiction: 'US', reason: 'FTSE Global All Cap ex US → MSCI ACWI ex USA IMI' },
            { id: 'tp-us-ixus-vxus', sourceSymbol: 'IXUS', proxySymbol: 'VXUS', jurisdiction: 'US', reason: 'MSCI ACWI ex USA IMI → FTSE Global All Cap ex US' },
            { id: 'tp-us-qqq-schg', sourceSymbol: 'QQQ', proxySymbol: 'SCHG', jurisdiction: 'US', reason: 'Nasdaq-100 → Dow Jones U.S. Large-Cap Growth' },
            { id: 'tp-us-bnd-agg', sourceSymbol: 'BND', proxySymbol: 'AGG', jurisdiction: 'US', reason: 'Bloomberg US Aggregate Float-Adjusted → Core US Aggregate' },
            { id: 'tp-in-nifty-jr', sourceSymbol: 'NIFTYBEES.NS', proxySymbol: 'JUNIORBEES.NS', jurisdiction: 'IN', reason: 'Nifty 50 → Nifty Next 50 (distinct Indian equity index)' },
        ];
        for (const p of defaultProxies) {
            await client.taxProxyPair.upsert({
                where: { id: p.id },
                update: {},
                create: { ...p, ownerId: null, isSystem: true },
            });
        }
    }
}

function buildDemoActivitiesPayload(
    investmentIdBySymbol: Map<string, string>,
    accounts: Record<string, { id: string; platformId: string }>,
    now: Date
) {
    const inv = (symbol: string): string => {
        const id = investmentIdBySymbol.get(symbol);
        if (!id) throw new Error(`Missing demo investment ID for symbol ${symbol}`);
        return id;
    };
    const rel = (monthsAgo: number, day = 15): Date => getDemoRelativeDate(monthsAgo, day, now);

    const nvdaSplit = getDemoSplitDate('NVDA', now)!;
    const rows: Array<{
        investmentId: string;
        type: string;
        date: Date;
        quantity: number;
        price: number;
        fee: number;
        currency: string;
        platformId: string;
        accountId: string;
    }> = [];

    const push = (
        accountKey: string,
        symbol: string,
        currency: string,
        type: string,
        date: Date,
        quantity: number,
        price: number,
        fee = 0
    ) => {
        const acc = accounts[accountKey];
        rows.push({
            investmentId: inv(symbol),
            type,
            date,
            quantity,
            price,
            fee,
            currency,
            platformId: acc.platformId,
            accountId: acc.id,
        });
    };

    // 1. XEQT.TO across demo TFSA (CAD) and jordan TFSA (CAD)
    const xeqtBuysDemo = [
        [40, 24.80, 180], [34, 25.40, 140], [28, 26.90, 160], [22, 28.10, 150],
        [16, 29.85, 130], [10, 31.60, 120], [4, 33.40, 90],
    ];
    for (const [m, p, q] of xeqtBuysDemo) {
        push('demoTfsa', 'XEQT.TO', 'CAD', 'BUY', rel(m, 12), q, p, 0);
    }
    for (const m of [36, 30, 24, 18, 12, 6, 2]) {
        push('demoTfsa', 'XEQT.TO', 'CAD', 'DIVIDEND', rel(m, 24), 480, 0.16, 0);
        push('demoTfsa', 'XEQT.TO', 'CAD', 'DRIP', rel(m, 24), 2.5, 30.72, 0);
    }
    const xeqtBuysJordan = [
        [32, 26.10, 260], [24, 27.90, 210], [15, 30.20, 180], [7, 32.80, 140],
    ];
    for (const [m, p, q] of xeqtBuysJordan) {
        push('jordanTfsa', 'XEQT.TO', 'CAD', 'BUY', rel(m, 18), q, p, 0);
    }
    for (const m of [21, 15, 9, 3]) {
        push('jordanTfsa', 'XEQT.TO', 'CAD', 'DIVIDEND', rel(m, 25), 470, 0.165, 0);
    }

    // 2. VFV.TO in demo RRSP (CAD) & FHSA (CAD)
    const vfvRrspBuys = [
        [38, 96.40, 65], [31, 102.80, 55], [24, 111.50, 50], [17, 122.40, 45],
        [9, 134.10, 40], [3, 141.90, 35],
    ];
    for (const [m, p, q] of vfvRrspBuys) {
        push('demoRrsp', 'VFV.TO', 'CAD', 'BUY', rel(m, 8), q, p, 4.95);
    }
    for (const m of [28, 22, 16, 10, 4]) {
        push('demoRrsp', 'VFV.TO', 'CAD', 'DIVIDEND', rel(m, 22), 180, 0.41, 0);
    }
    push('demoFhsa', 'VFV.TO', 'CAD', 'BUY', rel(18, 5), 55, 121.20, 4.95);
    push('demoFhsa', 'VFV.TO', 'CAD', 'BUY', rel(6, 5), 50, 137.50, 4.95);

    // 3. RY.TO in demo TFSA & jordan TFSA (CAD, Dividends + DRIP)
    push('demoTfsa', 'RY.TO', 'CAD', 'BUY', rel(35, 14), 85, 129.40, 0);
    push('demoTfsa', 'RY.TO', 'CAD', 'BUY', rel(19, 14), 55, 138.20, 0);
    push('demoTfsa', 'RY.TO', 'CAD', 'BUY', rel(8, 14), 30, 162.50, 0);
    for (const m of [30, 27, 24, 21, 18, 15, 12, 9, 6, 3]) {
        push('demoTfsa', 'RY.TO', 'CAD', 'DIVIDEND', rel(m, 23), m > 19 ? 85 : 140, 1.38, 0);
    }
    push('demoTfsa', 'RY.TO', 'CAD', 'DRIP', rel(15, 24), 1.32, 146.30, 0);
    push('demoTfsa', 'RY.TO', 'CAD', 'DRIP', rel(9, 24), 1.24, 158.10, 0);
    push('jordanTfsa', 'RY.TO', 'CAD', 'BUY', rel(26, 11), 65, 133.50, 0);
    push('jordanTfsa', 'RY.TO', 'CAD', 'BUY', rel(11, 11), 40, 156.20, 0);

    // 4. ENB.TO in demo RRSP (CAD, High Dividend + DRIP)
    push('demoRrsp', 'ENB.TO', 'CAD', 'BUY', rel(33, 6), 240, 48.90, 4.95);
    push('demoRrsp', 'ENB.TO', 'CAD', 'BUY', rel(14, 6), 160, 52.30, 4.95);
    for (const m of [29, 26, 23, 20, 17, 14, 11, 8, 5, 2]) {
        push('demoRrsp', 'ENB.TO', 'CAD', 'DIVIDEND', rel(m, 19), m > 14 ? 240 : 400, 0.915, 0);
    }
    push('demoRrsp', 'ENB.TO', 'CAD', 'DRIP', rel(11, 20), 6.75, 54.20, 0);
    push('demoRrsp', 'ENB.TO', 'CAD', 'DRIP', rel(5, 20), 6.20, 59.05, 0);

    // 5. MSFT in demo IBKR Brokerage (USD)
    push('demoIbkr', 'MSFT', 'USD', 'BUY', rel(37, 10), 28, 326.50, 1.0);
    push('demoIbkr', 'MSFT', 'USD', 'BUY', rel(23, 10), 18, 378.40, 1.0);
    push('demoIbkr', 'MSFT', 'USD', 'BUY', rel(11, 10), 14, 419.20, 1.0);
    push('demoIbkr', 'MSFT', 'USD', 'SELL', rel(5, 16), 5, 434.80, 1.0);
    for (const m of [30, 24, 18, 12, 6, 3]) {
        push('demoIbkr', 'MSFT', 'USD', 'DIVIDEND', rel(m, 14), m > 23 ? 28 : 46, 0.75, 0);
    }

    // 6. AAPL in demo IBKR Brokerage (USD)
    push('demoIbkr', 'AAPL', 'USD', 'BUY', rel(36, 20), 48, 174.30, 1.0);
    push('demoIbkr', 'AAPL', 'USD', 'BUY', rel(20, 20), 32, 193.80, 1.0);
    push('demoIbkr', 'AAPL', 'USD', 'BUY', rel(7, 20), 25, 224.60, 1.0);
    for (const m of [27, 21, 15, 9, 3]) {
        push('demoIbkr', 'AAPL', 'USD', 'DIVIDEND', rel(m, 15), m > 20 ? 48 : 80, 0.24, 0);
    }

    // 7. NVDA with 10:1 STOCK_SPLIT (pre-split BUY -> 10:1 SPLIT -> post-split BUY + partial trim)
    push('demoIbkr', 'NVDA', 'USD', 'BUY', rel(34, 9), 12, 428.00, 1.0);
    push('demoIbkr', 'NVDA', 'USD', 'BUY', rel(25, 9), 6, 695.00, 1.0);
    push('demoIbkr', 'NVDA', 'USD', 'STOCK_SPLIT', nvdaSplit.date, nvdaSplit.ratio, 0, 0);
    push('demoIbkr', 'NVDA', 'USD', 'BUY', rel(13, 14), 40, 118.50, 1.0);
    push('demoIbkr', 'NVDA', 'USD', 'SELL', rel(4, 18), 25, 134.20, 1.0);

    // 8. SCHD & VXUS in demo IBKR Brokerage (USD)
    push('demoIbkr', 'SCHD', 'USD', 'BUY', rel(30, 16), 340, 24.10, 1.0);
    push('demoIbkr', 'SCHD', 'USD', 'BUY', rel(15, 16), 210, 26.40, 1.0);
    for (const m of [24, 18, 12, 6, 3]) {
        push('demoIbkr', 'SCHD', 'USD', 'DIVIDEND', rel(m, 26), m > 15 ? 340 : 550, 0.25, 0);
    }
    push('demoIbkr', 'VXUS', 'USD', 'BUY', rel(29, 7), 160, 54.80, 1.0);
    push('demoIbkr', 'VXUS', 'USD', 'BUY', rel(12, 7), 120, 59.90, 1.0);
    for (const m of [21, 15, 9, 3]) {
        push('demoIbkr', 'VXUS', 'USD', 'DIVIDEND', rel(m, 21), m > 12 ? 160 : 280, 0.48, 0);
    }

    // 9. ASML in demo IBKR Brokerage (USD — European Tech exposure)
    push('demoIbkr', 'ASML', 'USD', 'BUY', rel(27, 13), 12, 658.00, 1.0);
    push('demoIbkr', 'ASML', 'USD', 'BUY', rel(10, 13), 8, 724.50, 1.0);
    push('demoIbkr', 'ASML', 'USD', 'DIVIDEND', rel(6, 17), 20, 1.56, 0);

    // 10. BTC-USD in demo IBKR Brokerage (USD — Crypto)
    push('demoIbkr', 'BTC-USD', 'USD', 'BUY', rel(33, 4), 0.14, 34200.00, 18.0);
    push('demoIbkr', 'BTC-USD', 'USD', 'BUY', rel(19, 4), 0.09, 61500.00, 22.0);
    push('demoIbkr', 'BTC-USD', 'USD', 'SELL', rel(6, 22), 0.03, 88400.00, 15.0);

    // 11. Parag Parikh Flexi Cap Fund (AMFI Indian Mutual Fund in jordan Zerodha Demat, INR)
    push('jordanZerodha', '122639.AMFI', 'INR', 'BUY', rel(32, 5), 2100, 56.40, 0);
    push('jordanZerodha', '122639.AMFI', 'INR', 'BUY', rel(24, 5), 1850, 64.20, 0);
    push('jordanZerodha', '122639.AMFI', 'INR', 'BUY', rel(16, 5), 1600, 72.80, 0);
    push('jordanZerodha', '122639.AMFI', 'INR', 'BUY', rel(8, 5), 1450, 81.10, 0);
    push('jordanZerodha', '122639.AMFI', 'INR', 'BUY', rel(2, 5), 1200, 86.90, 0);

    // Ensure chronological order
    rows.sort((a, b) => a.date.getTime() - b.date.getTime());
    return rows;
}

/**
 * Resets the database to the curated Ascend demo state inside a single transaction
 * guarded by a PostgreSQL advisory lock so concurrent invocations never collide.
 */
export async function resetDemoDatabaseCore(
    prisma: any,
    options: ResetDemoOptions = {}
): Promise<ResetDemoResult> {
    const now = options.now ?? new Date();
    const intervalHours = options.resetIntervalHours ?? getDemoEnvIntervalHours();
    const demoUsername = options.demoUsername ?? getDemoEnvUsername();
    const demoPassword = options.demoPassword ?? getDemoEnvPassword();
    const lastResetAt = now.toISOString();
    const nextResetAt = computeNextDemoResetAt(now, intervalHours).toISOString();

    const isFutureIso = (value: string | null | undefined): boolean => {
        if (!value) return false;
        const ms = Date.parse(value);
        return Number.isFinite(ms) && ms > now.getTime();
    };

    const resolvePopulatedTimestamps = async (client: any): Promise<{ resolvedLast: string; resolvedNext: string }> => {
        const [lastSetting, nextSetting] = await Promise.all([
            client.systemSetting.findUnique({ where: { key: DEMO_LAST_RESET_KEY } }),
            client.systemSetting.findUnique({ where: { key: DEMO_NEXT_RESET_KEY } }),
        ]);
        const resolvedLast = lastSetting?.value || lastResetAt;
        const resolvedNext = isFutureIso(nextSetting?.value) ? nextSetting.value : nextResetAt;
        if (!lastSetting) {
            await client.systemSetting.upsert({
                where: { key: DEMO_LAST_RESET_KEY },
                create: { key: DEMO_LAST_RESET_KEY, value: resolvedLast, description: 'Last demo database reset timestamp' },
                update: { value: resolvedLast },
            });
        }
        if (!isFutureIso(nextSetting?.value)) {
            await client.systemSetting.upsert({
                where: { key: DEMO_NEXT_RESET_KEY },
                create: { key: DEMO_NEXT_RESET_KEY, value: resolvedNext, description: 'Next scheduled demo database reset timestamp' },
                update: { value: resolvedNext },
            });
        }
        return { resolvedLast, resolvedNext };
    };

    if (options.onlyIfEmpty) {
        const [activityCount, existingDemoUser] = await Promise.all([
            prisma.activity.count(),
            prisma.user.findUnique({ where: { username: demoUsername } }),
        ]);

        if (activityCount > 0 && existingDemoUser) {
            const { resolvedLast, resolvedNext } = await resolvePopulatedTimestamps(prisma);
            console.log('[DemoSeed] Demo database already populated; skipping startup reset.');
            return {
                resetPerformed: false,
                lastResetAt: resolvedLast,
                nextResetAt: resolvedNext,
            };
        }
    }

    const [demoPasswordHash, memberPasswordHash] = await Promise.all([
        bcrypt.hash(demoPassword, 10),
        bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
    ]);

    // Pre-compute deterministic 5Y price/FX histories OUTSIDE the DB transaction to keep lock duration tiny
    const marketCacheRows: Array<Record<string, any>> = [];
        for (const spec of DEMO_SYMBOL_CATALOG) {
            const prevPrice = spec.changePercent > -95 ? spec.price / (1 + spec.changePercent / 100) : spec.price;
            const change = Math.round((spec.price - prevPrice) * 10000) / 10000;
            const history = generateDemoPriceHistory(
                spec.symbol,
                spec.price,
                spec.changePercent,
                spec.annualDrift,
                spec.dailyVolatility,
                now,
                5
            );
            const exDivDate = spec.nextExDivDaysAhead
                ? new Date(now.getTime() + spec.nextExDivDaysAhead * 86_400_000)
                : null;

            marketCacheRows.push({
                symbol: spec.symbol,
                price: spec.price,
                change,
                changePercent: spec.changePercent,
                currency: spec.currency,
                history,
                sector: spec.sector ?? null,
                country: spec.country ?? null,
                sectorAllocations: spec.sectorAllocations ?? null,
                countryAllocations: spec.countryAllocations ?? null,
                topHoldings: spec.topHoldings ?? null,
                dividendRate: spec.dividendRate ?? null,
                dividendYield: spec.dividendYield ?? null,
                exDividendDate: exDivDate,
                estNextDividendAmount: spec.estNextDividendAmount ?? null,
                marketTime: now,
                metadataUpdatedAt: now,
                historyUpdatedAt: now,
                lastUpdated: now,
            });
        }

        for (const fx of DEMO_FX_SPECS) {
            const fwdHistory = generateDemoPriceHistory(
                `${fx.currency}=X`,
                fx.rateFromUsd,
                0.08,
                fx.annualDrift,
                fx.dailyVolatility,
                now,
                5
            );
            const invRate = Math.round((1 / fx.rateFromUsd) * 1_000_000) / 1_000_000;
            const invHistory: Record<string, number> = {};
            for (const [k, v] of Object.entries(fwdHistory)) {
                if (typeof v === 'number' && v > 0) {
                    invHistory[k] = Math.round((1 / v) * 1_000_000) / 1_000_000;
                }
            }

            marketCacheRows.push({
                symbol: `${fx.currency}=X`,
                price: fx.rateFromUsd,
                change: 0,
                changePercent: 0.08,
                currency: fx.currency,
                history: fwdHistory,
                marketTime: now,
                metadataUpdatedAt: now,
                historyUpdatedAt: now,
                lastUpdated: now,
            });
            marketCacheRows.push({
                symbol: `${fx.currency}USD=X`,
                price: invRate,
                change: 0,
                changePercent: -0.08,
                currency: 'USD',
                history: invHistory,
                marketTime: now,
                metadataUpdatedAt: now,
                historyUpdatedAt: now,
                lastUpdated: now,
            });
        }

        const fireYear = now.getUTCFullYear() + 10;
        const fireMonth = String(now.getUTCMonth() + 1).padStart(2, '0');
        const fireProfilesStore = {
            activeProfileId: 'demo-full-fi',
            profiles: [
                {
                    id: 'demo-full-fi',
                    name: 'Full Financial Independence',
                    currency: 'CAD',
                    params: {
                        fireDate: `${fireYear}-${fireMonth}`,
                        monthlyContribution: 3500,
                        expectedReturn: 7.5,
                        inflationRate: 2.5,
                        currentMonthlyExpense: 5200,
                        calculationMode: 'FIXED_RATE',
                        withdrawalRate: 4.0,
                        withdrawalDuration: 35,
                    },
                    updatedAt: lastResetAt,
                },
                {
                    id: 'demo-coast-fi',
                    name: 'Coast FIRE @ 50',
                    currency: 'USD',
                    params: {
                        fireDate: `${now.getUTCFullYear() + 7}-${fireMonth}`,
                        monthlyContribution: 1800,
                        expectedReturn: 7.0,
                        inflationRate: 2.5,
                        currentMonthlyExpense: 4200,
                        calculationMode: 'FIXED_HORIZON',
                        withdrawalRate: 3.75,
                        withdrawalDuration: 40,
                    },
                    updatedAt: lastResetAt,
                },
            ],
        };

        const targetAllocations = [
            { symbol: 'XEQT.TO', targetPercentage: 30, yearlyDriftAdjustment: null },
            { symbol: 'VFV.TO', targetPercentage: 18, yearlyDriftAdjustment: null },
            { symbol: 'SCHD', targetPercentage: 10, yearlyDriftAdjustment: null },
            { symbol: 'VXUS', targetPercentage: 8, yearlyDriftAdjustment: null },
            { symbol: 'MSFT', targetPercentage: 8, yearlyDriftAdjustment: null },
            { symbol: 'AAPL', targetPercentage: 7, yearlyDriftAdjustment: null },
            { symbol: 'NVDA', targetPercentage: 5, yearlyDriftAdjustment: null },
            { symbol: 'RY.TO', targetPercentage: 5, yearlyDriftAdjustment: null },
            { symbol: 'ENB.TO', targetPercentage: 4, yearlyDriftAdjustment: null },
            { symbol: 'BTC-USD', targetPercentage: 3, yearlyDriftAdjustment: null },
            { symbol: '122639.AMFI', targetPercentage: 2, yearlyDriftAdjustment: null },
        ];

        const rebalancerProfilesStore = {
            activeProfileId: 'default',
            profiles: [
                {
                    id: 'default',
                    name: 'Global Core Growth',
                    dimension: 'TICKER',
                    tickerTargets: targetAllocations.map((t) => ({
                        symbol: t.symbol,
                        targetPercentage: t.targetPercentage,
                        yearlyDriftAdjustment: t.yearlyDriftAdjustment,
                        lastAdjustmentDate: lastResetAt,
                        createdAt: lastResetAt,
                    })),
                    categoryTargets: [
                        { investmentType: 'ETF', targetPercentage: 65 },
                        { investmentType: 'Stock', targetPercentage: 25 },
                        { investmentType: 'Mutual Fund', targetPercentage: 6 },
                        { investmentType: 'Crypto', targetPercentage: 4 },
                    ],
                    updatedAt: lastResetAt,
                },
                {
                    id: 'demo-income',
                    name: 'Asset Class Split (65/25/10)',
                    dimension: 'CATEGORY',
                    tickerTargets: [],
                    categoryTargets: [
                        { investmentType: 'ETF', targetPercentage: 65 },
                        { investmentType: 'Stock', targetPercentage: 25 },
                        { investmentType: 'Mutual Fund', targetPercentage: 6 },
                        { investmentType: 'Crypto', targetPercentage: 4 },
                    ],
                    updatedAt: lastResetAt,
                },
            ],
        };

    const txOutcome = await prisma.$transaction(async (tx: any) => {
        try {
            const lockRows = (await tx.$queryRaw`
                SELECT pg_try_advisory_xact_lock(${DEMO_ADVISORY_LOCK_ID}) AS locked
            `) as Array<{ locked?: boolean }>;
            if (!lockRows?.[0]?.locked) {
                console.log('[DemoSeed] Another reset holds the transaction advisory lock; skipping.');
                return { skipped: true as const, lastResetAt, nextResetAt };
            }
        } catch (lockErr) {
            console.warn('[DemoSeed] Transaction advisory lock unavailable, proceeding carefully:', lockErr);
        }

        if (options.onlyIfEmpty) {
            const [activityCount, existingDemoUser] = await Promise.all([
                tx.activity.count(),
                tx.user.findUnique({ where: { username: demoUsername } }),
            ]);
            if (activityCount > 0 && existingDemoUser) {
                const { resolvedLast, resolvedNext } = await resolvePopulatedTimestamps(tx);
                console.log('[DemoSeed] Demo database populated concurrently; skipping reset.');
                return { skipped: true as const, lastResetAt: resolvedLast, nextResetAt: resolvedNext };
            }
        }

        // 1. Clear mutable tables in foreign-key-safe order
        if (tx.sentinelEventLog?.deleteMany) await tx.sentinelEventLog.deleteMany({});
        if (tx.sentinelRule?.deleteMany) await tx.sentinelRule.deleteMany({});
        if (tx.sentinelChannel?.deleteMany) await tx.sentinelChannel.deleteMany({});
        if (tx.apiKey?.deleteMany) await tx.apiKey.deleteMany({});
        if (tx.optionContract?.deleteMany) await tx.optionContract.deleteMany({});
        if (tx.fixedIncomeInstrument?.deleteMany) await tx.fixedIncomeInstrument.deleteMany({});
        if (tx.equityGrant?.deleteMany) await tx.equityGrant.deleteMany({});
        await tx.activity.deleteMany({});
        await tx.ibkrFlexConfig.deleteMany({});
        await tx.importTemplate.deleteMany({});
        await tx.hiddenDividend.deleteMany({});
        await tx.targetAllocation.deleteMany({});
        await tx.rateLimit.deleteMany({});
        await tx.systemSetting.deleteMany({});
        await tx.accountOwnership.deleteMany({});
        await tx.userOwnerAccess.deleteMany({});
        await tx.account.deleteMany({});
        await tx.owner.deleteMany({});
        await tx.accountTypeContributionLimit.deleteMany({});
        await tx.accountType.deleteMany({});
        await tx.platform.deleteMany({});
        await tx.investment.deleteMany({});
        await tx.benchmark.deleteMany({});
        await tx.marketDataCache.deleteMany({});
        await tx.currency.deleteMany({});
        await tx.user.deleteMany({});

            // 2. Seed master reference tables (skip placeholder rates; we insert full 5Y FX rows below)
            await seedMasterReferenceData(tx, false, true);

            // Seed sample annual contribution limits for demo mode so Contribution Room UI works out of the box
            const currentYear = now.getUTCFullYear();
            const sampleLimits = [
                {
                    name: 'TFSA',
                    currency: 'CAD',
                    limitAmount: 7000,
                    windowStart: new Date(Date.UTC(currentYear, 0, 1)),
                    windowEnd: new Date(Date.UTC(currentYear, 11, 31)),
                },
                {
                    name: 'RRSP',
                    currency: 'CAD',
                    limitAmount: 32490,
                    windowStart: new Date(Date.UTC(currentYear, 0, 1)),
                    windowEnd: new Date(Date.UTC(currentYear + 1, 2, 31)),
                },
                {
                    name: 'FHSA',
                    currency: 'CAD',
                    limitAmount: 8000,
                    windowStart: new Date(Date.UTC(currentYear, 0, 1)),
                    windowEnd: new Date(Date.UTC(currentYear, 11, 31)),
                },
                {
                    name: 'Roth IRA',
                    currency: 'USD',
                    limitAmount: 7000,
                    windowStart: new Date(Date.UTC(currentYear, 0, 1)),
                    windowEnd: new Date(Date.UTC(currentYear + 1, 3, 15)),
                },
                {
                    name: 'PPF',
                    currency: 'INR',
                    limitAmount: 150000,
                    windowStart: new Date(Date.UTC(currentYear, 3, 1)),
                    windowEnd: new Date(Date.UTC(currentYear + 1, 2, 31)),
                },
            ];
            for (const spec of sampleLimits) {
                const accountTypeRow = await tx.accountType.findUnique({
                    where: { name_currency: { name: spec.name, currency: spec.currency } },
                    select: { id: true },
                });
                if (!accountTypeRow) continue;
                await tx.accountTypeContributionLimit.upsert({
                    where: {
                        accountTypeId_taxYear: {
                            accountTypeId: accountTypeRow.id,
                            taxYear: currentYear,
                        },
                    },
                    update: {
                        limitAmount: spec.limitAmount,
                        windowStart: spec.windowStart,
                        windowEnd: spec.windowEnd,
                    },
                    create: {
                        accountTypeId: accountTypeRow.id,
                        taxYear: currentYear,
                        limitAmount: spec.limitAmount,
                        windowStart: spec.windowStart,
                        windowEnd: spec.windowEnd,
                    },
                });
            }

            // 3. Seed demo users with deterministic fixed UUIDs so sessions survive hourly resets
            await tx.user.createMany({
                data: [
                    {
                        id: DEMO_USER_ID,
                        username: demoUsername,
                        name: DEMO_PRIMARY_DISPLAY_NAME,
                        password: demoPasswordHash,
                        role: 'EDITOR',
                        aiEnabled: false,
                        hasUnrestrictedAccess: true,
                    },
                    {
                        id: DEMO_HOUSEHOLD_MEMBER_ID,
                        username: DEMO_HOUSEHOLD_MEMBER_USERNAME,
                        name: DEMO_HOUSEHOLD_MEMBER_NAME,
                        password: memberPasswordHash,
                        role: 'VIEWER',
                        aiEnabled: false,
                        hasUnrestrictedAccess: true,
                    },
                ],
            });

            // 4. Seed all supported currencies
            const rateByCode = new Map<string, number>(DEMO_FX_SPECS.map((f) => [f.currency, f.rateFromUsd]));
            await tx.currency.createMany({
                data: DEMO_SUPPORTED_CURRENCY_CODES.map((code) => ({
                    code,
                    rateToBase: code === 'USD' ? 1.0 : (rateByCode.get(code) ?? 1.0),
                })),
            });

            // 5. Seed MarketDataCache (all catalog symbols + benchmarks + full 5Y FX histories)
            await tx.marketDataCache.createMany({
                data: marketCacheRows,
            });

            // 6. Seed Platforms & Accounts
            const wealthsimple = await tx.platform.create({
                data: { name: 'Wealthsimple', slug: 'wealthsimple', currency: 'CAD' },
            });
            const questrade = await tx.platform.create({
                data: { name: 'Questrade', slug: 'questrade', currency: 'CAD' },
            });
            const ibkr = await tx.platform.create({
                data: { name: 'Interactive Brokers', slug: 'interactive-brokers', currency: 'USD' },
            });
            const zerodha = await tx.platform.create({
                data: { name: 'Zerodha', slug: 'zerodha', currency: 'INR' },
            });

            const alexOwner = await tx.owner.create({
                data: {
                    id: DEMO_OWNER_ALEX_ID,
                    name: DEMO_PRIMARY_DISPLAY_NAME,
                    slug: 'alex-mercer',
                    taxJurisdiction: 'CA',
                    costBasisMethod: 'CRA_ACB',
                    color: '#3b82f6',
                    isDefault: true,
                },
            });
            const jordanOwner = await tx.owner.create({
                data: {
                    id: DEMO_OWNER_JORDAN_ID,
                    name: DEMO_HOUSEHOLD_MEMBER_NAME,
                    slug: 'jordan-mercer',
                    taxJurisdiction: 'CA',
                    costBasisMethod: 'CRA_ACB',
                    color: '#10b981',
                    isDefault: false,
                },
            });

            const cashAnchorDate = getDemoRelativeDate(1, 1, now);
            const accounts = {
                demoTfsa: await tx.account.create({
                    data: { name: demoUsername, displayName: 'Alex TFSA (Wealthsimple)', type: 'TFSA', currency: 'CAD', platformId: wealthsimple.id, isActive: true, cashTrackingMode: 'HOLDINGS_ONLY' },
                }),
                jordanTfsa: await tx.account.create({
                    data: { name: DEMO_HOUSEHOLD_MEMBER_USERNAME, displayName: 'Jordan TFSA (Wealthsimple)', type: 'TFSA', currency: 'CAD', platformId: wealthsimple.id, isActive: true, cashTrackingMode: 'HOLDINGS_ONLY' },
                }),
                demoRrsp: await tx.account.create({
                    data: { name: demoUsername, displayName: 'Alex RRSP (Questrade)', type: 'RRSP', currency: 'CAD', platformId: questrade.id, isActive: true, cashTrackingMode: 'HOLDINGS_ONLY' },
                }),
                demoFhsa: await tx.account.create({
                    data: { name: demoUsername, displayName: 'Alex FHSA (Questrade)', type: 'FHSA', currency: 'CAD', platformId: questrade.id, isActive: true, cashTrackingMode: 'HOLDINGS_ONLY' },
                }),
                demoIbkr: await tx.account.create({
                    data: {
                        name: demoUsername,
                        displayName: 'Alex IBKR Taxable USD',
                        type: 'Brokerage',
                        currency: 'USD',
                        platformId: ibkr.id,
                        isActive: true,
                        cashTrackingMode: 'CASH_TRACKED',
                        cashAnchorDate,
                        cashAnchorBalances: { USD: 4250.0 },
                    },
                }),
                jordanZerodha: await tx.account.create({
                    data: {
                        name: DEMO_HOUSEHOLD_MEMBER_USERNAME,
                        displayName: 'Jordan Zerodha Demat',
                        type: 'Demat',
                        currency: 'INR',
                        platformId: zerodha.id,
                        isActive: true,
                        cashTrackingMode: 'HOLDINGS_ONLY',
                        costBasisMethodOverride: 'INDIA_FIFO',
                    },
                }),
            };

            await tx.accountOwnership.createMany({
                data: [
                    { accountId: accounts.demoTfsa.id, ownerId: alexOwner.id, ownershipPercent: 100 },
                    { accountId: accounts.jordanTfsa.id, ownerId: jordanOwner.id, ownershipPercent: 100 },
                    { accountId: accounts.demoRrsp.id, ownerId: alexOwner.id, ownershipPercent: 100 },
                    { accountId: accounts.demoFhsa.id, ownerId: alexOwner.id, ownershipPercent: 100 },
                    { accountId: accounts.demoIbkr.id, ownerId: alexOwner.id, ownershipPercent: 100 },
                    { accountId: accounts.jordanZerodha.id, ownerId: jordanOwner.id, ownershipPercent: 100 },
                ],
            });

            // 7. Seed initial portfolio investments
            const initialSpecs = DEMO_SYMBOL_CATALOG.filter((s) => s.inInitialPortfolio);
            await tx.investment.createMany({
                data: initialSpecs.map((s) => ({
                    symbol: s.symbol,
                    name: s.name,
                    type: s.investmentType,
                    currencyCode: s.currency,
                })),
            });
            const createdInvestments = await tx.investment.findMany({ select: { id: true, symbol: true } });
            const investmentIdBySymbol = new Map<string, string>(
                createdInvestments.map((i: { id: string; symbol: string }) => [i.symbol, i.id])
            );

            // Build fast trade-date FX map from generated demo FX series (USD -> CUR)
            const fxHistoryByCurrency = new Map<string, Record<string, number>>();
            for (const row of marketCacheRows as Array<{ symbol: string; history?: Record<string, number> }>) {
                if (row.symbol.endsWith('=X') && row.history && !row.symbol.includes('USD')) {
                    fxHistoryByCurrency.set(row.symbol.slice(0, -2), row.history);
                }
            }
            const lookupDemoFxToUsd = (currency: string, date: Date): number => {
                const cur = currency.toUpperCase();
                if (cur === 'USD') return 1.0;
                const hist = fxHistoryByCurrency.get(cur);
                const spot = rateByCode.get(cur) ?? 1.0;
                if (hist) {
                    const targetKey = date.toISOString().slice(0, 10);
                    let bestDate = '';
                    let bestVal = 0;
                    for (const [d, v] of Object.entries(hist)) {
                        if (d <= targetKey && d > bestDate && v > 0) {
                            bestDate = d;
                            bestVal = v;
                        }
                    }
                    if (bestVal > 0) return 1 / bestVal;
                }
                return spot > 0 ? 1 / spot : 1.0;
            };

            // 8. Seed multi-currency activities spanning ~3.5 years with persisted trade-date FX
            const rawActivitiesData = buildDemoActivitiesPayload(investmentIdBySymbol, accounts, now);
            const activitiesData = rawActivitiesData.map((a) => ({
                ...a,
                fxRateToUsd: lookupDemoFxToUsd(a.currency, a.date),
                fxRateToAccount: 1.0,
                fxRateSource: 'AUTO',
            }));
            await tx.activity.createMany({ data: activitiesData });

            // 9. Seed Rebalancer targets & SystemSettings
            await tx.targetAllocation.createMany({
                data: targetAllocations.map((t) => ({
                    scopeKey: 'global',
                    symbol: t.symbol,
                    targetPercentage: t.targetPercentage,
                    yearlyDriftAdjustment: t.yearlyDriftAdjustment,
                    lastAdjustmentDate: now,
                })),
            });

            await tx.systemSetting.createMany({
                data: [
                    {
                        key: DEMO_FIRE_PROFILES_KEY,
                        value: JSON.stringify(fireProfilesStore),
                        description: 'Saved FIRE independence planner simulation profiles',
                    },
                    {
                        key: DEMO_REBALANCER_PROFILES_KEY,
                        value: JSON.stringify(rebalancerProfilesStore),
                        description: 'Saved portfolio rebalancer profiles and category targets',
                    },
                    {
                        key: DEMO_LAST_RESET_KEY,
                        value: lastResetAt,
                        description: 'Last demo database reset timestamp',
                    },
                    {
                        key: DEMO_NEXT_RESET_KEY,
                        value: nextResetAt,
                        description: 'Next scheduled demo database reset timestamp',
                    },
                ],
            });

            // 10. Seed Wave 3 demo records (Employer Equity Comp, Fixed Income, Options, Sentinel Rules & Logs)
            const dayOffset = (days: number): Date => new Date(now.getTime() + days * 86_400_000);
            const dayIso = (days: number): string => dayOffset(days).toISOString().slice(0, 10);

            if (tx.equityGrant?.createMany) {
                await tx.equityGrant.createMany({
                    data: [
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            symbol: 'MSFT',
                            grantType: 'RSU',
                            grantName: '2025 Annual RSU Grant',
                            grantDate: getDemoRelativeDate(12, 15, now),
                            totalShares: 120,
                            vestedShares: 30,
                            withholdingTaxPct: 42,
                            currency: 'USD',
                            notes: '4-year annual vest schedule with Sell-to-Cover withholding',
                            vestSchedule: [
                                { id: 'demo-msft-t1', vestDate: dayIso(-180), shares: 30, status: 'POSTED', vestFmv: 418.5, withheldShares: 13, netShares: 17, taxWithheld: 5440.5 },
                                { id: 'demo-msft-t2', vestDate: dayIso(18), shares: 30, status: 'UNVESTED' },
                                { id: 'demo-msft-t3', vestDate: dayIso(198), shares: 30, status: 'UNVESTED' },
                                { id: 'demo-msft-t4', vestDate: dayIso(378), shares: 30, status: 'UNVESTED' },
                            ],
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            symbol: 'AAPL',
                            grantType: 'ESPP',
                            grantName: 'FY2026 ESPP Offering',
                            grantDate: getDemoRelativeDate(5, 1, now),
                            totalShares: 40,
                            vestedShares: 0,
                            esppDiscountPct: 15,
                            offeringStartPrice: 205.0,
                            withholdingTaxPct: 0,
                            currency: 'USD',
                            notes: '15% lookback discount offering window',
                            vestSchedule: [
                                { id: 'demo-aapl-espp-1', vestDate: dayIso(45), shares: 40, status: 'UNVESTED' },
                            ],
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            symbol: 'NVDA',
                            grantType: 'NSO',
                            grantName: '2024 Sign-On NSO Options',
                            grantDate: getDemoRelativeDate(18, 1, now),
                            totalShares: 200,
                            vestedShares: 100,
                            strikePrice: 92.5,
                            withholdingTaxPct: 38,
                            currency: 'USD',
                            notes: 'Non-qualified stock option grant',
                            vestSchedule: [
                                { id: 'demo-nvda-nso-1', vestDate: dayIso(-90), shares: 100, status: 'VESTED' },
                                { id: 'demo-nvda-nso-2', vestDate: dayIso(180), shares: 100, status: 'UNVESTED' },
                            ],
                        },
                    ],
                });
            }

            if (tx.fixedIncomeInstrument?.createMany) {
                await tx.fixedIncomeInstrument.createMany({
                    data: [
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoTfsa.id,
                            name: 'EQ Bank 1Y Non-Redeemable GIC',
                            instrumentType: 'GIC',
                            issuer: 'EQ Bank',
                            currency: 'CAD',
                            principal: 25000,
                            couponRate: 4.85,
                            compounding: 'ANNUAL',
                            issueDate: dayOffset(-343),
                            maturityDate: dayOffset(22),
                            taxTag: 'TAX_FREE',
                            isActive: true,
                            notes: 'Short-term cash reserve ladder rung',
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            name: 'US 6-Month Treasury Bill',
                            instrumentType: 'TBILL',
                            issuer: 'US Treasury',
                            currency: 'USD',
                            principal: 14650,
                            faceValue: 15000,
                            couponRate: 4.78,
                            compounding: 'AT_MATURITY',
                            issueDate: dayOffset(-130),
                            maturityDate: dayOffset(50),
                            taxTag: 'TAXABLE',
                            isActive: true,
                            notes: 'USD cash sweep T-Bill',
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoRrsp.id,
                            name: 'Canada Govt Bond 2030',
                            instrumentType: 'BOND',
                            issuer: 'Government of Canada',
                            currency: 'CAD',
                            principal: 20000,
                            faceValue: 20000,
                            couponRate: 3.95,
                            compounding: 'SEMI_ANNUAL',
                            issueDate: dayOffset(-300),
                            maturityDate: dayOffset(1150),
                            taxTag: 'TAX_DEFERRED',
                            isActive: true,
                        },
                        {
                            ownerId: jordanOwner.id,
                            accountId: accounts.jordanZerodha.id,
                            name: 'HDFC Bank 18M Fixed Deposit',
                            instrumentType: 'FD',
                            issuer: 'HDFC Bank',
                            currency: 'INR',
                            principal: 350000,
                            couponRate: 7.25,
                            compounding: 'QUARTERLY',
                            issueDate: dayOffset(-400),
                            maturityDate: dayOffset(140),
                            taxTag: 'TAXABLE_SLAB',
                            isActive: true,
                        },
                        {
                            ownerId: jordanOwner.id,
                            accountId: accounts.jordanZerodha.id,
                            name: 'Public Provident Fund (EEE)',
                            instrumentType: 'PPF',
                            issuer: 'Government of India',
                            currency: 'INR',
                            principal: 450000,
                            couponRate: 7.1,
                            compounding: 'ANNUAL',
                            issueDate: dayOffset(-1825),
                            maturityDate: dayOffset(3650),
                            taxTag: 'TAX_EXEMPT',
                            isActive: true,
                        },
                        {
                            ownerId: jordanOwner.id,
                            accountId: accounts.jordanZerodha.id,
                            name: 'Sovereign Gold Bond 2023-24',
                            instrumentType: 'SGB',
                            issuer: 'Reserve Bank of India',
                            currency: 'INR',
                            principal: 125000,
                            couponRate: 2.5,
                            compounding: 'SEMI_ANNUAL',
                            issueDate: dayOffset(-1095),
                            maturityDate: dayOffset(1825),
                            taxTag: 'TAX_EXEMPT_MATURITY',
                            isActive: true,
                        },
                    ],
                });
            }

            if (tx.optionContract?.createMany) {
                await tx.optionContract.createMany({
                    data: [
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            underlyingSymbol: 'AAPL',
                            optionType: 'PUT',
                            side: 'SHORT',
                            strikePrice: 220,
                            expiryDate: dayOffset(12),
                            contracts: 1,
                            multiplier: 100,
                            openPremium: 3.45,
                            openFees: 1.05,
                            status: 'OPEN',
                            openedAt: dayOffset(-21),
                            currency: 'USD',
                            notes: 'Cash-secured put wheel entry',
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            underlyingSymbol: 'MSFT',
                            optionType: 'CALL',
                            side: 'SHORT',
                            strikePrice: 480,
                            expiryDate: dayOffset(28),
                            contracts: 1,
                            multiplier: 100,
                            openPremium: 4.2,
                            openFees: 1.05,
                            status: 'OPEN',
                            openedAt: dayOffset(-14),
                            currency: 'USD',
                            notes: 'Covered call against core MSFT lot',
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            underlyingSymbol: 'NVDA',
                            optionType: 'PUT',
                            side: 'SHORT',
                            strikePrice: 115,
                            expiryDate: dayOffset(-35),
                            contracts: 2,
                            multiplier: 100,
                            openPremium: 2.15,
                            openFees: 2.1,
                            closePremium: 0,
                            closeFees: 0,
                            status: 'EXPIRED',
                            openedAt: dayOffset(-65),
                            closedAt: dayOffset(-35),
                            currency: 'USD',
                            notes: 'Expired worthless — full premium retained',
                        },
                        {
                            ownerId: alexOwner.id,
                            accountId: accounts.demoIbkr.id,
                            underlyingSymbol: 'SCHD',
                            optionType: 'PUT',
                            side: 'SHORT',
                            strikePrice: 26.5,
                            expiryDate: dayOffset(-65),
                            contracts: 1,
                            multiplier: 100,
                            openPremium: 0.65,
                            openFees: 1.05,
                            closePremium: 0,
                            closeFees: 0,
                            status: 'ASSIGNED',
                            openedAt: dayOffset(-95),
                            closedAt: dayOffset(-65),
                            currency: 'USD',
                            notes: 'Assigned — premium folded into effective ACB basis',
                        },
                    ],
                });
            }

            if (tx.sentinelRule?.createMany) {
                await tx.sentinelRule.createMany({
                    data: [
                        { ruleType: 'DRIFT_BREACH', isEnabled: true, ownerId: null, paramsJson: { thresholdPct: 5, cooldownDays: 7 } },
                        { ruleType: 'WASH_CLEARED', isEnabled: true, ownerId: null, paramsJson: { leadDays: 1, cooldownDays: 30 } },
                        { ruleType: 'CONTRIBUTION_DEADLINE', isEnabled: true, ownerId: null, paramsJson: { leadDays: 30, cooldownDays: 14 } },
                        { ruleType: 'EX_DIVIDEND', isEnabled: false, ownerId: null, paramsJson: { leadDays: 7, cooldownDays: 14 } },
                        { ruleType: 'MATURITY', isEnabled: true, ownerId: null, paramsJson: { leadDays: 30, cooldownDays: 14 } },
                        { ruleType: 'OPTION_EXPIRY', isEnabled: true, ownerId: null, paramsJson: { leadDays: 14, cooldownDays: 7 } },
                        { ruleType: 'RSU_VEST', isEnabled: true, ownerId: null, paramsJson: { leadDays: 14, cooldownDays: 7 } },
                        { ruleType: 'WEEKLY_DIGEST', isEnabled: true, ownerId: null, paramsJson: { dayOfWeek: 0, cooldownDays: 6 } },
                    ],
                });
            }

            if (tx.sentinelEventLog?.createMany) {
                await tx.sentinelEventLog.createMany({
                    data: [
                        {
                            ruleType: 'OPTION_EXPIRY',
                            channelId: null,
                            dedupeKey: `DEMO:OPTION_EXPIRY:AAPL:220:${dayIso(12)}`,
                            title: 'Option Expiring in 12d: AAPL 220 PUT',
                            summary: 'SHORT AAPL 220 PUT expires in 12 days. Review roll or assignment in /instruments?tab=options.',
                            status: 'SKIPPED_DEMO',
                            errorMessage: null,
                        },
                        {
                            ruleType: 'MATURITY',
                            channelId: null,
                            dedupeKey: `DEMO:MATURITY:EQ_GIC:${dayIso(22)}`,
                            title: 'Fixed-Income Maturing in 22d: EQ Bank 1Y Non-Redeemable GIC',
                            summary: 'EQ Bank instrument (CAD 25,000) matures in 22 days. Plan rollover in /instruments?tab=fixed-income.',
                            status: 'SKIPPED_DEMO',
                            errorMessage: null,
                        },
                        {
                            ruleType: 'WEEKLY_DIGEST',
                            channelId: null,
                            dedupeKey: `DEMO:WEEKLY_DIGEST:${dayIso(0)}`,
                            title: `Ascend Weekly Digest — ${dayIso(0)}`,
                            summary: 'Demo preview: 3 equity grants, 6 fixed-income instruments, and 2 open option contracts tracked with zero outbound egress.',
                            status: 'SKIPPED_DEMO',
                            errorMessage: null,
                        },
                    ],
                });
            }

            return {
                skipped: false as const,
                stats: {
                    activities: activitiesData.length,
                    investments: createdInvestments.length,
                    marketRows: marketCacheRows.length,
                },
            };
        }, { timeout: 30000 });

    if (txOutcome.skipped) {
        return {
            resetPerformed: false,
            lastResetAt: txOutcome.lastResetAt,
            nextResetAt: txOutcome.nextResetAt,
        };
    }

    console.log(
        `[DemoSeed] Reset complete: ${txOutcome.stats.activities} activities, ${txOutcome.stats.investments} investments, ${txOutcome.stats.marketRows} market cache rows. Next reset: ${nextResetAt}`
    );

    return { resetPerformed: true, lastResetAt, nextResetAt, stats: txOutcome.stats };
}
