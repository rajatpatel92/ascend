import { isAmfiSymbol } from '../amfi.ts';
import { isKnownUlipYahooSymbol, isUlipSymbol } from '../ulip.ts';
import {
    createIssuerRequester,
    emitIssuerDiagnostic,
    formatErrorDetails,
    type IssuerRequestOptions,
} from './http.ts';
import {
    buildIndianMfAllocationResult,
    isIgnoredSummaryOrCashRow,
    matchIndianScheme,
    parseNumericCell,
    type RawIndianMfHolding,
} from './indian-mf.ts';
import type {
    EtfIssuerAdapter,
    IssuerAllocationResult,
    IssuerLookupContext,
} from './types.ts';
import { extractZipEntries, openXlsxWorkbook } from './xlsx.ts';

type RequesterFn = (url: string, opts?: IssuerRequestOptions) => Promise<Response>;

export const UTI_CONSOLIDATED_PORTFOLIO_API_URL =
    'https://www.utimf.com/api/get-consolidate-portfolio-disclosure';
export const UTI_ZIP_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MAX_UTI_ZIP_BYTES = 20 * 1024 * 1024;
const MAX_UTI_JSON_BYTES = 2 * 1024 * 1024;

const DEFAULT_UTI_TIMEOUT_MS = 20_000;
const LOOKBACK_MONTHS = 4;

const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const UTI_API_HEADERS: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    Referer: 'https://www.utimf.com/',
    'User-Agent': DEFAULT_USER_AGENT,
};

const UTI_DOWNLOAD_HEADERS: Record<string, string> = {
    Accept: 'application/zip, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/octet-stream, */*',
    Referer: 'https://www.utimf.com/',
    'User-Agent': DEFAULT_USER_AGENT,
};

const MONTH_NAMES = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
] as const;

const ALLOWED_UTI_HOST_PATTERN = /^(?:(?:www|doc)\.)?utimf\.com$/i;
const ALLOWED_CLOUDFRONT_HOST_PATTERN = /^[a-z0-9-]+\.cloudfront\.net$/i;
const EXCLUDED_ARCHIVE_FILENAME_PATTERN = /risk-?o-?meter|futexposure|div_rate/i;
const PREFERRED_EXPOSURE_XLSX_PATTERN = /sebi.*exposure.*\.xlsx$/i;
const EXCLUDED_XLSX_ENTRY_PATTERN = /risk-?o-?meter|fut|div/i;

const SCHEME_CODE_START_PATTERN = /^SCHEME\s*CODE\s*:?\s*([A-Z0-9_-]+)\s*STARTS$/i;
const SCHEME_CODE_END_PATTERN = /^SCHEME\s*CODE\s*:?\s*[A-Z0-9_-]+\s*ENDS$/i;
const SCHEME_HEADER_PATTERN = /^SCHEME\s*:\s*(.*)$/i;
const AS_OF_DATE_NUMERIC_PATTERN = /\bAS\s+(?:OF|ON)\s+(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\b/i;
const AS_OF_DATE_NAMED_PATTERN =
    /\bAS\s+(?:OF|ON)\s+(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]+),?\s+(\d{4})\b/i;
const SUBSECTION_MARKER_PATTERN = /^\([a-z0-9]+\)\s+/i;
const ISIN_PATTERN = /^[A-Z]{2}[A-Z0-9]{9}\d$/i;

const UTI_MONTH_NAME_TO_NUMBER = new Map<string, number>([
    ['jan', 1],
    ['january', 1],
    ['feb', 2],
    ['february', 2],
    ['mar', 3],
    ['march', 3],
    ['apr', 4],
    ['april', 4],
    ['may', 5],
    ['jun', 6],
    ['june', 6],
    ['jul', 7],
    ['july', 7],
    ['aug', 8],
    ['august', 8],
    ['sep', 9],
    ['sept', 9],
    ['september', 9],
    ['oct', 10],
    ['october', 10],
    ['nov', 11],
    ['november', 11],
    ['dec', 12],
    ['december', 12],
]);

const SECTION_EQUITY_PATTERN =
    /^(?:EQUITY\s+(?:AND|&)\s+EQUITY\s+RELATED|REITs?\s*(?:\/|&|AND)\s*INVITs?|REITs?(?!\s*-)|INVITs?(?!\s*-)|REAL\s+ESTATE\s+INVESTMENT\s+TRUSTS?|INFRASTRUCTURE\s+INVESTMENT\s+TRUSTS?)/i;
