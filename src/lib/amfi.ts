export const AMFI_NAV_ALL_URL = 'https://www.amfiindia.com/spages/NAVAll.txt';
export const MFAPI_BASE_URL = 'https://api.mfapi.in/mf';
export const AMFI_CATALOG_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MAX_AMFI_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
export const AMFI_SYMBOL_REGEX = /^(\d{4,7})\.AMFI$/i;

const DEFAULT_AMFI_TIMEOUT_MS = 15_000;
const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MONTH_NAME_TO_NUMBER = new Map<string, number>([
    ['jan', 1],
    ['feb', 2],
    ['mar', 3],
    ['apr', 4],
    ['may', 5],
    ['jun', 6],
    ['jul', 7],
    ['aug', 8],
    ['sep', 9],
    ['oct', 10],
    ['nov', 11],
    ['dec', 12],
]);

const AMC_ALIAS_EXPANSIONS = new Map<string, readonly string[]>([
    ['absl', ['aditya', 'birla']],
    ['ppfas', ['parag', 'parikh']],
    ['mosl', ['motilal', 'oswal']],
    ['dsp', ['dsp']],
    ['hdfc', ['hdfc']],
    ['sbi', ['sbi']],
    ['icici', ['icici']],
    ['uti', ['uti']],
]);

const MAX_AMFI_PREV_NAV_GAP_DAYS = 5;

const ISIN_REGEX = /^INF[A-Z0-9]{9}$/i;
const SCHEME_CODE_REGEX = /^\d{4,7}$/;
const ISO_DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface AmfiSchemeRecord {
    schemeCode: string;            // e.g. "120716"
    symbol: string;                // e.g. "120716.AMFI"
    isinGrowth?: string;           // e.g. "INF789F01XA0" (undefined if "-" or empty)
    isinDivReinvestment?: string;  // undefined if "-" or empty
    schemeName: string;            // Raw scheme name from col 3
    plan: string;                  // e.g. "Direct Plan" | "Regular Plan" | ""
    option: string;                // e.g. "Growth" | "IDCW Option" | ""
    displayName: string;           // Clean combined display name
    amc: string;                   // e.g. "UTI Mutual Fund"
    category: string;              // e.g. "Open Ended Schemes(Other Scheme - Index Funds)"
    nav: number;                   // Positive finite float
    navDate: string;               // ISO "YYYY-MM-DD"
    navTime: Date;                 // UTC Date for navDate (T16:00:00.000Z)
    isDirect: boolean;             // /\bdirect\b/i.test(`${plan} ${schemeName}`)
    isGrowth: boolean;             // /\bgrowth\b/i.test(option) when option present, else schemeName
    searchText: string;            // Lowercased concatenation for fast matching
}

export interface AmfiCatalog {
    fetchedAt: number;
    entries: AmfiSchemeRecord[];
    byCode: Map<string, AmfiSchemeRecord>;
    byIsin: Map<string, AmfiSchemeRecord>;
}

export interface AmfiSearchResult {
    symbol: string;
    name: string;
    exchange: 'AMFI';
    type: 'MUTUALFUND';
}

export interface AmfiQuoteData {
    symbol: string;
    schemeCode: string;
    name: string;
    amc: string;
    category: string;
    isin?: string;
    price: number;
    change: number;
    changePercent: number;
    currency: 'INR';
    marketTime: Date;
    navDate: string;
}

export interface AmfiFetchOptions {
    fetchFn?: typeof fetch;
    forceRefresh?: boolean;
    timeoutMs?: number;
}

export interface AmfiPreviousCloseHint {
    price: number;
    marketTime?: Date | string | null;
}

interface AmfiGlobalStore {
    __ascendAmfiCatalog?: AmfiCatalog;
    __ascendAmfiCatalogInFlight?: Promise<AmfiCatalog>;
    __ascendAmfiCacheEpoch?: number;
}

interface MfApiMeta {
    fund_house?: unknown;
    scheme_type?: unknown;
    scheme_category?: unknown;
    scheme_code?: unknown;
    scheme_name?: unknown;
    isin_growth?: unknown;
    isin_div_reinvestment?: unknown;
}

interface MfApiDataEntry {
    date?: unknown;
    nav?: unknown;
}

