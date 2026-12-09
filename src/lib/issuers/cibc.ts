import {
    inferSingleCountryFromFundName,
    normalizeCountryName,
    normalizeSectorName,
    resolveIso2CountryName,
    resolveIso3CountryName,
} from '../look-through.ts';
import {
    createIssuerRequester,
    emitIssuerDiagnostic,
    type IssuerRequestOptions,
} from './http.ts';
import {
    mergeAndCapHoldings,
    parseSecurityIdentity,
    type ParsedSecurityIdentity,
} from './holdings.ts';
import {
    MAX_UNDERLYING_HOLDINGS,
    type AllocationWeightEntry,
    type EtfIssuerAdapter,
    type IssuerAllocationResult,
    type IssuerLookupContext,
    type UnderlyingHoldingAssetClass,
    type UnderlyingHoldingEntry,
} from './types.ts';
import { openXlsxWorkbook, type XlsxWorkbook } from './xlsx.ts';

type RequesterFn = (url: string, opts?: IssuerRequestOptions) => Promise<Response>;

export const CIBC_MORNINGSTAR_TOKEN_URL =
    'https://www.cibconline.cibc.com/ebm-tss/api/v1/json/morningstar/token';
export const MORNINGSTAR_SCREENER_URL =
    'https://www.us-api.morningstar.com/ecint/v1/screener';
export const MORNINGSTAR_MULTI_SECURITIES_URL =
    'https://www.us-api.morningstar.com/ecint/v1/multi-securities';
export const CIBC_DAILY_HOLDINGS_XLSX_URL =
    'https://www.cibcassetmanagement.com/resources/etf/CIBC-DAILY-ETF-HOLDING-EN.xlsx';
export const CIBC_ETF_UNIVERSE_ID = 'ETCAN$$FFE_9753';

export const MAX_FOF_DEPTH = 2;
export const MAX_BATCH_IDS = 15;
export const MAX_FOF_CHILDREN = 30;
export const MAX_CIBC_XLSX_BYTES = 15 * 1024 * 1024;
export const XLSX_CACHE_TTL_MS = 60 * 60 * 1000;
export const CATALOGUE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const TOKEN_REFRESH_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_TTL_MS = 5 * 60 * 1000;
const VALID_SEC_ID_PATTERN = /^[A-Za-z0-9]{6,20}$/;

const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CIBC_BROWSER_HEADERS: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-CA,en-US;q=0.9,en;q=0.8',
    Origin: 'https://www.cibc.com',
    Referer: 'https://www.cibc.com/',
    'User-Agent': DEFAULT_USER_AGENT,
};

const CIBC_XLSX_HEADERS: Record<string, string> = {
    Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/octet-stream, */*',
    Origin: 'https://www.cibc.com',
    Referer: 'https://www.cibc.com/',
    'User-Agent': DEFAULT_USER_AGENT,
};

// Verified CIBC Asset Management ETF catalogue (61 ETFs) -> Morningstar secId
export const KNOWN_CIBC_ETF_SEC_IDS: Record<string, string> = {
    CACB: '0P0001FGF1',
    CACE: '0P0001YKI3',
    CADE: '0P0001YKI9',
    CAEM: '0P0001YKIA',
    CAGE: '0P0001YKI7',
    CAGR: '0P00036SZH',
    CAGX: '0P00036SZG',
    CAKE: '0P00036SZF',
    CALB: '0P0001V9KD',
    CALV: '0P0001YKI5',
    CASV: '0P0001YKI8',
    CAUS: '0P0001YKI4',
    CAUV: '0P0001YKI6',
    CBLN: '0P0001Y0Z8',
    CCAD: '0P0001V9KE',
    CCBA: '0P0002PE2O',
    CCBI: '0P0001M12J',
    CCCB: '0P0001XD0X',
    CCDC: '0P0001XD0Y',
    CCEI: '0P0001M12K',
    CCGP: '0P0002EIGD',
    CCIP: '0P0002EIGE',
    CCLN: '0P0001NPA1',
    CCLO: '0P0001VCNW',
    CCNS: '0P0001KZWS',
    CCON: '0P0001XZRK',
    CCRE: '0P0001KZWT',
    CCUL: '0P0002EIGC',
    CCUS: '0P0002EIGB',
    CEMI: '0P0001NB0O',
    CEQY: '0P0001XD0W',
    CFLX: '0P0001J413',
    CFRN: '0P0001FGF2',
    CGBI: '0P0001NB0N',
    CGLO: '0P0001KESR',
    CGRW: '0P0001XZPG',
    CIEH: '0P0001QCWS',
    CIEI: '0P0001M12M',
    CINT: '0P0001KESQ',
    CLBF: '0P0002DS9J',
    CPLS: '0P0001KZWU',
    CQLC: '0P0001NPA2',
    CQLI: '0P0001NPA3',
    CQLU: '0P0001NPA4',
    CSBI: '0P0001QCWR',
    CSTB: '0P0002PE2P',
    CTBC: '0P0001TA7C',
    CTBD: '0P0001TA74',
    CTBE: '0P0001TA75',
    CTBF: '0P0001TA76',
    CTBG: '0P0002DS9E',
    'CTUE.U': '0P0001TA79',
    'CTUF.U': '0P0002DS9F',
    'CTUG.U': '0P0002DS9G',
    'CTUH.U': '0P0002DS9H',
    'CTUI.U': '0P0002DS9I',
    CUDC: '0P0001XD0Z',
    'CUDC.F': '0P0001XD10',
    CUEH: '0P0001QCWT',
    CUEI: '0P0001M12L',
    'CUSD.U': '0P0001V9KF',
};

// Verified CIBC ETF ISIN -> Morningstar secId for recursive FOF child resolution
export const KNOWN_CIBC_ETF_ISIN_TO_SEC_ID: Record<string, string> = {
    CA12545W1068: '0P0001FGF1',
    CA05353J1003: '0P0001YKI3',
    CA05353V1031: '0P0001YKI9',
    CA05353U1057: '0P0001YKIA',
    CA05353M1032: '0P0001YKI7',
    CA0539201040: '0P00036SZH',
    CA05353X1096: '0P00036SZG',
    CA0539271092: '0P00036SZF',
    CA17164M1077: '0P0001V9KD',
    CA05353R1029: '0P0001YKI5',
    CA05353Q1046: '0P0001YKI8',
    CA05353H1047: '0P0001YKI4',
    CA05353P1062: '0P0001YKI6',
    CA17164B1013: '0P0001Y0Z8',
    CA12555S1020: '0P0001V9KE',
    CA12579Q1081: '0P0002PE2O',
    CA12550Q1019: '0P0001M12J',
    CA13609D1096: '0P0001XD0X',
    CA12575Q1028: '0P0001XD0Y',
    CA12565U1057: '0P0001M12K',
    CA22228F1062: '0P0002EIGD',
    CA22228G1046: '0P0002EIGE',
    CA12550D1006: '0P0001NPA1',
    CA17164J1049: '0P0001VCNW',
    CA12546Q1081: '0P0001KZWS',
    CA12594S1056: '0P0001XZRK',
    CA12546V1076: '0P0001KZWT',
    CA22228E1097: '0P0002EIGC',
    CA22228C1032: '0P0002EIGB',
    CA17165A2011: '0P0001NB0O',
    CA12572U1066: '0P0001XD0W',
    CA12546R1064: '0P0001J413',
    CA12546T1021: '0P0001FGF2',
    CA12548U1075: '0P0001NB0N',
    CA12547N1042: '0P0001KESR',
    CA12575U1030: '0P0001XZPG',
    CA12569K1030: '0P0001QCWS',
    CA12564B1085: '0P0001M12M',
    CA12547M1068: '0P0001KESQ',
    CA17165L1085: '0P0002DS9J',
    CA12547X1024: '0P0001KZWU',
    CA12546M1077: '0P0001NPA2',
    CA12567B1058: '0P0001NPA3',
    CA12547B1004: '0P0001NPA4',
    CA12569M1095: '0P0001QCWR',
    CA12579K1012: '0P0002PE2P',
    CA12571M1059: '0P0001TA7C',
    CA12571R1047: '0P0001TA74',
    CA12571U1075: '0P0001TA75',
    CA12571L1076: '0P0001TA76',
    CA17166Y1097: '0P0002DS9E',
    CA12571G1081: '0P0001TA79',
    CA17166V1058: '0P0002DS9F',
    CA17166W1032: '0P0002DS9G',
    CA17166X1015: '0P0002DS9H',
    CA17166U1075: '0P0002DS9I',
    CA12575N1096: '0P0001XD0Z',
    CA17165F1018: '0P0001XD10',
    CA12569F1045: '0P0001QCWT',
    CA12546X1033: '0P0001M12L',
    CA12575J1084: '0P0001V9KF',
};

// Reverse map so FOF child sleeves (e.g. CEMI, CSBI, CGBI) know their ticker for XLSX backstop
export const KNOWN_CIBC_SEC_ID_TO_TICKER: Record<string, string> = Object.fromEntries(
    Object.entries(KNOWN_CIBC_ETF_SEC_IDS).map(([ticker, secId]) => [secId, ticker])
);

const NON_GEOGRAPHIC_CIBC_TICKERS = new Set(['CCAD', 'CUSD.U', 'CUSD-U', 'CUSD']);
const NON_GEOGRAPHIC_CIBC_NAME_PATTERN =
    /\b(bullion|physical\s+(?:gold|silver)|money\s+market|cash\s+management)\b/i;

const MORNINGSTAR_SECTOR_NAMES: Record<string, string> = {
    '101': 'Basic Materials',
    '102': 'Consumer Cyclical',
    '103': 'Financial Services',
    '104': 'Real Estate',
    '205': 'Consumer Defensive',
    '206': 'Healthcare',
    '207': 'Utilities',
    '308': 'Communication Services',
    '309': 'Energy',
    '310': 'Industrials',
    '311': 'Technology',
};

const CASH_OR_DERIVATIVE_TYPES = new Set(['C', 'CA', 'CH', 'CS', 'CU', 'QQ', 'EL', 'EX']);
const UNDERLYING_FUND_TYPES = new Set(['FE', 'FO']);
const EQUITY_HOLDING_TYPES = new Set(['E', 'ER', 'EU', 'EW', 'P', 'FC']);
const BOND_HOLDING_TYPES = new Set([
    'B',
    'BC',
    'BD',
    'BG',
    'BH',
    'BR',
    'BT',
    'BY',
    'BZ',
    'CN',
    'CP',
    'CT',
    'DS',
    'GC',
    'GM',
    'GS',
    'IP',
    'NB',
    'NC',
    'NR',
    'TF',
    'TP',
]);

interface CachedTokenEntry {
    token: string;
    expiresAtMs: number;
}

interface TokenState {
    cached: CachedTokenEntry | null;
    inFlight: Promise<string | null> | null;
    inFlightRefresh: Promise<string | null> | null;
    activeAttempt: symbol | null;
}

export interface CibcCatalogue {
    tickerToSecId: Map<string, string>;
    isinToSecId: Map<string, string>;
    secIdToTicker: Map<string, string>;
}

interface CachedCatalogueEntry {
    catalogue: CibcCatalogue;
    expiresAtMs: number;
}

interface CachedXlsxEntry {
    workbook: XlsxWorkbook;
    expiresAtMs: number;
}

const moduleTokenState: TokenState = {
    cached: null,
    inFlight: null,
    inFlightRefresh: null,
    activeAttempt: null,
};
let cachedCatalogueEntry: CachedCatalogueEntry | null = null;
let inFlightCataloguePromise: Promise<CibcCatalogue | null> | null = null;
let cachedXlsxEntry: CachedXlsxEntry | null = null;
let inFlightXlsxPromise: Promise<XlsxWorkbook | null> | null = null;

/**
 * Clears module-level Morningstar token, screener catalogue, and daily XLSX caches (for unit tests).
 */
export function resetCibcCachesForTests(): void {
    moduleTokenState.cached = null;
    moduleTokenState.inFlight = null;
    moduleTokenState.inFlightRefresh = null;
    moduleTokenState.activeAttempt = null;
    cachedCatalogueEntry = null;
    inFlightCataloguePromise = null;
    cachedXlsxEntry = null;
    inFlightXlsxPromise = null;
}

function warnDiagnostic(ctx: IssuerLookupContext, msg: string): void {
    emitIssuerDiagnostic(ctx, msg);
}

function roundWeight(weight: number): number {
    return Math.round(weight * 1_000_000) / 1_000_000;
}

const PLACEHOLDER_TICKERS = new Set(['-', '--', 'N/A', 'NA', 'NONE', 'NULL', 'CASH']);

function firstNonEmptyString(...values: unknown[]): string | undefined {
    for (const value of values) {
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed) return trimmed;
        }
    }
    return undefined;
}