const SECTION_BOND_PATTERN =
    /^(?:DEBT\s+INSTRUMENTS|SECURITISED\s+DEBT|MONEY\s+MARKET|GOVERNMENT\s+SECURITIES|TREASURY\s+BILLS?|COMMERCIAL\s+PAPERS?|CERTIFICATES?\s+OF\s+DEPOSITS?|STRIPS\b)/i;
const SECTION_IGNORE_PATTERN =
    /^(?:NET\s+(?:CURRENT|RECEIVABLES?)|OTHER\s+CURRENT\s+ASSETS|CASH\s+AND\s+CASH\s+EQUIVALENTS|SHORT\s+TERM\s+DEPOSITS?|FIXED\s+DEPOSITS?|TERM\s+DEPOSITS?|MARGIN\b|REVERSE\s+REPO|TREPS|EQUITY\s+DERIVATIVES?|DERIVATIVES?|FUTURES\b|HEDGING\b|CORPORATE\s+DEBT\s+MARKET\s+DEVELOPMENT)/i;

type UtiSection = 'EQUITY' | 'BOND' | 'IGNORE';

interface UtiColumnMap {
    nameIdx: number;
    industryIdx: number;
    weightIdx: number;
    isinIdx: number;
}

export interface ParsedUtiScheme {
    schemeCode?: string;
    name: string;
    asOfDate?: string;
    holdings: RawIndianMfHolding[];
    declaredTotalWeight?: number;
}

interface UtiSchemesCacheEntry {
    fetchedAt: number;
    schemes: ParsedUtiScheme[];
}

interface UtiGlobalStore {
    __ascendUtiPortfolioCache?: UtiSchemesCacheEntry;
    __ascendUtiPortfolioInFlight?: Promise<ParsedUtiScheme[] | null>;
    __ascendUtiPortfolioEpoch?: number;
}

function getUtiGlobalStore(): UtiGlobalStore {
    return globalThis as unknown as UtiGlobalStore;
}

/**
 * Clears shared parsed UTI scheme cache and in-flight singleflight state (for unit tests).
 */
export function resetUtiCacheForTests(): void {
    const store = getUtiGlobalStore();
    store.__ascendUtiPortfolioEpoch = (store.__ascendUtiPortfolioEpoch ?? 0) + 1;
    delete store.__ascendUtiPortfolioCache;
    delete store.__ascendUtiPortfolioInFlight;
}

/**
 * Validates that a UTI disclosure download URL uses HTTPS without embedded credentials
 * and targets either `*.utimf.com` (`utimf.com`, `www.utimf.com`, `doc.utimf.com`) or a
 * specific CloudFront distribution subdomain (`<id>.cloudfront.net`).
 */
export function isAllowedUtiDownloadUrl(rawUrl: string): boolean {
    if (typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return false;
    }

    if (parsed.protocol !== 'https:') {
        return false;
    }
    if (parsed.username || parsed.password || parsed.port) {
        return false;
    }

    const hostname = parsed.hostname;
    return (
        ALLOWED_UTI_HOST_PATTERN.test(hostname) ||
        ALLOWED_CLOUDFRONT_HOST_PATTERN.test(hostname)
    );
}

function buildCandidateMonths(referenceDate: Date = new Date()): Array<{
    year: number;
    monthName: string;
}> {
    const baseYear = referenceDate.getUTCFullYear();
    const baseMonth = referenceDate.getUTCMonth();
    const candidates: Array<{ year: number; monthName: string }> = [];

    for (let offset = 1; offset <= LOOKBACK_MONTHS; offset++) {
        const dt = new Date(Date.UTC(baseYear, baseMonth - offset, 1));
        candidates.push({
            year: dt.getUTCFullYear(),
            monthName: MONTH_NAMES[dt.getUTCMonth()],
        });
    }

    return candidates;
}

