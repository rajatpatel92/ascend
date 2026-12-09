import {
    inferSingleCountryFromFundName,
    normalizeCountryName,
    normalizeSectorName,
} from '../look-through.ts';
import {
    createIssuerRequester,
    emitIssuerDiagnostic,
    type IssuerRequestOptions,
} from './http.ts';
import { mergeAndCapHoldings } from './holdings.ts';
import {
    MAX_UNDERLYING_HOLDINGS,
    type AllocationWeightEntry,
    type EtfIssuerAdapter,
    type IssuerAllocationResult,
    type IssuerLookupContext,
    type UnderlyingHoldingEntry,
} from './types.ts';

type RequesterFn = (url: string, opts?: IssuerRequestOptions) => Promise<Response>;

const TD_FUND_CARD_BASE_URL =
    'https://www.td.com/ca/en/asset-management/funds/solutions/etfs/fundcard';
const TD_FUND_FILTER_URL =
    'https://www.td.com/bin/fund-filter-data?productType=etf&reqType=overview&lang=en';

const DEFAULT_HEADERS: Record<string, string> = {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-CA,en-US;q=0.9,en;q=0.8',
    Referer: 'https://www.td.com/ca/en/asset-management/funds/solutions/etfs/',
    'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

// Verified TD Asset Management Canada ETF ticker -> fundId mapping
export const TD_ETF_FUND_IDS: Record<string, string> = {
    TEC: '7113',
    'TEC.U': '7230',
    TECI: '7202',
    TECX: '7280',
    TPU: '6902',
    'TPU.U': '7231',
    TTP: '6901',
    TPE: '6904',
    THE: '6905',
    THU: '6903',
    TEQT: '7418',
    TGRO: '7151',
    TBAL: '7150',
    TCON: '7149',
    TDB: '6900',
    TCLB: '7127',
    TCSH: '7114',
    TGED: '7115',
    TGFI: '7125',
    TUHY: '7126',
    TULB: '7128',
    TQCD: '7130',
    TQGD: '7131',
    TQGM: '7132',
    TGRE: '7134',
};

const IGNORED_LABELS = new Set([
    '-',
    '--',
    'n/a',
    'na',
    'none',
    'null',
    'other',
    'others',
    'unassigned',
    'unspecified',
    'cash',
    'cash and cash equivalent',
    'cash and cash equivalents',
    'cash & cash equivalents',
    'cash and equivalents',
]);

const NON_SOVEREIGN_REGIONAL_LABELS = new Map<string, string>([
    ['european union', 'European Union'],
    ['asia/pacific rim', 'Asia/Pacific Rim'],
    ['asia pacific rim', 'Asia/Pacific Rim'],
    ['other european', 'Other European'],
    ['africa and middle east', 'Africa and Middle East'],
    ['latin america', 'Latin America'],
    ['other asian', 'Other Asian'],
    ['emerging markets', 'Emerging Markets'],
    ['developed europe', 'Developed Europe'],
    ['north america', 'North America'],
]);

const SECTION_STOP_HEADINGS = new Set([
    'fund geography',
    'sector mix',
    'asset mix',
    'top 10 holdings',
    'top ten holdings',
    'top holdings',
    'holdings',
    'portfolio characteristics',
    'credit quality',
    'term to maturity',
    'maturity breakdown',
    'distributions',
    'performance',
    'historical performance',
    'fund details',
    'fund facts',
    'risk rating',
]);

const MAX_TD_FOF_DEPTH = 2;
const TD_CHILD_CACHE_TTL_MS = 15 * 60 * 1000;

let cachedTdCatalogueMap: Map<string, string> | null = null;
const cachedTdFundCards = new Map<string, { parsed: ParsedTdFundCard; expiresAtMs: number }>();

/**
 * Clears module-level TD catalogue and child FundCard caches (for unit tests).
 */
export function resetTdCachesForTests(): void {
    cachedTdCatalogueMap = null;
    cachedTdFundCards.clear();
}

function warnDiagnostic(ctx: IssuerLookupContext, msg: string): void {
    emitIssuerDiagnostic(ctx, msg);
}

function roundWeight(weight: number): number {
    return Math.round(weight * 1_000_000) / 1_000_000;
}

function decodeHtmlEntities(raw: string): string {
    if (!raw.includes('&')) return raw;
    return raw.replace(
        /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
        (full, entity: string) => {
            switch (entity.toLowerCase()) {
                case 'amp':
                    return '&';
                case 'lt':
                    return '<';
                case 'gt':
                    return '>';
                case 'quot':
                    return '"';
                case 'apos':
                case '#39':
                    return "'";
                case 'nbsp':
                    return ' ';
                default: {
                    const codePoint = entity.toLowerCase().startsWith('#x')
                        ? Number.parseInt(entity.slice(2), 16)
                        : Number.parseInt(entity.slice(1), 10);
                    if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
                        return String.fromCodePoint(codePoint);
                    }
                    return full;
                }
            }
        }
    );
}

