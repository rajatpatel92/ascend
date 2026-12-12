export const ULIP_SUFFIX = '.ULIP';
export const ULIP_CATALOG_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const MAX_ULIP_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MB

export const ABSLI_INDIVIDUAL_FUNDS_URL =
    'https://lifeinsurance.adityabirlacapital.com/collect/getIndividualFunds';
export const ABSLI_GROUP_FUNDS_URL =
    'https://lifeinsurance.adityabirlacapital.com/collect/getGroupFunds';
export const LIC_LIST_OF_FUND_NAVS_URL =
    'https://www.lifeinscouncil.org/industry%20information/ListOfFundNAVs';

const DEFAULT_ULIP_TIMEOUT_MS = 15_000;
const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Raw IRDAI SFIN or normalized ULIP symbol with optional slashes / spaces / .ULIP suffix.
const RAW_SFIN_PATTERN =
    /^UL[IG]F\d{3}(?:\d{6}|\d{2}\/\d{2}\/\d{2})[A-Z0-9+\-\s]{2,24}\d{3}$/i;
const ULIP_SYMBOL_PATTERN =
    /^(UL[IG]F\d{3}(?:\d{6}|\d{2}\/\d{2}\/\d{2})[A-Z0-9+\-\s]{2,24}\d{3})\.ULIP$/i;

const ULIP_GLOBAL_FUND_HINT_REGEX =
    /\b(global|international|world|nasdaq|s&p\s*500|us\s+(?:bluechip|tech|total|equity|stock)|u\.s\.|europe|china|greater\s+china|japan|taiwan|brazil|asean|hang\s+seng|emerging|overseas|all[- ]world|acwi)\b/i;

const ULIP_QUERY_HINT_REGEX =
    /\b(ulip|sfin|absli|bsli|ulif\d|ulgf\d|individual\s+(?:value|multiplier|pure|balancer|builder|creator|enhancer|magnifier|maximiser|protector|assure|income|liquid|super|pension|platinum)|value\s*&?\s*momentum|life\s+insurance|hdfc\s+life|sbi\s+life|icici\s+pru(?:dential)?\s+life|tata\s+aia|max\s+life|kotak\s+life|bajaj\s+(?:allianz\s+)?life|lic\s+life)\b/i;

const ULIP_TOKEN_EXPANSIONS = new Map<string, readonly string[]>([
    ['absli', ['aditya', 'birla', 'sun', 'life']],
    ['bsli', ['aditya', 'birla', 'sun', 'life']],
    ['absl', ['aditya', 'birla', 'sun', 'life']],
    ['indiv', ['individual']],
    ['grp', ['group']],
    ['adv', ['advantage']],
    ['int', ['interest']],
    ['pls', ['plus']],
    ['ulip', ['individual', 'fund']],
]);

// Maps trailing 3-digit IRDAI insurer registration codes to Life Insurance Council dropdown values.
export const IRDAI_INSURER_BY_CODE: Readonly<
    Record<string, { licCode: string; insurerName: string; yahooPrefix?: string }>
> = {
    '101': { licCode: 'HDF111', insurerName: 'HDFC Life Insurance', yahooPrefix: 'HDFC Life' },
    '103': { licCode: 'MXL111', insurerName: 'Axis Max Life Insurance', yahooPrefix: 'Axis Max Life' },
    '104': { licCode: 'MXL111', insurerName: 'Axis Max Life Insurance', yahooPrefix: 'Axis Max Life' },
    '105': { licCode: 'ICP111', insurerName: 'ICICI Prudential Life Insurance', yahooPrefix: 'ICICI Pru Life' },
    '107': { licCode: 'KMO111', insurerName: 'Kotak Mahindra Life Insurance', yahooPrefix: 'Kotak Life' },
    '109': { licCode: 'BLS111', insurerName: 'Aditya Birla Sun Life Insurance', yahooPrefix: 'Aditya BSL' },
    '110': { licCode: 'TAT111', insurerName: 'Tata AIA Life Insurance', yahooPrefix: 'Tata AIA Life' },
    '111': { licCode: 'SBI111', insurerName: 'SBI Life Insurance', yahooPrefix: 'SBI Life' },
    '116': { licCode: 'BAJ111', insurerName: 'Bajaj Allianz Life Insurance', yahooPrefix: 'Bajaj Life' },
    '121': { licCode: 'REL111', insurerName: 'IndusInd Nippon Life Insurance' },
    '122': { licCode: 'AVI111', insurerName: 'Aviva Life Insurance' },
    '123': { licCode: 'SHR111', insurerName: 'ShriRam Life Insurance' },
    '125': { licCode: 'BAX111', insurerName: 'Bharti AXA Life Insurance' },
    '128': { licCode: 'SHR111', insurerName: 'Shriram Life Insurance' },
    '130': { licCode: 'BAX111', insurerName: 'Bharti AXA Life Insurance' },
    '133': { licCode: 'FGI111', insurerName: 'Generali Central Life Insurance' },
    '135': { licCode: 'IDB111', insurerName: 'Ageas Federal Life Insurance' },
    '136': { licCode: 'CHO111', insurerName: 'Canara HSBC Life Insurance' },
    '138': { licCode: 'AEG111', insurerName: 'Bandhan Life Insurance' },
    '140': { licCode: 'DHF111', insurerName: 'Pramerica Life Insurance' },
    '142': { licCode: 'STR111', insurerName: 'Star Union Dai-ichi Life Insurance' },
    '143': { licCode: 'IFL111', insurerName: 'IndiaFirst Life Insurance' },
    '144': { licCode: 'EDL111', insurerName: 'Edelweiss Life Insurance' },
    '147': { licCode: 'PBN111', insurerName: 'PNB MetLife India Insurance' },
    '157': { licCode: 'ACK111', insurerName: 'ACKO Life Insurance' },
    '158': { licCode: 'CAL111', insurerName: 'CreditAccess Life Insurance' },
    '159': { licCode: 'GDL111', insurerName: 'GoDigit Life Insurance' },
    '512': { licCode: 'LIC111', insurerName: 'Life Insurance Corporation of India', yahooPrefix: 'LIC Life' },
};

