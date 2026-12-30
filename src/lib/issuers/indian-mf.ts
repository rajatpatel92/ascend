import {
    normalizeSectorName,
    resolveIso2CountryName,
} from '../look-through.ts';
import {
    mergeAndCapHoldings,
    roundHoldingWeight,
} from './holdings.ts';
import {
    MAX_UNDERLYING_HOLDINGS,
    type AllocationWeightEntry,
    type IssuerAllocationResult,
    type UnderlyingHoldingEntry,
} from './types.ts';
import type { XlsxWorkbook } from './xlsx.ts';

export interface RawIndianMfHolding {
    name: string;
    isin?: string;
    industryOrRating?: string;
    rawWeight: number;
    assetClass: 'EQUITY' | 'BOND';
}

const CANONICAL_ASCEND_SECTORS = new Set<string>([
    'Technology',
    'Financial Services',
    'Healthcare',
    'Consumer Cyclical',
    'Communication Services',
    'Industrials',
    'Consumer Defensive',
    'Energy',
    'Basic Materials',
    'Real Estate',
    'Utilities',
]);

// # Reason: Debt rows in SEBI portfolio disclosures place credit ratings (e.g., CRISIL AAA,
// [ICRA]AA+, IND A1+, SOV, Unrated) in the "Industry / Rating" column; reject them before
// industry lookup so bond ratings never leak into equity sector allocations.
const CREDIT_RATING_PATTERN =
    /^(?:\[?(?:crisil|icra|care|fitch|brickwork|bwr|acuite|ivr|sov|sovereign|unrated)(?:$|[\s\](\/-])|ind(?:$|[\s\](\/-])|(?:aaa|aa[+-]?|a[123][+-]?|a[+-]|a|bbb[+-]?|bb[+-]?|b[+-]|f1\+?|[bcd])(?:$|[\s(\/-]))/i;

function normalizeIndustryLookupKey(raw: string): string {
    return raw
        .toLowerCase()
        .replace(/&amp;/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

const AMFI_SECTOR_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
    [
        'Financial Services',
        [
            'banks',
            'finance',
            'insurance',
            'capital markets',
            'financial technology (fintech)',
            'fintech',
            'diversified financial services',
            'financial services',
            'housing finance',
            'non banking financial company (nbfc)',
            'nbfc',
            'microfinance institutions',
            'life insurance',
            'general insurance',
            'public sector bank',
            'private sector bank',
            'asset management',
            'asset management company',
            'stockbroking & allied',
            'exchange and data platform',
            'depositories, clearing houses and other intermediaries',
            'investment company',
            'holding company',
            'other financial services',
        ],
    ],
    [
        'Technology',
        [
            'it - software',
            'it - services',
            'it - hardware',
            'computers - software',
            'software',
            'information technology',
            'technology',
            'tech',
            'it - software & services',
            'it enabled services',
            'computers - software & consulting',
            'software products',
        ],
    ],
    [
        'Energy',
        [
            'petroleum products',
            'oil',
            'gas',
            'consumable fuels',
            'oil & gas',
            'oil, gas & consumable fuels',
            'refineries & marketing',
            'oil exploration & production',
            'offshore support solution drilling',
            'coal',
            'oil equipment & services',
            'energy',
        ],
    ],
    [
        'Healthcare',
        [
            'pharmaceuticals & biotechnology',
            'pharmaceuticals',
            'biotechnology',
            'healthcare services',
            'healthcare equipment & supplies',
            'hospitals',
            'hospital',
            'healthcare',
            'health care',
            'medical equipment & supplies',
            'hospitals & diagnostic centres',
            'healthcare research, analytics & technology',
        ],
    ],
    [
        'Consumer Cyclical',
        [
            'automobiles',
            'auto components',
            'retailing',
            'consumer durables',
            'leisure services',
            'textiles & apparels',
            'textiles',
            'hotels',
            'hotels & resorts',
            'restaurants',
            'printing & publication',
            'consumer cyclical',
            'consumer discretionary',
            'consumer services',
            'passenger cars & utility vehicles',
            '2/3 wheelers',
            'auto tyres & rubber products',
            'footwear',
            'gems, jewellery and watches',
            'consumer electronics',
            'home electronics',
            'household appliances',
            'paints',
            'garments & apparels',
            'other textile products',
            'e-retail/ e-commerce',
            'e-commerce',
            'speciality retail',
            'specialty retail',
            'diversified retail',
            'department stores',
            'tour, travel related services',
            'amusement parks/ other recreation',
            'leather & leather products',
            'furniture, home furnishing',
            'plywood boards/ laminates',
            'sanitary ware',
            'plastic products - consumer',
        ],
    ],
    [
        'Consumer Defensive',
        [
            'diversified fmcg',
            'fmcg',
            'food products',
            'beverages',
            'agricultural food & other products',
            'personal products',
            'personal care',
            'cigarettes & tobacco products',
            'household products',
            'consumer defensive',
            'consumer staples',
            'consumer goods',
            'consumer non-cyclical',
            'consumer non durables',
            'consumer non-durables',
            'tea & coffee',
            'sugar',
            'edible oil',
            'dairy products',
            'packaged foods',
            'breweries & distilleries',
            'animal feed',
            'meat & poultry',
            'seafood',
        ],
    ],
    [
        'Communication Services',
        [
            'telecom - services',
            'telecom - equipment & accessories',
            'telecom - cellular & fixed line services',
            'telecom - infrastructure',
            'telecommunications',
            'telecommunication services',
            'telecom services',
            'communication services',
            'communication',
            'entertainment',
            'media',
            'media & entertainment',
            'tv broadcasting & software production',
            'film production, distribution & exhibition',
            'digital entertainment',
            'advertising & media agencies',
        ],
    ],
    [
        'Industrials',
        [
            'construction',
            'industrial products',
            'industrial manufacturing',
            'electrical equipment',
            'aerospace & defense',
            'aerospace & defence',
            'transport services',
            'transport infrastructure',
            'commercial services & supplies',
            'engineering services',
            'diversified',
            'agricultural, commercial & construction vehicles',
            'industrials',
            'industrial',
            'industrial goods',
            'industrial services',
            'capital goods',
            'civil construction',
            'engineering & construction',
            'heavy electrical equipment',
            'other electrical equipment',
            'cables - electricals',
            'compressors, pumps & diesel engines',
            'bearings',
            'castings & forgings',
            'abrasives & bearings',
            'shipping',
            'airlines',
            'airline',
            'logistics solution provider',
            'port & port services',
            'airport & airport services',
            'road transport',
            'railway wagons',
            'defence',
            'defense',
            'heavy engineering',
            'tractors',
            'commercial vehicles',
            'diversified commercial services',
            'consulting services',
            'bpo/kpo',
            'business process outsourcing',
            'plastic products - industrial',
            'invit',
            'invits',
            'infrastructure investment trust',
            'infrastructure investment trusts',
            'infrastructure investment trusts (invits)',
        ],
    ],
    [
        'Basic Materials',
        [
            'ferrous metals',
            'non - ferrous metals',
            'non-ferrous metals',
            'metals & minerals trading',
            'minerals & mining',
            'cement & cement products',
            'chemicals & petrochemicals',
            'fertilizers & agrochemicals',
            'paper, forest & jute products',
            'other construction materials',
            'basic materials',
            'materials',
            'metals',
            'steel',
            'iron & steel',
            'aluminium',
            'copper',
            'zinc',
            'precious metals',
            'mining',
            'chemicals',
            'specialty chemicals',
            'commodity chemicals',
            'petrochemicals',
            'fertilizers',
            'pesticides & agrochemicals',
            'agrochemicals',
            'cement',
            'forest products',
            'paper & paper products',
            'industrial minerals',
            'industrial gases',
            'carbon black',
            'dyes & pigments',
            'explosives',
            'electrodes & refractories',
            'granites & marbles',
            'glass - industrial',
        ],
    ],
    [
        'Utilities',
        [
            'power',
            'utilities',
            'utility',
            'gas transmission/marketing',
            'power generation',
            'power - generation',
            'power distribution',
            'power transmission',
            'power - transmission',
            'power trading',
            'integrated power utilities',
            'water supply & management',
        ],
    ],
    [
        'Real Estate',
        [
            'realty',
            'real estate',
            'realestate',
            'reit',
            'reits',
            'real estate investment trust',
            'real estate investment trusts',
            'real estate investment trusts (reits)',
            'residential, commercial projects',
            'real estate related services',
        ],
    ],
];

const AMFI_INDUSTRY_TO_SECTOR: ReadonlyMap<string, string> = (() => {
    const map = new Map<string, string>();
    for (const [sector, names] of AMFI_SECTOR_GROUPS) {
        for (const name of names) {
            map.set(normalizeIndustryLookupKey(name), sector);
        }
    }
    return map;
})();

const AMFI_INDUSTRY_PREFIX_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
    [/^banks?\b/i, 'Financial Services'],
    [/^insurance\b/i, 'Financial Services'],
    [/^capital\s+markets?\b/i, 'Financial Services'],
    [/^it\s*-\s*/i, 'Technology'],
    [/^telecom\b/i, 'Communication Services'],
    [/^pharmaceuticals?\b/i, 'Healthcare'],
    [/^healthcare\b/i, 'Healthcare'],
    [/^hospitals?\b/i, 'Healthcare'],
    [/^realty\b/i, 'Real Estate'],
    [/^real\s+estate\b/i, 'Real Estate'],
    [/\b(?:reits?|real\s+estate\s+investment\s+trusts?)\b/i, 'Real Estate'],
    [/^automobiles?\b/i, 'Consumer Cyclical'],
    [/^auto\s+components?\b/i, 'Consumer Cyclical'],
    [/^retailing\b/i, 'Consumer Cyclical'],
    [/^consumer\s+durables\b/i, 'Consumer Cyclical'],
    [/^leisure\s+services\b/i, 'Consumer Cyclical'],
    [/^textiles?\b/i, 'Consumer Cyclical'],
    [/^beverages\b/i, 'Consumer Defensive'],
    [/^food\s+products?\b/i, 'Consumer Defensive'],
    [/^diversified\s+fmcg\b/i, 'Consumer Defensive'],
    [/^power\b/i, 'Utilities'],
    [/^petroleum\s+products\b/i, 'Energy'],
    [/^oil\s*(?:&|and|,)\s*gas\b/i, 'Energy'],
    [/^ferrous\s+metals\b/i, 'Basic Materials'],
    [/^non\s*-\s*ferrous\s+metals\b/i, 'Basic Materials'],
    [/^cement\b/i, 'Basic Materials'],
    [/^chemicals?\b/i, 'Basic Materials'],
    [/^fertilizers?\b/i, 'Basic Materials'],
    [/^construction\b/i, 'Industrials'],
    [/^aerospace\b/i, 'Industrials'],
    [/^electrical\s+equipment\b/i, 'Industrials'],
    [/^industrial\s+(?:products|manufacturing)\b/i, 'Industrials'],
    [/^transport\s+(?:services|infrastructure)\b/i, 'Industrials'],
    [/\b(?:invits?|infrastructure\s+investment\s+trusts?)\b/i, 'Industrials'],
];

const FORMER_NAME_PARENS_REGEX =
    /\(\s*(?:formerly(?:\s+known\s+as)?|erstwhile(?:\s+known\s+as)?)\s*:?\s*([^)]+)\)/gi;

const MULTI_WORD_PLAN_OPTION_PATTERNS: ReadonlyArray<RegExp> = [
    /\b(?:direct|regular|institutional|retail)\s+plan\b/g,
    /\b(?:monthly|quarterly|half\s*yearly|annual|weekly|daily|fortnightly|flexi)\s+(?:idcw|dividend(?!\s+yield\b)|payout|re\s*investment|option|bonus)\b/g,
    /\b(?:idcw|dividend(?!\s+yield\b)|bonus)\s+(?:monthly|quarterly|half\s*yearly|annual|weekly|daily|fortnightly|payout|re\s*investment|option)\b/g,
];

const TRAILING_PLAN_OPTION_QUALIFIER_REGEX =
    /\s*\b(?:plan|option|growth|idcw|bonus|payout|re\s*investment|direct|regular|dividend)\b$/i;

const SCHEME_STOP_WORDS = new Set([
    'fund',
    'scheme',
    'plan',
    'mutual',
    'the',
    'of',
    'india',
    'and',
]);

const SCHEME_DIFFERENTIATOR_TOKENS = new Set([
    '50',
    '100',
    '150',
    '200',
    '250',
    '400',
    '500',
    '750',
    'next',
    'midcap',
    'smallcap',
    'large',
    'largecap',
    'flexi',
    'flexicap',
    'multi',
    'multicap',
    'mid',
    'small',
    'gilt',
    'liquid',
    'overnight',
    'arbitrage',
    'elss',
    'etf',
    'fof',
    'hybrid',
    'aggressive',
    'conservative',
    'balanced',
    'focused',
    'value',
    'contra',
    'dividend',
    'banking',
    'pharma',
    'healthcare',
    'it',
    'mnc',
    'psu',
    'bond',
    'corporate',
    'credit',
    'dynamic',
    'short',
    'medium',
    'long',
    'ultra',
    'low',
    'money',
    'market',
    'duration',
    'gold',
    'silver',
    'momentum',
    'alpha',
    'quality',
    'quant',
    'advantage',
    'savings',
    'segregated',
    'jan',
    'january',
    'feb',
    'february',
    'mar',
    'march',
    'apr',
    'april',
    'may',
    'jun',
    'june',
    'jul',
    'july',
    'aug',
    'august',
    'sep',
    'sept',
    'september',
    'oct',
    'october',
    'nov',
    'november',
    'dec',
    'december',
    'i',
    'ii',
    'iii',
    'iv',
    'v',
    'vi',
    'vii',
    'viii',
    'ix',
    'x',
    'equal',
    'weight',
    'equity',
    'debt',
    'income',
    'index',
    'series',
    'sdl',
    'target',
    'maturity',
    'interval',
    'regular',
]);

const IGNORED_SUMMARY_OR_CASH_REGEX =
    /^(?:sub[\s-]*total\b|total\b|grand[\s-]*total\b|net\s+(?:current\s+assets|receivables?|payables?|assets)\b|other\s+current\s+assets\b|treps\b|tri[-\s]*party\s+repo\b|reverse\s+repo\b|cash\b|margin\s+(?:amount|money)\b|derivatives?\b|futures?\b|options?\b|nil\b|less\s+than\b|n\/a$|na$|[-–—]+$)/i;

const HOLDING_PREFIX_REGEX = /^(?:EQ|REIT|INVIT|G-?SEC|NCD)\s*-\s*/i;
const ISIN_REGEX = /^[A-Z]{2}[A-Z0-9]{9}\d$/i;
const NUMERIC_TOKEN_REGEX = /^\d+$/;
const MIN_SCHEME_JACCARD_SIMILARITY = 0.80;

/**
 * Parses a numeric cell value from Indian MF CSV/Excel disclosures, stripping currency
 * symbols (`$`, `₹`), `%`, commas, footnote markers (`*`, `#`, `^`), and accounting
 * parentheses `(1.23) -> -1.23`.
 */
export function parseNumericCell(raw: string | number | null | undefined): number | null {
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) return null;
        return raw === 0 ? 0 : raw;
    }
    if (typeof raw !== 'string') {
        return null;
    }

    const stripped = raw.replace(/[$₹%,*#^\s]/g, '');
    if (!stripped) return null;

    let isNegative = false;
    let cleaned = stripped;
    const parenMatch = /^\((.+)\)$/.exec(stripped);
    if (parenMatch) {
        isNegative = true;
        cleaned = parenMatch[1];
    }

    if (!cleaned || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cleaned)) {
        return null;
    }

    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) {
        return null;
    }
    if (parsed === 0) {
        return 0;
    }
    return isNegative ? -Math.abs(parsed) : parsed;
}