export function resolveTdTickerCandidates(symbol: string): string[] | null {
    const trimmed = symbol.trim().toUpperCase();
    if (!trimmed || trimmed.endsWith('=X') || trimmed.startsWith('^')) {
        return null;
    }

    if (!/\.(TO|NE|V|CN)$/.test(trimmed)) {
        return null;
    }

    const base = trimmed.replace(/\.(TO|NE|V|CN)$/, '');
    const candidates = [base];
    const usdMatch = base.match(/^(.+?)[.-]U$/);
    if (usdMatch) {
        candidates.push(`${usdMatch[1]}.U`, usdMatch[1]);
    }
    return Array.from(new Set(candidates));
}

function normalizeTdCountryOrRegion(rawLabel: string): string | null {
    const trimmed = rawLabel.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed || IGNORED_LABELS.has(lower)) {
        return null;
    }
    const regional = NON_SOVEREIGN_REGIONAL_LABELS.get(lower);
    if (regional) {
        return regional;
    }
    const canonical = normalizeCountryName(trimmed);
    return canonical === 'Unspecified' ? null : canonical;
}

function normalizePercentageBuckets(
    rawEntries: Array<{ label: string; pct: number }>,
    normalizer: (label: string) => string | null
): AllocationWeightEntry[] {
    const totals = new Map<string, number>();
    let sum = 0;

    for (const item of rawEntries) {
        if (!Number.isFinite(item.pct) || item.pct <= 0) continue;
        const label = normalizer(item.label);
        if (!label) continue;
        totals.set(label, (totals.get(label) ?? 0) + item.pct);
        sum += item.pct;
    }

    if (totals.size === 0 || sum <= 0) return [];
    const denominator = sum >= 98 ? sum : 100;

    return Array.from(totals.entries())
        .map(([key, val]) => ({ key, weight: roundWeight(val / denominator) }))
        .filter((e) => e.weight >= 1e-6)
        .sort((a, b) => b.weight - a.weight)
        .map((e) => ({ [e.key]: e.weight }));
}