interface MfApiResponse {
    meta?: MfApiMeta;
    data?: unknown;
    status?: unknown;
}

function getAmfiGlobalStore(): AmfiGlobalStore {
    return globalThis as unknown as AmfiGlobalStore;
}

function resolveTimeoutMs(timeoutMs?: number): number {
    return typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : DEFAULT_AMFI_TIMEOUT_MS;
}

function buildValidatedIsoDate(year: number, month: number, day: number): string | null {
    if (
        !Number.isInteger(year) ||
        !Number.isInteger(month) ||
        !Number.isInteger(day) ||
        year < 1900 ||
        year > 9999 ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31
    ) {
        return null;
    }

    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
        dt.getUTCFullYear() !== year ||
        dt.getUTCMonth() !== month - 1 ||
        dt.getUTCDate() !== day
    ) {
        return null;
    }

    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeIsin(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const cleaned = raw.trim().toUpperCase();
    return ISIN_REGEX.test(cleaned) ? cleaned : undefined;
}

function buildDisplayName(schemeName: string, plan: string, option: string): string {
    const lowerSchemeName = schemeName.toLowerCase();
    const parts = [schemeName];

    if (plan && plan !== '-' && !lowerSchemeName.includes(plan.toLowerCase())) {
        parts.push(plan);
    }
    if (option && option !== '-' && !lowerSchemeName.includes(option.toLowerCase())) {
        parts.push(option);
    }

    return parts.join(' - ').replace(/\s+/g, ' ').trim();
}

function setIsinPreferred(
    byIsin: Map<string, AmfiSchemeRecord>,
    isin: string | undefined,
    record: AmfiSchemeRecord
): void {
    if (!isin) return;
    const existing = byIsin.get(isin);
    const isCurrentPreferred = record.isDirect && record.isGrowth;
    const isExistingPreferred = Boolean(existing && existing.isDirect && existing.isGrowth);
    if (!existing || (isCurrentPreferred && !isExistingPreferred)) {
        byIsin.set(isin, record);
    }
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
            throw new Error(
                `${label} Content-Length (${contentLength} bytes) exceeds limit of ${maxBytes} bytes`
            );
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
                throw new Error(
                    `${label} response body exceeded limit of ${maxBytes} bytes`
                );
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

    if (typeof res.arrayBuffer === 'function') {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > maxBytes) {
            throw new Error(
                `${label} response payload (${buf.byteLength} bytes) exceeds limit of ${maxBytes} bytes`
            );
        }
        return new TextDecoder('utf-8').decode(buf);
    }

    const text = await res.text();
    const byteLength = new TextEncoder().encode(text).byteLength;
    if (byteLength > maxBytes) {
        throw new Error(
            `${label} response text (${byteLength} bytes) exceeds limit of ${maxBytes} bytes`
        );
    }
    return text;
}

async function fetchJsonWithCap<T>(
    url: string,
    label: string,
    options: AmfiFetchOptions
): Promise<T> {
    const fetchImpl = options.fetchFn ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
        throw new Error(`${label} failed: fetch is unavailable`);
    }

    const res = await fetchImpl(url, {
        method: 'GET',
        cache: 'no-store',
        headers: {
            Accept: 'application/json, text/plain, */*',
            'User-Agent': DEFAULT_USER_AGENT,
        },
        signal: AbortSignal.timeout(resolveTimeoutMs(options.timeoutMs)),
    });

    if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        throw new Error(`${label} failed with HTTP ${res.status}`);
    }

    const text = await readResponseTextWithCap(res, MAX_AMFI_RESPONSE_BYTES, label);
    return JSON.parse(text) as T;
}

function toSearchResult(record: AmfiSchemeRecord): AmfiSearchResult {
    return {
        symbol: record.symbol,
        name: record.displayName,
        exchange: 'AMFI',
        type: 'MUTUALFUND',
    };
}

export function isAmfiSymbol(symbol: string | null | undefined): boolean {
    if (typeof symbol !== 'string') return false;
    return AMFI_SYMBOL_REGEX.test(symbol.trim());
}

export function extractAmfiSchemeCode(symbol: string): string | null {
    if (typeof symbol !== 'string') return null;
    const match = symbol.trim().match(AMFI_SYMBOL_REGEX);
    return match ? match[1] : null;
}