/**
 * Maps an AMFI / SEBI industry string to one of Ascend's 11 canonical sectors,
 * rejecting bond credit ratings (e.g. `CRISIL AAA`, `A1+`, `SOV`) and unmapped labels.
 */
export function mapAmfiIndustryToSector(rawIndustry: string | null | undefined): string | undefined {
    if (typeof rawIndustry !== 'string') return undefined;

    const cleaned = rawIndustry
        .trim()
        .replace(/&amp;/gi, '&')
        .replace(/\s*[*#$^]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (!cleaned || CREDIT_RATING_PATTERN.test(cleaned)) {
        return undefined;
    }

    const key = normalizeIndustryLookupKey(cleaned);
    if (!key) {
        return undefined;
    }

    const mapped = AMFI_INDUSTRY_TO_SECTOR.get(key);
    if (mapped) {
        return mapped;
    }

    for (const [pattern, sector] of AMFI_INDUSTRY_PREFIX_PATTERNS) {
        if (pattern.test(cleaned)) {
            return sector;
        }
    }

    const fallback = normalizeSectorName(cleaned);
    return CANONICAL_ASCEND_SECTORS.has(fallback) ? fallback : undefined;
}

/**
 * Extracts a scheme's primary name along with any `(formerly known as ...)` or
 * `(erstwhile ...)` aliases present in SEBI/AMFI disclosures.
 */
export function extractIndianSchemeAliases(rawName: string): string[] {
    if (!rawName || typeof rawName !== 'string') return [];

    const normalizedSpaces = rawName.replace(/\s+/g, ' ').trim();
    if (!normalizedSpaces) return [];

    const formerAliases: string[] = [];
    const primary = normalizedSpaces
        .replace(FORMER_NAME_PARENS_REGEX, (_match, captured: string) => {
            const alias = captured.replace(/\s+/g, ' ').trim();
            if (alias) {
                formerAliases.push(alias);
            }
            return ' ';
        })
        .replace(/\s+/g, ' ')
        .replace(/(?:^|\s)-\s*$/, '')
        .trim();

    const aliases: string[] = [];
    const seen = new Set<string>();
    for (const entry of [primary, ...formerAliases]) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            aliases.push(trimmed);
        }
    }

    return aliases;
}