function extractDataAttributeJson(html: string, attrNames: string[]): Array<{ label: string; pct: number }> {
    for (const attrName of attrNames) {
        const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = html.match(new RegExp(`${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
        const rawValue = match ? decodeHtmlEntities(match[1] ?? match[2] ?? '') : '';
        if (!rawValue.trim()) continue;

        try {
            const parsed = JSON.parse(rawValue) as unknown;
            const entries: Array<{ label: string; pct: number }> = [];
            if (Array.isArray(parsed)) {
                for (const row of parsed) {
                    if (!row || typeof row !== 'object') continue;
                    const rec = row as Record<string, unknown>;
                    const rawLabel = rec.label ?? rec.name ?? rec.country ?? rec.sector ?? rec.category;
                    const rawPct = rec.value ?? rec.percentage ?? rec.weight ?? rec.percent ?? rec.pct;
                    const label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
                    const pct =
                        typeof rawPct === 'number'
                            ? rawPct
                            : typeof rawPct === 'string'
                              ? Number(rawPct.replace(/[%,\s]/g, ''))
                              : Number.NaN;
                    if (label && Number.isFinite(pct) && pct > 0) {
                        entries.push({ label, pct });
                    }
                }
            }
            if (entries.length > 0) {
                return entries;
            }
        } catch {
            // Ignore malformed attribute and continue checking fallbacks
        }
    }
    return [];
}

function htmlToLines(html: string): string[] {
    const cleaned = html
        .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
        .replace(/<\/?(?:div|p|li|tr|td|th|h[1-6]|section|article|dt|dd|br|thead|tbody|ul|ol)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');

    return decodeHtmlEntities(cleaned)
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

function extractSectionPairs(
    lines: string[],
    headingName: string
): { entries: Array<{ label: string; pct: number }>; asOfDate?: string } {
    const targetLower = headingName.toLowerCase();
    const startIdx = lines.findIndex((line) => line.toLowerCase() === targetLower);
    if (startIdx < 0) {
        return { entries: [] };
    }

    const entries: Array<{ label: string; pct: number }> = [];
    let asOfDate: string | undefined;

    for (let i = startIdx + 1; i < Math.min(lines.length, startIdx + 60); i++) {
        const line = lines[i];
        const lower = line.toLowerCase();

        if (SECTION_STOP_HEADINGS.has(lower) && lower !== targetLower) {
            break;
        }

        const asOfMatch = line.match(/^as of\s+(.+)$/i);
        if (asOfMatch) {
            asOfDate = asOfMatch[1].trim();
            continue;
        }

        // Skip optional table column headers like "Category" or "%"
        if (lower === 'category' || lower === 'region' || lower === 'sector' || lower === '%' || lower === 'weight') {
            continue;
        }

        // Case 1: "United States 89.50%" or "United States 89.50"
        const inlineMatch = line.match(/^(.+?)\s+(-?\d+(?:\.\d+)?)\s*%$/);
        if (inlineMatch) {
            const label = inlineMatch[1].trim();
            const pct = Number(inlineMatch[2]);
            if (label && Number.isFinite(pct) && pct > 0 && pct <= 100) {
                entries.push({ label, pct });
                continue;
            }
        }

        // Case 2: Label on line i, percentage "89.50%" on line i + 1
        if (i + 1 < lines.length) {
            const nextLine = lines[i + 1];
            const pctMatch = nextLine.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
            if (pctMatch && !/\d%$/.test(line)) {
                const pct = Number(pctMatch[1]);
                if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
                    entries.push({ label: line, pct });
                    i++;
                    continue;
                }
            }
        }

        if (entries.length > 0 && line.length > 50) {
            // Reached narrative footnote / paragraph below table
            break;
        }
    }

    return { entries, asOfDate };
}

const HOLDINGS_STOP_HEADINGS = new Set([
    'fund geography',
    'sector mix',
    'asset mix',
    'portfolio characteristics',
    'credit quality',
    'term to maturity',
    'maturity breakdown',
    'distributions',
    'performance',
    'historical performance',
    'fund details',
    'fund facts',
    'risk rating',
    'documents',
    'related funds',
    'disclaimer',
    'important information',
    'legal',
]);

const HOLDINGS_COLUMN_HEADERS = new Set([
    'holding name',
    'holding',
    'security',
    'security name',
    'name',
    'percentage of holdings',
    'percentage of holding',
    '% of holdings',
    '% of net assets',
    'asset weight',
    'weight',
    'weight (%)',
    '%',
    'show more',
    'show all',
    'show less',
    'view all',
]);

function isIgnoredHoldingName(name: string): boolean {
    const lower = name.trim().toLowerCase();
    if (!lower || IGNORED_LABELS.has(lower)) return true;
    if (
        /^(?:usd|cad|eur|gbp|jpy|chf|aud|foreign)\s+currency$/i.test(lower) ||
        /\b(fx forward|currency forward|forward contract|cash\s*(?:&|and)?\s*equivalents?)\b/i.test(
            lower
        )
    ) {
        return true;
    }
    return false;
}

function extractTdHoldingsEntries(
    lines: string[],
    html: string
): { entries: Array<{ label: string; pct: number }>; asOfDate?: string } {
    const attrEntries = extractDataAttributeJson(html, [
        'data-holdings',
        'data-top-holdings',
        'data-full-holdings',
    ]);
    if (attrEntries.length > 0) {
        return { entries: attrEntries };
    }

    let startIdx = lines.findIndex((line) =>
        /^full list of holdings(?:\s*\(\d+\))?$/i.test(line)
    );
    if (startIdx < 0) {
        startIdx = lines.findIndex((line) =>
            /^top\s+(?:ten|10)\s+holdings(?:\s*\(\d+\))?$/i.test(line)
        );
    }
    if (startIdx < 0) {
        return { entries: [] };
    }

    const entries: Array<{ label: string; pct: number }> = [];
    let asOfDate: string | undefined;

    for (let i = startIdx + 1; i < Math.min(lines.length, startIdx + 2500); i++) {
        const line = lines[i];
        const lower = line.toLowerCase();
        const headingBase = lower.replace(/\s*\(\d+\)\s*$/, '').trim();

        if (HOLDINGS_STOP_HEADINGS.has(headingBase) || HOLDINGS_STOP_HEADINGS.has(lower)) {
            break;
        }

        const asOfMatch = line.match(/^as of\s+(.+)$/i);
        if (asOfMatch) {
            asOfDate = asOfMatch[1].trim();
            continue;
        }

        if (HOLDINGS_COLUMN_HEADERS.has(lower) || /^\(\d+\)$/.test(lower)) {
            continue;
        }

        // Inline format: "Apple Inc - Common 13.73%"
        const inlineMatch = line.match(/^(.+?)\s+(-?\d+(?:\.\d+)?)\s*%$/);
        if (inlineMatch) {
            const label = inlineMatch[1].trim();
            const pct = Number(inlineMatch[2]);
            if (label && !/^\d+$/.test(label) && Number.isFinite(pct) && pct > 0 && pct <= 100) {
                entries.push({ label, pct });
                continue;
            }
        }

        // Multi-line table cells: "Apple Inc - Common" on line i, "13.73%" on line i + 1
        if (i + 1 < lines.length && !/^\d+$/.test(line) && !/\d%$/.test(line)) {
            const nextLine = lines[i + 1];
            const pctMatch = nextLine.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
            if (pctMatch) {
                const pct = Number(pctMatch[1]);
                if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
                    entries.push({ label: line, pct });
                    i++;
                    continue;
                }
            }
        }

        if (entries.length > 0 && line.length > 140) {
            // Reached narrative disclaimer / footnote below full holdings table
            break;
        }
    }

    return { entries, asOfDate };
}

function extractTdFundTitle(html: string): {
    fundTitle?: string;
    pageTicker?: string;
    isDirectoryRedirect: boolean;
} {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleMatch) {
        return { isDirectoryRedirect: false };
    }
    const rawTitle = decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim();
    if (!rawTitle) {
        return { isDirectoryRedirect: false };
    }
    if (/^all\s+solutions\b/i.test(rawTitle)) {
        return { fundTitle: rawTitle, isDirectoryRedirect: true };
    }
    const cleanedTitle = rawTitle.replace(/\s*\|\s*TDAM\s*$/i, '').trim();
    const tickerMatch = cleanedTitle.match(/\(([A-Z0-9.-]{2,10})\)\s*$/);
    const pageTicker = tickerMatch ? tickerMatch[1].toUpperCase() : undefined;
    return {
        fundTitle: cleanedTitle || undefined,
        pageTicker,
        isDirectoryRedirect: false,
    };
}

export interface ParsedTdFundCard {
    countryAllocations: AllocationWeightEntry[];
    sectorAllocations: AllocationWeightEntry[];
    topHoldings: UnderlyingHoldingEntry[];
    rawHoldingsCount: number;
    isPredominantlyFixedIncome: boolean;
    asOfDate?: string;
    fundTitle?: string;
    pageTicker?: string;
    isDirectoryRedirect: boolean;
}

/**
 * Parses TD ETF FundCard HTML extracting Fund Geography, Sector Mix, and Holdings tables
 * from either structured JSON `data-*` attributes or SSR text tables.
 */
export function parseTdFundCardHtml(html: string): ParsedTdFundCard {
    const titleInfo = extractTdFundTitle(html);
    if (titleInfo.isDirectoryRedirect) {
        return {
            countryAllocations: [],
            sectorAllocations: [],
            topHoldings: [],
            rawHoldingsCount: 0,
            isPredominantlyFixedIncome: false,
            fundTitle: titleInfo.fundTitle,
            isDirectoryRedirect: true,
        };
    }

    const lines = htmlToLines(html);

    const attrGeo = extractDataAttributeJson(html, [
        'data-fund-geography',
        'data-geography',
        'data-geographic-mix',
    ]);
    const textGeo = attrGeo.length === 0 ? extractSectionPairs(lines, 'Fund Geography') : { entries: [] };
    const rawGeo = attrGeo.length > 0 ? attrGeo : textGeo.entries;

    const attrSector = extractDataAttributeJson(html, [
        'data-sector-mix',
        'data-sector-allocation',
    ]);
    const textSector = attrSector.length === 0 ? extractSectionPairs(lines, 'Sector Mix') : { entries: [] };
    const rawSector = attrSector.length > 0 ? attrSector : textSector.entries;

    const countryAllocations = normalizePercentageBuckets(rawGeo, normalizeTdCountryOrRegion);

    let fixedIncomePct = 0;
    let totalSectorPct = 0;
    for (const item of rawSector) {
        if (!Number.isFinite(item.pct) || item.pct <= 0) continue;
        const lower = item.label.trim().toLowerCase();
        if (IGNORED_LABELS.has(lower)) continue;
        totalSectorPct += item.pct;
        if (
            lower.includes('fixed income') ||
            lower.includes('government') ||
            lower.includes('corporate') ||
            lower.includes('treasury') ||
            lower === 'bonds'
        ) {
            fixedIncomePct += item.pct;
        }
    }

    const isPredominantlyFixedIncome =
        totalSectorPct > 0 && fixedIncomePct / totalSectorPct > 0.5;

    const sectorAllocations = !isPredominantlyFixedIncome
        ? normalizePercentageBuckets(rawSector, (raw) => {
              if (IGNORED_LABELS.has(raw.trim().toLowerCase())) return null;
              const canonical = normalizeSectorName(raw);
              return canonical === 'Other / Unclassified' ? null : canonical;
          })
        : [];

    const parsedHoldings = extractTdHoldingsEntries(lines, html);
    const holdingAssetClass = isPredominantlyFixedIncome ? 'BOND' : 'EQUITY';
    const rawHoldings: UnderlyingHoldingEntry[] = [];
    for (const item of parsedHoldings.entries) {
        if (!Number.isFinite(item.pct) || item.pct <= 0) continue;
        if (isIgnoredHoldingName(item.label)) continue;
        rawHoldings.push({
            name: item.label.trim(),
            weight: item.pct / 100,
            assetClass: holdingAssetClass,
            source: 'td',
        });
    }
    const topHoldings = mergeAndCapHoldings(rawHoldings, MAX_UNDERLYING_HOLDINGS);

    const asOfDate = textGeo.asOfDate ?? textSector.asOfDate ?? parsedHoldings.asOfDate;

    return {
        countryAllocations,
        sectorAllocations,
        topHoldings,
        rawHoldingsCount: rawHoldings.length,
        isPredominantlyFixedIncome,
        asOfDate,
        fundTitle: titleInfo.fundTitle,
        pageTicker: titleInfo.pageTicker,
        isDirectoryRedirect: false,
    };
}

function collectTdCatalogueEntries(node: unknown, out: Map<string, string>): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        for (const item of node) {
            collectTdCatalogueEntries(item, out);
        }
        return;
    }

    const rec = node as Record<string, unknown>;
    const rawCode = rec.fundCode ?? rec.ticker ?? rec.symbol ?? rec.etfCode;
    let rawId = rec.fundId ?? rec.id;
    if (!rawId && typeof rec.fundCardUrl === 'string') {
        const match = rec.fundCardUrl.match(/[?&]fundId=(\d+)/i);
        if (match) rawId = match[1];
    }

    if (typeof rawCode === 'string' && (typeof rawId === 'string' || typeof rawId === 'number')) {
        const tickerClean = rawCode
            .trim()
            .toUpperCase()
            .replace(/\.(TO|NE|V|CN)$/, '');
        const idStr = String(rawId).trim();
        if (tickerClean && /^\d+$/.test(idStr) && !out.has(tickerClean)) {
            out.set(tickerClean, idStr);
        }
    }

    for (const val of Object.values(rec)) {
        if (val && typeof val === 'object') {
            collectTdCatalogueEntries(val, out);
        }
    }
}

async function discoverTdCatalogue(
    ctx: IssuerLookupContext,
    requester: RequesterFn
): Promise<Map<string, string>> {
    if (!ctx.fetchFn && cachedTdCatalogueMap && cachedTdCatalogueMap.size > 0) {
        return cachedTdCatalogueMap;
    }

    const res = await requester(TD_FUND_FILTER_URL, {
        headers: {
            Accept: 'application/json',
            Referer: DEFAULT_HEADERS.Referer,
            'User-Agent': DEFAULT_HEADERS['User-Agent'],
        },
    });
    if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return new Map();
    }

    const json = (await res.json().catch(() => null)) as unknown;
    const discovered = new Map<string, string>();
    collectTdCatalogueEntries(json, discovered);

    if (!ctx.fetchFn && discovered.size > 0) {
        cachedTdCatalogueMap = discovered;
    }

    return discovered;
}

function detectUnderlyingTdTicker(holdingName: string): string | null {
    const trimmed = holdingName.trim();
    if (!trimmed) return null;
    const parenMatch = trimmed.match(/\(([A-Za-z0-9.-]{2,12})\)\s*$/);
    if (parenMatch) {
        const ticker = parenMatch[1].trim().toUpperCase().replace(/\.(TO|NE|V|CN)$/, '');
        if (Object.hasOwn(TD_ETF_FUND_IDS, ticker)) {
            return ticker;
        }
    }
    return null;
}

async function fetchAndParseTdFundCard(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    fundId: string,
    expectedTickers: string[]
): Promise<ParsedTdFundCard | null> {
    if (!ctx.fetchFn) {
        const cached = cachedTdFundCards.get(fundId);
        if (cached && Date.now() < cached.expiresAtMs) {
            return cached.parsed;
        }
    }

    const fundCardUrl = `${TD_FUND_CARD_BASE_URL}?fundId=${encodeURIComponent(fundId)}`;
    const res = await requester(fundCardUrl, { headers: DEFAULT_HEADERS });
    if (!res.ok) {
        warnDiagnostic(
            ctx,
            `[IssuerAdapter:td] FundCard HTTP ${res.status} for ${expectedTickers[0] ?? ctx.symbol} (fundId=${fundId})`
        );
        await res.body?.cancel().catch(() => {});
        return null;
    }

    const html = await res.text();
    if (!html) {
        return null;
    }

    const parsed = parseTdFundCardHtml(html);
    if (parsed.isDirectoryRedirect) {
        warnDiagnostic(
            ctx,
            `[IssuerAdapter:td] FundCard redirected to directory page for ${expectedTickers[0] ?? ctx.symbol} (fundId=${fundId})`
        );
        return null;
    }

    if (
        parsed.pageTicker &&
        !expectedTickers.some(
            (c) => c === parsed.pageTicker || c.replace(/\.U$/, '') === parsed.pageTicker
        )
    ) {
        warnDiagnostic(
            ctx,
            `[IssuerAdapter:td] FundCard ticker mismatch for ${expectedTickers[0] ?? ctx.symbol} (fundId=${fundId}, pageTicker=${parsed.pageTicker})`
        );
        return null;
    }

    if (!ctx.fetchFn) {
        cachedTdFundCards.set(fundId, {
            parsed,
            expiresAtMs: Date.now() + TD_CHILD_CACHE_TTL_MS,
        });
    }
    return parsed;
}

async function expandTdFofHoldings(
    ctx: IssuerLookupContext,
    parentHoldings: UnderlyingHoldingEntry[],
    parentIsPredominantlyFixedIncome: boolean,
    parentFundId: string,
    requester: RequesterFn,
    depth: number,
    visitedFundIds: Set<string>,
    inRunChildCache: Map<string, Promise<UnderlyingHoldingEntry[] | null>>
): Promise<{ holdings: UnderlyingHoldingEntry[]; rawCount: number }> {
    const childTickers = new Set<string>();
    for (const h of parentHoldings) {
        const childTicker = detectUnderlyingTdTicker(h.name);
        if (!childTicker) continue;
        const childFundId = TD_ETF_FUND_IDS[childTicker];
        if (!childFundId || childFundId === parentFundId || visitedFundIds.has(childFundId)) {
            continue;
        }
        childTickers.add(childTicker);
    }

    if (childTickers.size === 0 || depth >= MAX_TD_FOF_DEPTH) {
        return { holdings: parentHoldings, rawCount: parentHoldings.length };
    }

    const resolveChildHoldings = (ticker: string): Promise<UnderlyingHoldingEntry[] | null> => {
        const childFundId = TD_ETF_FUND_IDS[ticker];
        if (!childFundId || visitedFundIds.has(childFundId)) {
            return Promise.resolve(null);
        }

        const cacheKey = `${childFundId}:${depth}`;
        const existing = inRunChildCache.get(cacheKey);
        if (existing) return existing;

        const promise = (async (): Promise<UnderlyingHoldingEntry[] | null> => {
            try {
                const childParsed = await fetchAndParseTdFundCard(ctx, requester, childFundId, [ticker]);
                if (!childParsed || childParsed.topHoldings.length === 0) {
                    return null;
                }
                const nextVisited = new Set(visitedFundIds);
                nextVisited.add(childFundId);
                const nested = await expandTdFofHoldings(
                    ctx,
                    childParsed.topHoldings,
                    childParsed.isPredominantlyFixedIncome,
                    childFundId,
                    requester,
                    depth + 1,
                    nextVisited,
                    inRunChildCache
                );
                return nested.holdings;
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:td] Failed fetching child FundCard ${ticker} (fundId=${childFundId}): ${msg}`
                );
                return null;
            }
        })();

        inRunChildCache.set(cacheKey, promise);
        return promise;
    };

    const childHoldingsMap = new Map<string, UnderlyingHoldingEntry[] | null>();
    await Promise.all(
        Array.from(childTickers).map(async (ticker) => {
            childHoldingsMap.set(ticker, await resolveChildHoldings(ticker));
        })
    );

    const expanded: UnderlyingHoldingEntry[] = [];
    for (const h of parentHoldings) {
        const childTicker = detectUnderlyingTdTicker(h.name);
        const childHoldings = childTicker ? childHoldingsMap.get(childTicker) : null;
        if (childHoldings && childHoldings.length > 0) {
            for (const sub of childHoldings) {
                // Keep balanced/equity FOF topHoldings equity-only (matching iShares/Vanguard/CIBC behavior)
                if (!parentIsPredominantlyFixedIncome && sub.assetClass === 'BOND') {
                    continue;
                }
                expanded.push({
                    ...sub,
                    weight: h.weight * sub.weight,
                    source: 'td',
                });
            }
        } else {
            expanded.push(h);
        }
    }

    const merged = mergeAndCapHoldings(expanded, MAX_UNDERLYING_HOLDINGS);
    return { holdings: merged, rawCount: expanded.length };
}

