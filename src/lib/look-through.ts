/**
 * Look-Through Allocation Engine
 * Decomposes ETF/Fund sector and geographic weightings alongside direct stock holdings
 * to provide a unified "Portfolio X-Ray" view.
 */

export interface LookThroughConstituent {
    symbol: string;
    name?: string;
    type?: string;
    value: number; // Value in target/base currency
    currency?: string;
    sector?: string | null;
    country?: string | null;
    sectorAllocations?: Array<{ [key: string]: number }> | null;
    countryAllocations?: Array<{ [key: string]: number }> | null;
}

export interface SectorContributor {
    symbol: string;
    name: string;
    allocatedValue: number;
    holdingValue: number;
    weightInHolding: number;
    weightInSector: number;
    isLookThrough: boolean;
}

export interface SectorBreakdown {
    name: string;
    value: number;
    percentage: number;
    contributors: SectorContributor[];
}

export interface CountryContributor {
    symbol: string;
    name: string;
    allocatedValue: number;
    holdingValue: number;
    weightInHolding: number;
    weightInSector: number;
    isLookThrough: boolean;
}

export interface CountryBreakdown {
    name: string;
    value: number;
    percentage: number;
    contributors: CountryContributor[];
}

export interface LookThroughResult {
    bySector: { name: string; value: number }[];
    byCountry: { name: string; value: number }[];
    sectorDetails: SectorBreakdown[];
    countryDetails: CountryBreakdown[];
    totalValue: number;
}

const SECTOR_NAME_MAP: Record<string, string> = {
    technology: 'Technology',
    information_technology: 'Technology',
    tech: 'Technology',
    financial_services: 'Financial Services',
    financials: 'Financial Services',
    financial: 'Financial Services',
    healthcare: 'Healthcare',
    health_care: 'Healthcare',
    consumer_cyclical: 'Consumer Cyclical',
    consumer_discretionary: 'Consumer Cyclical',
    consumer_services: 'Consumer Cyclical',
    communication_services: 'Communication Services',
    communication: 'Communication Services',
    telecommunications: 'Communication Services',
    telecommunication_services: 'Communication Services',
    telecom_services: 'Communication Services',
    industrials: 'Industrials',
    industrial: 'Industrials',
    industrial_goods: 'Industrials',
    industrial_services: 'Industrials',
    consumer_defensive: 'Consumer Defensive',
    consumer_staples: 'Consumer Defensive',
    consumer_goods: 'Consumer Defensive',
    consumer_non_cyclical: 'Consumer Defensive',
    energy: 'Energy',
    'oil_&_gas': 'Energy',
    oil_and_gas: 'Energy',
    basic_materials: 'Basic Materials',
    materials: 'Basic Materials',
    realestate: 'Real Estate',
    real_estate: 'Real Estate',
    utilities: 'Utilities',
    utility: 'Utilities',
};