function extractPathAndFilename(rawUrl: string): { pathname: string; filename: string } {
    let pathname: string;
    try {
        pathname = new URL(rawUrl).pathname;
    } catch {
        pathname = rawUrl.split(/[?#]/, 1)[0] ?? '';
    }
    const cleanPath = pathname.split(/[?#]/, 1)[0] ?? '';
    const lastSlash = cleanPath.lastIndexOf('/');
    const rawFilename = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : cleanPath;

    let filename = rawFilename;
    try {
        filename = decodeURIComponent(rawFilename);
    } catch {
        // Preserve raw filename when percent-decoding fails
    }

    return { pathname: cleanPath, filename };
}

function findMatchingDisclosureUrl(rows: unknown[]): string | null {
    const scoredCandidates: Array<{ url: string; score: number; index: number }> = [];

    for (let i = 0; i < rows.length; i++) {
        const rawRow = rows[i];
        if (!rawRow || typeof rawRow !== 'object') continue;
        const rec = rawRow as {
            url?: unknown;
            doc?: unknown;
            title?: unknown;
            name?: unknown;
            label?: unknown;
            doc_name?: unknown;
            description?: unknown;
        };
        const candidateUrl =
            (typeof rec.url === 'string' && rec.url.trim()) ||
            (typeof rec.doc === 'string' && rec.doc.trim()) ||
            '';
        if (!candidateUrl) continue;

        const { pathname, filename } = extractPathAndFilename(candidateUrl);
        if (!/\.(?:zip|xlsx)$/i.test(pathname)) continue;

        const titleParts = [rec.title, rec.name, rec.label, rec.doc_name, rec.description]
            .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
            .join(' ');
        const haystack = `${titleParts} ${filename}`.trim();
        if (EXCLUDED_ARCHIVE_FILENAME_PATTERN.test(haystack)) continue;

        let score = 0;
        if (/consolidate/i.test(haystack)) score += 4;
        if (/exposure/i.test(haystack)) score += 2;
        if (/portfolio/i.test(haystack)) score += 1;

        scoredCandidates.push({ url: candidateUrl, score, index: i });
    }

    if (scoredCandidates.length === 0) {
        return null;
    }

    scoredCandidates.sort((a, b) => b.score - a.score || a.index - b.index);
    return scoredCandidates[0].url;
}

async function readResponseBufferWithCap(
    res: Response,
    maxBytes: number
): Promise<{ buffer: Buffer } | { error: string }> {
    const contentLengthHeader = res.headers?.get?.('content-length');
    if (contentLengthHeader) {
        const contentLength = Number(contentLengthHeader);
        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            await res.body?.cancel?.().catch(() => {});
            return {
                error: `Content-Length (${contentLength} bytes) exceeds limit of ${maxBytes} bytes`,
            };
        }
    }

    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;

            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel().catch(() => {});
                return {
                    error: `archive payload exceeded limit of ${maxBytes} bytes`,
                };
            }
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }

        const buffer = Buffer.concat(chunks, totalBytes);
        if (Buffer.byteLength(buffer) > maxBytes) {
            return {
                error: `archive payload (${Buffer.byteLength(buffer)} bytes) exceeds limit of ${maxBytes} bytes`,
            };
        }
        return { buffer };
    }

    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    if (Buffer.byteLength(buffer) > maxBytes) {
        return {
            error: `archive payload (${Buffer.byteLength(buffer)} bytes) exceeds limit of ${maxBytes} bytes`,
        };
    }
    return { buffer };
}

function selectPortfolioXlsxFromZip(zipBuf: Buffer): Buffer | null {
    const entries = extractZipEntries(zipBuf);
    const xlsxEntries: Array<{ baseName: string; buf: Buffer }> = [];

    for (const [rawEntryName, entryBuf] of entries.entries()) {
        const entryName = rawEntryName.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!entryName || entryName.endsWith('/')) continue;
        const lower = entryName.toLowerCase();
        if (lower.startsWith('__macosx/') || lower.includes('/__macosx/')) continue;
        const lastSlash = entryName.lastIndexOf('/');
        const baseName = lastSlash >= 0 ? entryName.slice(lastSlash + 1) : entryName;
        if (!/\.xlsx$/i.test(baseName)) continue;
        if (baseName.startsWith('~$') || baseName.startsWith('._')) continue;
        xlsxEntries.push({ baseName, buf: entryBuf });
    }

    const preferred = xlsxEntries.find((entry) =>
        PREFERRED_EXPOSURE_XLSX_PATTERN.test(entry.baseName)
    );
    if (preferred) {
        return preferred.buf;
    }

    const fallback = xlsxEntries.find(
        (entry) => !EXCLUDED_XLSX_ENTRY_PATTERN.test(entry.baseName)
    );
    return fallback ? fallback.buf : null;
}