export function formatAmfiSymbol(schemeCode: string | number): string {
    return `${String(schemeCode).trim()}.AMFI`;
}

export function parseAmfiDateToIso(raw: string): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // 1. AMFI DD-Mon-YYYY (e.g. 11-Dec-2026)
    const monMatch = trimmed.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
    if (monMatch) {
        const day = Number(monMatch[1]);
        const month = MONTH_NAME_TO_NUMBER.get(monMatch[2].toLowerCase());
        const year = Number(monMatch[3]);
        if (!month) return null;
        return buildValidatedIsoDate(year, month, day);
    }

    // 2. MFAPI DD-MM-YYYY (e.g. 10-12-2026)
    const dmyMatch = trimmed.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (dmyMatch) {
        const day = Number(dmyMatch[1]);
        const month = Number(dmyMatch[2]);
        const year = Number(dmyMatch[3]);
        return buildValidatedIsoDate(year, month, day);
    }

    // 3. ISO YYYY-MM-DD (e.g. 2026-12-10)
    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoMatch) {
        const year = Number(isoMatch[1]);
        const month = Number(isoMatch[2]);
        const day = Number(isoMatch[3]);
        return buildValidatedIsoDate(year, month, day);
    }

    return null;
}

export function parseAmfiNavAllText(text: string): AmfiCatalog {
    const entries: AmfiSchemeRecord[] = [];
    const entryIndexByCode = new Map<string, number>();
    const byCode = new Map<string, AmfiSchemeRecord>();
    const byIsin = new Map<string, AmfiSchemeRecord>();

    const cleaned = text.replace(/^\uFEFF/, '');
    const lines = cleaned.split(/\r?\n/);

    let currentCategory = '';
    let currentAmc = '';

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (/^scheme\s+code;/i.test(line)) continue;

        if (!line.includes(';')) {
            if (/schemes?\s*\(/i.test(line)) {
                currentCategory = line;
            } else {
                currentAmc = line;
            }
            continue;
        }

        const cols = line.split(';').map((c) => c.trim());
        let code = '';
        let isin1 = '';
        let isin2 = '';
        let schemeName = '';
        let plan = '';
        let option = '';
        let navRaw = '';
        let dateRaw = '';

        if (cols.length >= 8) {
            [code, isin1, isin2, schemeName, plan, option, navRaw, dateRaw] = cols;
        } else if (cols.length === 6 || (cols.length === 7 && cols[6].trim() === '')) {
            [code, isin1, isin2, schemeName, navRaw, dateRaw] = cols;
        } else {
            continue;
        }

        if (!SCHEME_CODE_REGEX.test(code) || !schemeName) continue;

        const nav = Number(navRaw);
        if (!Number.isFinite(nav) || nav <= 0) continue;

        const navDate = parseAmfiDateToIso(dateRaw);
        if (!navDate) continue;

        const isinGrowth = normalizeIsin(isin1);
        const isinDivReinvestment = normalizeIsin(isin2);
        const displayName = buildDisplayName(schemeName, plan, option);
        const isDirect = /\bdirect\b/i.test(`${plan} ${schemeName}`);
        const hasExplicitOption = option !== '' && option !== '-';
        const isGrowth = hasExplicitOption ? /\bgrowth\b/i.test(option) : /\bgrowth\b/i.test(schemeName);
        const navTime = new Date(`${navDate}T16:00:00.000Z`);
        const searchText = [
            code,
            isinGrowth,
            isinDivReinvestment,
            displayName,
            currentAmc,
            currentCategory,
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

        const record: AmfiSchemeRecord = {
            schemeCode: code,
            symbol: formatAmfiSymbol(code),
            isinGrowth,
            isinDivReinvestment,
            schemeName,
            plan,
            option,
            displayName,
            amc: currentAmc,
            category: currentCategory,
            nav,
            navDate,
            navTime,
            isDirect,
            isGrowth,
            searchText,
        };

        const existing = byCode.get(code);
        if (existing) {
            if (record.navDate >= existing.navDate) {
                const existingIdx = entryIndexByCode.get(code);
                if (existingIdx !== undefined) {
                    entries[existingIdx] = record;
                }
                byCode.set(code, record);
                if (existing.isinGrowth && byIsin.get(existing.isinGrowth) === existing) {
                    byIsin.delete(existing.isinGrowth);
                }
                if (existing.isinDivReinvestment && byIsin.get(existing.isinDivReinvestment) === existing) {
                    byIsin.delete(existing.isinDivReinvestment);
                }
                setIsinPreferred(byIsin, isinGrowth, record);
                setIsinPreferred(byIsin, isinDivReinvestment, record);
            }
            continue;
        }

        entryIndexByCode.set(code, entries.length);
        entries.push(record);
        byCode.set(code, record);
        setIsinPreferred(byIsin, isinGrowth, record);
        setIsinPreferred(byIsin, isinDivReinvestment, record);
    }

    return {
        fetchedAt: Date.now(),
        entries,
        byCode,
        byIsin,
    };
}

export function resetAmfiCacheForTests(): void {
    const g = getAmfiGlobalStore();
    g.__ascendAmfiCacheEpoch = (g.__ascendAmfiCacheEpoch ?? 0) + 1;
    delete g.__ascendAmfiCatalog;
    delete g.__ascendAmfiCatalogInFlight;
}

export async function getAmfiCatalog(options: AmfiFetchOptions = {}): Promise<AmfiCatalog> {
    const g = getAmfiGlobalStore();
    const cached = g.__ascendAmfiCatalog;

    if (cached && !options.forceRefresh && Date.now() - cached.fetchedAt < AMFI_CATALOG_TTL_MS) {
        return cached;
    }

    if (!options.fetchFn && g.__ascendAmfiCatalogInFlight) {
        return g.__ascendAmfiCatalogInFlight;
    }

    const epoch = g.__ascendAmfiCacheEpoch ?? 0;
    const fetchImpl = options.fetchFn ?? globalThis.fetch;

    const loadCatalog = async (): Promise<AmfiCatalog> => {
        try {
            if (typeof fetchImpl !== 'function') {
                throw new Error('AMFI catalog fetch failed: fetch is unavailable');
            }

            const res = await fetchImpl(AMFI_NAV_ALL_URL, {
                method: 'GET',
                cache: 'no-store',
                headers: {
                    Accept: 'text/plain, */*',
                    'User-Agent': DEFAULT_USER_AGENT,
                },
                signal: AbortSignal.timeout(resolveTimeoutMs(options.timeoutMs)),
            });

            if (!res.ok) {
                await res.body?.cancel?.().catch(() => {});
                throw new Error(`AMFI NAVAll fetch failed with HTTP ${res.status}`);
            }

            const text = await readResponseTextWithCap(res, MAX_AMFI_RESPONSE_BYTES, 'AMFI NAVAll');
            const catalog = parseAmfiNavAllText(text);
            if (catalog.entries.length === 0) {
                throw new Error('AMFI NAVAll catalog contained 0 valid scheme rows');
            }
            if ((g.__ascendAmfiCacheEpoch ?? 0) === epoch) {
                g.__ascendAmfiCatalog = catalog;
            }
            return catalog;
        } catch (err) {
            if (cached) {
                const msg = err instanceof Error ? err.message : String(err);
                console.warn(`[AMFI] Catalog refresh failed (${msg}); falling back to stale cached catalog`);
                return cached;
            }
            throw err;
        }
    };

    if (options.fetchFn) {
        return loadCatalog();
    }

    const inFlight = loadCatalog().finally(() => {
        if (g.__ascendAmfiCatalogInFlight === inFlight) {
            delete g.__ascendAmfiCatalogInFlight;
        }
    });
    g.__ascendAmfiCatalogInFlight = inFlight;
    return inFlight;
}

export async function searchAmfiSchemes(
    query: string,
    limit = 10,
    options: AmfiFetchOptions = {}
): Promise<AmfiSearchResult[]> {
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (trimmed.length < 2 || limit <= 0) return [];

    const maxResults = Math.floor(limit);
    const extractedCode = extractAmfiSchemeCode(trimmed);
    const exactCode = extractedCode ?? (SCHEME_CODE_REGEX.test(trimmed) ? trimmed : null);
    const isExactIsin = !exactCode && ISIN_REGEX.test(trimmed);
    const rawTokens =
        !exactCode && !isExactIsin
            ? trimmed.toLowerCase().split(/[\s\-_/]+/).filter(Boolean)
            : [];

    if (!exactCode && !isExactIsin && rawTokens.length === 0) {
        return [];
    }

    const catalog = await getAmfiCatalog(options);

    // 1. Exact scheme code fast-path (120716.AMFI or 120716)
    if (exactCode) {
        const rec = catalog.byCode.get(exactCode);
        return rec ? [toSearchResult(rec)] : [];
    }

    // 2. Exact ISIN fast-path
    if (isExactIsin) {
        const targetIsin = trimmed.toUpperCase();
        const matches = catalog.entries.filter(
            (rec) => rec.isinGrowth === targetIsin || rec.isinDivReinvestment === targetIsin
        );
        matches.sort((a, b) => {
            const aPref = a.isDirect && a.isGrowth ? 1 : 0;
            const bPref = b.isDirect && b.isGrowth ? 1 : 0;
            if (aPref !== bPref) return bPref - aPref;
            return a.displayName.localeCompare(b.displayName);
        });
        return matches.slice(0, maxResults).map(toSearchResult);
    }

    // 3. Tokenized fuzzy search with AMC shorthand alias expansion
    const expandedTokens: string[] = [];
    for (const token of rawTokens) {
        const expansion = AMC_ALIAS_EXPANSIONS.get(token);
        if (expansion) {
            expandedTokens.push(...expansion);
        } else {
            expandedTokens.push(token);
        }
    }

    const normalizedQuery = trimmed.toLowerCase().replace(/\s+/g, ' ');
    const expandedQuery = expandedTokens.join(' ');

    const scored: Array<{ record: AmfiSchemeRecord; score: number }> = [];
    for (const record of catalog.entries) {
        if (!expandedTokens.every((token) => record.searchText.includes(token))) {
            continue;
        }

        const nameLower = record.displayName.toLowerCase();
        let score = 0;
        if (nameLower.startsWith(normalizedQuery) || nameLower.startsWith(expandedQuery)) {
            score += 100;
        }
        if (nameLower.includes(normalizedQuery) || nameLower.includes(expandedQuery)) {
            score += 50;
        }
        if (record.isDirect) {
            score += 25;
        }
        if (record.isGrowth) {
            score += 20;
        }
        if (/^(?:close\s*ended|interval)/i.test(record.category)) {
            score -= 10;
        }
        score -= 0.05 * record.displayName.length;

        scored.push({ record, score });
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.record.displayName.localeCompare(b.record.displayName);
    });

    return scored.slice(0, maxResults).map((item) => toSearchResult(item.record));
}