const ISO2_COUNTRY_NAMES: Record<string, string> = {
    ae: 'United Arab Emirates',
    am: 'Armenia',
    ao: 'Angola',
    ar: 'Argentina',
    at: 'Austria',
    au: 'Australia',
    az: 'Azerbaijan',
    bb: 'Barbados',
    be: 'Belgium',
    bg: 'Bulgaria',
    bh: 'Bahrain',
    bj: 'Benin',
    br: 'Brazil',
    ca: 'Canada',
    cd: 'Democratic Republic of the Congo',
    cg: 'Congo',
    ch: 'Switzerland',
    ci: 'Ivory Coast',
    cl: 'Chile',
    cm: 'Cameroon',
    cn: 'China',
    co: 'Colombia',
    cr: 'Costa Rica',
    cy: 'Cyprus',
    cz: 'Czech Republic',
    de: 'Germany',
    dk: 'Denmark',
    do: 'Dominican Republic',
    ec: 'Ecuador',
    ee: 'Estonia',
    eg: 'Egypt',
    es: 'Spain',
    fi: 'Finland',
    fo: 'Faroe Islands',
    fr: 'France',
    ga: 'Gabon',
    gb: 'United Kingdom',
    gh: 'Ghana',
    gr: 'Greece',
    gt: 'Guatemala',
    hk: 'Hong Kong',
    hu: 'Hungary',
    id: 'Indonesia',
    ie: 'Ireland',
    il: 'Israel',
    in: 'India',
    iq: 'Iraq',
    is: 'Iceland',
    it: 'Italy',
    jm: 'Jamaica',
    jp: 'Japan',
    ke: 'Kenya',
    kh: 'Cambodia',
    kr: 'South Korea',
    kw: 'Kuwait',
    kz: 'Kazakhstan',
    li: 'Liechtenstein',
    lk: 'Sri Lanka',
    lt: 'Lithuania',
    lu: 'Luxembourg',
    lv: 'Latvia',
    ma: 'Morocco',
    mc: 'Monaco',
    mn: 'Mongolia',
    mo: 'Macau',
    mt: 'Malta',
    mu: 'Mauritius',
    mx: 'Mexico',
    my: 'Malaysia',
    ng: 'Nigeria',
    nl: 'Netherlands',
    no: 'Norway',
    nz: 'New Zealand',
    om: 'Oman',
    pa: 'Panama',
    pe: 'Peru',
    ph: 'Philippines',
    pk: 'Pakistan',
    pl: 'Poland',
    pr: 'Puerto Rico',
    pt: 'Portugal',
    py: 'Paraguay',
    qa: 'Qatar',
    ro: 'Romania',
    rs: 'Serbia',
    ru: 'Russia',
    sa: 'Saudi Arabia',
    se: 'Sweden',
    sg: 'Singapore',
    si: 'Slovenia',
    sk: 'Slovakia',
    sn: 'Senegal',
    sv: 'El Salvador',
    tg: 'Togo',
    th: 'Thailand',
    tr: 'Turkey',
    tt: 'Trinidad and Tobago',
    tw: 'Taiwan',
    ua: 'Ukraine',
    us: 'United States',
    uy: 'Uruguay',
    uz: 'Uzbekistan',
    vn: 'Vietnam',
    za: 'South Africa',
    zm: 'Zambia',
    zw: 'Zimbabwe',
};

// # Reason: Maps sovereign ISO 3166-1 alpha-3 codes to ISO2_COUNTRY_NAMES keys; intentionally excludes
// offshore domiciles (BMU, CYM, JEY, MHL, VGB, GGY, IMN) and supranational/unknown codes (XSN, ZZZ, EUU).
const ISO3_TO_ISO2_COUNTRY: Record<string, string> = {
    ago: 'ao',
    are: 'ae',
    arg: 'ar',
    arm: 'am',
    aus: 'au',
    aut: 'at',
    aze: 'az',
    bel: 'be',
    ben: 'bj',
    bgr: 'bg',
    bhr: 'bh',
    bra: 'br',
    brb: 'bb',
    can: 'ca',
    che: 'ch',
    chl: 'cl',
    chn: 'cn',
    civ: 'ci',
    cmr: 'cm',
    cod: 'cd',
    cog: 'cg',
    col: 'co',
    cri: 'cr',
    cyp: 'cy',
    cze: 'cz',
    deu: 'de',
    dnk: 'dk',
    dom: 'do',
    ecu: 'ec',
    egy: 'eg',
    esp: 'es',
    est: 'ee',
    fin: 'fi',
    fra: 'fr',
    fro: 'fo',
    gab: 'ga',
    gbr: 'gb',
    gha: 'gh',
    grc: 'gr',
    gtm: 'gt',
    hkg: 'hk',
    hun: 'hu',
    idn: 'id',
    ind: 'in',
    irl: 'ie',
    irq: 'iq',
    isl: 'is',
    isr: 'il',
    ita: 'it',
    jam: 'jm',
    jpn: 'jp',
    kaz: 'kz',
    ken: 'ke',
    khm: 'kh',
    kor: 'kr',
    kwt: 'kw',
    lie: 'li',
    lka: 'lk',
    ltu: 'lt',
    lux: 'lu',
    lva: 'lv',
    mac: 'mo',
    mar: 'ma',
    mco: 'mc',
    mex: 'mx',
    mlt: 'mt',
    mng: 'mn',
    mus: 'mu',
    mys: 'my',
    nga: 'ng',
    nld: 'nl',
    nor: 'no',
    nzl: 'nz',
    omn: 'om',
    pak: 'pk',
    pan: 'pa',
    per: 'pe',
    phl: 'ph',
    pol: 'pl',
    pri: 'pr',
    prt: 'pt',
    pry: 'py',
    qat: 'qa',
    rou: 'ro',
    rus: 'ru',
    sau: 'sa',
    sen: 'sn',
    sgp: 'sg',
    slv: 'sv',
    srb: 'rs',
    svk: 'sk',
    svn: 'si',
    swe: 'se',
    tgo: 'tg',
    tha: 'th',
    tto: 'tt',
    tur: 'tr',
    twn: 'tw',
    ukr: 'ua',
    ury: 'uy',
    usa: 'us',
    uzb: 'uz',
    vnm: 'vn',
    zaf: 'za',
    zmb: 'zm',
    zwe: 'zw',
};