function buildValidatedIsoDate(year: number, month: number, day: number): string | undefined {
    if (
        !Number.isInteger(year) ||
        !Number.isInteger(month) ||
        !Number.isInteger(day) ||
        year < 1990 ||
        year > 9999 ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31
    ) {
        return undefined;
    }

    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
        dt.getUTCFullYear() !== year ||
        dt.getUTCMonth() !== month - 1 ||
        dt.getUTCDate() !== day
    ) {
        return undefined;
    }

    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseUtiAsOfDate(text: string): string | undefined {
    const numericMatch = text.match(AS_OF_DATE_NUMERIC_PATTERN);
    if (numericMatch) {
        return buildValidatedIsoDate(
            Number(numericMatch[3]),
            Number(numericMatch[2]),
            Number(numericMatch[1])
        );
    }

    const namedMatch = text.match(AS_OF_DATE_NAMED_PATTERN);
    if (namedMatch) {
        const month = UTI_MONTH_NAME_TO_NUMBER.get(namedMatch[2].toLowerCase());
        if (month) {
            return buildValidatedIsoDate(Number(namedMatch[3]), month, Number(namedMatch[1]));
        }
    }

    return undefined;
}

function detectUtiHeaderColumns(row: string[]): UtiColumnMap | null {
    let nameIdx = -1;
    let industryIdx = -1;
    let weightIdx = -1;
    let isinIdx = -1;

    for (let c = 0; c < row.length; c++) {
        const cell = (row[c] ?? '').replace(/\s+/g, ' ').trim();
        if (!cell) continue;

        if (nameIdx === -1 && /name\s+of\s+the\s+instrument/i.test(cell)) {
            nameIdx = c;
        } else if (weightIdx === -1 && /%\s*to\s*nav/i.test(cell)) {
            weightIdx = c;
        } else if (industryIdx === -1 && /rating|industry/i.test(cell)) {
            industryIdx = c;
        } else if (isinIdx === -1 && /^isin\b/i.test(cell)) {
            isinIdx = c;
        }
    }

    if (nameIdx === -1 || weightIdx === -1) {
        return null;
    }

    return { nameIdx, industryIdx, weightIdx, isinIdx };
}

function detectUtiSectionTransition(text: string): UtiSection | null {
    if (!text) return null;
    if (SECTION_EQUITY_PATTERN.test(text)) return 'EQUITY';
    if (SECTION_BOND_PATTERN.test(text)) return 'BOND';
    if (SECTION_IGNORE_PATTERN.test(text)) return 'IGNORE';
    return null;
}

/**
 * Parses UTI Mutual Fund's consolidated single-sheet `EXPOSURE` rows into per-scheme
 * holding blocks delimited by `SCHEME CODE...STARTS` and `SCHEME:` headers.
 */