export interface UlipFundRecord {
    sfinCode: string;     // Normalized URL-safe SFIN, e.g. "ULIF029071011BSLIVALUEM109"
    rawSfin: string;      // Canonical IRDAI SFIN with slashes, e.g. "ULIF02907/10/11BSLIVALUEM109"
    symbol: string;       // Canonical Ascend symbol, e.g. "ULIF029071011BSLIVALUEM109.ULIP"
    name: string;         // Full human-readable display name
    insurerCode: string;  // Last 3 digits of SFIN, e.g. "109"
    insurerName: string;  // e.g. "Aditya Birla Sun Life Insurance"
    yahooSymbol?: string; // Verified Yahoo .BO ticker if available, e.g. "0P0000WDT0.BO"
    yahooName?: string;   // Exact Yahoo short/long name
    nav?: number;         // Optional fallback daily NAV from ABSLI / Life Insurance Council
    prevNav?: number;     // Optional previous daily NAV
    navDate?: string;     // Optional ISO "YYYY-MM-DD"
    searchText: string;   // Pre-lowercased string for fast matching
}

export interface UlipSearchResult {
    symbol: string;
    name: string;
    exchange: 'ULIP';
    type: 'MUTUALFUND';
    yahooSymbol?: string;
}

export interface UlipFetchOptions {
    fetchFn?: typeof fetch;
    forceRefresh?: boolean;
    timeoutMs?: number;
    yahooSearchFn?: (query: string) => Promise<Array<{ symbol: string; name: string; quoteType?: string }>>;
}

interface RawUlipSeed {
    rawSfin: string;
    name: string;
    yahooSymbol?: string;
    yahooName?: string;
    insurerName?: string;
}

const ABSLI_INSURER = 'Aditya Birla Sun Life Insurance';

/**
 * Curated SFIN <-> Yahoo .BO crosswalk verified live against ABSLI, Life Insurance Council, and Yahoo Finance.
 */