function normalizeTickerValue(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim().toUpperCase();
    if (!trimmed || PLACEHOLDER_TICKERS.has(trimmed)) return undefined;
    return trimmed;
}

function normalizeWeightMap(
    totals: Map<string, number>,
    denominator: number
): AllocationWeightEntry[] {
    if (totals.size === 0 || denominator <= 0) return [];
    return Array.from(totals.entries())
        .map(([key, val]) => ({ key, weight: roundWeight(val / denominator) }))
        .filter((entry) => entry.weight >= 1e-6)
        .sort((a, b) => b.weight - a.weight)
        .map((entry) => ({ [entry.key]: entry.weight }));
}

function parseFiniteNumber(raw: unknown): number | undefined {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) ? raw : undefined;
    }
    if (typeof raw === 'string') {
        const cleaned = raw.replace(/[%,$\s]/g, '');
        if (!cleaned || cleaned === '-' || cleaned === '--') return undefined;
        const parsed = Number(cleaned);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

function isValidSecId(raw: unknown): raw is string {
    return typeof raw === 'string' && VALID_SEC_ID_PATTERN.test(raw.trim());
}

/**
 * Resolves a Yahoo-style Canadian ETF symbol (e.g. `CUDC-F.TO`, `CTUE-U.TO`, `CUEI.TO`)
 * into ordered CIBC catalogue lookup candidates, preserving share-class suffixes before bare base.
 */
export function resolveCibcTickerCandidates(symbol: string): string[] | null {
    const trimmed = symbol.trim().toUpperCase();
    if (!trimmed || trimmed.endsWith('=X') || trimmed.startsWith('^')) {
        return null;
    }
    if (!/\.(TO|NE|V|CN)$/.test(trimmed)) {
        return null;
    }

    const base = trimmed.replace(/\.(TO|NE|V|CN)$/, '');
    const candidates = [base];
    const suffixMatch = base.match(/^(.+?)([.-](F|U|H))$/);
    if (suffixMatch) {
        const prefix = suffixMatch[1];
        const letter = suffixMatch[3];
        candidates.push(`${prefix}.${letter}`, `${prefix}-${letter}`, prefix);
    }

    return Array.from(new Set(candidates));
}

function parseJwtExpirationMs(token: string): number | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (base64.length % 4)) % 4;
        const decoded = Buffer.from(base64 + '='.repeat(padLen), 'base64').toString('utf8');
        const payload = JSON.parse(decoded) as { exp?: unknown };
        if (typeof payload.exp === 'number' && Number.isFinite(payload.exp) && payload.exp > 0) {
            return payload.exp * 1000;
        }
    } catch {
        return null;
    }
    return null;
}

async function fetchCibcMorningstarToken(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    forceRefresh = false,
    tokenState: TokenState = moduleTokenState
): Promise<string | null> {
    const now = Date.now();

    if (forceRefresh) {
        tokenState.cached = null;
        if (tokenState.inFlightRefresh) {
            return tokenState.inFlightRefresh;
        }
    } else {
        if (tokenState.cached && now < tokenState.cached.expiresAtMs) {
            return tokenState.cached.token;
        }
        if (tokenState.inFlight) {
            return tokenState.inFlight;
        }
    }

    const attemptId = Symbol();
    tokenState.activeAttempt = attemptId;

    const promise = (async (): Promise<string | null> => {
        try {
            const res = await requester(CIBC_MORNINGSTAR_TOKEN_URL, {
                method: 'POST',
                body: '',
                headers: {
                    ...CIBC_BROWSER_HEADERS,
                    'Content-Length': '0',
                },
            });
            if (!res.ok) {
                await res.body?.cancel().catch(() => {});
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Morningstar token endpoint returned HTTP ${res.status} for ${ctx.symbol}`
                );
                return null;
            }

            const payload = (await res.json().catch(() => null)) as {
                access_token?: unknown;
            } | null;
            const accessToken =
                typeof payload?.access_token === 'string' ? payload.access_token.trim() : '';
            if (!accessToken) {
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Morningstar token response missing access_token for ${ctx.symbol}`
                );
                return null;
            }

            const expMs = parseJwtExpirationMs(accessToken);
            const expiresAtMs =
                expMs !== null ? expMs - TOKEN_REFRESH_MARGIN_MS : Date.now() + DEFAULT_TOKEN_TTL_MS;

            // # Reason: Only cache if this request was not superseded by a concurrent forceRefresh.
            if (tokenState.activeAttempt === attemptId) {
                tokenState.cached = { token: accessToken, expiresAtMs };
            }
            return accessToken;
        } catch (error) {
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] Morningstar token request failed for ${ctx.symbol}: ${error instanceof Error ? error.message : String(error)}`
            );
            return null;
        } finally {
            if (tokenState.activeAttempt === attemptId) {
                tokenState.inFlight = null;
                tokenState.inFlightRefresh = null;
            }
        }
    })();

    tokenState.inFlight = promise;
    if (forceRefresh) {
        tokenState.inFlightRefresh = promise;
    }
    return promise;
}

async function sendAuthorizedMorningstarRequest(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    url: string,
    tokenState: TokenState = moduleTokenState
): Promise<Response | null> {
    const token = await fetchCibcMorningstarToken(ctx, requester, false, tokenState);
    if (!token) return null;

    const sendWithToken = async (bearerToken: string): Promise<Response | null> => {
        try {
            return await requester(url, {
                method: 'GET',
                headers: {
                    ...CIBC_BROWSER_HEADERS,
                    Authorization: `Bearer ${bearerToken}`,
                },
            });
        } catch (error) {
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] Morningstar API request failed for ${ctx.symbol}: ${error instanceof Error ? error.message : String(error)}`
            );
            return null;
        }
    };

    let res = await sendWithToken(token);
    if (!res) return null;
    if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        const refreshedToken = await fetchCibcMorningstarToken(ctx, requester, true, tokenState);
        if (!refreshedToken) return null;

        res = await sendWithToken(refreshedToken);
        if (!res) return null;
    }

    // # Reason: Morningstar's ecint edge intermittently returns transient 5xx on cold security pods;
    // retry up to 2 times with short backoff before failing soft.
    for (let attempt = 1; attempt <= 2 && res.status >= 500 && res.status < 600; attempt++) {
        await res.body?.cancel().catch(() => {});
        if (!ctx.fetchFn) {
            await new Promise((r) => setTimeout(r, 250 * attempt));
        }
        const activeToken = await fetchCibcMorningstarToken(ctx, requester, false, tokenState);
        if (!activeToken) return null;
        res = await sendWithToken(activeToken);
        if (!res) return null;
    }

    return res;
}