export function parseUtiExposureRows(rows: string[][]): ParsedUtiScheme[] {
    if (!Array.isArray(rows) || rows.length === 0) {
        return [];
    }

    interface OpenSchemeState {
        schemeCode?: string;
        name: string;
        asOfDate?: string;
        cols: UtiColumnMap | null;
        section: UtiSection;
        holdings: RawIndianMfHolding[];
        declaredTotalWeight?: number;
        observedWeightSum: number;
    }

    const parsedSchemes: ParsedUtiScheme[] = [];
    let pendingSchemeCode: string | undefined;
    let currentScheme: OpenSchemeState | null = null;

    const flushCurrentScheme = () => {
        if (currentScheme && currentScheme.name && currentScheme.holdings.length > 0) {
            const out: ParsedUtiScheme = {
                name: currentScheme.name,
                holdings: currentScheme.holdings,
            };
            if (currentScheme.schemeCode) out.schemeCode = currentScheme.schemeCode;
            if (currentScheme.asOfDate) out.asOfDate = currentScheme.asOfDate;
            const totalWeight =
                currentScheme.declaredTotalWeight ??
                (currentScheme.observedWeightSum > 0 ? currentScheme.observedWeightSum : undefined);
            if (totalWeight !== undefined) {
                out.declaredTotalWeight = totalWeight;
            }
            parsedSchemes.push(out);
        }
        currentScheme = null;
    };

    for (const row of rows) {
        if (!Array.isArray(row) || row.length === 0) continue;

        const col0 = (row[0] ?? '').trim();
        const firstNonEmptyIdx = col0
            ? 0
            : row.findIndex((cell) => typeof cell === 'string' && Boolean(cell.trim()));
        const firstNonEmpty = firstNonEmptyIdx >= 0 ? row[firstNonEmptyIdx].trim() : '';
        if (!firstNonEmpty) continue;

        const codeStartMatch = firstNonEmpty.match(SCHEME_CODE_START_PATTERN);
        if (codeStartMatch) {
            flushCurrentScheme();
            pendingSchemeCode = codeStartMatch[1].trim();
            continue;
        }

        if (SCHEME_CODE_END_PATTERN.test(firstNonEmpty)) {
            flushCurrentScheme();
            pendingSchemeCode = undefined;
            continue;
        }

        const schemeMatch = firstNonEmpty.match(SCHEME_HEADER_PATTERN);
        if (schemeMatch) {
            let schemeName = schemeMatch[1].replace(/\s+/g, ' ').trim();
            if (!schemeName) {
                for (let i = firstNonEmptyIdx + 1; i < row.length; i++) {
                    const cellText = (row[i] ?? '').replace(/\s+/g, ' ').trim();
                    if (cellText) {
                        schemeName = cellText;
                        break;
                    }
                }
            }
            if (schemeName) {
                flushCurrentScheme();
                currentScheme = {
                    schemeCode: pendingSchemeCode,
                    name: schemeName,
                    cols: null,
                    section: 'EQUITY',
                    holdings: [],
                    observedWeightSum: 0,
                };
                pendingSchemeCode = undefined;
            }
            continue;
        }

        if (!currentScheme) {
            continue;
        }

        if (!currentScheme.asOfDate) {
            const parsedDate = parseUtiAsOfDate(col0) ?? parseUtiAsOfDate(row.join(' '));
            if (parsedDate) {
                currentScheme.asOfDate = parsedDate;
            }
        }

        const detectedCols = detectUtiHeaderColumns(row);
        if (detectedCols) {
            currentScheme.cols = detectedCols;
            currentScheme.section = 'EQUITY';
            continue;
        }

        const cols = currentScheme.cols;
        if (!cols) {
            continue;
        }

        const weightRaw = (row[cols.weightIdx] ?? '').trim();
        const nameRaw = (row[cols.nameIdx] ?? '').trim();
        const isGrandTotal =
            /^GRAND\s+TOTAL\b/i.test(nameRaw) ||
            (!nameRaw &&
                row
                    .slice(0, cols.weightIdx)
                    .some((cell) => /^GRAND\s+TOTAL\b/i.test((cell ?? '').trim())));
        if (isGrandTotal) {
            const parsedTotal = parseNumericCell(weightRaw);
            if (parsedTotal !== null && Number.isFinite(parsedTotal) && parsedTotal > 0) {
                currentScheme.declaredTotalWeight = parsedTotal;
            }
            flushCurrentScheme();
            continue;
        }

        const rawIsin = cols.isinIdx >= 0 ? (row[cols.isinIdx] ?? '').trim().toUpperCase() : '';
        const isin = ISIN_PATTERN.test(rawIsin) ? rawIsin : undefined;

        if (!isin) {
            const nextSection =
                detectUtiSectionTransition(nameRaw) ?? detectUtiSectionTransition(col0);
            if (nextSection) {
                currentScheme.section = nextSection;
                continue;
            }
        }

        const rowLabel = nameRaw || col0;
        const weight = parseNumericCell(weightRaw);
        if (
            weight !== null &&
            Number.isFinite(weight) &&
            weight > 0 &&
            rowLabel &&
            !SUBSECTION_MARKER_PATTERN.test(rowLabel) &&
            !/^(?:sub[\s-]*total\b|total\b|grand[\s-]*total\b)/i.test(rowLabel)
        ) {
            currentScheme.observedWeightSum += weight;
        }

        if (currentScheme.section === 'IGNORE') {
            continue;
        }

        if (!nameRaw || SUBSECTION_MARKER_PATTERN.test(nameRaw) || isIgnoredSummaryOrCashRow(nameRaw)) {
            continue;
        }

        if (weight === null || !Number.isFinite(weight) || weight <= 0) {
            continue;
        }

        const industryOrRating =
            cols.industryIdx >= 0 ? (row[cols.industryIdx] ?? '').trim() || undefined : undefined;

        const holding: RawIndianMfHolding = {
            name: nameRaw,
            rawWeight: weight,
            assetClass: currentScheme.section,
        };
        if (isin) holding.isin = isin;
        if (industryOrRating) holding.industryOrRating = industryOrRating;

        currentScheme.holdings.push(holding);
    }

    flushCurrentScheme();
    return parsedSchemes;
}