const RAW_KNOWN_ULIP_SEEDS: readonly RawUlipSeed[] = [
    // --- ABSLI Individual Funds indexed on Yahoo Finance (26 verified 4-decimal NAV matches) ---
    {
        rawSfin: 'ULIF02907/10/11BSLIVALUEM109',
        name: 'Aditya Birla Sun Life Individual Value Momentum Fund',
        yahooSymbol: '0P0000WDT0.BO',
        yahooName: 'Aditya BSL-Indiv Value Momentum',
    },
    {
        rawSfin: 'ULIF01217/10/07BSLINMULTI109',
        name: 'Aditya Birla Sun Life Individual Multiplier Fund',
        yahooSymbol: '0P0000NNDL.BO',
        yahooName: 'Aditya BSL-Indiv Multiplier',
    },
    {
        rawSfin: 'ULIF02707/10/11BSLIPUREEQ109',
        name: 'Aditya Birla Sun Life Individual Pure Equity Fund',
        yahooSymbol: '0P0000WDSZ.BO',
        yahooName: 'Aditya BSL-Indiv Pure Equity',
    },
    {
        rawSfin: 'ULIF03430/10/14BSLIASTALC109',
        name: 'Aditya Birla Sun Life Asset Allocation Fund',
        yahooSymbol: '0P00016OZ0.BO',
        yahooName: 'Aditya BSL-Asset Allocation',
    },
    {
        rawSfin: 'ULIF01008/07/05BSLIASSURE109',
        name: 'Aditya Birla Sun Life Individual Assure Fund',
        yahooSymbol: '0P0000NNDC.BO',
        yahooName: 'Aditya BSL-Indiv Assure',
    },
    {
        rawSfin: 'ULIF00931/05/05BSLBALANCE109',
        name: 'Aditya Birla Sun Life Individual Balancer Fund',
        yahooSymbol: '0P0000NNDG.BO',
        yahooName: 'Aditya BSL-Indiv Balancer',
    },
    {
        rawSfin: 'ULIF00113/03/01BSLBUILDER109',
        name: 'Aditya Birla Sun Life Individual Builder Fund',
        yahooSymbol: '0P0000NNDF.BO',
        yahooName: 'Aditya BSL-Indiv Builder',
    },
    {
        rawSfin: 'ULIF03530/10/14BSLICNFIDX109',
        name: 'Aditya Birla Sun Life Capped Nifty Index Fund',
        yahooSymbol: '0P00016OZ2.BO',
        yahooName: 'Aditya BSL-Capped Nifty Index',
    },
    {
        rawSfin: 'ULIF00704/02/04BSLCREATOR109',
        name: 'Aditya Birla Sun Life Individual Creator Fund',
        yahooSymbol: '0P0000NNDI.BO',
        yahooName: 'Aditya BSL-Indiv Creator',
    },
    {
        rawSfin: 'ULIF00213/03/01BSLENHANCE109',
        name: 'Aditya Birla Sun Life Individual Enhancer Fund',
        yahooSymbol: '0P0000NNDH.BO',
        yahooName: 'Aditya BSL-Indiv Enhancer',
    },
    {
        rawSfin: 'ULIF01507/08/08BSLIINCADV109',
        name: 'Aditya Birla Sun Life Individual Income Advantage Fund',
        yahooSymbol: '0P0000NNDD.BO',
        yahooName: 'Aditya BSL-Indiv Income Adv',
    },
    {
        rawSfin: 'ULIF03127/08/13BSLIINADGT109',
        name: 'Aditya Birla Sun Life Income Advantage Guaranteed Fund',
        yahooSymbol: '0P000125WU.BO',
        yahooName: 'Aditya BSL-Income Adv Guaranteed',
    },
    {
        rawSfin: 'ULIF02807/10/11BSLLIQPLUS109',
        name: 'Aditya Birla Sun Life Individual Liquid Plus Fund',
        yahooSymbol: '0P0000WDT1.BO',
        yahooName: 'Aditya BSL-Indiv Liquid Plus',
    },
    {
        rawSfin: 'ULIF00826/06/04BSLIIMAGNI109',
        name: 'Aditya Birla Sun Life Individual Magnifier Fund',
        yahooSymbol: '0P0000NNDK.BO',
        yahooName: 'Aditya BSL-Indiv Magnifier',
    },
    {
        rawSfin: 'ULIF01101/06/07BSLIINMAXI109',
        name: 'Aditya Birla Sun Life Individual Maximiser Fund',
        yahooSymbol: '0P0000NNDJ.BO',
        yahooName: 'Aditya BSL-Indiv Maximiser',
    },
    {
        rawSfin: 'ULIF03027/08/13BSLIMAXGT109',
        name: 'Aditya Birla Sun Life Maximiser Guaranteed Fund',
        yahooSymbol: '0P000125WT.BO',
        yahooName: 'Aditya BSL-Maximiser Guaranteed',
    },
    {
        rawSfin: 'ULIF03722/06/18ABSLIMUMNC109',
        name: 'Aditya Birla Sun Life Individual MNC Fund',
        yahooSymbol: '0P0001FVDU.BO',
        yahooName: 'Aditya BSL-MNC Fund',
    },
    {
        rawSfin: 'ULIF00404/03/03BSLIENRICH109',
        name: 'Aditya Birla Sun Life Individual Pension Enrich Fund',
        yahooSymbol: '0P0000NNDS.BO',
        yahooName: 'Aditya BSL-Indiv Pension Enrich',
    },
    {
        rawSfin: 'ULIF00504/03/03BSLIGROWTH109',
        name: 'Aditya Birla Sun Life Individual Pension Growth Fund',
        yahooSymbol: '0P0000NNDP.BO',
        yahooName: 'Aditya BSL-Indiv Pension Growth',
    },
    {
        rawSfin: 'ULIF00604/03/03BSLNOURISH109',
        name: 'Aditya Birla Sun Life Individual Pension Nourish Fund',
        yahooSymbol: '0P0000NNDQ.BO',
        yahooName: 'Aditya BSL-Indiv Pension Nourish',
    },
    {
        rawSfin: 'ULIF02408/09/10BSLPLATADV109',
        name: 'Aditya Birla Sun Life Platinum Advantage Fund',
        yahooSymbol: '0P0000SDDD.BO',
        yahooName: 'Aditya BSL-Platinum Adv',
    },
    {
        rawSfin: 'ULIF02203/02/10BSLPLATPR1109',
        name: 'Aditya Birla Sun Life Platinum Premier Fund',
        yahooSymbol: '0P0000SDDC.BO',
        yahooName: 'Aditya BSL-Platinum Premier I',
    },
    {
        rawSfin: 'ULIF00313/03/01BSLPROTECT109',
        name: 'Aditya Birla Sun Life Individual Protector Fund',
        yahooSymbol: '0P0000NNDE.BO',
        yahooName: 'Aditya BSL-Indiv Protector',
    },
    {
        rawSfin: 'ULIF01723/06/09BSLSUPER20109',
        name: 'Aditya Birla Sun Life Individual Super 20 Fund',
        yahooSymbol: '0P0000NNDR.BO',
        yahooName: 'Aditya BSL-Indiv Super 20',
    },
    {
        rawSfin: 'ULIF01911/12/09BSLITITAN1109',
        name: 'Aditya Birla Sun Life Titanium Plus I Fund',
        yahooSymbol: '0P0000SDD3.BO',
        yahooName: 'Aditya BSL-Titanium Pls I',
    },
    {
        rawSfin: 'ULIF02111/12/09BSLITITAN3109',
        name: 'Aditya Birla Sun Life Titanium Plus III Fund',
        yahooSymbol: '0P0000SDD5.BO',
        yahooName: 'Aditya BSL-Titanium Pls III',
    },

    // --- ABSLI Group Funds indexed on Yahoo Finance (10 verified matches) ---
    {
        rawSfin: 'ULGF00530/05/03BSLIGRBOND109',
        name: 'Aditya Birla Sun Life Group Bond Fund',
        yahooSymbol: '0P0000NNDT.BO',
        yahooName: 'Aditya BSL-Grp Bond',
    },
    {
        rawSfin: 'ULGF00416/07/02BSLGFIXINT109',
        name: 'Aditya Birla Sun Life Group Fixed Interest Fund',
        yahooSymbol: '0P0000NNDV.BO',
        yahooName: 'Aditya BSL-Grp Fixed Int',
    },
    {
        rawSfin: 'ULGF00630/05/03BSLIGRGILT109',
        name: 'Aditya Birla Sun Life Group Gilt Fund',
        yahooSymbol: '0P0000NNDU.BO',
        yahooName: 'Aditya BSL-Grp Gilt',
    },
    {
        rawSfin: 'ULGF00112/06/01BSLGGROWTH109',
        name: 'Aditya Birla Sun Life Group Growth Fund',
        yahooSymbol: '0P0000NNE0.BO',
        yahooName: 'Aditya BSL-Grp Growth',
    },
    {
        rawSfin: 'ULGF01026/11/07BSLIGGRADV109',
        name: 'Aditya Birla Sun Life Group Growth Advantage Fund',
        yahooSymbol: '0P0000NNE1.BO',
        yahooName: 'Aditya BSL-Grp Growth Adv',
    },
    {
        rawSfin: 'ULGF01425/02/10BSLGINCADV109',
        name: 'Aditya Birla Sun Life Group Income Advantage Fund',
        yahooSymbol: '0P0000SDD2.BO',
        yahooName: 'Aditya BSL-Grp Income Adv',
    },
    {
        rawSfin: 'ULGF00824/08/04BSLIGRMMKT109',
        name: 'Aditya Birla Sun Life Group Money Market Fund',
        yahooSymbol: '0P0000NNDW.BO',
        yahooName: 'Aditya BSL-Grp Money Market',
    },
    {
        rawSfin: 'ULGF01928/11/11BSLGRMMKT2109',
        name: 'Aditya Birla Sun Life Group Money Market Fund II',
        yahooSymbol: '0P0000XRJ8.BO',
        yahooName: 'Aditya BSL-Grp Money Market II',
    },
    {
        rawSfin: 'ULGF00212/06/01BSLGSECURE109',
        name: 'Aditya Birla Sun Life Group Secure Fund',
        yahooSymbol: '0P0000NNDY.BO',
        yahooName: 'Aditya BSL-Grp Secure',
    },
    {
        rawSfin: 'ULGF00312/06/01BSLGSTABLE109',
        name: 'Aditya Birla Sun Life Group Stable Fund',
        yahooSymbol: '0P0000NNDZ.BO',
        yahooName: 'Aditya BSL-Grp Stable',
    },

    // --- Recent / Special ABSLI Funds (not yet on Yahoo; fallback NAV via ABSLI / Council) ---
    {
        rawSfin: 'ULIF03910/11/23ABSLSMALCP109',
        name: 'Aditya Birla Sun Life Individual Small Cap Fund',
    },
    {
        rawSfin: 'ULIF03810/11/23ABSLESGFND109',
        name: 'Aditya Birla Sun Life Individual ESG Fund',
    },
    {
        rawSfin: 'ULIF04015/06/24ABSLIALPHA109',
        name: 'Aditya Birla Sun Life Nifty Alpha 50 Index Fund',
    },
    {
        rawSfin: 'ULIF04101/10/24ABSLMOMNTM109',
        name: 'Aditya Birla Sun Life Nifty Midcap150 Momentum 50 Index Fund',
    },
    {
        rawSfin: 'ULIF04206/11/25ABSLDIVYLD109',
        name: 'Aditya Birla Sun Life Individual Dividend Yield Fund',
    },
    {
        rawSfin: 'ULIF04312/02/26ABSLFLXCAP109',
        name: 'Aditya Birla Sun Life Individual Flexicap Fund',
    },
    {
        rawSfin: 'ULIF04410/09/26ABSLPENMAX109',
        name: 'Aditya Birla Sun Life Pension Maximiser Fund',
    },
    {
        rawSfin: 'ULIF04510/09/26ABSLPENINA109',
        name: 'Aditya Birla Sun Life Pension Income Advantage Fund',
    },
    {
        rawSfin: 'ULIF03205/07/13BSLILDIS109',
        name: 'Aditya Birla Sun Life Linked Discontinued Policy Fund',
    },
    {
        rawSfin: 'ULIF03305/07/13BSLIPNDIS109',
        name: 'Aditya Birla Sun Life Pension Discontinued Policy Fund',
    },
    {
        rawSfin: 'ULIF03618/02/16BSLIUNCLMD109',
        name: 'Aditya Birla Sun Life Unclaimed Maturity Fund',
    },
    {
        rawSfin: 'ULGF01322/09/08BSLGSHTDBT109',
        name: 'Aditya Birla Sun Life Group Short Term Debt Fund',
    },
    {
        rawSfin: 'ULGF02311/07/25BSLCAPPRTC109',
        name: 'Aditya Birla Sun Life Group Capital Protection Fund',
    },
];