function parseMfApiResponseEntries(json: MfApiResponse, schemeCode: string): Map<string, number> {
    if (!json || typeof json !== 'object' || !Array.isArray(json.data)) {
        throw new Error(`Invalid MFAPI history response shape for scheme ${schemeCode}`);
    }

    const byDate = new Map<string, number>();
    for (const rawItem of json.data) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as MfApiDataEntry;
        if (typeof item.date !== 'string') continue;

        const isoDate = parseAmfiDateToIso(item.date);
        if (!isoDate) continue;

        const nav =
            typeof item.nav === 'number'
                ? item.nav
                : Number(typeof item.nav === 'string' ? item.nav.trim() : '');
        if (!Number.isFinite(nav) || nav <= 0) continue;

        byDate.set(isoDate, nav);
    }

    return byDate;
}

async function fetchMfApiHistoryEntries(
    normalizedCode: string,
    options: AmfiFetchOptions
): Promise<Map<string, number>> {
    const json = await fetchJsonWithCap<MfApiResponse>(
        `${MFAPI_BASE_URL}/${encodeURIComponent(normalizedCode)}`,
        `MFAPI history (${normalizedCode})`,
        options
    );

    return parseMfApiResponseEntries(json, normalizedCode);
}

function toSortedHistoryArray(byDate: Map<string, number>): Array<{ date: string; nav: number }> {
    return Array.from(byDate.entries())
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([date, nav]) => ({ date, nav }));
}