const COUNTRY_NAME_MAP: Record<string, string> = {
    ...ISO2_COUNTRY_NAMES,
    usa: 'United States',
    united_states: 'United States',
    united_states_of_america: 'United States',
    can: 'Canada',
    canada: 'Canada',
    uk: 'United Kingdom',
    united_kingdom: 'United Kingdom',
    united_kingdom_of_great_britain_and_northern_ireland: 'United Kingdom',
    great_britain: 'United Kingdom',
    ind: 'India',
    india: 'India',
    japan: 'Japan',
    germany: 'Germany',
    switzerland: 'Switzerland',
    france: 'France',
    china: 'China',
    "people's_republic_of_china": 'China',
    peoples_republic_of_china: 'China',
    australia: 'Australia',
    netherlands: 'Netherlands',
    south_korea: 'South Korea',
    korea_south: 'South Korea',
    'korea_(south)': 'South Korea',
    republic_of_korea: 'South Korea',
    korea: 'South Korea',
    taiwan: 'Taiwan',
    taiwan_province_of_china: 'Taiwan',
    'taiwan,_province_of_china': 'Taiwan',
    brazil: 'Brazil',
    russia: 'Russia',
    russian_federation: 'Russia',
    hong_kong: 'Hong Kong',
    hong_kong_sar: 'Hong Kong',
    hong_kong_sar_china: 'Hong Kong',
    sweden: 'Sweden',
    spain: 'Spain',
    italy: 'Italy',
    denmark: 'Denmark',
    singapore: 'Singapore',
    ireland: 'Ireland',
    mexico: 'Mexico',
    south_africa: 'South Africa',
    turkey: 'Turkey',
    turkiye: 'Turkey',
    saudi_arabia: 'Saudi Arabia',
    indonesia: 'Indonesia',
    uae: 'United Arab Emirates',
    united_arab_emirates: 'United Arab Emirates',
    czechia: 'Czech Republic',
    czech_republic: 'Czech Republic',
    norway: 'Norway',
    finland: 'Finland',
    belgium: 'Belgium',
    austria: 'Austria',
    israel: 'Israel',
    new_zealand: 'New Zealand',
    portugal: 'Portugal',
    poland: 'Poland',
    greece: 'Greece',
    thailand: 'Thailand',
    malaysia: 'Malaysia',
    philippines: 'Philippines',
    chile: 'Chile',
    colombia: 'Colombia',
    peru: 'Peru',
    hungary: 'Hungary',
    egypt: 'Egypt',
    qatar: 'Qatar',
    kuwait: 'Kuwait',
    luxembourg: 'Luxembourg',
    argentina: 'Argentina',
    vietnam: 'Vietnam',
    viet_nam: 'Vietnam',
};

function lookupOwnRecord(map: Record<string, string>, key: string): string | undefined {
    return Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * Normalizes Yahoo Finance snake_case or raw sector names into standard GICS title-case.
 */
export function normalizeSectorName(rawSector?: string | null): string {
    if (!rawSector || !rawSector.trim()) return 'Other / Unclassified';
    const cleaned = rawSector.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const mapped = lookupOwnRecord(SECTOR_NAME_MAP, cleaned);
    if (mapped) {
        return mapped;
    }
    // Title case fallback
    return rawSector
        .replace(/_/g, ' ')
        .split(' ')
        .map(w => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''))
        .filter(Boolean)
        .join(' ');
}

/**
 * Resolves a strict ISO 3166-1 alpha-2 country code (e.g. ISIN prefix or Bloomberg ISO2)
 * into a canonical country name, returning null for offshore domiciles (KY, BM) or
 * non-geographic issuing codes (XS, EU, ZZ).
 */
export function resolveIso2CountryName(code?: string | null): string | null {
    if (!code) return null;
    const cleaned = code.trim().toLowerCase();
    if (!/^[a-z]{2}$/.test(cleaned)) return null;
    return lookupOwnRecord(ISO2_COUNTRY_NAMES, cleaned) ?? null;
}