async function fetchAndParseLatestUtiSchemes(
    ctx: IssuerLookupContext,
    requester: RequesterFn
): Promise<ParsedUtiScheme[] | null> {
    const candidates = buildCandidateMonths();

    for (const { year, monthName } of candidates) {
        const apiUrl = `${UTI_CONSOLIDATED_PORTFOLIO_API_URL}?year=${encodeURIComponent(
            String(year)
        )}&month=${encodeURIComponent(monthName)}`;

        let apiRes: Response;
        try {
            apiRes = await requester(apiUrl, {
                method: 'GET',
                headers: UTI_API_HEADERS,
                maxResponseBytes: MAX_UTI_JSON_BYTES,
                validateRedirectUrl: isAllowedUtiDownloadUrl,
            });
        } catch (error) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Failed querying disclosure API (${monthName} ${year}) for ${ctx.symbol}: ${formatErrorDetails(error)}`
            );
            return null;
        }

        if (!apiRes.ok) {
            await apiRes.body?.cancel?.().catch(() => {});
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Disclosure API (${monthName} ${year}) returned HTTP ${apiRes.status} for ${ctx.symbol}`
            );
            continue;
        }

        const jsonRead = await readResponseBufferWithCap(apiRes, MAX_UTI_JSON_BYTES);
        if ('error' in jsonRead) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Rejected UTI disclosure JSON (${monthName} ${year}) for ${ctx.symbol}: ${jsonRead.error}`
            );
            continue;
        }

        let json: { rows?: unknown } | null = null;
        try {
            json = JSON.parse(jsonRead.buffer.toString('utf8')) as { rows?: unknown } | null;
        } catch {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Invalid JSON from disclosure API (${monthName} ${year}) for ${ctx.symbol}`
            );
            continue;
        }

        const rows = Array.isArray(json?.rows) ? json.rows : [];
        const downloadUrl = findMatchingDisclosureUrl(rows);
        if (!downloadUrl) {
            continue;
        }

        if (!isAllowedUtiDownloadUrl(downloadUrl)) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Rejected untrusted UTI download URL for ${ctx.symbol}: ${downloadUrl}`
            );
            return null;
        }

        let fileRes: Response;
        try {
            fileRes = await requester(downloadUrl, {
                method: 'GET',
                headers: UTI_DOWNLOAD_HEADERS,
                maxResponseBytes: MAX_UTI_ZIP_BYTES,
                validateRedirectUrl: isAllowedUtiDownloadUrl,
            });
        } catch (error) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Failed downloading UTI portfolio archive (${monthName} ${year}) for ${ctx.symbol}: ${formatErrorDetails(error)}`
            );
            return null;
        }

        if (!fileRes.ok) {
            await fileRes.body?.cancel?.().catch(() => {});
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Portfolio archive (${monthName} ${year}) returned HTTP ${fileRes.status} for ${ctx.symbol}`
            );
            continue;
        }

        const bodyRead = await readResponseBufferWithCap(fileRes, MAX_UTI_ZIP_BYTES);
        if ('error' in bodyRead) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Rejected UTI portfolio archive for ${ctx.symbol}: ${bodyRead.error}`
            );
            return null;
        }

        const { pathname } = extractPathAndFilename(downloadUrl);
        let xlsxBuf: Buffer | null;
        try {
            xlsxBuf = /\.xlsx$/i.test(pathname)
                ? bodyRead.buffer
                : selectPortfolioXlsxFromZip(bodyRead.buffer);
        } catch (error) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Failed extracting UTI ZIP archive (${monthName} ${year}) for ${ctx.symbol}: ${formatErrorDetails(error)}`
            );
            continue;
        }

        if (!xlsxBuf) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] No valid portfolio .xlsx entry found inside UTI archive (${monthName} ${year}) for ${ctx.symbol}`
            );
            continue;
        }

        let sheetRows: string[][] | null = null;
        try {
            const workbook = openXlsxWorkbook(xlsxBuf);
            const targetSheet =
                workbook.sheetNames.find((name) => name.trim().toUpperCase() === 'EXPOSURE') ??
                workbook.sheetNames[0];
            if (!targetSheet) {
                emitIssuerDiagnostic(
                    ctx,
                    `[IssuerAdapter:uti] UTI workbook (${monthName} ${year}) contains no worksheets for ${ctx.symbol}`
                );
                continue;
            }
            sheetRows = workbook.parseSheet(targetSheet);
        } catch (error) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Failed parsing UTI XLSX workbook (${monthName} ${year}) for ${ctx.symbol}: ${formatErrorDetails(error)}`
            );
            continue;
        }

        if (!sheetRows || sheetRows.length === 0) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] UTI exposure worksheet (${monthName} ${year}) is empty for ${ctx.symbol}`
            );
            continue;
        }

        const schemes = parseUtiExposureRows(sheetRows);
        if (schemes.length === 0) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] No schemes parsed from UTI exposure worksheet (${monthName} ${year}) for ${ctx.symbol}`
            );
            continue;
        }

        return schemes;
    }

    emitIssuerDiagnostic(
        ctx,
        `[IssuerAdapter:uti] No consolidated portfolio disclosure found across last ${LOOKBACK_MONTHS} months for ${ctx.symbol}`
    );
    return null;
}

async function getUtiSchemes(
    ctx: IssuerLookupContext,
    requester: RequesterFn
): Promise<ParsedUtiScheme[] | null> {
    const useSharedCache = !ctx.fetchFn;
    const store = getUtiGlobalStore();
    const now = Date.now();

    if (
        useSharedCache &&
        store.__ascendUtiPortfolioCache &&
        now - store.__ascendUtiPortfolioCache.fetchedAt < UTI_ZIP_CACHE_TTL_MS
    ) {
        return store.__ascendUtiPortfolioCache.schemes;
    }

    if (useSharedCache && store.__ascendUtiPortfolioInFlight) {
        return store.__ascendUtiPortfolioInFlight;
    }

    const startEpoch = store.__ascendUtiPortfolioEpoch ?? 0;
    const loadPromise = fetchAndParseLatestUtiSchemes(ctx, requester).then((schemes) => {
        if (
            useSharedCache &&
            (store.__ascendUtiPortfolioEpoch ?? 0) === startEpoch &&
            schemes &&
            schemes.length > 0
        ) {
            store.__ascendUtiPortfolioCache = {
                fetchedAt: Date.now(),
                schemes,
            };
        }
        return schemes;
    });

    if (!useSharedCache) {
        return loadPromise;
    }

    const singleflight = loadPromise.finally(() => {
        if (store.__ascendUtiPortfolioInFlight === singleflight) {
            delete store.__ascendUtiPortfolioInFlight;
        }
    });
    store.__ascendUtiPortfolioInFlight = singleflight;
    return singleflight;
}

export const utiAdapter: EtfIssuerAdapter = {
    id: 'uti',

    canHandle(ctx: IssuerLookupContext): boolean {
        if (isUlipSymbol(ctx.symbol) || isKnownUlipYahooSymbol(ctx.symbol)) {
            return false;
        }
        if (ctx.quoteType) {
            const upperType = ctx.quoteType.trim().toUpperCase();
            if (upperType !== 'ETF' && upperType !== 'MUTUALFUND' && upperType !== 'MUTUAL FUND') {
                return false;
            }
        }

        const isIndianMf =
            isAmfiSymbol(ctx.symbol) || ctx.currency?.trim().toUpperCase() === 'INR';
        if (!isIndianMf) return false;
        return Boolean(ctx.fundName && /\buti\b/i.test(ctx.fundName));
    },

    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const fundName = ctx.fundName?.trim();
        if (!fundName) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] Missing fundName for ${ctx.symbol}; cannot match UTI scheme`
            );
            return null;
        }

        const requester = createIssuerRequester(this.id, ctx, DEFAULT_UTI_TIMEOUT_MS);
        if (!requester) return null;

        const schemes = await getUtiSchemes(ctx, requester);
        if (!schemes || schemes.length === 0) {
            return null;
        }

        const matched = matchIndianScheme(
            fundName,
            schemes.map((scheme) => ({ name: scheme.name, value: scheme }))
        );
        if (!matched) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:uti] No matching UTI scheme found for "${fundName}" (${ctx.symbol})`
            );
            return null;
        }

        return buildIndianMfAllocationResult({
            providerId: this.id,
            productId: matched.schemeCode,
            asOfDate: matched.asOfDate,
            rawHoldings: matched.holdings,
            declaredTotalWeight: matched.declaredTotalWeight,
            weightScale: 'percent',
        });
    },
};