export async function fetchAmfiHistory(
    schemeCode: string,
    options: AmfiFetchOptions = {}
): Promise<Array<{ date: string; nav: number }>> {
    const normalizedCode = extractAmfiSchemeCode(schemeCode) ?? String(schemeCode ?? '').trim();
    if (!SCHEME_CODE_REGEX.test(normalizedCode)) {
        throw new Error(`Invalid AMFI scheme code: ${schemeCode}`);
    }

    const byDate = await fetchMfApiHistoryEntries(normalizedCode, options);

    // Best-effort merge of latest AMFI NAV if MFAPI lags AMFI or is missing that date
    try {
        const catalog = await getAmfiCatalog(options);
        const rec = catalog.byCode.get(normalizedCode);
        if (rec && Number.isFinite(rec.nav) && rec.nav > 0) {
            let latestHistoryDate = '';
            for (const dateKey of byDate.keys()) {
                if (dateKey > latestHistoryDate) {
                    latestHistoryDate = dateKey;
                }
            }
            if (!latestHistoryDate || rec.navDate > latestHistoryDate || !byDate.has(rec.navDate)) {
                byDate.set(rec.navDate, rec.nav);
            }
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[AMFI] Skipping catalog merge during history fetch for ${normalizedCode}: ${msg}`);
    }

    return toSortedHistoryArray(byDate);
}

interface QuoteCandidate {
    schemeCode: string;
    symbol: string;
    name: string;
    amc: string;
    category: string;
    isin?: string;
    price: number;
    navDate: string;
    marketTime: Date;
}

function getCalendarDayGap(laterIsoDate: string, earlierIsoDate: string): number {
    return (
        Date.parse(`${laterIsoDate}T00:00:00Z`) -
        Date.parse(`${earlierIsoDate}T00:00:00Z`)
    ) / 86_400_000;
}

async function fetchCandidateAndHistoryFromMfApi(
    schemeCode: string,
    options: AmfiFetchOptions
): Promise<{ candidate: QuoteCandidate; byDate: Map<string, number> } | null> {
    try {
        const json = await fetchJsonWithCap<MfApiResponse>(
            `${MFAPI_BASE_URL}/${encodeURIComponent(schemeCode)}`,
            `MFAPI history (${schemeCode})`,
            options
        );
        const byDate = parseMfApiResponseEntries(json, schemeCode);
        if (byDate.size === 0) {
            return null;
        }

        let navDate = '';
        let nav = 0;
        for (const [dateKey, navVal] of byDate.entries()) {
            if (!navDate || dateKey > navDate) {
                navDate = dateKey;
                nav = navVal;
            }
        }
        if (!navDate || !Number.isFinite(nav) || nav <= 0) {
            return null;
        }

        const meta = json.meta && typeof json.meta === 'object' ? json.meta : {};
        const schemeName =
            typeof meta.scheme_name === 'string' && meta.scheme_name.trim()
                ? meta.scheme_name.trim()
                : formatAmfiSymbol(schemeCode);
        const amc = typeof meta.fund_house === 'string' ? meta.fund_house.trim() : '';
        const category =
            typeof meta.scheme_category === 'string' && meta.scheme_category.trim()
                ? meta.scheme_category.trim()
                : typeof meta.scheme_type === 'string'
                    ? meta.scheme_type.trim()
                    : '';
        const isin = normalizeIsin(meta.isin_growth) ?? normalizeIsin(meta.isin_div_reinvestment);

        return {
            candidate: {
                schemeCode,
                symbol: formatAmfiSymbol(schemeCode),
                name: schemeName,
                amc,
                category,
                isin,
                price: nav,
                navDate,
                marketTime: new Date(`${navDate}T16:00:00.000Z`),
            },
            byDate,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[AMFI] MFAPI fallback failed for ${schemeCode}: ${msg}`);
        return null;
    }
}