interface InsurerCatalogCacheEntry {
    fetchedAt: number;
    bySfin: Map<string, UlipFundRecord>;
}

interface UlipGlobalStore {
    __ascendUlipDynamicBySfin?: Map<string, UlipFundRecord>;
    __ascendUlipDynamicByYahoo?: Map<string, UlipFundRecord>;
    __ascendUlipInsurerCatalogs?: Map<string, InsurerCatalogCacheEntry>;
    __ascendUlipInFlight?: Map<string, Promise<UlipFundRecord | null>>;
    __ascendUlipInsurerInFlight?: Map<string, Promise<Map<string, UlipFundRecord>>>;
    __ascendUlipCacheEpoch?: number;
}

function getUlipGlobalStore(): UlipGlobalStore {
    return globalThis as unknown as UlipGlobalStore;
}

export function resetUlipCacheForTests(): void {
    const store = getUlipGlobalStore();
    store.__ascendUlipCacheEpoch = (store.__ascendUlipCacheEpoch ?? 0) + 1;
    delete store.__ascendUlipDynamicBySfin;
    delete store.__ascendUlipDynamicByYahoo;
    delete store.__ascendUlipInsurerCatalogs;
    delete store.__ascendUlipInFlight;
    delete store.__ascendUlipInsurerInFlight;
}

function resolveInsurerMetadata(sfinCode: string): { insurerCode: string; insurerName: string } {
    const insurerCode = sfinCode.slice(-3);
    const meta = IRDAI_INSURER_BY_CODE[insurerCode];
    return {
        insurerCode,
        insurerName: meta?.insurerName ?? (insurerCode === '109' ? ABSLI_INSURER : 'Indian Life Insurer'),
    };
}

function normalizeSfinChars(raw: string): string {
    return raw.trim().replace(/[/+\s]+/g, '').toUpperCase();
}

function buildUlipRecord(seed: RawUlipSeed): UlipFundRecord {
    const rawSfin = seed.rawSfin.trim().replace(/\s+/g, '').toUpperCase();
    const sfinCode = normalizeSfinChars(rawSfin);
    const symbol = `${sfinCode}${ULIP_SUFFIX}`;
    const { insurerCode, insurerName } = resolveInsurerMetadata(sfinCode);
    const finalInsurerName = seed.insurerName ?? insurerName;
    const yahooSymbol = seed.yahooSymbol?.trim().toUpperCase();
    const searchText = [
        symbol,
        sfinCode,
        rawSfin,
        seed.name,
        finalInsurerName,
        yahooSymbol ?? '',
        seed.yahooName ?? '',
    ]
        .join(' ')
        .toLowerCase();

    return {
        sfinCode,
        rawSfin,
        symbol,
        name: seed.name.trim(),
        insurerCode,
        insurerName: finalInsurerName,
        yahooSymbol,
        yahooName: seed.yahooName?.trim(),
        searchText,
    };
}

export const KNOWN_ULIP_FUNDS: readonly UlipFundRecord[] = RAW_KNOWN_ULIP_SEEDS.map(buildUlipRecord);

export const KNOWN_ULIP_BY_SFIN: ReadonlyMap<string, UlipFundRecord> = new Map(
    KNOWN_ULIP_FUNDS.map((entry) => [entry.sfinCode, entry])
);

export const KNOWN_ULIP_BY_YAHOO: ReadonlyMap<string, UlipFundRecord> = new Map(
    KNOWN_ULIP_FUNDS.filter((entry): entry is UlipFundRecord & { yahooSymbol: string } =>
        Boolean(entry.yahooSymbol)
    ).map((entry) => [entry.yahooSymbol.toUpperCase(), entry])
);

/**
 * Extracts normalized URL-safe SFIN code (without slashes or `.ULIP` suffix) from either
 * a `.ULIP` symbol (`ULIF029071011BSLIVALUEM109.ULIP`) or raw IRDAI SFIN (`ULIF02907/10/11BSLIVALUEM109`).
 */
export function extractUlipSfinCode(input: string | null | undefined): string | null {
    if (typeof input !== 'string') return null;
    const trimmed = input.trim();
    if (!trimmed) return null;

    const ulipMatch = trimmed.match(ULIP_SYMBOL_PATTERN);
    if (ulipMatch) {
        return normalizeSfinChars(ulipMatch[1]);
    }

    if (RAW_SFIN_PATTERN.test(trimmed)) {
        return normalizeSfinChars(trimmed);
    }

    return null;
}

/**
 * Returns true strictly when `symbol` is in canonical `<NORMALIZED_SFIN>.ULIP` format.
 */
export function isUlipSymbol(symbol: string | null | undefined): boolean {
    if (typeof symbol !== 'string') return false;
    return ULIP_SYMBOL_PATTERN.test(symbol.trim());
}

/**
 * Formats a raw or normalized IRDAI SFIN into the canonical URL-safe `<SFIN>.ULIP` symbol.
 */