async function discoverCibcCatalogue(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    tokenState: TokenState = moduleTokenState,
    lookupCache?: { catalogue?: CibcCatalogue | null }
): Promise<CibcCatalogue | null> {
    if (lookupCache?.catalogue) {
        return lookupCache.catalogue;
    }
    const now = Date.now();
    if (!ctx.fetchFn && cachedCatalogueEntry && now < cachedCatalogueEntry.expiresAtMs) {
        return cachedCatalogueEntry.catalogue;
    }
    if (!ctx.fetchFn && inFlightCataloguePromise) {
        return inFlightCataloguePromise;
    }

    const promise = (async (): Promise<CibcCatalogue | null> => {
        try {
            const url = new URL(MORNINGSTAR_SCREENER_URL);
            url.searchParams.set('page', '1');
            url.searchParams.set('pageSize', '200');
            url.searchParams.set('outputType', 'json');
            url.searchParams.set('version', '1');
            url.searchParams.set('languageId', 'en-CA');
            url.searchParams.set('currencyId', 'CAD');
            url.searchParams.set('universeIds', CIBC_ETF_UNIVERSE_ID);
            url.searchParams.set(
                'securityDataPoints',
                'secId,ticker,isin,customFundName,globalAssetClassName'
            );

            const res = await sendAuthorizedMorningstarRequest(
                ctx,
                requester,
                url.toString(),
                tokenState
            );
            if (!res) return null;
            if (!res.ok) {
                await res.body?.cancel().catch(() => {});
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Screener returned HTTP ${res.status} for ${ctx.symbol}`
                );
                return null;
            }

            const json = (await res.json().catch(() => null)) as {
                rows?: unknown;
                results?: unknown;
                data?: unknown;
            } | null;
            const rawRows = Array.isArray(json?.rows)
                ? json.rows
                : Array.isArray(json?.results)
                  ? json.results
                  : Array.isArray(json?.data)
                    ? json.data
                    : [];

            const tickerToSecId = new Map<string, string>();
            const isinToSecId = new Map<string, string>();
            const secIdToTicker = new Map<string, string>();

            for (const row of rawRows) {
                if (!row || typeof row !== 'object') continue;
                const rec = row as Record<string, unknown>;
                const secId = typeof rec.secId === 'string' ? rec.secId.trim() : '';
                if (!isValidSecId(secId)) continue;

                const rawTicker = typeof rec.ticker === 'string' ? rec.ticker.trim().toUpperCase() : '';
                const cleanTicker = rawTicker.replace(/\.(TO|NE|V|CN)$/, '');
                if (cleanTicker) {
                    tickerToSecId.set(cleanTicker, secId);
                    secIdToTicker.set(secId, cleanTicker);
                }

                const isin = typeof rec.isin === 'string' ? rec.isin.trim().toUpperCase() : '';
                if (/^[A-Z]{2}[A-Z0-9]{10}$/.test(isin)) {
                    isinToSecId.set(isin, secId);
                }
            }

            const catalogue: CibcCatalogue = { tickerToSecId, isinToSecId, secIdToTicker };
            if (lookupCache) {
                lookupCache.catalogue = catalogue;
            }
            if (!ctx.fetchFn && tickerToSecId.size > 0) {
                cachedCatalogueEntry = {
                    catalogue,
                    expiresAtMs: Date.now() + CATALOGUE_CACHE_TTL_MS,
                };
            }
            return catalogue;
        } finally {
            if (!ctx.fetchFn) {
                inFlightCataloguePromise = null;
            }
        }
    })();

    if (!ctx.fetchFn) {
        inFlightCataloguePromise = promise;
    }
    return promise;
}

export interface MorningstarBreakdownValue {
    Type?: unknown;
    Value?: unknown;
}

export interface MorningstarExposureEntry {
    Type?: unknown;
    SalePosition?: unknown;
    NotClassified?: unknown;
    BreakdownValues?: MorningstarBreakdownValue[];
}

export interface MorningstarHoldingRow {
    Id?: unknown;
    PerformanceId?: unknown;
    SecurityName?: unknown;
    ExternalName?: unknown;
    DetailHoldingTypeId?: unknown;
    HoldingType?: unknown;
    Weighting?: unknown;
    Ticker?: unknown;
    ISIN?: unknown;
    CountryId?: unknown;
    Country?: unknown;
    Sector?: unknown;
    GlobalSectorId?: unknown;
    SectorCode?: unknown;
}

export interface MorningstarHoldingAggregate {
    SalePosition?: unknown;
    HoldingsType?: unknown;
    NumberOfHolding?: unknown;
    NumberOfHoldings?: unknown;
    TotalHoldings?: unknown;
}

export interface MorningstarPortfolio {
    Date?: unknown;
    AssetAllocations?: MorningstarExposureEntry[];
    CountryExposure?: MorningstarExposureEntry[];
    GlobalStockSectorBreakdown?: MorningstarExposureEntry[];
    HoldingAggregates?: MorningstarHoldingAggregate[];
    PortfolioHoldings?: MorningstarHoldingRow[];
    Holdings?: MorningstarHoldingRow[];
}

export interface MorningstarSecuritySnapshot {
    Id?: unknown;
    Symbol?: unknown;
    Ticker?: unknown;
    Name?: unknown;
    Portfolios?: MorningstarPortfolio[];
}

async function fetchMorningstarSnapshots(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    secIds: string[],
    tokenState: TokenState = moduleTokenState
): Promise<Map<string, MorningstarSecuritySnapshot>> {
    const validIds = Array.from(
        new Set(secIds.map((id) => id.trim()).filter((id) => isValidSecId(id)))
    );
    const result = new Map<string, MorningstarSecuritySnapshot>();
    if (validIds.length === 0) return result;

    for (let i = 0; i < validIds.length; i += MAX_BATCH_IDS) {
        const batch = validIds.slice(i, i + MAX_BATCH_IDS);
        const url = new URL(MORNINGSTAR_MULTI_SECURITIES_URL);
        url.searchParams.set('currencyId', 'CAD');
        url.searchParams.set('ids', batch.join('|'));
        url.searchParams.set('idtype', 'msid');
        url.searchParams.set('languageId', 'en-CA');
        url.searchParams.set('responseViewFormat', 'json');
        url.searchParams.set('viewIds', 'CIBCSnapshot');

        const res = await sendAuthorizedMorningstarRequest(
            ctx,
            requester,
            url.toString(),
            tokenState
        );
        if (!res) continue;
        if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] Multi-securities returned HTTP ${res.status} for ${ctx.symbol}`
            );
            continue;
        }

        const json = (await res.json().catch(() => null)) as unknown;
        if (!Array.isArray(json)) {
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] Multi-securities returned invalid JSON payload for ${ctx.symbol}`
            );
            continue;
        }

        const arr = json as MorningstarSecuritySnapshot[];
        const batchSet = new Set(batch);
        const matchedIndices = new Set<number>();
        for (let idx = 0; idx < arr.length; idx++) {
            const item = arr[idx];
            if (!item || typeof item !== 'object') continue;
            const itemId = typeof item.Id === 'string' ? item.Id.trim() : '';
            if (itemId && batchSet.has(itemId)) {
                result.set(itemId, item);
                matchedIndices.add(idx);
            }
        }

        // # Reason: Morningstar returns `F0000...` Ids for mutual-fund `0P000...` queries
        // (e.g. Renaissance Global Growth Class O), so align remaining unmatched responses
        // in relative order when lengths match while skipping already-matched `batchSet` indices.
        if (arr.length === batch.length) {
            const unmatchedBatchIds = batch.filter((id) => !result.has(id));
            const unmatchedItems: Array<MorningstarSecuritySnapshot | null> = [];
            for (let idx = 0; idx < arr.length; idx++) {
                if (matchedIndices.has(idx)) continue;
                const item = arr[idx];
                if (item && typeof item === 'object') {
                    const itemId = typeof item.Id === 'string' ? item.Id.trim() : '';
                    if (itemId && batchSet.has(itemId)) continue;
                    unmatchedItems.push(item);
                } else {
                    unmatchedItems.push(null);
                }
            }
            if (unmatchedBatchIds.length === unmatchedItems.length) {
                for (let i = 0; i < unmatchedBatchIds.length; i++) {
                    const item = unmatchedItems[i];
                    if (item && Array.isArray(item.Portfolios) && item.Portfolios.length > 0) {
                        result.set(unmatchedBatchIds[i], item);
                    }
                }
            }
        }
    }

    return result;
}

function selectNetOrLongEntries<T extends { SalePosition?: unknown }>(
    entries: T[] | undefined | null
): T[] {
    if (!Array.isArray(entries) || entries.length === 0) return [];
    const net = entries.filter((e) => e && e.SalePosition === 'N');
    if (net.length > 0) return net;
    const long = entries.filter((e) => e && e.SalePosition === 'L');
    if (long.length > 0) return long;
    return entries.filter((e) => e && (e.SalePosition === undefined || e.SalePosition === null));
}

function resolveMorningstarCountryName(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (/^[A-Za-z]{3}$/.test(trimmed)) {
        return resolveIso3CountryName(trimmed) ?? undefined;
    }
    if (/^[A-Za-z]{2}$/.test(trimmed)) {
        if (trimmed.toUpperCase() === 'UK') return 'United Kingdom';
        return resolveIso2CountryName(trimmed) ?? undefined;
    }
    const normalized = normalizeCountryName(trimmed);
    return normalized !== 'Unspecified' ? normalized : undefined;
}

function resolveMorningstarSectorName(rawSector: unknown, rawSectorCode?: unknown): string | undefined {
    const candidates = [rawSectorCode, rawSector];
    for (const candidate of candidates) {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
            const key = String(candidate);
            const mapped = Object.hasOwn(MORNINGSTAR_SECTOR_NAMES, key)
                ? MORNINGSTAR_SECTOR_NAMES[key]
                : undefined;
            if (mapped) return mapped;
        }
        if (typeof candidate === 'string') {
            const trimmed = candidate.trim();
            if (!trimmed) continue;
            if (Object.hasOwn(MORNINGSTAR_SECTOR_NAMES, trimmed)) {
                return MORNINGSTAR_SECTOR_NAMES[trimmed];
            }
            const lower = trimmed.toLowerCase();
            if (['other', 'unclassified', 'unknown', 'n/a', 'na', '-', '--', 'cash'].includes(lower)) {
                continue;
            }
            const normalized = normalizeSectorName(trimmed);
            if (normalized !== 'Other / Unclassified') {
                return normalized;
            }
        }
    }
    return undefined;
}

/**
 * Identifies cash, currency sweeps, FX forwards, collateral, and fund-expense rows
 * that must be excluded even when Morningstar marks them with bond/other holding types.
 */
export function isIgnoredHoldingName(name: string): boolean {
    const cleaned = name.replace(/\s+/g, ' ').trim();
    if (!cleaned) return true;
    const lower = cleaned.toLowerCase();

    if (
        /^(?:canadian|u\.?s\.?|us|united\s+states|australian|new\s+zealand|hong\s+kong|singapore|taiwan|korean|chinese|japanese|british|swiss|mexican|brazilian|indian)?\s*(?:dollar|euro|yen|pound(?:\s+sterling)?|franc|krona|krone|won|rupee|yuan|renminbi|peso|real|rand|cash)(?:\s+currency)?$/i.test(
            lower
        )
    ) {
        return true;
    }

    if (
        /\b(?:cash\s*(?:&|and)?\s*(?:cash\s+)?equivalents?|cash\s+collateral|option\s+cash\s+coll|csh\s+swp|cash\s+sweep|short[- ]term\s+(?:investment\s+)?sweep)\b/i.test(
            lower
        ) ||
        /^(?:cad|usd|eur|gbp|jpy)\s+(?:cash|csh)\b/i.test(lower)
    ) {
        return true;
    }

    if (
        /\b(?:recv\s+ccy|pay\s+ccy|rec\s+(?:cad|usd|eur|gbp)|pay\s+(?:cad|usd|eur|gbp)|fx\s+forward|currency\s+forward|forward\s+contract|unrealized\s+(?:gain|loss|appreciation|depreciation)\s+on\s+forward)\b/i.test(
            lower
        )
    ) {
        return true;
    }

    if (
        /\b(?:other\s+assets(?:,?\s*less\s+liabilities)?|management\s+(?:expense|fee)|(?:hst|gst|qst)\s+expense)\b/i.test(
            lower
        ) ||
        /^(?:total|total\s+net\s+assets|net\s+assets|payables?|receivables?)$/i.test(lower)
    ) {
        return true;
    }

    return false;
}

export interface ParsedCibcUnderlyingFundRef {
    name: string;
    weightPct: number;
    performanceId?: string;
    isin?: string;
    id?: string;
    ticker?: string;
}

export interface ParsedCibcSnapshot {
    asOfDate?: string;
    isPredominantlyFixedIncome: boolean;
    equityPct: number;
    bondPct: number;
    cashPct: number;
    countryAllocations: AllocationWeightEntry[];
    sectorAllocations: AllocationWeightEntry[];
    rawDirectHoldings: UnderlyingHoldingEntry[];
    rawHoldingsWeightSum: number;
    fundChildren: ParsedCibcUnderlyingFundRef[];
    fundWeightPct: number;
    reportedTotalHoldings: number;
}

function extractReportedTotalHoldings(aggregates: MorningstarHoldingAggregate[] | undefined): number {
    const selected = selectNetOrLongEntries(aggregates);
    if (selected.length === 0) return 0;

    const getCount = (entry: MorningstarHoldingAggregate): number => {
        const val =
            parseFiniteNumber(entry.NumberOfHolding) ??
            parseFiniteNumber(entry.NumberOfHoldings) ??
            parseFiniteNumber(entry.TotalHoldings);
        return val !== undefined && val > 0 ? Math.round(val) : 0;
    };

    const totalEntry = selected.find(
        (e) =>
            e.HoldingsType === undefined ||
            e.HoldingsType === null ||
            e.HoldingsType === '' ||
            String(e.HoldingsType).trim().toLowerCase() === 'total'
    );
    if (totalEntry) {
        const count = getCount(totalEntry);
        if (count > 0) return count;
    }

    let stockBondSum = 0;
    for (const entry of selected) {
        const ht = typeof entry.HoldingsType === 'string' ? entry.HoldingsType.trim().toLowerCase() : '';
        if (ht === 'stock' || ht === 'equity' || ht === 'bond') {
            stockBondSum += getCount(entry);
        }
    }
    return stockBondSum;
}

function extractAssetAllocation(portfolio: MorningstarPortfolio): {
    hasAssetAllocation: boolean;
    equityPct: number;
    bondPct: number;
    cashPct: number;
} {
    const assetAllocEntries = selectNetOrLongEntries(
        Array.isArray(portfolio.AssetAllocations)
            ? portfolio.AssetAllocations.filter((e) => e && e.Type === 'MorningstarUSA5')
            : []
    );
    if (assetAllocEntries.length === 0) {
        return { hasAssetAllocation: false, equityPct: 0, bondPct: 0, cashPct: 0 };
    }

    const bvs = Array.isArray(assetAllocEntries[0].BreakdownValues)
        ? assetAllocEntries[0].BreakdownValues
        : [];
    const getVal = (code: string): number => {
        const match = bvs.find((bv) => bv && String(bv.Type) === code);
        const num = parseFiniteNumber(match?.Value);
        return num !== undefined ? Math.max(0, num) : 0;
    };
    return {
        hasAssetAllocation: true,
        equityPct: getVal('1') + getVal('2'),
        bondPct: getVal('3'),
        cashPct: getVal('4'),
    };
}

function computeCountryAllocations(
    countryEntries: MorningstarExposureEntry[],
    hasAssetAllocation: boolean,
    equityPct: number,
    bondPct: number
): AllocationWeightEntry[] {
    const countryTotals = new Map<string, number>();
    let totalSleeveWeight = 0;
    let countryAllocatedSum = 0;

    const validCountryEntries = countryEntries.filter(
        (e) => e.Type === 'Equity' || e.Type === 'Bond'
    );
    for (const entry of validCountryEntries) {
        const bvs = Array.isArray(entry.BreakdownValues) ? entry.BreakdownValues : [];
        let rawSleeveSum = 0;
        for (const bv of bvs) {
            const val = parseFiniteNumber(bv?.Value);
            if (val !== undefined && val > 0) {
                rawSleeveSum += val;
            }
        }
        if (rawSleeveSum <= 0) continue;

        let sleeveWeight: number;
        const notClassified = parseFiniteNumber(entry.NotClassified);
        if (notClassified !== undefined) {
            sleeveWeight = Math.max(0, Math.min(100, 100 - notClassified));
        } else if (hasAssetAllocation) {
            const assetSleeve = entry.Type === 'Bond' ? bondPct : equityPct;
            if (assetSleeve > 0) {
                sleeveWeight = Math.min(100, assetSleeve);
            } else {
                sleeveWeight = validCountryEntries.length === 1 ? 100 : 0;
            }
        } else {
            sleeveWeight = validCountryEntries.length === 1 ? 100 : 0;
        }

        if (sleeveWeight <= 0) continue;
        totalSleeveWeight += sleeveWeight;

        const sleeveNormDenom = rawSleeveSum >= 98 ? rawSleeveSum : 100;
        for (const bv of bvs) {
            const val = parseFiniteNumber(bv?.Value);
            if (val === undefined || val <= 0) continue;
            const countryName =
                typeof bv.Type === 'string' ? resolveIso3CountryName(bv.Type) : null;
            if (!countryName) continue;

            const weighted = sleeveWeight * (val / sleeveNormDenom);
            countryTotals.set(countryName, (countryTotals.get(countryName) ?? 0) + weighted);
            countryAllocatedSum += weighted;
        }
    }

    const countryFinalDenom =
        totalSleeveWeight >= 98 &&
        countryAllocatedSum > 0 &&
        countryAllocatedSum / totalSleeveWeight >= 0.98
            ? countryAllocatedSum
            : 100;

    return normalizeWeightMap(countryTotals, countryFinalDenom);
}

function computeSectorAllocations(
    sectorEntries: MorningstarExposureEntry[],
    isPredominantlyFixedIncome: boolean,
    hasAssetAllocation: boolean,
    equityPct: number
): AllocationWeightEntry[] {
    if (isPredominantlyFixedIncome || sectorEntries.length === 0) {
        return [];
    }

    const sectorTotals = new Map<string, number>();
    let sectorAllocatedSum = 0;

    const entry = sectorEntries[0];
    const bvs = Array.isArray(entry.BreakdownValues) ? entry.BreakdownValues : [];
    let rawSectorSum = 0;
    for (const bv of bvs) {
        const val = parseFiniteNumber(bv?.Value);
        if (val !== undefined && val > 0) {
            rawSectorSum += val;
        }
    }

    if (rawSectorSum > 0) {
        let equitySleeveWeight: number;
        const notClassified = parseFiniteNumber(entry.NotClassified);
        if (notClassified !== undefined) {
            equitySleeveWeight = Math.max(0, Math.min(100, 100 - notClassified));
        } else if (hasAssetAllocation && equityPct > 0) {
            equitySleeveWeight = Math.min(100, equityPct);
        } else {
            equitySleeveWeight = 100;
        }

        if (equitySleeveWeight > 0) {
            const sectorNormDenom = rawSectorSum >= 98 ? rawSectorSum : 100;
            for (const bv of bvs) {
                const val = parseFiniteNumber(bv?.Value);
                if (val === undefined || val <= 0) continue;
                const typeKey = String(bv.Type);
                const sectorName = Object.hasOwn(MORNINGSTAR_SECTOR_NAMES, typeKey)
                    ? MORNINGSTAR_SECTOR_NAMES[typeKey]
                    : undefined;
                if (!sectorName) continue;

                const weighted = equitySleeveWeight * (val / sectorNormDenom);
                sectorTotals.set(sectorName, (sectorTotals.get(sectorName) ?? 0) + weighted);
                sectorAllocatedSum += weighted;
            }
        }
    }

    const sectorFinalDenom = sectorAllocatedSum >= 98 ? sectorAllocatedSum : 100;
    return normalizeWeightMap(sectorTotals, sectorFinalDenom);
}

function extractHoldingsAndChildren(
    rawHoldings: MorningstarHoldingRow[],
    isPredominantlyFixedIncome: boolean
): {
    rawDirectHoldings: UnderlyingHoldingEntry[];
    rawHoldingsWeightSum: number;
    fundChildren: ParsedCibcUnderlyingFundRef[];
    fundWeightPct: number;
} {
    const rawDirectHoldings: UnderlyingHoldingEntry[] = [];
    const fundChildren: ParsedCibcUnderlyingFundRef[] = [];
    let rawHoldingsWeightSum = 0;
    let fundWeightPct = 0;

    for (const row of rawHoldings) {
        if (!row || typeof row !== 'object') continue;
        const rawNameStr = firstNonEmptyString(row.SecurityName, row.ExternalName) ?? '';
        const name = rawNameStr.replace(/\s+/g, ' ').trim();
        const weightPct = parseFiniteNumber(row.Weighting);
        if (!name || weightPct === undefined || weightPct <= 0) continue;

        const holdingType = (
            firstNonEmptyString(row.DetailHoldingTypeId, row.HoldingType) ?? ''
        ).toUpperCase();
        if (CASH_OR_DERIVATIVE_TYPES.has(holdingType)) continue;
        // # Reason: Check ignored cash/FX/expense names even on BT/bond rows because Morningstar
        // frequently classifies currency forwards ("Recv Ccy Rec Cad Pay Usd") as BT.
        if (isIgnoredHoldingName(name)) continue;

        const rawIsinStr = firstNonEmptyString(row.ISIN);
        const isin =
            rawIsinStr && /^[A-Z]{2}[A-Z0-9]{10}$/i.test(rawIsinStr)
                ? rawIsinStr.toUpperCase()
                : undefined;
        const ticker = normalizeTickerValue(row.Ticker);

        if (UNDERLYING_FUND_TYPES.has(holdingType)) {
            fundWeightPct += weightPct;
            fundChildren.push({
                name,
                weightPct,
                performanceId: firstNonEmptyString(row.PerformanceId),
                isin,
                id: firstNonEmptyString(row.Id),
                ticker,
            });
            continue;
        }

        let assetClass: UnderlyingHoldingAssetClass | null = null;
        if (EQUITY_HOLDING_TYPES.has(holdingType)) {
            assetClass = 'EQUITY';
        } else if (BOND_HOLDING_TYPES.has(holdingType)) {
            assetClass = 'BOND';
        } else if (!holdingType) {
            assetClass = isPredominantlyFixedIncome ? 'BOND' : 'EQUITY';
        }

        if (!assetClass) continue;

        const country =
            resolveMorningstarCountryName(firstNonEmptyString(row.CountryId, row.Country)) ??
            (isin ? resolveIso2CountryName(isin.slice(0, 2)) ?? undefined : undefined);
        const rawSectorCode =
            firstNonEmptyString(row.GlobalSectorId, row.SectorCode) ??
            (typeof row.GlobalSectorId === 'number' ? row.GlobalSectorId : row.SectorCode);
        const sector =
            assetClass === 'EQUITY'
                ? resolveMorningstarSectorName(row.Sector, rawSectorCode)
                : undefined;

        rawHoldingsWeightSum += weightPct;
        rawDirectHoldings.push({
            name,
            ticker,
            isin,
            country,
            sector,
            assetClass,
            weight: weightPct / 100,
            source: 'cibc',
        });
    }

    return {
        rawDirectHoldings,
        rawHoldingsWeightSum,
        fundChildren,
        fundWeightPct,
    };
}

/**
 * Parses a single Morningstar `CIBCSnapshot` security payload into normalized sovereign
 * country allocations, GICS sector weights, direct equity/bond holdings, and FOF child links.
 */
export function parseCibcMorningstarSnapshot(
    snapshot: MorningstarSecuritySnapshot
): ParsedCibcSnapshot | null {
    const portfolio = Array.isArray(snapshot?.Portfolios) ? snapshot.Portfolios[0] : undefined;
    if (!portfolio || typeof portfolio !== 'object') return null;

    let asOfDate: string | undefined;
    if (typeof portfolio.Date === 'string') {
        const dateMatch = portfolio.Date.trim().match(/^(\d{4}-\d{2}-\d{2})/);
        if (dateMatch) asOfDate = dateMatch[1];
    }

    const { hasAssetAllocation, equityPct, bondPct, cashPct } = extractAssetAllocation(portfolio);
    const countryEntries = selectNetOrLongEntries(portfolio.CountryExposure);
    const sectorEntries = selectNetOrLongEntries(portfolio.GlobalStockSectorBreakdown);
    const hasPositiveSectorBreakdown = sectorEntries.some(
        (entry) =>
            Array.isArray(entry.BreakdownValues) &&
            entry.BreakdownValues.some((bv) => {
                const v = parseFiniteNumber(bv?.Value);
                return v !== undefined && v > 0;
            })
    );

    const isPredominantlyFixedIncome = hasAssetAllocation
        ? bondPct > 50 && equityPct < 10
        : countryEntries.length > 0 &&
          countryEntries.every((e) => e.Type === 'Bond') &&
          !hasPositiveSectorBreakdown;

    const countryAllocations = computeCountryAllocations(
        countryEntries,
        hasAssetAllocation,
        equityPct,
        bondPct
    );
    const sectorAllocations = computeSectorAllocations(
        sectorEntries,
        isPredominantlyFixedIncome,
        hasAssetAllocation,
        equityPct
    );

    const rawHoldings =
        Array.isArray(portfolio.PortfolioHoldings) && portfolio.PortfolioHoldings.length > 0
            ? portfolio.PortfolioHoldings
            : Array.isArray(portfolio.Holdings)
              ? portfolio.Holdings
              : [];
    const { rawDirectHoldings, rawHoldingsWeightSum, fundChildren, fundWeightPct } =
        extractHoldingsAndChildren(rawHoldings, isPredominantlyFixedIncome);

    const reportedTotalHoldings = extractReportedTotalHoldings(portfolio.HoldingAggregates);

    return {
        asOfDate,
        isPredominantlyFixedIncome,
        equityPct,
        bondPct,
        cashPct,
        countryAllocations,
        sectorAllocations,
        rawDirectHoldings,
        rawHoldingsWeightSum,
        fundChildren,
        fundWeightPct,
        reportedTotalHoldings,
    };
}

const CURRENCY_PAR_VALUE_SUFFIX_PATTERN =
    /\s+(?:USD|CAD|EUR|GBP|JPY|HKD|TWD|KRW|INR|CNY|CNH|CHF|AUD|NZD|SEK|NOK|DKK|SGD|BRL|MXN|ZAR|PLN|TRY|IDR|MYR|THB|PHP|AED|SAR|QAR|KWD|CLP|COP|PEN|ILS|HUF|CZK)\s*\d*(?:\.\d+)?$/i;

const XLSX_CURRENCY_TOKEN_PATTERN =
    /\b(USD|CAD|EUR|GBP|JPY|HKD|TWD|KRW|INR|CNY|CNH|CHF|AUD|NZD|SEK|NOK|DKK|SGD|BRL|MXN|ZAR|PLN|TRY|IDR|MYR|THB|PHP|AED|SAR|QAR|KWD|CLP|COP|PEN|ILS|HUF|CZK)(?=\s*\d*(?:\.\d+)?(?:\s|$))/i;

const XLSX_CURRENCY_TO_COUNTRY: Record<string, string> = {
    USD: 'United States',
    CAD: 'Canada',
    EUR: 'European Union',
    GBP: 'United Kingdom',
    JPY: 'Japan',
    HKD: 'Hong Kong',
    TWD: 'Taiwan',
    KRW: 'South Korea',
    INR: 'India',
    CNY: 'China',
    CNH: 'China',
    CHF: 'Switzerland',
    AUD: 'Australia',
    NZD: 'New Zealand',
    SEK: 'Sweden',
    NOK: 'Norway',
    DKK: 'Denmark',
    SGD: 'Singapore',
    BRL: 'Brazil',
    MXN: 'Mexico',
    ZAR: 'South Africa',
    PLN: 'Poland',
    TRY: 'Turkey',
    IDR: 'Indonesia',
    MYR: 'Malaysia',
    THB: 'Thailand',
    PHP: 'Philippines',
    AED: 'United Arab Emirates',
    SAR: 'Saudi Arabia',
    QAR: 'Qatar',
    KWD: 'Kuwait',
    CLP: 'Chile',
    COP: 'Colombia',
    PEN: 'Peru',
    ILS: 'Israel',
    HUF: 'Hungary',
    CZK: 'Czech Republic',
};

// Known CIBC Daily XLSX wrapper names -> child CIBC ETF sheet ticker for Morningstar-outage FOF fallback
const CIBC_XLSX_WRAPPER_NAME_TO_TICKER: Array<[RegExp, string]> = [
    [/\bavantis\s+cibc\s+u\.?\s*s\.?\s+all\s+cap\b/i, 'CAUS'],
    [/\bavantis\s+cibc\s+(?:cdn|canadian)\s+equity\b/i, 'CACE'],
    [/\bavantis\s+cibc\s+(?:intl|international)\s+(?:eqty|equity)\b/i, 'CADE'],
    [/\bavantis\s+cibc\s+emerging\s+ma/i, 'CAEM'],
    [/\bavantis\s+cibc\s+global\s+smal/i, 'CASV'],
    [/\bavantis\s+cibc\s+u\.?\s*s\.?\s+large\b/i, 'CALV'],
    [/\bavantis\s+cibc\s+u\.?\s*s\.?\s+small\b/i, 'CAUV'],
    [/\bcibc\s+(?:msci\s+)?(?:usa|u\.?\s*s\.?)\s+eq/i, 'CUEI'],
    [/\bcibc\s+(?:msci\s+)?(?:cad|canadian)\s+eq/i, 'CCEI'],
    [/\bcibc\s+(?:msci\s+)?(?:eafe|intl|international)\s+eq/i, 'CIEI'],
    [/\bcibc\s+(?:msci\s+)?(?:em|emerging\s+markets?)\s+eq/i, 'CEMI'],
    [/\bcibc\s+canadian\s+short[- ]term\s+bond\s+index\b/i, 'CSBI'],
    [/\bcibc\s+canadian\s+bond\s+index\b/i, 'CCBI'],
    [/\bcibc\s+global\s+bond\s+ex[- ]cda\b/i, 'CGBI'],
    [/\bcibc\s+asset\s+active\s+invt\s+grade\s+corpor/i, 'CACB'],
    [/\bcibc\s+active\s+invt\s+fltg\b/i, 'CFRN'],
];

const CIBC_XLSX_SINGLE_COUNTRY_SHEETS: Record<string, string> = {
    CAUS: 'United States',
    CALV: 'United States',
    CAUV: 'United States',
    CUEI: 'United States',
    CUEH: 'United States',
    CQLU: 'United States',
    CUDC: 'United States',
    'CUDC.F': 'United States',
    CCUL: 'United States',
    CCUS: 'United States',
    'CTUE.U': 'United States',
    'CTUF.U': 'United States',
    'CTUG.U': 'United States',
    'CTUH.U': 'United States',
    'CTUI.U': 'United States',
    CACE: 'Canada',
    CCEI: 'Canada',
    CQLC: 'Canada',
    CCCB: 'Canada',
    CCDC: 'Canada',
    CCBI: 'Canada',
    CSBI: 'Canada',
    CALB: 'Canada',
    CSTB: 'Canada',
    CTBC: 'Canada',
    CTBD: 'Canada',
    CTBE: 'Canada',
    CTBF: 'Canada',
    CTBG: 'Canada',
};

function inferCountryFromXlsxSecurityName(rawName: string): string | undefined {
    const match = rawName.match(XLSX_CURRENCY_TOKEN_PATTERN);
    if (!match) return undefined;
    return XLSX_CURRENCY_TO_COUNTRY[match[1].toUpperCase()];
}

function detectCibcXlsxChildTicker(rawName: string): string | null {
    for (const [pattern, ticker] of CIBC_XLSX_WRAPPER_NAME_TO_TICKER) {
        if (pattern.test(rawName)) {
            return ticker;
        }
    }
    return null;
}

const TRAILING_CUSTODIAN_TOKEN_PATTERN =
    /\s+(?:COM|COMMON\s+STOCK|COMMON|ORD|ORDINARY|SHS|SHARES|STK|NPV|REG|REGISTERED|SPON|SPONSORED|ADR|ADS|GDR|144A|REGS|REG\s+S|NVDR)$/i;

// # Reason: Exclude bare "canada" so Canadian equities like ROYAL BANK OF CANADA
// or NATIONAL BANK OF CANADA are never misclassified as bonds; match Canadian sovereign
// / agency bond phrasing explicitly instead.
const BOND_NAME_HINT_PATTERN =
    /\b(?:bond|note|notes|debenture|treasury|t-?bill|govt|government|province|provincial|due)\b|\b(?:canada\s+(?:govt?|government|housing\s+trust|t-?bill|treasury)|government\s+of\s+canada)\b|%/i;

/**
 * Strips CIBC Mellon / custodian trailing descriptors (par values, currency codes,
 * `COM`, `NPV`, `ADR`, `GDR 144A`, `SHS`) while preserving share classes (`CLASS A`, `CL A`, `PFD`).
 */
export function cleanCibcXlsxSecurityName(raw: string): string {
    let cleaned = raw.replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';

    // Remove inline `COM` directly preceding a share-class marker (e.g. `ALPHABET INC COM CL A`)
    cleaned = cleaned.replace(
        /(?<=\s)(?:COM|COMMON(?:\s+STOCK)?)\s+(?=(?:CL|CLASS|SER|SERIES)\s+[A-Z0-9]+\b)/gi,
        ''
    );

    const hasBondHint = BOND_NAME_HINT_PATTERN.test(cleaned) || /\d{2,4}\/\d{2}\/\d{2,4}/.test(cleaned);

    let prev = '';
    while (cleaned !== prev) {
        prev = cleaned;
        cleaned = cleaned.replace(CURRENCY_PAR_VALUE_SUFFIX_PATTERN, '').trim();
        cleaned = cleaned.replace(TRAILING_CUSTODIAN_TOKEN_PATTERN, '').trim();
        if (!hasBondHint) {
            cleaned = cleaned.replace(/\s+0\.\d+$/, '').trim();
        }
    }

    // Normalize custodian `SH B` / `SH A` suffix into canonical `CL B` / `CL A`
    cleaned = cleaned.replace(/(?<=\s)SH\s+([A-Z])$/i, (_m, cls: string) => `CL ${cls.toUpperCase()}`);
    return cleaned.replace(/\s+/g, ' ').trim();
}

function isWrapperEtfName(name: string): boolean {
    const trimmed = name.trim();
    if (!trimmed) return false;
    return (
        /^ishares\b/i.test(trimmed) ||
        /\bcibc\b.*\betf\b/i.test(trimmed) ||
        /\b(?:ishares|vanguard|bmo|td|invesco|horizons|global\s+x|purpose|spdr)\b.*\betf\b/i.test(
            trimmed
        ) ||
        /\betf\s+trust\b/i.test(trimmed)
    );
}

function findHeaderIndex(headersLower: string[], candidates: string[]): number {
    for (const candidate of candidates) {
        const idx = headersLower.indexOf(candidate);
        if (idx !== -1) return idx;
    }
    return -1;
}

function normalizeXlsxDate(rawDate: string): string {
    const trimmed = rawDate.trim();
    const isoMatch = trimmed.match(/(\d{4}-\d{2}-\d{2})/);
    if (isoMatch) return isoMatch[1];

    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
        const d = new Date(parsed);
        const yyyy = d.getUTCFullYear();
        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(d.getUTCDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }
    return trimmed;
}

export interface ParsedCibcXlsxHoldingRow {
    rawName: string;
    cleanName: string;
    ticker?: string;
    isin?: string;
    country?: string;
    sector?: string;
    assetClass?: UnderlyingHoldingAssetClass;
    weightPct: number;
}

export interface ParsedCibcXlsxChildRef {
    rawName: string;
    ticker: string;
    weightPct: number;
}

/**
 * Parses a single worksheet from CIBC's daily ETF holdings workbook into cleaned equity/bond rows,
 * filtering out cash, FX forwards, custodian expenses, and wrapper ETF positions (while surfacing
 * recognized CIBC child ETF wrappers separately for recursive FOF fallback).
 */
export function parseCibcDailyXlsxSheet(rows: string[][]): {
    holdings: ParsedCibcXlsxHoldingRow[];
    childWrappers: ParsedCibcXlsxChildRef[];
    asOfDate?: string;
} {
    let headerIdx = -1;
    let asOfDate: string | undefined;
    const searchLimit = Math.min(rows.length, 25);

    for (let i = 0; i < searchLimit; i++) {
        const lower = rows[i].map((c) => c.trim().toLowerCase());
        const hasName =
            lower.includes('security name') ||
            lower.includes('holding name') ||
            lower.includes('name') ||
            lower.includes('security description') ||
            lower.includes('description');
        const hasWeight =
            lower.includes('weight (%)') ||
            lower.includes('weight %') ||
            lower.includes('weight') ||
            lower.includes('% of net assets') ||
            lower.includes('% weight') ||
            lower.includes('portfolio weight') ||
            lower.includes('portfolio weight (%)') ||
            lower.includes('market weight');

        if (hasName && hasWeight) {
            headerIdx = i;
            break;
        }

        const joined = rows[i].filter(Boolean).join(' ');
        const dateMatch = joined.match(
            /(\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})/i
        );
        if (dateMatch && !asOfDate) {
            asOfDate = normalizeXlsxDate(dateMatch[1]);
        }
    }

    if (headerIdx < 0) {
        return { holdings: [], childWrappers: [], asOfDate };
    }

    const headersLower = rows[headerIdx].map((h) => h.trim().toLowerCase());
    const colIdx = {
        name: findHeaderIndex(headersLower, [
            'security name',
            'holding name',
            'name',
            'security description',
            'description',
        ]),
        ticker: findHeaderIndex(headersLower, ['ticker', 'symbol']),
        isin: findHeaderIndex(headersLower, ['isin']),
        assetClass: findHeaderIndex(headersLower, ['asset class', 'asset type', 'security type']),
        sector: findHeaderIndex(headersLower, ['sector', 'gics sector']),
        country: findHeaderIndex(headersLower, ['country', 'region']),
        weight: findHeaderIndex(headersLower, [
            'weight (%)',
            'weight %',
            '% of net assets',
            '% weight',
            'portfolio weight (%)',
            'portfolio weight',
            'market weight',
            'weight',
        ]),
    };

    const weightHeader = colIdx.weight >= 0 ? headersLower[colIdx.weight] : '';
    const headerExplicitlyPercent = weightHeader.includes('%') || weightHeader.includes('percent');

    interface RawRowCandidate {
        rawName: string;
        cleanName: string;
        ticker?: string;
        isin?: string;
        country?: string;
        sector?: string;
        assetClass?: UnderlyingHoldingAssetClass;
        rawWeight: number;
    }

    interface RawChildCandidate {
        rawName: string;
        ticker: string;
        rawWeight: number;
    }

    const candidates: RawRowCandidate[] = [];
    const rawChildren: RawChildCandidate[] = [];
    let rawWeightSum = 0;
    let maxRawWeight = 0;

    for (let r = headerIdx + 1; r < rows.length; r++) {
        const cells = rows[r];
        if (!cells || cells.every((c) => !c)) {
            if (candidates.length > 0 || rawChildren.length > 0) break;
            continue;
        }

        const rawName = (colIdx.name >= 0 ? cells[colIdx.name] : cells[0])?.trim() || '';
        if (!rawName) continue;
        if (/^(?:total|grand\s+total|holdings\s+total|total\s+net\s+assets)\b/i.test(rawName)) {
            break;
        }

        const rawWeight = colIdx.weight >= 0 ? parseFiniteNumber(cells[colIdx.weight]) : undefined;
        if (rawWeight === undefined || rawWeight <= 0) continue;

        const rawAssetClass =
            colIdx.assetClass >= 0 ? cells[colIdx.assetClass]?.trim().toLowerCase() || '' : '';
        if (
            rawAssetClass &&
            /\b(cash|money market|currency|fx|forward|derivative|option|future)\b/i.test(
                rawAssetClass
            )
        ) {
            continue;
        }

        const cleanName = cleanCibcXlsxSecurityName(rawName);
        if (!cleanName) continue;
        if (isIgnoredHoldingName(rawName) || isIgnoredHoldingName(cleanName)) continue;

        const childTicker = detectCibcXlsxChildTicker(rawName);
        if (childTicker) {
            rawWeightSum += rawWeight;
            if (rawWeight > maxRawWeight) maxRawWeight = rawWeight;
            rawChildren.push({ rawName, ticker: childTicker, rawWeight });
            continue;
        }

        if (isWrapperEtfName(rawName) || isWrapperEtfName(cleanName)) continue;
        if (rawAssetClass && /\b(etf|fund|mutual\s+fund)\b/i.test(rawAssetClass)) continue;

        const rawIsin =
            colIdx.isin >= 0 ? cells[colIdx.isin]?.trim().toUpperCase() || undefined : undefined;
        const isin = rawIsin && /^[A-Z]{2}[A-Z0-9]{10}$/.test(rawIsin) ? rawIsin : undefined;
        const ticker =
            colIdx.ticker >= 0 ? normalizeTickerValue(cells[colIdx.ticker]) : undefined;

        const assetClass: UnderlyingHoldingAssetClass | undefined =
            rawAssetClass && /\b(fixed income|bond|debt)\b/i.test(rawAssetClass)
                ? 'BOND'
                : rawAssetClass && /\b(equit|stock)\b/i.test(rawAssetClass)
                  ? 'EQUITY'
                  : undefined;

        const country =
            (colIdx.country >= 0 ? resolveMorningstarCountryName(cells[colIdx.country]) : undefined) ??
            (isin ? resolveIso2CountryName(isin.slice(0, 2)) ?? undefined : undefined);
        const sector =
            assetClass !== 'BOND' && colIdx.sector >= 0
                ? resolveMorningstarSectorName(cells[colIdx.sector])
                : undefined;

        rawWeightSum += rawWeight;
        if (rawWeight > maxRawWeight) maxRawWeight = rawWeight;
        candidates.push({
            rawName,
            cleanName,
            ticker,
            isin,
            country,
            sector,
            assetClass,
            rawWeight,
        });
    }

    // # Reason: Excel often stores fractional weights (e.g. 0.0525 formatted as 5.25%) under a `Weight %`
    // header; scale multi-row unit-sum portfolios by 100 regardless of header text.
    const totalCandidateRows = candidates.length + rawChildren.length;
    const isFractionalUnitWeights =
        rawWeightSum > 0 &&
        rawWeightSum <= 1.5 &&
        maxRawWeight <= 1.0 &&
        (totalCandidateRows >= 2 || !headerExplicitlyPercent);
    const scaleToPercent = isFractionalUnitWeights ? 100 : 1;

    const holdings: ParsedCibcXlsxHoldingRow[] = candidates.map((c) => ({
        rawName: c.rawName,
        cleanName: c.cleanName,
        ticker: c.ticker,
        isin: c.isin,
        country: c.country,
        sector: c.sector,
        assetClass: c.assetClass,
        weightPct: c.rawWeight * scaleToPercent,
    }));

    const childWrappers: ParsedCibcXlsxChildRef[] = rawChildren.map((child) => ({
        rawName: child.rawName,
        ticker: child.ticker,
        weightPct: child.rawWeight * scaleToPercent,
    }));

    return { holdings, childWrappers, asOfDate };
}

async function fetchCibcDailyXlsxWorkbook(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    lookupCache?: { workbookPromise?: Promise<XlsxWorkbook | null> }
): Promise<XlsxWorkbook | null> {
    if (lookupCache?.workbookPromise) {
        return lookupCache.workbookPromise;
    }
    const now = Date.now();
    if (!ctx.fetchFn && cachedXlsxEntry && now < cachedXlsxEntry.expiresAtMs) {
        return cachedXlsxEntry.workbook;
    }
    if (!ctx.fetchFn && inFlightXlsxPromise) {
        return inFlightXlsxPromise;
    }

    const promise = (async (): Promise<XlsxWorkbook | null> => {
        try {
            const res = await requester(CIBC_DAILY_HOLDINGS_XLSX_URL, {
                method: 'GET',
                headers: CIBC_XLSX_HEADERS,
            });
            if (!res.ok) {
                await res.body?.cancel().catch(() => {});
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Daily holdings XLSX returned HTTP ${res.status} for ${ctx.symbol}`
                );
                return null;
            }

            const contentLength = Number(res.headers.get('content-length') || '0');
            if (Number.isFinite(contentLength) && contentLength > MAX_CIBC_XLSX_BYTES) {
                await res.body?.cancel().catch(() => {});
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Daily holdings XLSX content-length ${contentLength} exceeds ${MAX_CIBC_XLSX_BYTES} bytes`
                );
                return null;
            }

            const arrayBuf = await res.arrayBuffer();
            if (arrayBuf.byteLength > MAX_CIBC_XLSX_BYTES) {
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Daily holdings XLSX payload ${arrayBuf.byteLength} exceeds ${MAX_CIBC_XLSX_BYTES} bytes`
                );
                return null;
            }

            const buf = Buffer.from(arrayBuf);
            if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
                warnDiagnostic(
                    ctx,
                    `[IssuerAdapter:cibc] Daily holdings XLSX missing PKZIP signature for ${ctx.symbol}`
                );
                return null;
            }

            const workbook = openXlsxWorkbook(buf);
            if (!ctx.fetchFn) {
                cachedXlsxEntry = {
                    workbook,
                    expiresAtMs: Date.now() + XLSX_CACHE_TTL_MS,
                };
            }
            return workbook;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] Failed loading daily holdings XLSX for ${ctx.symbol}: ${msg}`
            );
            return null;
        } finally {
            if (!ctx.fetchFn) {
                inFlightXlsxPromise = null;
            }
        }
    })();

    if (lookupCache) {
        lookupCache.workbookPromise = promise;
    }
    if (!ctx.fetchFn) {
        inFlightXlsxPromise = promise;
    }
    return promise;
}

function extractNameIdentityBase(identity: ParsedSecurityIdentity): string | null {
    if (!identity.nameKey) return null;
    const pipeIdx = identity.nameKey.indexOf('|');
    const raw = pipeIdx >= 0 ? identity.nameKey.slice(5, pipeIdx) : identity.nameKey.slice(5);
    return raw.length >= 12 ? raw : null;
}

function enrichXlsxHoldingsWithMorningstarMetadata(
    xlsxRows: ParsedCibcXlsxHoldingRow[],
    morningstarDirect: UnderlyingHoldingEntry[],
    defaultAssetClass: UnderlyingHoldingAssetClass
): UnderlyingHoldingEntry[] {
    const byIsin = new Map<string, UnderlyingHoldingEntry>();
    const byTicker = new Map<string, UnderlyingHoldingEntry>();
    const byNameKey = new Map<string, UnderlyingHoldingEntry>();
    const prefixCandidates: Array<{
        base: string;
        shareClass?: string;
        isAdr: boolean;
        entry: UnderlyingHoldingEntry;
    }> = [];

    for (const ms of morningstarDirect) {
        const id = parseSecurityIdentity({
            name: ms.name,
            ticker: ms.ticker,
            isin: ms.isin,
            country: ms.country,
        });
        if (id.isinKey && !byIsin.has(id.isinKey)) byIsin.set(id.isinKey, ms);
        if (id.tickerKey && !byTicker.has(id.tickerKey)) byTicker.set(id.tickerKey, ms);
        if (id.nameKey && !byNameKey.has(id.nameKey)) byNameKey.set(id.nameKey, ms);
        const base = extractNameIdentityBase(id);
        if (base) {
            prefixCandidates.push({
                base,
                shareClass: id.shareClass,
                isAdr: id.isAdr,
                entry: ms,
            });
        }
    }

    return xlsxRows.map((row): UnderlyingHoldingEntry => {
        const rowId = parseSecurityIdentity({
            name: row.cleanName,
            ticker: row.ticker,
            isin: row.isin,
            country: row.country,
        });

        let matched: UnderlyingHoldingEntry | undefined =
            (rowId.isinKey ? byIsin.get(rowId.isinKey) : undefined) ??
            (rowId.tickerKey ? byTicker.get(rowId.tickerKey) : undefined) ??
            (rowId.nameKey ? byNameKey.get(rowId.nameKey) : undefined);

        if (!matched) {
            const rowBase = extractNameIdentityBase(rowId);
            if (rowBase) {
                const matches = prefixCandidates.filter(
                    (cand) =>
                        cand.shareClass === rowId.shareClass &&
                        cand.isAdr === rowId.isAdr &&
                        (cand.base.startsWith(rowBase) || rowBase.startsWith(cand.base))
                );
                if (matches.length === 1) {
                    matched = matches[0].entry;
                }
            }
        }

        const effectiveAssetClass = row.assetClass ?? matched?.assetClass ?? defaultAssetClass;
        const effectiveName = matched?.name || row.cleanName;
        const effectiveIsin = row.isin ?? matched?.isin;
        const effectiveTicker = row.ticker ?? matched?.ticker;
        const effectiveCountry = row.country ?? matched?.country;
        const effectiveSector =
            effectiveAssetClass === 'EQUITY' ? (row.sector ?? matched?.sector) : undefined;

        const out: UnderlyingHoldingEntry = {
            name: effectiveName,
            weight: row.weightPct / 100,
            assetClass: effectiveAssetClass,
            source: 'cibc',
        };
        if (effectiveTicker) out.ticker = effectiveTicker;
        if (effectiveIsin) out.isin = effectiveIsin;
        if (effectiveCountry) out.country = effectiveCountry;
        if (effectiveSector) out.sector = effectiveSector;
        return out;
    });
}

function getSnapshotTicker(
    secId: string,
    snapshot: MorningstarSecuritySnapshot,
    catalogue?: CibcCatalogue | null
): string | undefined {
    const known =
        (Object.hasOwn(KNOWN_CIBC_SEC_ID_TO_TICKER, secId)
            ? KNOWN_CIBC_SEC_ID_TO_TICKER[secId]
            : undefined) ?? catalogue?.secIdToTicker.get(secId);
    if (known) return known;
    const raw =
        typeof snapshot.Ticker === 'string'
            ? snapshot.Ticker
            : typeof snapshot.Symbol === 'string'
              ? snapshot.Symbol
              : '';
    const cleaned = raw.trim().toUpperCase().replace(/\.(TO|NE|V|CN)$/, '');
    return cleaned || undefined;
}

function resolveChildSecId(
    child: ParsedCibcUnderlyingFundRef,
    catalogue?: CibcCatalogue | null
): string | null {
    if (isValidSecId(child.performanceId)) {
        return child.performanceId.trim();
    }
    if (child.isin) {
        const byKnownIsin = KNOWN_CIBC_ETF_ISIN_TO_SEC_ID[child.isin];
        if (byKnownIsin) return byKnownIsin;
        const byCatalogueIsin = catalogue?.isinToSecId.get(child.isin);
        if (byCatalogueIsin) return byCatalogueIsin;
    }
    if (isValidSecId(child.id)) {
        return child.id.trim();
    }
    if (child.ticker) {
        const cleanTicker = child.ticker.replace(/\.(TO|NE|V|CN)$/, '');
        return KNOWN_CIBC_ETF_SEC_IDS[cleanTicker] ?? catalogue?.tickerToSecId.get(cleanTicker) ?? null;
    }
    return null;
}

interface ResolvedSnapshotOutput {
    parsed: ParsedCibcSnapshot;
    equityHoldings: UnderlyingHoldingEntry[];
    bondHoldings: UnderlyingHoldingEntry[];
    fallbackCountries: Map<string, number>;
    fallbackSectors: Map<string, number>;
}

async function resolveSnapshotRecursive(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    secId: string,
    snapshot: MorningstarSecuritySnapshot,
    tickerHint: string | undefined,
    depth: number,
    visited: Set<string>,
    tokenState: TokenState,
    lookupCache: {
        catalogue?: CibcCatalogue | null;
        workbookPromise?: Promise<XlsxWorkbook | null>;
    }
): Promise<ResolvedSnapshotOutput | null> {
    const parsed = parseCibcMorningstarSnapshot(snapshot);
    if (!parsed) return null;

    const effectiveTicker = tickerHint ?? getSnapshotTicker(secId, snapshot, lookupCache.catalogue);
    let directHoldings: UnderlyingHoldingEntry[] = [...parsed.rawDirectHoldings];

    const isTruncated =
        parsed.rawDirectHoldings.length <= 15 &&
        parsed.fundWeightPct < 50 &&
        (parsed.reportedTotalHoldings > parsed.rawDirectHoldings.length * 1.5 ||
            parsed.rawHoldingsWeightSum < 85);

    if (isTruncated && effectiveTicker) {
        const workbook = await fetchCibcDailyXlsxWorkbook(ctx, requester, lookupCache);
        if (workbook) {
            const sheetRows =
                workbook.parseSheet(effectiveTicker) ??
                (effectiveTicker.includes('.')
                    ? workbook.parseSheet(effectiveTicker.replace(/\./g, '-'))
                    : null);
            if (sheetRows && sheetRows.length > 0) {
                const parsedSheet = parseCibcDailyXlsxSheet(sheetRows);
                if (parsedSheet.holdings.length > parsed.rawDirectHoldings.length) {
                    const defaultAssetClass: UnderlyingHoldingAssetClass =
                        parsed.isPredominantlyFixedIncome ? 'BOND' : 'EQUITY';
                    directHoldings = enrichXlsxHoldingsWithMorningstarMetadata(
                        parsedSheet.holdings,
                        directHoldings,
                        defaultAssetClass
                    );
                }
            }
        }
    }

    const equityHoldings: UnderlyingHoldingEntry[] = [];
    const bondHoldings: UnderlyingHoldingEntry[] = [];
    for (const h of directHoldings) {
        if (h.assetClass === 'BOND') {
            bondHoldings.push(h);
        } else {
            equityHoldings.push(h);
        }
    }

    const fallbackCountries = new Map<string, number>();
    const fallbackSectors = new Map<string, number>();

    if (parsed.fundChildren.length > 0 && depth < MAX_FOF_DEPTH) {
        const needsCatalogue = parsed.fundChildren.some(
            (child) => !resolveChildSecId(child, lookupCache.catalogue) && (child.isin || child.ticker)
        );
        if (needsCatalogue && !lookupCache.catalogue) {
            await discoverCibcCatalogue(ctx, requester, tokenState, lookupCache);
        }

        const childSecIdMap = new Map<ParsedCibcUnderlyingFundRef, string>();
        const uniqueChildIds: string[] = [];
        const seenChildIds = new Set<string>();

        for (const child of parsed.fundChildren) {
            const childSecId = resolveChildSecId(child, lookupCache.catalogue);
            if (!childSecId || visited.has(childSecId)) continue;
            childSecIdMap.set(child, childSecId);
            if (!seenChildIds.has(childSecId)) {
                seenChildIds.add(childSecId);
                uniqueChildIds.push(childSecId);
            }
        }

        const cappedChildIds = uniqueChildIds.slice(0, MAX_FOF_CHILDREN);
        if (cappedChildIds.length > 0) {
            const childSnapshots = await fetchMorningstarSnapshots(
                ctx,
                requester,
                cappedChildIds,
                tokenState
            );
            const childResolvedCache = new Map<string, ResolvedSnapshotOutput | null>();

            for (const childId of cappedChildIds) {
                const childSnap = childSnapshots.get(childId);
                if (!childSnap) {
                    childResolvedCache.set(childId, null);
                    continue;
                }
                const nextVisited = new Set(visited);
                nextVisited.add(childId);
                const childTicker = getSnapshotTicker(childId, childSnap, lookupCache.catalogue);
                const resolvedChild = await resolveSnapshotRecursive(
                    ctx,
                    requester,
                    childId,
                    childSnap,
                    childTicker,
                    depth + 1,
                    nextVisited,
                    tokenState,
                    lookupCache
                );
                childResolvedCache.set(childId, resolvedChild);
            }

            for (const child of parsed.fundChildren) {
                const childId = childSecIdMap.get(child);
                if (!childId) continue;
                const resolvedChild = childResolvedCache.get(childId);
                if (!resolvedChild) continue;

                const scale = child.weightPct / 100;
                for (const h of resolvedChild.equityHoldings) {
                    equityHoldings.push({ ...h, weight: h.weight * scale });
                }
                for (const h of resolvedChild.bondHoldings) {
                    bondHoldings.push({ ...h, weight: h.weight * scale });
                }

                const childCountries =
                    resolvedChild.parsed.countryAllocations.length > 0
                        ? resolvedChild.parsed.countryAllocations
                        : normalizeFallbackAllocationMap(resolvedChild.fallbackCountries);
                for (const entry of childCountries) {
                    for (const [country, w] of Object.entries(entry)) {
                        fallbackCountries.set(
                            country,
                            (fallbackCountries.get(country) ?? 0) + scale * w
                        );
                    }
                }
                if (!resolvedChild.parsed.isPredominantlyFixedIncome) {
                    const childSectors =
                        resolvedChild.parsed.sectorAllocations.length > 0
                            ? resolvedChild.parsed.sectorAllocations
                            : normalizeFallbackAllocationMap(resolvedChild.fallbackSectors);
                    for (const entry of childSectors) {
                        for (const [sector, w] of Object.entries(entry)) {
                            fallbackSectors.set(sector, (fallbackSectors.get(sector) ?? 0) + scale * w);
                        }
                    }
                }
            }
        }
    }

    // # Reason: If Morningstar omits CountryExposure on a fund (e.g. single-country or newly listed
    // ETF) and no FOF children supplied fallback weights, derive country weights from direct holdings.
    if (parsed.countryAllocations.length === 0 && fallbackCountries.size === 0) {
        const directCountryTotals = new Map<string, number>();
        let directCountryWeightSum = 0;
        for (const h of directHoldings) {
            if (!h.country || !Number.isFinite(h.weight) || h.weight <= 0) continue;
            directCountryTotals.set(h.country, (directCountryTotals.get(h.country) ?? 0) + h.weight);
            directCountryWeightSum += h.weight;
        }
        if (directCountryWeightSum >= 0.85) {
            for (const [country, weight] of directCountryTotals.entries()) {
                fallbackCountries.set(country, weight);
            }
        } else if (directCountryWeightSum > 0) {
            // Only fall back to partial holdings if the fund name does not declare a single-country mandate
            const snapshotName = typeof snapshot.Name === 'string' ? snapshot.Name : undefined;
            const inferredSingle = inferSingleCountryFromFundName(snapshotName ?? ctx.fundName);
            if (!inferredSingle) {
                for (const [country, weight] of directCountryTotals.entries()) {
                    fallbackCountries.set(country, weight / directCountryWeightSum);
                }
            }
        }
    }

    return {
        parsed,
        equityHoldings,
        bondHoldings,
        fallbackCountries,
        fallbackSectors,
    };
}

function resolveCibcDailyXlsxRecursive(
    workbook: XlsxWorkbook,
    ticker: string,
    depth: number,
    visited: Set<string>
): {
    equityHoldings: UnderlyingHoldingEntry[];
    bondHoldings: UnderlyingHoldingEntry[];
    countryTotals: Map<string, number>;
    asOfDate?: string;
} | null {
    const cleanTicker = ticker.trim().toUpperCase();
    if (!cleanTicker || visited.has(cleanTicker)) return null;

    const sheetRows =
        workbook.parseSheet(cleanTicker) ??
        (cleanTicker.includes('.') ? workbook.parseSheet(cleanTicker.replace(/\./g, '-')) : null);
    if (!sheetRows || sheetRows.length === 0) return null;

    const parsedSheet = parseCibcDailyXlsxSheet(sheetRows);
    if (parsedSheet.holdings.length === 0 && parsedSheet.childWrappers.length === 0) {
        return null;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(cleanTicker);

    const equityHoldings: UnderlyingHoldingEntry[] = [];
    const bondHoldings: UnderlyingHoldingEntry[] = [];
    const countryTotals = new Map<string, number>();

    const sheetDefaultCountry = Object.hasOwn(CIBC_XLSX_SINGLE_COUNTRY_SHEETS, cleanTicker)
        ? CIBC_XLSX_SINGLE_COUNTRY_SHEETS[cleanTicker]
        : undefined;

    for (const row of parsedSheet.holdings) {
        const isBond =
            row.assetClass === 'BOND' ||
            (!row.assetClass &&
                (BOND_NAME_HINT_PATTERN.test(row.rawName) ||
                    /\d{2,4}\/\d{2}\/\d{2,4}/.test(row.rawName)));
        const effectiveAssetClass: UnderlyingHoldingAssetClass = isBond ? 'BOND' : 'EQUITY';
        const country =
            row.country ?? inferCountryFromXlsxSecurityName(row.rawName) ?? sheetDefaultCountry;
        const weight = row.weightPct / 100;
        if (weight <= 0) continue;

        if (country) {
            countryTotals.set(country, (countryTotals.get(country) ?? 0) + weight);
        }

        const entry: UnderlyingHoldingEntry = {
            name: row.cleanName,
            weight,
            assetClass: effectiveAssetClass,
            source: 'cibc',
        };
        if (row.ticker) entry.ticker = row.ticker;
        if (row.isin) entry.isin = row.isin;
        if (country) entry.country = country;
        if (!isBond && row.sector) entry.sector = row.sector;

        if (isBond) {
            bondHoldings.push(entry);
        } else {
            equityHoldings.push(entry);
        }
    }

    if (parsedSheet.childWrappers.length > 0 && depth < MAX_FOF_DEPTH) {
        for (const child of parsedSheet.childWrappers) {
            const scale = child.weightPct / 100;
            if (scale <= 0) continue;

            const sub = resolveCibcDailyXlsxRecursive(
                workbook,
                child.ticker,
                depth + 1,
                nextVisited
            );
            if (!sub) {
                const inferredChildCountry = inferSingleCountryFromFundName(child.rawName);
                if (inferredChildCountry) {
                    countryTotals.set(
                        inferredChildCountry,
                        (countryTotals.get(inferredChildCountry) ?? 0) + scale
                    );
                }
                continue;
            }

            for (const h of sub.equityHoldings) {
                equityHoldings.push({ ...h, weight: h.weight * scale });
            }
            for (const h of sub.bondHoldings) {
                bondHoldings.push({ ...h, weight: h.weight * scale });
            }
            const subCountrySum = Array.from(sub.countryTotals.values()).reduce((a, b) => a + b, 0);
            const subDenom = subCountrySum >= 0.98 ? subCountrySum : 1;
            for (const [country, w] of sub.countryTotals.entries()) {
                countryTotals.set(country, (countryTotals.get(country) ?? 0) + scale * (w / subDenom));
            }
        }
    }

    if (equityHoldings.length === 0 && bondHoldings.length === 0 && countryTotals.size === 0) {
        return null;
    }

    return {
        equityHoldings,
        bondHoldings,
        countryTotals,
        asOfDate: parsedSheet.asOfDate,
    };
}

async function resolveFromDailyXlsxFallback(
    ctx: IssuerLookupContext,
    requester: RequesterFn,
    tickerCandidates: string[],
    productId: string,
    lookupCache: { workbookPromise?: Promise<XlsxWorkbook | null> }
): Promise<IssuerAllocationResult | null> {
    const workbook = await fetchCibcDailyXlsxWorkbook(ctx, requester, lookupCache);
    if (!workbook) return null;

    let resolved: ReturnType<typeof resolveCibcDailyXlsxRecursive> = null;
    for (const candidate of tickerCandidates) {
        resolved = resolveCibcDailyXlsxRecursive(workbook, candidate, 0, new Set());
        if (resolved) break;
    }
    if (!resolved) return null;

    let countryAllocations = normalizeFallbackAllocationMap(resolved.countryTotals);
    if (countryAllocations.length === 0) {
        const inferredCountry = inferSingleCountryFromFundName(ctx.fundName);
        if (inferredCountry) {
            countryAllocations = [{ [inferredCountry]: 1 }];
        }
    }
    if (countryAllocations.length === 0) return null;

    const equitySum = resolved.equityHoldings.reduce((acc, h) => acc + h.weight, 0);
    const bondSum = resolved.bondHoldings.reduce((acc, h) => acc + h.weight, 0);
    const isPredominantlyFixedIncome = bondSum > equitySum && equitySum < 0.1;
    const selectedHoldings = isPredominantlyFixedIncome
        ? resolved.bondHoldings
        : resolved.equityHoldings;
    const topHoldings = mergeAndCapHoldings(selectedHoldings, MAX_UNDERLYING_HOLDINGS);

    return {
        providerId: 'cibc',
        productId,
        countryAllocations,
        topHoldings: topHoldings.length > 0 ? topHoldings : undefined,
        holdingsCount: topHoldings.length || countryAllocations.length,
        asOfDate: resolved.asOfDate,
    };
}

function normalizeFallbackAllocationMap(totals: Map<string, number>): AllocationWeightEntry[] {
    if (totals.size === 0) return [];
    const sum = Array.from(totals.values()).reduce((acc, v) => acc + v, 0);
    if (sum <= 0) return [];
    const denom = sum >= 0.98 ? sum : 1;
    return normalizeWeightMap(totals, denom);
}

export const cibcAdapter: EtfIssuerAdapter = {
    id: 'cibc',

    canHandle(ctx: IssuerLookupContext): boolean {
        const candidates = resolveCibcTickerCandidates(ctx.symbol);
        if (!candidates) return false;

        if (ctx.quoteType) {
            const upperType = ctx.quoteType.trim().toUpperCase();
            if (upperType !== 'ETF' && upperType !== 'MUTUALFUND') {
                return false;
            }
        }

        if (candidates.some((c) => NON_GEOGRAPHIC_CIBC_TICKERS.has(c))) {
            return false;
        }

        const name = ctx.fundName?.trim();
        if (name && NON_GEOGRAPHIC_CIBC_NAME_PATTERN.test(name)) {
            return false;
        }

        if (candidates.some((c) => Boolean(KNOWN_CIBC_ETF_SEC_IDS[c]))) {
            return true;
        }

        if (name) {
            return (
                /\bcibc\b/i.test(name) &&
                /\b(etf|fund|trust|index|portfolio|bond|equity|yield|income|balanced|growth|conservative|dividend|pool|permanence|allocation|covered\s+call|advantage)\b/i.test(
                    name
                )
            );
        }

        return false;
    },

    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const candidates = resolveCibcTickerCandidates(ctx.symbol);
        if (!candidates) return null;
        if (candidates.some((c) => NON_GEOGRAPHIC_CIBC_TICKERS.has(c))) return null;

        const requester = createIssuerRequester(this.id, ctx, 10_000);
        if (!requester) return null;

        const tokenState: TokenState = ctx.fetchFn
            ? { cached: null, inFlight: null, inFlightRefresh: null, activeAttempt: null }
            : moduleTokenState;
        const lookupCache: {
            catalogue?: CibcCatalogue | null;
            workbookPromise?: Promise<XlsxWorkbook | null>;
        } = {};

        let secId: string | undefined;
        let resolvedTicker: string | undefined;
        for (const candidate of candidates) {
            if (KNOWN_CIBC_ETF_SEC_IDS[candidate]) {
                secId = KNOWN_CIBC_ETF_SEC_IDS[candidate];
                resolvedTicker = candidate;
                break;
            }
        }

        if (!secId) {
            const catalogue = await discoverCibcCatalogue(ctx, requester, tokenState, lookupCache);
            if (catalogue) {
                for (const candidate of candidates) {
                    const found = catalogue.tickerToSecId.get(candidate);
                    if (found) {
                        secId = found;
                        resolvedTicker = candidate;
                        break;
                    }
                }
            }
        }

        const tryDailyXlsx = async (productIdHint?: string) => {
            const xlsxTickerCandidates = resolvedTicker
                ? Array.from(new Set([resolvedTicker, ...candidates]))
                : candidates;
            return resolveFromDailyXlsxFallback(
                ctx,
                requester,
                xlsxTickerCandidates,
                productIdHint ?? candidates[0],
                lookupCache
            );
        };

        if (!secId) {
            const xlsxFallback = await tryDailyXlsx();
            if (xlsxFallback) {
                return xlsxFallback;
            }
            warnDiagnostic(ctx, `[IssuerAdapter:cibc] No Morningstar secId found for ${ctx.symbol}`);
            return null;
        }

        const snapshots = await fetchMorningstarSnapshots(ctx, requester, [secId], tokenState);
        const rootSnapshot = snapshots.get(secId);
        if (!rootSnapshot) {
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] No Morningstar snapshot returned for ${ctx.symbol} (secId=${secId}); attempting CIBC daily XLSX fallback`
            );
            return tryDailyXlsx(secId);
        }

        const resolved = await resolveSnapshotRecursive(
            ctx,
            requester,
            secId,
            rootSnapshot,
            resolvedTicker,
            0,
            new Set([secId]),
            tokenState,
            lookupCache
        );
        if (!resolved) {
            warnDiagnostic(
                ctx,
                `[IssuerAdapter:cibc] Snapshot missing Portfolio payload for ${ctx.symbol} (secId=${secId}); attempting CIBC daily XLSX fallback`
            );
            return tryDailyXlsx(secId);
        }

        let countryAllocations =
            resolved.parsed.countryAllocations.length > 0
                ? resolved.parsed.countryAllocations
                : normalizeFallbackAllocationMap(resolved.fallbackCountries);
        if (countryAllocations.length === 0) {
            const xlsxFallback = await tryDailyXlsx(secId);
            if (xlsxFallback) {
                return xlsxFallback;
            }
            const snapshotName =
                typeof rootSnapshot.Name === 'string' ? rootSnapshot.Name : undefined;
            const inferredCountry = inferSingleCountryFromFundName(snapshotName ?? ctx.fundName);
            if (inferredCountry) {
                countryAllocations = [{ [inferredCountry]: 1 }];
            }
        }
        if (countryAllocations.length === 0) {
            return null;
        }

        const sectorAllocations = resolved.parsed.isPredominantlyFixedIncome
            ? []
            : resolved.parsed.sectorAllocations.length > 0
              ? resolved.parsed.sectorAllocations
              : normalizeFallbackAllocationMap(resolved.fallbackSectors);

        const selectedHoldings = resolved.parsed.isPredominantlyFixedIncome
            ? resolved.bondHoldings
            : resolved.equityHoldings;
        const topHoldings = mergeAndCapHoldings(selectedHoldings, MAX_UNDERLYING_HOLDINGS);

        const holdingsCount =
            Math.max(topHoldings.length, resolved.parsed.reportedTotalHoldings) ||
            countryAllocations.length;

        return {
            providerId: this.id,
            productId: secId,
            countryAllocations,
            sectorAllocations: sectorAllocations.length > 0 ? sectorAllocations : undefined,
            topHoldings: topHoldings.length > 0 ? topHoldings : undefined,
            holdingsCount,
            asOfDate: resolved.parsed.asOfDate,
        };
    },
};