export const tdAdapter: EtfIssuerAdapter = {
    id: 'td',

    canHandle(ctx: IssuerLookupContext): boolean {
        const candidates = resolveTdTickerCandidates(ctx.symbol);
        if (!candidates) return false;

        if (ctx.quoteType) {
            const upperType = ctx.quoteType.toUpperCase();
            if (upperType !== 'ETF' && upperType !== 'MUTUALFUND') {
                return false;
            }
        }

        const name = ctx.fundName?.trim();
        if (name) {
            return (
                /\btd\b/i.test(name) &&
                /\b(etf|fund|trust|index|portfolio|equity|bond|income|balanced|growth|conservative|dividend|technology|leaders)\b/i.test(
                    name
                )
            );
        }

        return candidates.some((c) => Boolean(TD_ETF_FUND_IDS[c]));
    },

    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const candidates = resolveTdTickerCandidates(ctx.symbol);
        if (!candidates) return null;

        const requester = createIssuerRequester(this.id, ctx, 10_000);
        if (!requester) return null;

        let fundId: string | undefined;
        for (const candidate of candidates) {
            if (TD_ETF_FUND_IDS[candidate]) {
                fundId = TD_ETF_FUND_IDS[candidate];
                break;
            }
        }

        if (!fundId) {
            const catalogue = await discoverTdCatalogue(ctx, requester);
            for (const candidate of candidates) {
                const found = catalogue.get(candidate);
                if (found) {
                    fundId = found;
                    break;
                }
            }
        }

        if (!fundId) {
            warnDiagnostic(ctx, `[IssuerAdapter:td] Could not resolve TD fundId for ${ctx.symbol}`);
            return null;
        }

        const parsed = await fetchAndParseTdFundCard(ctx, requester, fundId, candidates);
        if (!parsed) {
            return null;
        }

        let countryAllocations = parsed.countryAllocations;
        if (
            countryAllocations.length === 0 &&
            (parsed.sectorAllocations.length > 0 ||
                parsed.topHoldings.length > 0 ||
                Boolean(parsed.fundTitle))
        ) {
            // # Reason: Single-country TD FundCards occasionally omit the Fund Geography table;
            // infer the target country from the verified FundCard title or Yahoo fundName so
            // true geography, sectors, and holdings are preserved.
            const inferredCountry = inferSingleCountryFromFundName(parsed.fundTitle ?? ctx.fundName);
            if (inferredCountry) {
                countryAllocations = [{ [inferredCountry]: 1 }];
            }
        }
        if (countryAllocations.length === 0) {
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:td] No Fund Geography table parsed for ${ctx.symbol} (fundId=${fundId})`
            );
            return null;
        }

        let topHoldings = parsed.topHoldings;
        let rawHoldingsCount = parsed.rawHoldingsCount;
        if (topHoldings.length > 0 && topHoldings.some((h) => detectUnderlyingTdTicker(h.name) !== null)) {
            const expanded = await expandTdFofHoldings(
                ctx,
                topHoldings,
                parsed.isPredominantlyFixedIncome,
                fundId,
                requester,
                0,
                new Set([fundId]),
                new Map()
            );
            if (expanded.holdings.length > 0) {
                topHoldings = expanded.holdings;
                rawHoldingsCount = Math.max(rawHoldingsCount, expanded.rawCount);
            }
        }

        return {
            providerId: this.id,
            productId: fundId,
            countryAllocations,
            sectorAllocations:
                parsed.sectorAllocations.length > 0 ? parsed.sectorAllocations : undefined,
            topHoldings: topHoldings.length > 0 ? topHoldings : undefined,
            holdingsCount:
                rawHoldingsCount > 0 ? rawHoldingsCount : countryAllocations.length,
            asOfDate: parsed.asOfDate,
        };
    },
};