export function formatUlipSymbol(rawSfin: string): string {
    const code = extractUlipSfinCode(rawSfin) ?? normalizeSfinChars(rawSfin);
    return `${code}${ULIP_SUFFIX}`;
}

export function isUnambiguousUlipQuery(query: string): boolean {
    return extractUlipSfinCode(query) !== null;
}

export function hasUlipQueryHint(query: string): boolean {
    return isUnambiguousUlipQuery(query) || ULIP_QUERY_HINT_REGEX.test(query.trim());
}

export function inferDefaultIndianFundCountry(fundName?: string | null): string | undefined {
    return fundName && ULIP_GLOBAL_FUND_HINT_REGEX.test(fundName) ? undefined : 'India';
}

function getDynamicBySfinMap(): Map<string, UlipFundRecord> {
    const store = getUlipGlobalStore();
    if (!store.__ascendUlipDynamicBySfin) {
        store.__ascendUlipDynamicBySfin = new Map();
    }
    return store.__ascendUlipDynamicBySfin;
}

function getDynamicByYahooMap(): Map<string, UlipFundRecord> {
    const store = getUlipGlobalStore();
    if (!store.__ascendUlipDynamicByYahoo) {
        store.__ascendUlipDynamicByYahoo = new Map();
    }
    return store.__ascendUlipDynamicByYahoo;
}

function saveDynamicUlipRecord(record: UlipFundRecord): UlipFundRecord {
    getDynamicBySfinMap().set(record.sfinCode, record);
    if (record.yahooSymbol) {
        getDynamicByYahooMap().set(record.yahooSymbol.toUpperCase(), record);
    }
    return record;
}

export function findUlipBySfinOrSymbol(symbolOrSfin: string | null | undefined): UlipFundRecord | null {
    const code = extractUlipSfinCode(symbolOrSfin);
    if (!code) return null;
    return KNOWN_ULIP_BY_SFIN.get(code) ?? getDynamicBySfinMap().get(code) ?? null;
}

export function findUlipByYahooSymbol(yahooSymbol: string | null | undefined): UlipFundRecord | null {
    if (typeof yahooSymbol !== 'string') return null;
    const upper = yahooSymbol.trim().toUpperCase();
    if (!upper) return null;
    return KNOWN_ULIP_BY_YAHOO.get(upper) ?? getDynamicByYahooMap().get(upper) ?? null;
}

export function isKnownUlipYahooSymbol(yahooSymbol: string | null | undefined): boolean {
    return findUlipByYahooSymbol(yahooSymbol) !== null;
}

/**
 * Generates normalized Yahoo Finance search query aliases when users type full Indian life insurer
 * names that Yahoo abbreviates (e.g., "Aditya Birla Sun Life Individual Value Momentum" -> "Aditya BSL-Indiv Value Momentum").
 */
export function buildUlipYahooSearchAliases(query: string): string[] {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const aliases = new Set<string>();
    const lower = trimmed.toLowerCase();

    if (/\b(?:aditya\s+birla(?:\s+sun\s+life)?|birla\s+sun\s+life|absli)\b/i.test(lower)) {
        const stripped = trimmed
            .replace(/\b(?:aditya\s+birla(?:\s+sun\s+life)?(?:\s+insurance)?|birla\s+sun\s+life(?:\s+insurance)?|absli)\b/gi, '')
            .replace(/\bfund\b/gi, '')
            .replace(/\bindividual\b/gi, 'Indiv')
            .replace(/\bgroup\b/gi, 'Grp')
            .replace(/\badvantage\b/gi, 'Adv')
            .replace(/&/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (stripped) {
            const hasPrefix = /^(?:indiv|grp)\b/i.test(stripped);
            aliases.add(hasPrefix ? `Aditya BSL-${stripped}` : `Aditya BSL-Indiv ${stripped}`);
            aliases.add(`Aditya BSL-${stripped}`);
        } else {
            aliases.add('Aditya BSL-Indiv');
        }
    } else if (/\bicici\s+prudential(?:\s+life)?\b/i.test(lower)) {
        const stripped = trimmed
            .replace(/\bicici\s+prudential(?:\s+life)?(?:\s+insurance)?\b/gi, '')
            .replace(/\bfund\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
        aliases.add(stripped ? `ICICI Pru Life-${stripped}` : 'ICICI Pru Life-');
    } else if (/\bbajaj\s+allianz(?:\s+life)?\b/i.test(lower)) {
        const stripped = trimmed
            .replace(/\bbajaj\s+allianz(?:\s+life)?(?:\s+insurance)?\b/gi, '')
            .replace(/\bfund\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
        aliases.add(stripped ? `Bajaj Life ${stripped}` : 'Bajaj Life');
    } else if (/\bmax\s+life\b/i.test(lower) && !/\baxis\s+max\b/i.test(lower)) {
        const stripped = trimmed
            .replace(/\bmax\s+life(?:\s+insurance)?\b/gi, '')
            .replace(/\bfund\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
        aliases.add(stripped ? `Axis Max Life ${stripped}` : 'Axis Max Life');
    }

    aliases.delete(trimmed);
    return Array.from(aliases).slice(0, 2);
}

function expandSearchTokens(rawQuery: string): string[][] {
    const tokens = rawQuery
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter((tok) => tok.length > 0 && tok !== 'the' && tok !== 'of');

    return tokens.map((tok) => {
        const expanded = ULIP_TOKEN_EXPANSIONS.get(tok);
        return expanded ? [tok, ...expanded] : [tok];
    });
}

function scoreUlipRecord(record: UlipFundRecord, queryLower: string, tokenGroups: string[][]): number {
    const nameLower = record.name.toLowerCase();
    let score = 0;

    if (record.symbol.toLowerCase() === queryLower || record.sfinCode.toLowerCase() === queryLower) {
        score += 200;
    } else if (record.rawSfin.toLowerCase() === queryLower) {
        score += 190;
    } else if (record.yahooSymbol && record.yahooSymbol.toLowerCase() === queryLower) {
        score += 170;
    } else if (nameLower.startsWith(queryLower)) {
        score += 100;
    } else if (nameLower.includes(queryLower)) {
        score += 65;
    }

    for (const group of tokenGroups) {
        const matched = group.some((t) => record.searchText.includes(t));
        if (!matched) {
            return -1;
        }
        score += group.some((t) => nameLower.includes(t)) ? 12 : 4;
    }

    if (record.yahooSymbol) score += 20;
    if (record.sfinCode.startsWith('ULIF')) score += 10;
    if (/\bdiscontinued|unclaimed|foresight\b/i.test(record.name)) score -= 8;

    return score;
}

/**
 * Synchronous in-memory search over verified ULIP catalog entries and any dynamically discovered entries.
 */
export function searchUlipFunds(query: string, limit = 10): UlipSearchResult[] {
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) return [];

    // 1. Direct SFIN or .ULIP symbol fast-path
    const extractedSfin = extractUlipSfinCode(trimmed);
    if (extractedSfin) {
        const direct = KNOWN_ULIP_BY_SFIN.get(extractedSfin) ?? getDynamicBySfinMap().get(extractedSfin);
        if (direct) {
            return [
                {
                    symbol: direct.symbol,
                    name: direct.name,
                    exchange: 'ULIP',
                    type: 'MUTUALFUND',
                    yahooSymbol: direct.yahooSymbol,
                },
            ];
        }
        return [];
    }

    // 2. Reverse Yahoo ticker fast-path (e.g. 0P0000WDT0.BO)
    const upper = trimmed.toUpperCase();
    const byYahoo = findUlipByYahooSymbol(upper);
    if (byYahoo) {
        return [
            {
                symbol: byYahoo.symbol,
                name: byYahoo.name,
                exchange: 'ULIP',
                type: 'MUTUALFUND',
                yahooSymbol: byYahoo.yahooSymbol,
            },
        ];
    }

    // 3. Tokenized search over static + dynamic records
    const tokenGroups = expandSearchTokens(trimmed);
    if (tokenGroups.length === 0) return [];

    const candidatesMap = new Map<string, UlipFundRecord>();
    for (const entry of KNOWN_ULIP_FUNDS) {
        candidatesMap.set(entry.sfinCode, entry);
    }
    for (const [k, entry] of getDynamicBySfinMap().entries()) {
        if (!candidatesMap.has(k)) candidatesMap.set(k, entry);
    }

    const queryLower = trimmed.toLowerCase();
    const scored: Array<{ entry: UlipFundRecord; score: number }> = [];
    for (const entry of candidatesMap.values()) {
        const score = scoreUlipRecord(entry, queryLower, tokenGroups);
        if (score >= 0) {
            scored.push({ entry, score });
        }
    }

    scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));

    return scored.slice(0, Math.max(1, limit)).map(({ entry }) => ({
        symbol: entry.symbol,
        name: entry.name,
        exchange: 'ULIP',
        type: 'MUTUALFUND',
        yahooSymbol: entry.yahooSymbol,
    }));
}

async function readResponseTextWithCap(
    res: Response,
    maxBytes: number,
    label: string
): Promise<string> {
    const contentLengthHeader = res.headers?.get?.('content-length');
    if (contentLengthHeader) {
        const contentLength = Number(contentLengthHeader);
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            await res.body?.cancel?.().catch(() => {});
            throw new Error(`${label} Content-Length (${contentLength}) exceeds ${maxBytes} bytes`);
        }
    }

    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel().catch(() => {});
                throw new Error(`${label} response exceeded ${maxBytes} bytes`);
            }
            chunks.push(value);
        }

        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return new TextDecoder('utf-8').decode(merged);
    }

    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new Error(`${label} text exceeded ${maxBytes} bytes`);
    }
    return text;
}