/**
 * Normalizes an Indian mutual fund scheme name by removing plan/option suffixes,
 * normalizing AMC shorthand (`ABSL` / `Birla Sun Life` -> `aditya birla sun life`),
 * and collapsing punctuation/whitespace.
 */
export function normalizeIndianSchemeName(rawName: string): string {
    if (!rawName || typeof rawName !== 'string') return '';

    let text = rawName
        .toLowerCase()
        .replace(FORMER_NAME_PARENS_REGEX, ' ')
        .replace(/&/g, ' and ')
        .replace(/[-_.'’‘,()[\]/]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!text) return '';

    text = text.replace(/\bsunlife\b/g, 'sun life');
    text = text.replace(/\babsl\b/g, 'aditya birla sun life');
    text = text.replace(/(?<!\baditya\s)\bbirla\s+sun\s+life\b/g, 'aditya birla sun life');

    // # Reason: Strip multi-word plan/option phrases first, then trailing qualifiers only at the
    // end so strategy names like "Regular Savings Fund", "Quarterly Interval Fund", and
    // "Monthly Income Plan" retain their strategy keywords while option suffixes are removed.
    let changed = true;
    while (changed) {
        changed = false;
        for (const pattern of MULTI_WORD_PLAN_OPTION_PATTERNS) {
            const next = text.replace(pattern, ' ').replace(/\s+/g, ' ').trim();
            if (next !== text) {
                text = next;
                changed = true;
            }
        }
    }

    while (true) {
        const next = text.replace(TRAILING_PLAN_OPTION_QUALIFIER_REGEX, '').replace(/\s+/g, ' ').trim();
        if (next === text) break;
        text = next;
    }

    return text;
}

function tokenizeSchemeForMatching(normalizedName: string): Set<string> {
    if (!normalizedName) return new Set();

    // # Reason: Collapse the 4-word ABSL brand prefix to a single token so shared AMC brand words
    // cannot artificially inflate Jaccard similarity between distinct ABSL schemes, and unify
    // common index/cap formatting differences ("Mid Cap" vs "Midcap", "Nifty200" vs "Nifty 200").
    const canonicalized = normalizedName
        .replace(/\baditya\s+birla\s+sun\s+life\b/g, '__absl__')
        .replace(/\bfunds?\s+of\s+funds?\b/g, 'fof')
        .replace(/\blargemidcap\b/g, 'large midcap')
        .replace(/\b(mid|small|large|flexi|multi)\s+cap\b/g, '$1cap')
        .replace(/([a-z])(\d)/g, '$1 $2')
        .replace(/(\d)([a-z])/g, '$1 $2');

    const tokens = new Set<string>();
    for (const token of canonicalized.split(/\s+/)) {
        if (!token || SCHEME_STOP_WORDS.has(token)) continue;
        tokens.add(token);
    }
    return tokens;
}

function isDifferentiatorToken(token: string): boolean {
    return SCHEME_DIFFERENTIATOR_TOKENS.has(token) || NUMERIC_TOKEN_REGEX.test(token);
}

function hasDifferentiatorMismatch(a: Set<string>, b: Set<string>): boolean {
    for (const token of a) {
        if (isDifferentiatorToken(token) && !b.has(token)) {
            return true;
        }
    }
    for (const token of b) {
        if (isDifferentiatorToken(token) && !a.has(token)) {
            return true;
        }
    }
    return false;
}

function computeJaccardSimilarity(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let intersection = 0;
    for (const token of a) {
        if (b.has(token)) intersection++;
    }
    const union = a.size + b.size - intersection;
    return union > 0 ? intersection / union : 0;
}

/**
 * Matches a target AMFI scheme name against AMC disclosure candidates using exact normalized
 * alias matching first, followed by token Jaccard similarity (>= 0.80) with strict
 * differentiator-token guardrails.
 */
export function matchIndianScheme<T>(
    targetFundName: string,
    candidates: Array<{ name: string; value: T }>
): T | null {
    if (!targetFundName || !Array.isArray(candidates) || candidates.length === 0) {
        return null;
    }

    const targetAliases = extractIndianSchemeAliases(targetFundName)
        .map(normalizeIndianSchemeName)
        .filter(Boolean);
    if (targetAliases.length === 0) {
        return null;
    }
    const targetPrimary = targetAliases[0];

    const prepared = candidates
        .map((candidate) => ({
            value: candidate.value,
            aliases: extractIndianSchemeAliases(candidate.name)
                .map(normalizeIndianSchemeName)
                .filter(Boolean),
        }))
        .filter((candidate) => candidate.aliases.length > 0);

    // Pass 1: Prefer primary-to-primary exact normalized match before checking former aliases.
    for (const candidate of prepared) {
        if (candidate.aliases[0] === targetPrimary) {
            return candidate.value;
        }
    }
    const targetAliasSet = new Set(targetAliases);
    for (const candidate of prepared) {
        if (candidate.aliases.some((alias) => targetAliasSet.has(alias))) {
            return candidate.value;
        }
    }

    // Pass 2: Token Jaccard similarity with strict differentiator guardrails.
    const targetTokenSets = targetAliases.map(tokenizeSchemeForMatching).filter((s) => s.size > 0);
    if (targetTokenSets.length === 0) {
        return null;
    }

    let bestValue: T | null = null;
    let bestScore = 0;
    let bestIsPrimaryMatch = false;

    for (const candidate of prepared) {
        for (let cIdx = 0; cIdx < candidate.aliases.length; cIdx++) {
            const candTokens = tokenizeSchemeForMatching(candidate.aliases[cIdx]);
            if (candTokens.size === 0) continue;

            for (let tIdx = 0; tIdx < targetTokenSets.length; tIdx++) {
                const targetTokens = targetTokenSets[tIdx];
                if (hasDifferentiatorMismatch(targetTokens, candTokens)) {
                    continue;
                }

                const score = computeJaccardSimilarity(targetTokens, candTokens);
                if (score < MIN_SCHEME_JACCARD_SIMILARITY) {
                    continue;
                }

                const isPrimaryMatch = cIdx === 0 && tIdx === 0;
                if (
                    score > bestScore ||
                    (score === bestScore && isPrimaryMatch && !bestIsPrimaryMatch)
                ) {
                    bestScore = score;
                    bestValue = candidate.value;
                    bestIsPrimaryMatch = isPrimaryMatch;
                }
            }
        }
    }

    return bestValue;
}

/**
 * Strips leading SEBI instrument prefixes (`EQ - `, `REIT - `, `INVIT - `, `G-SEC - `, `NCD - `)
 * and trailing footnote markers (`**`, `#`, `$`, `^`) from an Indian holding name.
 */
export function cleanIndianHoldingName(raw: string): string {
    if (!raw || typeof raw !== 'string') return '';
    return raw
        .replace(/\s+/g, ' ')
        .trim()
        .replace(HOLDING_PREFIX_REGEX, '')
        .replace(/\s*[*#$^]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Returns true for blank rows, sub-totals/totals, cash/TREPS/repo rows, and derivative placeholders.
 */
export function isIgnoredSummaryOrCashRow(name: string): boolean {
    if (!name || typeof name !== 'string') return true;
    const trimmed = name.replace(/\s+/g, ' ').trim();
    if (!trimmed) return true;
    return IGNORED_SUMMARY_OR_CASH_REGEX.test(trimmed);
}

/**
 * Infers sovereign country name from a 12-character ISIN prefix, defaulting to `'India'`
 * for domestic/missing/offshore codes.
 */
export function inferCountryFromIsin(isin?: string): string {
    const cleaned = isin?.trim();
    if (cleaned && ISIN_REGEX.test(cleaned)) {
        const resolved = resolveIso2CountryName(cleaned.slice(0, 2));
        if (resolved) {
            return resolved;
        }
    }
    return 'India';
}

function buildNormalizedAllocations(totals: Map<string, number>): AllocationWeightEntry[] {
    let positiveSum = 0;
    const positiveEntries: Array<[string, number]> = [];
    for (const [category, value] of totals.entries()) {
        if (Number.isFinite(value) && value > 0) {
            positiveEntries.push([category, value]);
            positiveSum += value;
        }
    }
    if (positiveSum <= 0) {
        return [];
    }

    return positiveEntries
        .map(([category, value]) => ({
            category,
            weight: roundHoldingWeight(value / positiveSum),
        }))
        .filter((entry) => entry.weight >= 1e-6)
        .sort((a, b) => b.weight - a.weight || a.category.localeCompare(b.category))
        .map((entry) => ({ [entry.category]: entry.weight }));
}

/**
 * Builds a normalized `IssuerAllocationResult` from parsed Indian mutual fund holding rows,
 * auto-scaling percentage (0..100) vs fractional (0..1) weights and aggregating country/sector weights.
 */
export function buildIndianMfAllocationResult(params: {
    providerId: string;
    productId?: string;
    asOfDate?: string;
    rawHoldings: RawIndianMfHolding[];
    declaredTotalWeight?: number;
    weightScale?: 'auto' | 'percent' | 'fraction';
}): IssuerAllocationResult | null {
    if (!Array.isArray(params.rawHoldings) || params.rawHoldings.length === 0) {
        return null;
    }

    const validRows: Array<{
        cleanedName: string;
        isin?: string;
        industryOrRating?: string;
        rawWeight: number;
        assetClass: 'EQUITY' | 'BOND';
    }> = [];

    for (const row of params.rawHoldings) {
        if (!row || !Number.isFinite(row.rawWeight) || row.rawWeight <= 0) {
            continue;
        }
        const rawName = typeof row.name === 'string' ? row.name : '';
        if (isIgnoredSummaryOrCashRow(rawName)) {
            continue;
        }
        const cleanedName = cleanIndianHoldingName(rawName);
        if (!cleanedName || isIgnoredSummaryOrCashRow(cleanedName)) {
            continue;
        }
        const trimmedIsin = row.isin?.trim().toUpperCase();
        const validIsin = trimmedIsin && ISIN_REGEX.test(trimmedIsin) ? trimmedIsin : undefined;

        validRows.push({
            cleanedName,
            isin: validIsin,
            industryOrRating: row.industryOrRating,
            rawWeight: row.rawWeight,
            assetClass: row.assetClass,
        });
    }

    if (validRows.length === 0) {
        return null;
    }

    const weightScale = params.weightScale ?? 'auto';
    let weightDivisor: number;
    if (weightScale === 'percent') {
        weightDivisor = 100;
    } else if (weightScale === 'fraction') {
        weightDivisor = 1;
    } else {
        const sumRaw = validRows.reduce((sum, row) => sum + row.rawWeight, 0);
        const scaleRef =
            typeof params.declaredTotalWeight === 'number' &&
            Number.isFinite(params.declaredTotalWeight) &&
            params.declaredTotalWeight > 0
                ? params.declaredTotalWeight
                : sumRaw;
        weightDivisor = scaleRef > 1.5 ? 100 : 1;
    }

    const entries: UnderlyingHoldingEntry[] = [];
    const countryTotals = new Map<string, number>();
    const sectorTotals = new Map<string, number>();

    for (const row of validRows) {
        const weight = row.rawWeight / weightDivisor;
        if (!Number.isFinite(weight) || weight <= 0) {
            continue;
        }

        const country = inferCountryFromIsin(row.isin);
        const sector =
            row.assetClass === 'EQUITY'
                ? mapAmfiIndustryToSector(row.industryOrRating)
                : undefined;

        const entry: UnderlyingHoldingEntry = {
            name: row.cleanedName,
            weight,
            country,
            assetClass: row.assetClass,
            source: params.providerId,
        };
        if (row.isin) entry.isin = row.isin;
        if (sector) entry.sector = sector;

        entries.push(entry);
        countryTotals.set(country, (countryTotals.get(country) ?? 0) + weight);
        if (sector) {
            sectorTotals.set(sector, (sectorTotals.get(sector) ?? 0) + weight);
        }
    }

    const topHoldings = mergeAndCapHoldings(entries, MAX_UNDERLYING_HOLDINGS);
    if (topHoldings.length === 0) {
        return null;
    }

    const countryAllocations = buildNormalizedAllocations(countryTotals);
    const sectorAllocations = buildNormalizedAllocations(sectorTotals);

    const result: IssuerAllocationResult = {
        providerId: params.providerId,
        countryAllocations: countryAllocations.length > 0 ? countryAllocations : [{ India: 1 }],
        topHoldings,
        holdingsCount: topHoldings.length,
    };
    if (params.productId) {
        result.productId = params.productId;
    }
    if (sectorAllocations.length > 0) {
        result.sectorAllocations = sectorAllocations;
    }
    if (params.asOfDate) {
        result.asOfDate = params.asOfDate;
    }

    return result;
}

export interface ParsedIndianWorkbookScheme {
    sheetName: string;
    schemeName: string;
    asOfDate?: string;
    holdings: RawIndianMfHolding[];
    declaredTotalWeight?: number;
}

const SEBI_SECTION_EQUITY_REGEX =
    /^(?:EQUITY\s+(?:AND|&)\s+EQUITY\s+RELATED|FOREIGN\s+(?:SECURITIES|EQUIT(?:Y|IES))|OVERSEAS\s+(?:SECURITIES|EQUIT(?:Y|IES))|INTERNATIONAL\s+(?:SECURITIES|EQUIT(?:Y|IES))|REITs?\s*(?:\/|&|AND)\s*INVITs?|REITs?(?!\s*-)|INVITs?(?!\s*-)|REAL\s+ESTATE\s+INVESTMENT\s+TRUSTS?|INFRASTRUCTURE\s+INVESTMENT\s+TRUSTS?)/i;
const SEBI_SECTION_BOND_REGEX =
    /^(?:DEBT\s+INSTRUMENTS|SECURITISED\s+DEBT|MONEY\s+MARKET|GOVERNMENT\s+SECURITIES|TREASURY\s+BILLS?|COMMERCIAL\s+PAPERS?|CERTIFICATES?\s+OF\s+DEPOSITS?)/i;
const SEBI_SECTION_IGNORE_REGEX =
    /^(?:NET\s+(?:CURRENT|RECEIVABLES?)|OTHER\s+CURRENT\s+ASSETS|CASH\s+AND\s+CASH\s+EQUIVALENTS|SHORT\s+TERM\s+DEPOSITS?|FIXED\s+DEPOSITS?|TERM\s+DEPOSITS?|MARGIN\b|REVERSE\s+REPO|TREPS|EQUITY\s+DERIVATIVES?|DERIVATIVES?|FUTURES\b|HEDGING\b|CORPORATE\s+DEBT\s+MARKET\s+DEVELOPMENT)/i;
const SEBI_AS_OF_REGEX = /\bAS\s+(?:OF|ON)\s+([A-Za-z0-9,\/-\s]{6,25})/i;
const SEBI_SUBSECTION_REGEX = /^\([a-z0-9]+\)\s+/i;

/**
 * Parses a SEBI-format Indian mutual fund XLSX workbook (multi-sheet with optional Index tab,
 * or single-sheet disclosure) into normalized scheme holding payloads ready for `buildIndianMfAllocationResult`.
 */
export function parseSebiWorkbookSchemes(
    workbook: XlsxWorkbook,
    options?: { defaultSchemeName?: string }
): ParsedIndianWorkbookScheme[] {
    const sheetNames = workbook.sheetNames;
    if (sheetNames.length === 0) return [];

    // Optional Index sheet mapping short sheet code -> full scheme name
    const indexMap = new Map<string, string>();
    const indexSheetName = sheetNames.find((s) => /^index$/i.test(s.trim()));
    if (indexSheetName) {
        const indexRows = workbook.parseSheet(indexSheetName) || [];
        let codeIdx = -1;
        let nameIdx = -1;
        for (let i = 0; i < Math.min(indexRows.length, 15); i += 1) {
            const lower = indexRows[i].map((c) => c.trim().toLowerCase());
            const nIdx = lower.findIndex((h) => h.includes('scheme name') || h === 'name');
            const cIdx = lower.findIndex(
                (h) => h.includes('short code') || h.includes('sheet') || h.includes('scheme code')
            );
            if (nIdx >= 0 && cIdx >= 0) {
                nameIdx = nIdx;
                codeIdx = cIdx;
                for (let r = i + 1; r < indexRows.length; r += 1) {
                    const code = (indexRows[r][codeIdx] || '').trim();
                    const full = (indexRows[r][nameIdx] || '').trim();
                    if (code && full) indexMap.set(code.toLowerCase(), full);
                }
                break;
            }
        }
    }

    const schemes: ParsedIndianWorkbookScheme[] = [];

    for (const sheetName of sheetNames) {
        if (/^(?:index|summary|contents|disclaimer|notes|risk-?o-?meter)$/i.test(sheetName.trim())) {
            continue;
        }
        const rows = workbook.parseSheet(sheetName);
        if (!rows || rows.length < 3) continue;

        let schemeName =
            indexMap.get(sheetName.trim().toLowerCase()) ||
            options?.defaultSchemeName ||
            sheetName;
        let asOfDate: string | undefined;
        let headerIdx = -1;
        let nameIdx = -1;
        let isinIdx = -1;
        let industryIdx = -1;
        let weightIdx = -1;

        for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
            const joined = rows[i].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
            if (!asOfDate) {
                const dateMatch = SEBI_AS_OF_REGEX.exec(joined);
                if (dateMatch?.[1]) asOfDate = dateMatch[1].trim();
            }
            if (
                i <= 5 &&
                !indexMap.has(sheetName.trim().toLowerCase()) &&
                /fund|scheme/i.test(joined) &&
                !/portfolio\s+statement|name\s+of\s+the\s+instrument/i.test(joined)
            ) {
                const cleanedTitle = joined.replace(/^scheme\s*:\s*/i, '').trim();
                if (cleanedTitle.length >= 6 && cleanedTitle.length <= 160) {
                    schemeName = cleanedTitle;
                }
            }

            const lower = rows[i].map((c) => c.trim().toLowerCase());
            const nIdx = lower.findIndex(
                (h) =>
                    h.includes('name of the instrument') ||
                    h.includes('instrument') ||
                    h.includes('company') ||
                    h.includes('security')
            );
            const wIdx = lower.findIndex(
                (h) =>
                    h.includes('% to net assets') ||
                    h.includes('% of net assets') ||
                    h.includes('% to nav') ||
                    h.includes('% to aum') ||
                    h.includes('weight')
            );
            if (nIdx >= 0 && wIdx >= 0) {
                headerIdx = i;
                nameIdx = nIdx;
                weightIdx = wIdx;
                isinIdx = lower.findIndex((h) => h.includes('isin'));
                industryIdx = lower.findIndex(
                    (h) => h.includes('industry') || h.includes('rating') || h.includes('sector')
                );
                break;
            }
        }

        if (headerIdx < 0 || nameIdx < 0 || weightIdx < 0) continue;

        let currentSection: 'EQUITY' | 'BOND' | 'IGNORE' = 'EQUITY';
        const holdings: RawIndianMfHolding[] = [];
        let declaredTotalWeight: number | undefined;

        for (let r = headerIdx + 1; r < rows.length; r += 1) {
            const row = rows[r];
            const rawName = (row[nameIdx] || '').replace(/\s+/g, ' ').trim();
            const firstNonEmpty = row.find((c) => c && c.trim())?.trim() || '';
            const probe = (rawName || firstNonEmpty).replace(SEBI_SUBSECTION_REGEX, '').trim();
            if (!probe) continue;

            if (/^(?:grand\s*total|total\s*\(?aum\)?|total\s+net\s+assets)/i.test(probe)) {
                const totVal = parseNumericCell(row[weightIdx]);
                if (totVal !== null && totVal > 0) declaredTotalWeight = totVal;
                continue;
            }

            const isin = isinIdx >= 0 ? (row[isinIdx] || '').trim().toUpperCase() : '';
            const rawWeight = parseNumericCell(row[weightIdx]);

            // Section banner row (no ISIN and no weight)
            if (!isin && rawWeight === null) {
                if (SEBI_SECTION_IGNORE_REGEX.test(probe)) {
                    currentSection = 'IGNORE';
                } else if (SEBI_SECTION_BOND_REGEX.test(probe)) {
                    currentSection = 'BOND';
                } else if (SEBI_SECTION_EQUITY_REGEX.test(probe)) {
                    currentSection = 'EQUITY';
                }
                continue;
            }

            if (currentSection === 'IGNORE' || !rawName || rawWeight === null || rawWeight <= 0) {
                continue;
            }
            if (isIgnoredSummaryOrCashRow(rawName)) {
                continue;
            }

            holdings.push({
                name: rawName,
                isin: isin && ISIN_REGEX.test(isin) ? isin : undefined,
                industryOrRating: industryIdx >= 0 ? (row[industryIdx] || '').trim() : undefined,
                rawWeight,
                assetClass: currentSection,
            });
        }

        if (holdings.length > 0) {
            schemes.push({
                sheetName,
                schemeName,
                asOfDate,
                holdings,
                declaredTotalWeight,
            });
        }
    }

    return schemes;
}