/**
 * Resolves a strict ISO 3166-1 alpha-3 country code (e.g. from issuer CSVs or holdings feeds)
 * into a canonical country name, returning null for offshore domiciles (BMU, CYM, JEY) or
 * supranational/unknown codes (XSN, EUU, ZZZ).
 */
export function resolveIso3CountryName(code?: string | null): string | null {
    if (!code) return null;
    const cleaned = code.trim().toLowerCase();
    if (!/^[a-z]{3}$/.test(cleaned)) return null;
    const iso2 = lookupOwnRecord(ISO3_TO_ISO2_COUNTRY, cleaned);
    return iso2 ? resolveIso2CountryName(iso2) : null;
}

/**
 * Normalizes country strings or codes into standard country names.
 */
export function normalizeCountryName(rawCountry?: string | null): string {
    if (!rawCountry || !rawCountry.trim()) return 'Unspecified';
    const cleaned = rawCountry.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const mapped = lookupOwnRecord(COUNTRY_NAME_MAP, cleaned);
    if (mapped) {
        return mapped;
    }
    return rawCountry.trim();
}

const CURRENCY_COUNTRY_MAP: Record<string, string> = {
    USD: 'United States',
    CAD: 'Canada',
    INR: 'India',
    EUR: 'Europe',
    GBP: 'United Kingdom'
};

const FUND_LIKE_CONSTITUENT_TYPES = new Set(['ETF', 'MUTUALFUND', 'FUND']);

const FUND_NAME_HINT_PATTERN = /\b(etf|index\s+fund|mutual\s+fund|exchange[- ]traded\s+fund)\b/i;

const NON_GEOGRAPHIC_FUND_PATTERN =
    /\b(bitcoin|ether|ethereum|crypto|blockchain|digital\s+asset|bullion|physical\s+(?:gold|silver)|gold\s+trust|silver\s+trust|commodit(?:y|ies)|crude\s+oil|natural\s+gas|money\s+market|cash\s+management|high\s+interest\s+savings|hisa|ultra[- ]?short\s+cash|currency\s+etf|dollar\s+currency)\b/i;

const CASH_EQUIVALENT_FUND_PATTERN =
    /\b(money\s+market|cash\s+management|high\s+interest\s+savings|hisa|ultra[- ]?short\s+cash|t-?bill|treasury\s+bill|currency\s+etf|dollar\s+currency)\b/i;

// # Reason: Exclude global, regional, ex-country, and multi-market funds before attempting
// single-country inference so funds like "FTSE Global All Cap ex Canada" or "MSCI EAFE" never
// falsely resolve to a single country. Negative lookbehind protects "South Africa".
const MULTI_COUNTRY_OR_REGIONAL_FUND_PATTERN =
    /\b(global|world|all[- ]world|international|intl|eafe|emerging\s+markets?|developed\s+markets?|all[- ]country|acwi|foreign|overseas|north\s+america|north\s+american|europe|european|eurozone|euro\s+stoxx|asia|asian|pacific|latin\s+america|middle\s+east|nordic|brics|g7|oecd|greater\s+china)\b|\bex[- ]+(?:u\.?s\.?a?\.?|united\s+states|canada|canadian|north\s+america|japan|china|u\.?k\.?)\b|(?<!south\s+)\bafrica\b/i;

// # Reason: Portfolio allocation phrases ("All-Equity", "Asset Allocation", "Balanced Growth")
// indicate multi-region FOFs like CAGE.TO / VEQT.TO / TEQT.TO when no single target country is named.
const MULTI_ASSET_ALLOCATION_FUND_PATTERN =
    /\b(all[- ]equity|all[- ]eqty|asset\s+alloc(?:ation)?|asset\s+all)\b/i;