function parseDdmmyyyyToIso(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const digits = raw.replace(/[^0-9]/g, '');
    if (digits.length !== 8) return undefined;
    const day = Number(digits.slice(0, 2));
    const month = Number(digits.slice(2, 4));
    const year = Number(digits.slice(4, 8));
    if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        return undefined;
    }
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatAbsliDisplayName(rawFundName: string, rawSfin: string): string {
    const trimmed = rawFundName.replace(/\s+/g, ' ').trim();
    const withoutBrand = trimmed.replace(/^ABSLI\s+/i, '').trim();
    const isGroup = rawSfin.toUpperCase().startsWith('ULGF');
    const prefixed =
        isGroup && !/\bgroup\b/i.test(withoutBrand)
            ? `Group ${withoutBrand}`
            : !isGroup && !/\b(?:individual|pension|platinum|titanium|foresight|linked|unclaimed|discontinued|asset\s+allocation|capped|maximiser|income\s+advantage\s+guaranteed|nifty)\b/i.test(withoutBrand)
              ? `Individual ${withoutBrand}`
              : withoutBrand;
    const withFundSuffix = /\bfund$/i.test(prefixed) ? prefixed : `${prefixed} Fund`;
    return `${ABSLI_INSURER} ${withFundSuffix}`.replace(/\s+/g, ' ').trim();
}