export async function getAmfiQuote(
    symbol: string,
    options: AmfiFetchOptions & {
        cachedHistory?: Record<string, number> | null;
        previousCloseHint?: AmfiPreviousCloseHint | null;
    } = {}
): Promise<AmfiQuoteData | null> {
    const schemeCode = extractAmfiSchemeCode(symbol);
    if (!schemeCode) return null;

    let candidate: QuoteCandidate | null = null;
    let mfApiByDate: Map<string, number> | undefined;

    try {
        const catalog = await getAmfiCatalog(options);
        const rec = catalog.byCode.get(schemeCode);
        if (rec && Number.isFinite(rec.nav) && rec.nav > 0) {
            candidate = {
                schemeCode: rec.schemeCode,
                symbol: rec.symbol,
                name: rec.displayName,
                amc: rec.amc,
                category: rec.category,
                isin: rec.isinGrowth ?? rec.isinDivReinvestment,
                price: rec.nav,
                navDate: rec.navDate,
                marketTime: rec.navTime,
            };
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[AMFI] Catalog lookup failed for ${schemeCode}; trying MFAPI fallback: ${msg}`);
    }

    if (!candidate) {
        const fallback = await fetchCandidateAndHistoryFromMfApi(schemeCode, options);
        if (fallback) {
            candidate = fallback.candidate;
            mfApiByDate = fallback.byDate;
        }
    }

    if (!candidate || !Number.isFinite(candidate.price) || candidate.price <= 0) {
        return null;
    }

    // Resolve prior business day NAV: recent cachedHistory (<= 5 days), recent previousCloseHint (<= 5 days), then MFAPI history
    let prevNav: number | undefined;
    if (options.cachedHistory && typeof options.cachedHistory === 'object') {
        let bestDate = '';
        let bestVal: number | undefined;
        for (const [dateKey, val] of Object.entries(options.cachedHistory)) {
            if (
                ISO_DATE_KEY_REGEX.test(dateKey) &&
                parseAmfiDateToIso(dateKey) === dateKey &&
                dateKey < candidate.navDate &&
                typeof val === 'number' &&
                Number.isFinite(val) &&
                val > 0 &&
                dateKey > bestDate
            ) {
                bestDate = dateKey;
                bestVal = val;
            }
        }
        if (bestDate && bestVal !== undefined) {
            const gapDays = getCalendarDayGap(candidate.navDate, bestDate);
            if (Number.isFinite(gapDays) && gapDays > 0 && gapDays <= MAX_AMFI_PREV_NAV_GAP_DAYS) {
                prevNav = bestVal;
            }
        }
    }

    if (
        prevNav === undefined &&
        options.previousCloseHint &&
        typeof options.previousCloseHint.price === 'number' &&
        Number.isFinite(options.previousCloseHint.price) &&
        options.previousCloseHint.price > 0 &&
        options.previousCloseHint.marketTime
    ) {
        const hintTime =
            options.previousCloseHint.marketTime instanceof Date
                ? options.previousCloseHint.marketTime
                : new Date(options.previousCloseHint.marketTime);
        if (!Number.isNaN(hintTime.getTime())) {
            const hintDate = hintTime.toISOString().slice(0, 10);
            if (hintDate < candidate.navDate) {
                const gapDays = getCalendarDayGap(candidate.navDate, hintDate);
                if (Number.isFinite(gapDays) && gapDays > 0 && gapDays <= MAX_AMFI_PREV_NAV_GAP_DAYS) {
                    prevNav = options.previousCloseHint.price;
                }
            }
        }
    }

    if (prevNav === undefined) {
        try {
            const byDate = mfApiByDate ?? (await fetchMfApiHistoryEntries(schemeCode, options));
            let bestDate = '';
            let bestVal: number | undefined;
            for (const [dateKey, navVal] of byDate.entries()) {
                if (dateKey < candidate.navDate && Number.isFinite(navVal) && navVal > 0 && dateKey > bestDate) {
                    bestDate = dateKey;
                    bestVal = navVal;
                }
            }
            if (bestVal !== undefined) {
                prevNav = bestVal;
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[AMFI] Prior NAV history lookup failed for ${schemeCode}: ${msg}`);
        }
    }

    let change = 0;
    let changePercent = 0;
    if (prevNav !== undefined && prevNav > 0) {
        change = Number((candidate.price - prevNav).toFixed(4)) || 0;
        changePercent = Number((((candidate.price - prevNav) / prevNav) * 100).toFixed(4)) || 0;
    }

    return {
        symbol: candidate.symbol,
        schemeCode: candidate.schemeCode,
        name: candidate.name,
        amc: candidate.amc,
        category: candidate.category,
        isin: candidate.isin,
        price: candidate.price,
        change,
        changePercent,
        currency: 'INR',
        marketTime: candidate.marketTime,
        navDate: candidate.navDate,
    };
}