const SINGLE_COUNTRY_FUND_PATTERNS: Array<{ country: string; pattern: RegExp }> = [
    {
        country: 'United States',
        pattern:
            /(?<![a-z0-9])(?:u\.s\.a?\.?|usa|us)(?![a-z0-9])|\b(?:united\s+states|american)\b|\bs&p\s*(?:500|400|600|100|1500|midcap\s*400|smallcap\s*600|total\s+market)\b|\bnasdaq(?:[-\s]*100)?\b|\brussell\s*(?:1000|2000|3000)\b|\bdow\s+jones\s+(?:industrial|u\.?s\.?)\b|\b(?:crsp\s+u\.?s\.?|msci\s+usa|ftse\s+usa|solactive\s+us)\b/i,
    },
    {
        country: 'Canada',
        pattern: /\b(?:canada|canadian)\b|\bs&p\s*\/\s*tsx\b|\btsx\s*(?:60|composite|capped|dividend|banks?)\b/i,
    },
    {
        country: 'United Kingdom',
        pattern: /(?<![a-z0-9])(?:u\.k\.?|uk)(?![a-z0-9])|\b(?:united\s+kingdom|british|ftse\s*(?:100|250|350|uk))\b/i,
    },
    {
        country: 'Japan',
        pattern: /\b(?:japan|japanese|nikkei\s*225|topix)\b/i,
    },
    {
        country: 'China',
        pattern: /\b(?:china|chinese|csi\s*300|hang\s+seng\s+china|ftse\s+china|msci\s+china)\b/i,
    },
    {
        country: 'India',
        pattern: /\b(?:india|indian|nifty\s*50|sensex|msci\s+india)\b/i,
    },
    {
        country: 'Germany',
        pattern: /\b(?:germany|german|dax)\b/i,
    },
    {
        country: 'France',
        pattern: /\b(?:france|french|cac\s*40)\b/i,
    },
    {
        country: 'Switzerland',
        pattern: /\b(?:switzerland|swiss)\b/i,
    },
    {
        country: 'Australia',
        pattern: /\b(?:australia|australian|asx\s*200)\b/i,
    },
    {
        country: 'South Korea',
        pattern: /\b(?:south\s+korea|korea|korean|kospi)\b/i,
    },
    {
        country: 'Taiwan',
        pattern: /\b(?:taiwan|taiwanese)\b/i,
    },
    {
        country: 'Brazil',
        pattern: /\b(?:brazil|brazilian)\b/i,
    },
    {
        country: 'Mexico',
        pattern: /\b(?:mexico|mexican)\b/i,
    },
    {
        country: 'Hong Kong',
        pattern: /\bhong\s+kong\b|\bhang\s+seng\b(?!\s+china)/i,
    },
    {
        country: 'Singapore',
        pattern: /\bsingapore\b/i,
    },
    {
        country: 'Italy',
        pattern: /\b(?:italy|italian)\b/i,
    },
    {
        country: 'Spain',
        pattern: /\b(?:spain|spanish)\b/i,
    },
    {
        country: 'Netherlands',
        pattern: /\b(?:netherlands|dutch)\b/i,
    },
    {
        country: 'Sweden',
        pattern: /\b(?:sweden|swedish)\b/i,
    },
    {
        country: 'Israel',
        pattern: /\b(?:israel|israeli)\b/i,
    },
    {
        country: 'Ireland',
        pattern: /\b(?:ireland|irish)\b/i,
    },
    {
        country: 'Vietnam',
        pattern: /\b(?:vietnam|vietnamese)\b/i,
    },
    {
        country: 'Saudi Arabia',
        pattern: /\b(?:saudi\s+arabia|saudi)\b/i,
    },
    {
        country: 'South Africa',
        pattern: /\b(?:south\s+africa|south\s+african)\b/i,
    },
    {
        country: 'Turkey',
        pattern: /\b(?:turkey|turkiye|turkish)\b/i,
    },
    {
        country: 'Indonesia',
        pattern: /\b(?:indonesia|indonesian)\b/i,
    },
    {
        country: 'Malaysia',
        pattern: /\b(?:malaysia|malaysian)\b/i,
    },
    {
        country: 'Thailand',
        pattern: /\b(?:thailand|thai)\b/i,
    },
    {
        country: 'Philippines',
        pattern: /\b(?:philippines|philippine)\b/i,
    },
    {
        country: 'Poland',
        pattern: /\b(?:poland|polish)\b/i,
    },
    {
        country: 'Chile',
        pattern: /\b(?:chile|chilean)\b/i,
    },
    {
        country: 'Peru',
        pattern: /\b(?:peru|peruvian)\b/i,
    },
    {
        country: 'Colombia',
        pattern: /\b(?:colombia|colombian)\b/i,
    },
    {
        country: 'Argentina',
        pattern: /\b(?:argentina|argentine)\b/i,
    },
    {
        country: 'Greece',
        pattern: /\b(?:greece|greek)\b/i,
    },
    {
        country: 'Norway',
        pattern: /\b(?:norway|norwegian)\b/i,
    },
    {
        country: 'Denmark',
        pattern: /\b(?:denmark|danish)\b/i,
    },
    {
        country: 'Finland',
        pattern: /\b(?:finland|finnish)\b/i,
    },
    {
        country: 'Belgium',
        pattern: /\b(?:belgium|belgian)\b/i,
    },
    {
        country: 'Austria',
        pattern: /\b(?:austria|austrian)\b/i,
    },
    {
        country: 'New Zealand',
        pattern: /\bnew\s+zealand\b/i,
    },
    {
        country: 'Portugal',
        pattern: /\b(?:portugal|portuguese)\b/i,
    },
    {
        country: 'Qatar',
        pattern: /\b(?:qatar|qatari)\b/i,
    },
    {
        country: 'United Arab Emirates',
        pattern: /(?<![a-z0-9])(?:u\.a\.e\.?|uae)(?![a-z0-9])|\b(?:united\s+arab\s+emirates|emirati)\b/i,
    },
];