async function fetchAbsliCatalog(
    fetchImpl: typeof fetch,
    timeoutMs: number
): Promise<Map<string, UlipFundRecord>> {
    const bySfin = new Map<string, UlipFundRecord>();
    const endpoints = [ABSLI_INDIVIDUAL_FUNDS_URL, ABSLI_GROUP_FUNDS_URL];

    const responses = await Promise.allSettled(
        endpoints.map(async (url) => {
            const res = await fetchImpl(url, {
                headers: {
                    Accept: 'application/json',
                    'User-Agent': DEFAULT_USER_AGENT,
                },
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (!res.ok) {
                throw new Error(`ABSLI fetch ${url} failed with HTTP ${res.status}`);
            }
            const rawText = await readResponseTextWithCap(res, MAX_ULIP_RESPONSE_BYTES, 'ABSLI ULIP JSON');
            return JSON.parse(rawText) as { status?: number; FundNames?: Array<Record<string, unknown>> };
        })
    );

    for (const settled of responses) {
        if (settled.status !== 'fulfilled') continue;
        const rows = Array.isArray(settled.value?.FundNames) ? settled.value.FundNames : [];
        for (const row of rows) {
            const rawSfin = typeof row.SFIN === 'string' ? row.SFIN.trim() : '';
            const rawFundName = typeof row.FundName === 'string' ? row.FundName.trim() : '';
            const sfinCode = extractUlipSfinCode(rawSfin);
            if (!sfinCode || !rawFundName) continue;

            const known = KNOWN_ULIP_BY_SFIN.get(sfinCode);
            const currentVal = Number(row.CurrentValue);
            const prevVal = Number(row.PrevValue);
            const nav = Number.isFinite(currentVal) && currentVal > 0 ? currentVal : undefined;
            const prevNav = Number.isFinite(prevVal) && prevVal > 0 ? prevVal : undefined;
            const navDate = parseDdmmyyyyToIso(row.StartDate);

            const record = buildUlipRecord({
                rawSfin: known?.rawSfin ?? rawSfin,
                name: known?.name ?? formatAbsliDisplayName(rawFundName, rawSfin),
                yahooSymbol: known?.yahooSymbol,
                yahooName: known?.yahooName,
                insurerName: ABSLI_INSURER,
            });
            record.nav = nav;
            record.prevNav = prevNav;
            record.navDate = navDate;

            bySfin.set(sfinCode, record);
            saveDynamicUlipRecord(record);
        }
    }

    return bySfin;
}

function extractHiddenFormField(html: string, name: string): string {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = html.match(new RegExp(`name="${escaped}"[^>]*value="([^"]*)"`, 'i'));
    return match ? match[1] : '';
}

function buildCookieHeader(jar: Map<string, string>): string {
    return Array.from(jar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
}

function absorbSetCookies(res: Response, jar: Map<string, string>): void {
    const hdrs = res.headers as unknown as { getSetCookie?: () => string[]; get?: (k: string) => string | null };
    const cookies =
        typeof hdrs?.getSetCookie === 'function'
            ? hdrs.getSetCookie()
            : hdrs?.get?.('set-cookie')
              ? [hdrs.get('set-cookie')!]
              : [];
    for (const rawCookie of cookies) {
        const pair = rawCookie.split(';')[0]?.trim();
        const eqIdx = pair?.indexOf('=') ?? -1;
        if (eqIdx > 0) {
            jar.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
        }
    }
}

function stripHtml(raw: string): string {
    return raw.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}

async function fetchLifeInsuranceCouncilInsurer(
    insurerCode: string,
    fetchImpl: typeof fetch,
    timeoutMs: number
): Promise<Map<string, UlipFundRecord>> {
    const insurerMeta = IRDAI_INSURER_BY_CODE[insurerCode];
    const bySfin = new Map<string, UlipFundRecord>();
    if (!insurerMeta?.licCode) return bySfin;

    const jar = new Map<string, string>();
    const postForm = async (fields: Record<string, string>) => {
        const cookie = buildCookieHeader(jar);
        const res = await fetchImpl(LIC_LIST_OF_FUND_NAVS_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Referer: LIC_LIST_OF_FUND_NAVS_URL,
                'User-Agent': DEFAULT_USER_AGENT,
                ...(cookie ? { Cookie: cookie } : {}),
            },
            body: new URLSearchParams(fields).toString(),
            signal: AbortSignal.timeout(timeoutMs),
        });
        absorbSetCookies(res, jar);
        if (!res.ok) throw new Error(`Life Insurance Council POST HTTP ${res.status}`);
        return readResponseTextWithCap(res, MAX_ULIP_RESPONSE_BYTES, 'Life Insurance Council HTML');
    };

    const res0 = await fetchImpl(LIC_LIST_OF_FUND_NAVS_URL, {
        headers: { 'User-Agent': DEFAULT_USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
    });
    absorbSetCookies(res0, jar);
    if (!res0.ok) throw new Error(`Life Insurance Council GET HTTP ${res0.status}`);
    const h0 = await readResponseTextWithCap(res0, MAX_ULIP_RESPONSE_BYTES, 'Life Insurance Council HTML');

    const h1 = await postForm({
        __EVENTTARGET: '',
        __EVENTARGUMENT: '',
        __VIEWSTATE: extractHiddenFormField(h0, '__VIEWSTATE'),
        __VIEWSTATEGENERATOR: extractHiddenFormField(h0, '__VIEWSTATEGENERATOR'),
        __EVENTVALIDATION: extractHiddenFormField(h0, '__EVENTVALIDATION'),
        ctl00$MainContent$drpselectinscompany: insurerMeta.licCode,
        ctl00$MainContent$txtdateselect: '',
        'ctl00$MainContent$imgbtncalender.x': '10',
        'ctl00$MainContent$imgbtncalender.y': '10',
    });

    // Pick the latest weekday/date link rendered on the active calendar month (<= today).
    const dayMatches = Array.from(
        h1.matchAll(/__doPostBack\('([^']+)','(\d+)'\)[^>]*style="color:#009D8B"[^>]*title="([^"]+)"/gi)
    );
    if (dayMatches.length === 0) return bySfin;

    const latestDay = dayMatches[dayMatches.length - 1];
    const h2 = await postForm({
        __EVENTTARGET: latestDay[1],
        __EVENTARGUMENT: latestDay[2],
        __VIEWSTATE: extractHiddenFormField(h1, '__VIEWSTATE'),
        __VIEWSTATEGENERATOR: extractHiddenFormField(h1, '__VIEWSTATEGENERATOR'),
        __EVENTVALIDATION: extractHiddenFormField(h1, '__EVENTVALIDATION'),
        ctl00$MainContent$drpselectinscompany: insurerMeta.licCode,
        ctl00$MainContent$txtdateselect: '',
    });

    const pickedDateMatch = h2.match(/txtdateselect"[^>]*value="([^"]*)"/i);
    const pickedDate = pickedDateMatch?.[1] ?? '';

    const h3 = await postForm({
        __EVENTTARGET: '',
        __EVENTARGUMENT: '',
        __VIEWSTATE: extractHiddenFormField(h2, '__VIEWSTATE'),
        __VIEWSTATEGENERATOR: extractHiddenFormField(h2, '__VIEWSTATEGENERATOR'),
        __EVENTVALIDATION: extractHiddenFormField(h2, '__EVENTVALIDATION'),
        ctl00$MainContent$drpselectinscompany: insurerMeta.licCode,
        ctl00$MainContent$txtdateselect: pickedDate,
        ctl00$MainContent$btngetdetails: 'Get Data',
    });

    for (const rowMatch of h3.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = Array.from(rowMatch[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)).map((m) =>
            stripHtml(m[1])
        );
        if (cells.length < 5) continue;
        const rawSfin = cells[1];
        const sfinCode = extractUlipSfinCode(rawSfin);
        if (!sfinCode) continue;

        const rawName = cells[2];
        const navDateIso = parseDdmmyyyyToIso(cells[3]);
        const navNum = Number(cells[4]);
        const known = KNOWN_ULIP_BY_SFIN.get(sfinCode);
        const fullName =
            known?.name ??
            (rawName.toLowerCase().includes(insurerMeta.insurerName.toLowerCase().split(' ')[0])
                ? rawName
                : `${insurerMeta.insurerName} ${rawName}`);

        const record = buildUlipRecord({
            rawSfin: known?.rawSfin ?? rawSfin,
            name: fullName,
            yahooSymbol: known?.yahooSymbol,
            yahooName: known?.yahooName,
            insurerName: insurerMeta.insurerName,
        });
        if (Number.isFinite(navNum) && navNum > 0) {
            record.nav = navNum;
        }
        record.navDate = navDateIso;

        bySfin.set(sfinCode, record);
        saveDynamicUlipRecord(record);
    }

    return bySfin;
}

async function getInsurerCatalog(
    insurerCode: string,
    options: UlipFetchOptions
): Promise<Map<string, UlipFundRecord>> {
    const store = getUlipGlobalStore();
    if (!store.__ascendUlipInsurerCatalogs) {
        store.__ascendUlipInsurerCatalogs = new Map();
    }
    if (!store.__ascendUlipInsurerInFlight) {
        store.__ascendUlipInsurerInFlight = new Map();
    }

    const existing = store.__ascendUlipInsurerCatalogs.get(insurerCode);
    if (!options.forceRefresh && existing && Date.now() - existing.fetchedAt < ULIP_CATALOG_TTL_MS) {
        return existing.bySfin;
    }

    const inFlightKey = `${insurerCode}:${Boolean(options.forceRefresh)}`;
    const active = store.__ascendUlipInsurerInFlight.get(inFlightKey);
    if (active) return active;

    const fetchImpl = options.fetchFn ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
        return new Map();
    }
    const timeoutMs =
        typeof options.timeoutMs === 'number' && options.timeoutMs > 0
            ? options.timeoutMs
            : DEFAULT_ULIP_TIMEOUT_MS;
    const epoch = store.__ascendUlipCacheEpoch ?? 0;

    const promise = (async () => {
        try {
            const bySfin =
                insurerCode === '109'
                    ? await fetchAbsliCatalog(fetchImpl, timeoutMs)
                    : await fetchLifeInsuranceCouncilInsurer(insurerCode, fetchImpl, timeoutMs);

            if ((store.__ascendUlipCacheEpoch ?? 0) === epoch && bySfin.size > 0) {
                store.__ascendUlipInsurerCatalogs?.set(insurerCode, {
                    fetchedAt: Date.now(),
                    bySfin,
                });
            }
            return bySfin;
        } catch {
            return existing?.bySfin ?? new Map();
        } finally {
            store.__ascendUlipInsurerInFlight?.delete(inFlightKey);
        }
    })();

    store.__ascendUlipInsurerInFlight.set(inFlightKey, promise);
    return promise;
}

async function tryMatchYahooSymbolForUlip(
    record: UlipFundRecord,
    yahooSearchFn: NonNullable<UlipFetchOptions['yahooSearchFn']>
): Promise<string | undefined> {
    if (record.yahooSymbol) return record.yahooSymbol;

    const insurerMeta = IRDAI_INSURER_BY_CODE[record.insurerCode];
    let strippedInsurer = record.name.trim();
    if (
        insurerMeta?.insurerName &&
        strippedInsurer.toLowerCase().startsWith(insurerMeta.insurerName.toLowerCase())
    ) {
        strippedInsurer = strippedInsurer.slice(insurerMeta.insurerName.length).trim();
    }
    const cleanFundPart = strippedInsurer
        .replace(/\b(?:aditya\s+birla\s+sun\s+life|hdfc\s+life|icici\s+pru(?:dential)?\s+life|sbi\s+life)\b/gi, '')
        .replace(/\bfund\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

    const searchQuery = insurerMeta?.yahooPrefix
        ? `${insurerMeta.yahooPrefix} ${cleanFundPart}`.trim()
        : record.name;

    try {
        const candidates = await yahooSearchFn(searchQuery);
        const targetTokens = expandSearchTokens(cleanFundPart);
        const boFunds = candidates.filter(
            (c) =>
                /^0P[A-Z0-9]+\.BO$/i.test(c.symbol) &&
                (!c.quoteType || c.quoteType.toUpperCase() === 'MUTUALFUND')
        );
        if (boFunds.length === 0) return undefined;

        for (const candidate of boFunds) {
            const nameLower = candidate.name.toLowerCase();
            if (
                targetTokens.length > 0 &&
                targetTokens.every((grp) => grp.some((t) => nameLower.includes(t)))
            ) {
                return candidate.symbol.toUpperCase();
            }
        }
    } catch {
        // Best-effort dynamic lookup
    }

    return undefined;
}

/**
 * Resolves metadata, Yahoo .BO backing ticker (if indexed), and optional fallback daily NAV for a ULIP symbol.
 * Singleflight coalesced by normalized SFIN.
 */
export async function resolveUlipFundInfo(
    symbolOrSfin: string,
    options: UlipFetchOptions = {}
): Promise<UlipFundRecord | null> {
    const sfinCode = extractUlipSfinCode(symbolOrSfin);
    if (!sfinCode) return null;

    const staticRecord = KNOWN_ULIP_BY_SFIN.get(sfinCode);
    if (staticRecord?.yahooSymbol) {
        return staticRecord;
    }

    const dynamicRecord = getDynamicBySfinMap().get(sfinCode);
    if (dynamicRecord && (dynamicRecord.yahooSymbol || (!options.forceRefresh && dynamicRecord.nav))) {
        return dynamicRecord;
    }

    const store = getUlipGlobalStore();
    if (!store.__ascendUlipInFlight) {
        store.__ascendUlipInFlight = new Map();
    }
    const flightKey = `${sfinCode}:${Boolean(options.forceRefresh)}`;
    const existingFlight = store.__ascendUlipInFlight.get(flightKey);
    if (existingFlight) return existingFlight;

    const promise = (async (): Promise<UlipFundRecord | null> => {
        try {
            const insurerCode = sfinCode.slice(-3);
            const catalog = await getInsurerCatalog(insurerCode, options);
            const liveRecord = catalog.get(sfinCode) ?? staticRecord ?? null;
            if (!liveRecord) {
                return null;
            }

            if (!liveRecord.yahooSymbol && options.yahooSearchFn) {
                const matchedYahoo = await tryMatchYahooSymbolForUlip(liveRecord, options.yahooSearchFn);
                if (matchedYahoo) {
                    liveRecord.yahooSymbol = matchedYahoo;
                }
            }

            return saveDynamicUlipRecord(liveRecord);
        } finally {
            store.__ascendUlipInFlight?.delete(flightKey);
        }
    })();

    store.__ascendUlipInFlight.set(flightKey, promise);
    return promise;
}
