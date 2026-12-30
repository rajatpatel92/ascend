export type ImportFormatId =
    | 'ASCEND_CSV'
    | 'WEALTHSIMPLE_CSV'
    | 'QUESTRADE_CSV'
    | 'QUESTRADE_XLSX'
    | 'TD_CSV'
    | 'RBC_CSV'
    | 'BMO_CSV'
    | 'CIBC_CSV'
    | 'IBKR_CSV'
    | 'IBKR_FLEX_XML'
    | 'SCHWAB_CSV'
    | 'FIDELITY_CSV'
    | 'VANGUARD_CSV'
    | 'ZERODHA_CSV'
    | 'ZERODHA_XLSX'
    | 'INDIA_CAS_CSV'
    | 'GHOSTFOLIO_JSON'
    | 'GHOSTFOLIO_CSV'
    | 'PORTFOLIO_PERFORMANCE_CSV'
    | 'CUSTOM_MAPPED'
    | 'UNKNOWN_CSV';

export const IMPORT_FORMAT_LABELS: Record<ImportFormatId, string> = {
    ASCEND_CSV: 'Ascend Standard CSV',
    WEALTHSIMPLE_CSV: 'Wealthsimple CSV',
    QUESTRADE_CSV: 'Questrade Activity CSV',
    QUESTRADE_XLSX: 'Questrade Activity XLSX',
    TD_CSV: 'TD Direct Investing CSV',
    RBC_CSV: 'RBC Direct Investing CSV',
    BMO_CSV: 'BMO InvestorLine CSV',
    CIBC_CSV: 'CIBC Investor’s Edge CSV',
    IBKR_CSV: 'Interactive Brokers CSV',
    IBKR_FLEX_XML: 'IBKR Flex Query XML',
    SCHWAB_CSV: 'Charles Schwab CSV',
    FIDELITY_CSV: 'Fidelity CSV',
    VANGUARD_CSV: 'Vanguard US CSV',
    ZERODHA_CSV: 'Zerodha Tradebook CSV',
    ZERODHA_XLSX: 'Zerodha Tradebook XLSX',
    INDIA_CAS_CSV: 'India CAMS / KFintech CAS',
    GHOSTFOLIO_JSON: 'Ghostfolio JSON Export',
    GHOSTFOLIO_CSV: 'Ghostfolio CSV Export',
    PORTFOLIO_PERFORMANCE_CSV: 'Portfolio Performance CSV',
    CUSTOM_MAPPED: 'Custom Mapped CSV',
    UNKNOWN_CSV: 'Unrecognized CSV (Map Columns)',
};

export interface ParsedActivityDraft {
    /** 1-indexed row or statement entry reference */
    rowNumber: number;
    /** Canonical UTC ISO day YYYY-MM-DD */
    date: string;
    /** Canonical Ascend activity type (BUY, SELL, DIVIDEND, DRIP, STOCK_SPLIT, RETURN_OF_CAPITAL, DEPOSIT, WITHDRAWAL, INTEREST, ACCOUNT_FEE, TAX_WITHHELD, FX_CONVERSION, etc.) */
    type: string;
    /** Raw broker action label when normalized (e.g. "Reinvestment") */
    originalType?: string;
    /** Normalized ticker symbol, or empty string/null for pure cash entries */
    symbol: string | null;
    /** Optional human-readable security name */
    name?: string | null;
    /** Optional investment type hint (EQUITY, ETF, MUTUALFUND, CRYPTO, etc.) */
    investmentType?: string | null;
    quantity: number;
    price: number;
    fee: number;
    currency: string;
    /** Optional broker trade-date FX multiplier to USD */
    fxRateToUsd?: number | null;
    /** Optional broker trade-date FX multiplier to account currency */
    fxRateToAccount?: number | null;
    /** AUTO | MANUAL | BROKER */
    fxRateSource?: 'AUTO' | 'MANUAL' | 'BROKER' | null;
    /** Optional broker unique execution/trade ID */
    externalRef?: string | null;
    /** Optional username/owner hint from file */
    accountNameHint?: string | null;
    /** Optional account type hint from file */
    accountTypeHint?: string | null;
    /** Optional platform/broker name hint from file */
    platformHint?: string | null;
    /** Optional broker account number hint */
    accountNumberHint?: string | null;
    notes?: string | null;
    meta?: Record<string, unknown> | null;
    /** Computed deterministic SHA-256 fingerprint */
    importHash?: string;
    /** True if symbol is intentionally null (pure cash ledger row) */
    isCashEntry?: boolean;
    /** True if mapped from a reinvestment alias */
    dripAliasMapped?: boolean;
}

export interface ParseWarning {
    row: number;
    message: string;
}

export interface ParsedImportBundle {
    format: ImportFormatId;
    label: string;
    drafts: ParsedActivityDraft[];
    warnings: ParseWarning[];
    /** Present when format is UNKNOWN_CSV so UI can launch visual column mapper */
    headers?: string[];
    sampleRows?: Record<string, string>[];
    /** Platform slug hint used when target accountId is omitted in importHash */
    defaultPlatformSlug?: string;
}

export interface CustomColumnMapping {
    dateCol: string;
    typeCol?: string;
    symbolCol?: string;
    nameCol?: string;
    qtyCol?: string;
    priceCol?: string;
    totalAmountCol?: string;
    feeCol?: string;
    currencyCol?: string;
    fxRateCol?: string;
    externalRefCol?: string;
    notesCol?: string;
    dateFormat?: 'AUTO' | 'ISO' | 'MDY' | 'DMY';
    numberLocale?: 'AUTO' | 'US' | 'EU';
    defaultType?: string;
    defaultCurrency?: string;
    defaultAccountId?: string | null;
    delimiter?: ',' | ';' | '\t' | 'AUTO';
}

export interface AmfiLookupEntry {
    symbol: string;
    schemeName?: string;
    displayName?: string;
}

export interface DetectorOptions {
    content?: string;
    fileName?: string;
    base64Xlsx?: string;
    formatHint?: ImportFormatId;
    templateMapping?: CustomColumnMapping;
    /** Optional preloaded map from uppercase ISIN -> AMFI entry for CAMS/KFintech CAS */
    amfiByIsin?: ReadonlyMap<string, AmfiLookupEntry>;
    maxRows?: number;
}