function stripCurrencyAndIssuerCountryNoise(rawName: string): string {
    return rawName
        // Strip issuer brand names containing sovereign words (e.g. "Canada Life U.S. All Cap Equity ETF")
        .replace(/\bcanada\s+life\b/gi, ' ')
        // Strip currency hedging & listing-currency descriptors so "Hedged to Canadian Dollar" or
        // "US Dollar Units" on a foreign fund never collides with the fund's target investment market.
        .replace(/\(\s*(?:cad|usd|eur|gbp|chf|jpy)[-\s]*(?:hedged|unhedged)?\s*\)/gi, ' ')
        .replace(/\b(?:cad|usd|eur|gbp|chf|jpy)[-\s]+(?:hedged|unhedged|units?|series|class)\b/gi, ' ')
        .replace(/\bhedged\s+to\s+(?:cad|usd|eur|gbp|canadian\s+dollars?|u\.?s\.?\s+dollars?|us\s+dollars?)\b/gi, ' ')
        .replace(/\b(?:canadian|u\.?s\.?|us)\s+dollar(?:\s+(?:units?|hedged|unhedged|class|series))?\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function classifyFundNameGeography(rawName?: string | null): {
    singleCountry: string | null;
    isMultiCountry: boolean;
} {
    if (!rawName || !rawName.trim()) {
        return { singleCountry: null, isMultiCountry: false };
    }
    const stripped = stripCurrencyAndIssuerCountryNoise(rawName);
    if (!stripped || NON_GEOGRAPHIC_FUND_PATTERN.test(stripped)) {
        return { singleCountry: null, isMultiCountry: false };
    }

    // Strip issuer brand names containing "Global" (e.g. "Global X S&P 500 Corporate Class ETF"
    // or "Counterpoint Global CIBC U.S. Large Cap Growth ETF") before checking the multi-country guard.
    const withoutGlobalBrand = stripped
        .replace(/\b(?:global\s+x|counterpoint\s+global)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!withoutGlobalBrand) {
        return { singleCountry: null, isMultiCountry: false };
    }

    if (MULTI_COUNTRY_OR_REGIONAL_FUND_PATTERN.test(withoutGlobalBrand)) {
        return { singleCountry: null, isMultiCountry: true };
    }

    const matchedCountries = new Set<string>();
    for (const { country, pattern } of SINGLE_COUNTRY_FUND_PATTERNS) {
        if (pattern.test(withoutGlobalBrand)) {
            matchedCountries.add(country);
            if (matchedCountries.size > 1) {
                return { singleCountry: null, isMultiCountry: true };
            }
        }
    }

    if (matchedCountries.size === 1) {
        return { singleCountry: Array.from(matchedCountries)[0], isMultiCountry: false };
    }

    return {
        singleCountry: null,
        isMultiCountry: MULTI_ASSET_ALLOCATION_FUND_PATTERN.test(withoutGlobalBrand),
    };
}

/**
 * Infers a canonical sovereign country name when an ETF/fund name unambiguously targets
 * a single-country market (e.g. "Avantis CIBC U.S. All-Cap Equity ETF" -> "United States",
 * "Global X S&P 500 Corporate Class ETF" -> "United States", "TD Canadian Bank Dividend Index ETF" -> "Canada").
 * Returns null for global, international, regional, ex-country, multi-country, or non-geographic funds.
 */
export function inferSingleCountryFromFundName(rawName?: string | null): string | null {
    return classifyFundNameGeography(rawName).singleCountry;
}

interface DimensionContribution {
    category: string;
    allocatedValue: number;
    weightInHolding: number;
    isLookThrough: boolean;
}

interface InternalContributor {
    symbol: string;
    name: string;
    allocatedValue: number;
    holdingValue: number;
    weightInHolding: number;
    isLookThrough: boolean;
}

type DimensionMap = Map<string, {
    value: number;
    contributors: Map<string, InternalContributor>;
}>;

function decomposeDimension(
    value: number,
    allocations: Array<{ [key: string]: number }> | null | undefined,
    directLabel: string | null | undefined,
    normalize: (raw?: string | null) => string,
    residualLabel: string,
    getFallbackLabel: () => string
): DimensionContribution[] {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.01) return [];
    const results: DimensionContribution[] = [];

    if (allocations && Array.isArray(allocations) && allocations.length > 0) {
        const rawEntries: { category: string; weight: number }[] = [];
        let rawSum = 0;

        for (const obj of allocations) {
            if (!obj || typeof obj !== 'object') continue;
            for (const [key, fraction] of Object.entries(obj)) {
                const numFraction = typeof fraction === 'number' ? fraction : Number(fraction);
                if (Number.isFinite(numFraction) && numFraction > 0) {
                    rawEntries.push({ category: normalize(key), weight: numFraction });
                    rawSum += numFraction;
                }
            }
        }

        if (rawEntries.length > 0 && rawSum > 0) {
            // # Reason: Normalize 0..100 percentage inputs (sum > 1.5) to fractions, and renormalize
            // minor rounding drift in [0.99, 1.01] or >1.0 sums so total allocated value stays exact.
            const scaleToFraction = rawSum > 1.5 ? 100 : 1;
            const fractionalSum = rawSum / scaleToFraction;
            const normDivisor = fractionalSum >= 0.99 ? fractionalSum : 1;

            let allocatedWeightSum = 0;
            for (const entry of rawEntries) {
                const numFraction = (entry.weight / scaleToFraction) / normDivisor;
                const allocatedVal = Math.round(value * numFraction * 100) / 100;
                allocatedWeightSum += numFraction;
                if (allocatedVal >= 0.01) {
                    results.push({
                        category: entry.category,
                        allocatedValue: allocatedVal,
                        weightInHolding: numFraction,
                        isLookThrough: true
                    });
                }
            }

            if (fractionalSum < 0.99 && allocatedWeightSum < 1.0) {
                const remainingFraction = Math.max(0, 1.0 - allocatedWeightSum);
                const remainingValue = Math.round(value * remainingFraction * 100) / 100;
                if (remainingValue >= 0.01) {
                    results.push({
                        category: residualLabel,
                        allocatedValue: remainingValue,
                        weightInHolding: remainingFraction,
                        isLookThrough: true
                    });
                }
            }

            if (results.length > 0) {
                return results;
            }
        }
    }

    if (directLabel && directLabel.trim()) {
        results.push({
            category: normalize(directLabel),
            allocatedValue: value,
            weightInHolding: 1.0,
            isLookThrough: false
        });
        return results;
    }

    results.push({
        category: getFallbackLabel(),
        allocatedValue: value,
        weightInHolding: 1.0,
        isLookThrough: false
    });
    return results;
}

function getConstituentSectorContributions(c: LookThroughConstituent): DimensionContribution[] {
    if (!c) return [];
    return decomposeDimension(
        c.value,
        c.sectorAllocations,
        c.sector,
        normalizeSectorName,
        'Cash & Reserves',
        () => {
            const upperType = c.type?.toUpperCase() || '';
            if (upperType === 'CRYPTO') return 'Crypto / Digital Assets';
            if (upperType === 'CASH') return 'Cash & Equivalents';
            return 'Other / Unclassified';
        }
    );
}

function getConstituentCountryContributions(c: LookThroughConstituent): DimensionContribution[] {
    if (!c) return [];
    return decomposeDimension(
        c.value,
        c.countryAllocations,
        c.country,
        normalizeCountryName,
        'Global / Other',
        () => {
            const upperType = c.type?.toUpperCase() || '';
            if (upperType === 'CRYPTO') return 'Global / Decentralized';

            const isFundLike =
                FUND_LIKE_CONSTITUENT_TYPES.has(upperType) ||
                Boolean(c.name && FUND_NAME_HINT_PATTERN.test(c.name));

            if (isFundLike) {
                // # Reason: Never default an ETF/fund with missing country allocations to its
                // listing currency's home country (e.g. CAD -> Canada for CAUS.TO or HXS.TO).
                // First infer single-country target markets from the fund name, classify
                // multi-country funds as Global / Other, and only allow currency fallback for
                // domestic cash/money-market/T-bill funds.
                const { singleCountry, isMultiCountry } = classifyFundNameGeography(c.name);
                if (singleCountry) {
                    return singleCountry;
                }
                if (isMultiCountry) {
                    return 'Global / Other';
                }
                const currencyCountry = c.currency
                    ? lookupOwnRecord(CURRENCY_COUNTRY_MAP, c.currency)
                    : undefined;
                if (c.name && CASH_EQUIVALENT_FUND_PATTERN.test(c.name) && currencyCountry) {
                    return currencyCountry;
                }
                return 'Unspecified';
            }

            const currencyCountry = c.currency
                ? lookupOwnRecord(CURRENCY_COUNTRY_MAP, c.currency)
                : undefined;
            if (currencyCountry) {
                return currencyCountry;
            }
            return 'Unspecified';
        }
    );
}

function recordContribution(targetMap: DimensionMap, c: LookThroughConstituent, contrib: DimensionContribution) {
    if (contrib.allocatedValue < 0.01) return;
    let entry = targetMap.get(contrib.category);
    if (!entry) {
        entry = { value: 0, contributors: new Map() };
        targetMap.set(contrib.category, entry);
    }
    entry.value += contrib.allocatedValue;

    const existing = entry.contributors.get(c.symbol);
    if (existing) {
        existing.allocatedValue += contrib.allocatedValue;
        existing.weightInHolding += contrib.weightInHolding;
    } else {
        entry.contributors.set(c.symbol, {
            symbol: c.symbol,
            name: c.name || c.symbol,
            allocatedValue: contrib.allocatedValue,
            holdingValue: c.value,
            weightInHolding: contrib.weightInHolding,
            isLookThrough: contrib.isLookThrough
        });
    }
}

function buildBreakdownDetails(targetMap: DimensionMap, totalValue: number): SectorBreakdown[] {
    return Array.from(targetMap.entries())
        .map(([name, data]) => {
            const contributors = Array.from(data.contributors.values())
                .map(contrib => ({
                    ...contrib,
                    weightInSector: data.value > 0 ? (contrib.allocatedValue / data.value) * 100 : 0
                }))
                .sort((a, b) => b.allocatedValue - a.allocatedValue);

            return {
                name,
                value: data.value,
                percentage: totalValue > 0 ? (data.value / totalValue) * 100 : 0,
                contributors
            };
        })
        .sort((a, b) => b.value - a.value);
}

/**
 * Calculates look-through sector and country allocations across a collection of portfolio constituents.
 */
export function calculateLookThrough(constituents: LookThroughConstituent[]): LookThroughResult {
    const activeConstituents = constituents.filter(c => c && typeof c.value === 'number' && c.value >= 0.01);
    const totalValue = activeConstituents.reduce((sum, c) => sum + c.value, 0);

    const sectorMap: DimensionMap = new Map();
    const countryMap: DimensionMap = new Map();

    for (const c of activeConstituents) {
        for (const contrib of getConstituentSectorContributions(c)) {
            recordContribution(sectorMap, c, contrib);
        }
        for (const contrib of getConstituentCountryContributions(c)) {
            recordContribution(countryMap, c, contrib);
        }
    }

    const sectorDetails: SectorBreakdown[] = buildBreakdownDetails(sectorMap, totalValue);
    const countryDetails: CountryBreakdown[] = buildBreakdownDetails(countryMap, totalValue);

    const bySector = sectorDetails.map(s => ({ name: s.name, value: s.value }));
    const byCountry = countryDetails.map(c => ({ name: c.name, value: c.value }));

    return {
        bySector,
        byCountry,
        sectorDetails,
        countryDetails,
        totalValue
    };
}

/**
 * Checks whether a constituent has direct or look-through exposure to a given sector.
 */
export function constituentHasSectorExposure(constituent: LookThroughConstituent, targetSector: string): boolean {
    if (!targetSector) return true;
    return getConstituentSectorContributions(constituent).some(item => item.category === targetSector);
}

/**
 * Checks whether a constituent has direct or look-through exposure to a given country.
 */
export function constituentHasCountryExposure(constituent: LookThroughConstituent, targetCountry: string): boolean {
    if (!targetCountry) return true;
    return getConstituentCountryContributions(constituent).some(item => item.category === targetCountry);
}
