import { cellToString, readXls, type Cell } from 'xls-reader';
import { isAmfiSymbol } from '../amfi.ts';
import { isKnownUlipYahooSymbol, isUlipSymbol } from '../ulip.ts';
import { createIssuerRequester, emitIssuerDiagnostic, type IssuerRequestOptions } from './http.ts';
import {
    buildIndianMfAllocationResult,
    isIgnoredSummaryOrCashRow,
    matchIndianScheme,
    parseNumericCell,
    type RawIndianMfHolding,
} from './indian-mf.ts';
import type { EtfIssuerAdapter, IssuerAllocationResult, IssuerLookupContext } from './types.ts';
import { extractZipEntries, openXlsxWorkbook } from './xlsx.ts';

export const ABSL_BASE_URL = 'https://mutualfund.adityabirlacapital.com';
export const ABSL_ACCORDION_API_URL = `${ABSL_BASE_URL}/postlogin/CustomApi/Resources/FactsheetAccordionById`;
export const ABSL_ACCORDION_ID = '3ccab227-9de5-4494-b78d-2b4f7c0c054a';
export const ABSL_CTYPE =
    '/sitecore/content/Root/BSL/Library/Lists/FAQ/Customer Types/Individual';
export const ABSL_RETIRED_CDN_ORIGIN = 'https://abcscprod.azureedge.net';
export const ABSL_ZIP_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MAX_ABSL_ZIP_BYTES = 20 * 1024 * 1024; // 20 MB

const MAX_ACCORDION_JSON_BYTES = 2 * 1024 * 1024;
const ABSL_REQUEST_TIMEOUT_MS = 25_000;
const ABSL_NAME_HINT_REGEX = /\b(aditya\s+birla|birla\s+sun\s+life|absl)\b/i;
const ALLOWED_ABSL_DOWNLOAD_HOST_REGEX = /^(?:mutualfund\.)?adityabirlacapital\.com$/i;
const AMC_BANNER_ONLY_REGEX =
    /^(?:aditya\s+)?birla\s+sun\s+life\s+(?:mutual\s+fund|asset\s+management(?:\s+company)?(?:\s+ltd\.?|\s+limited)?|amc(?:\s+ltd\.?|\s+limited)?)$/i;
const SUBSECTION_LABEL_REGEX = /^(?:\(?[a-z]\)|\(\s*(?:i{1,3}|iv|vi{0,3})\s*\))\s+/i;
const PORTFOLIO_STATEMENT_DATE_REGEX = /Portfolio\s+Statement\s+as\s+on\s+(.+)/i;
const ISIN_REGEX = /^[A-Z]{2}[A-Z0-9]{9}\d$/i;

const DEFAULT_USER_AGENT =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EXCLUDED_ABSL_RESOURCE_PATTERN = /(?:risk-?o-?meter|(?:^|[^a-z])fut|div_rate|factsheet)/i;

const MONTH_NAME_TO_NUMBER = new Map<string, number>([
    ['january', 1],
    ['jan', 1],
    ['february', 2],
    ['feb', 2],
    ['march', 3],
    ['mar', 3],
    ['april', 4],
    ['apr', 4],
    ['may', 5],
    ['june', 6],
    ['jun', 6],
    ['july', 7],
    ['jul', 7],
    ['august', 8],
    ['aug', 8],
    ['september', 9],
    ['sep', 9],
    ['sept', 9],
    ['october', 10],
    ['oct', 10],
    ['november', 11],
    ['nov', 11],
    ['december', 12],
    ['dec', 12],
]);

type RequesterFn = (url: string, opts?: IssuerRequestOptions) => Promise<Response>;
type AbslCellInput = string | number | null | undefined;
type AbslSection = 'EQUITY' | 'BOND' | 'IGNORE';

export interface ParsedAbslSchemeSheet {
    sheetName?: string;
    schemeName?: string;
    asOfDate?: string;
    holdings: RawIndianMfHolding[];
    declaredTotalWeight?: number;
}

export interface ParsedAbslWorkbookScheme {
    sheetName: string;
    schemeName: string;
    asOfDate?: string;
    holdings: RawIndianMfHolding[];
    declaredTotalWeight?: number;
}

interface AbslSheetCatalogEntry {
    sheetName: string;
    schemeName: string;
    getParsed(): ParsedAbslSchemeSheet;
}

interface CachedAbslWorkbookCatalog {
    fetchedAt: number;
    accordionAsOfDate?: string;
    entries: AbslSheetCatalogEntry[];
}

interface AbslGlobalStore {
    __ascendAbslWorkbookCache?: CachedAbslWorkbookCatalog;
    __ascendAbslWorkbookInFlight?: Promise<CachedAbslWorkbookCatalog | null>;
    __ascendAbslWorkbookEpoch?: number;
}

let customFetchCache = new WeakMap<typeof fetch, CachedAbslWorkbookCatalog>();

function getAbslGlobalStore(): AbslGlobalStore {
    return globalThis as unknown as AbslGlobalStore;
}

/**
 * Clears cached ABSL monthly disclosure workbooks and in-flight promises (for unit tests).
 */
export function resetAbslCacheForTests(): void {
    const store = getAbslGlobalStore();
    store.__ascendAbslWorkbookEpoch = (store.__ascendAbslWorkbookEpoch ?? 0) + 1;
    delete store.__ascendAbslWorkbookCache;
    delete store.__ascendAbslWorkbookInFlight;
    customFetchCache = new WeakMap<typeof fetch, CachedAbslWorkbookCatalog>();
}

function buildValidatedIsoDate(year: number, month: number, day: number): string | undefined {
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

function parseAbslDateToIso(raw: string): string | undefined {
    if (!raw || typeof raw !== 'string') return undefined;
    const normalized = raw
        .replace(/janaury/gi, 'January')
        .replace(/\s+/g, ' ')
        .trim();
    if (!normalized) return undefined;

    // 1. Month DD, YYYY (e.g. "November 30, 2026" or "Nov 30 2026")
    const monthFirst = normalized.match(
        /\b([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i
    );
    if (monthFirst) {
        const month = MONTH_NAME_TO_NUMBER.get(monthFirst[1].toLowerCase());
        if (month) {
            const iso = buildValidatedIsoDate(
                Number(monthFirst[3]),
                month,
                Number(monthFirst[2])
            );
            if (iso) return iso;
        }
    }

    // 2. DD Month YYYY (e.g. "30 November 2026" or "30-Nov-2026")
    const dayFirst = normalized.match(
        /\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]+),?\s+(\d{4})\b/i
    );
    if (dayFirst) {
        const month = MONTH_NAME_TO_NUMBER.get(dayFirst[2].toLowerCase());
        if (month) {
            const iso = buildValidatedIsoDate(
                Number(dayFirst[3]),
                month,
                Number(dayFirst[1])
            );
            if (iso) return iso;
        }
    }

    // 3. ISO YYYY-MM-DD
    const isoMatch = normalized.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
    if (isoMatch) {
        const iso = buildValidatedIsoDate(
            Number(isoMatch[1]),
            Number(isoMatch[2]),
            Number(isoMatch[3])
        );
        if (iso) return iso;
    }

    // 4. DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = normalized.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
    if (dmyMatch) {
        const iso = buildValidatedIsoDate(
            Number(dmyMatch[3]),
            Number(dmyMatch[2]),
            Number(dmyMatch[1])
        );
        if (iso) return iso;
    }

    // 5. Excel 1900 serial date (e.g. 46356 -> 2026-11-30)
    const serialMatch = normalized.match(/^(\d{5})(?:\.\d+)?(?:\b|$)/);
    if (serialMatch) {
        const serialDays = Number(serialMatch[1]);
        if (Number.isInteger(serialDays) && serialDays >= 32874 && serialDays <= 73050) {
            const dt = new Date(Date.UTC(1899, 11, 30) + serialDays * 86_400_000);
            return buildValidatedIsoDate(
                dt.getUTCFullYear(),
                dt.getUTCMonth() + 1,
                dt.getUTCDate()
            );
        }
    }

    // 6. Month YYYY (fallback to last calendar day of that month)
    const monthYear = normalized.match(/\b([A-Za-z]+),?\s+(\d{4})\b/i);
    if (monthYear) {
        const month = MONTH_NAME_TO_NUMBER.get(monthYear[1].toLowerCase());
        const year = Number(monthYear[2]);
        if (month && Number.isInteger(year) && year >= 1900 && year <= 9999) {
            const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
            return buildValidatedIsoDate(year, month, lastDay);
        }
    }

    return undefined;
}

function cellToTrimmedText(cell: AbslCellInput): string {
    if (cell === null || cell === undefined) return '';
    if (typeof cell === 'number') {
        return Number.isFinite(cell) ? String(cell) : '';
    }
    return String(cell)
        .replace(/^\uFEFF/, '')
        .replace(/\u00A0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function convertXlsCell(cell: Cell): string | number | null {
    if (cell === null || cell === undefined) return null;
    if (typeof cell === 'number') {
        return Number.isFinite(cell) ? cell : null;
    }
    if (typeof cell === 'string') {
        return cell;
    }
    return cellToString(cell, { dateFormat: 'compact' });
}

function convertXlsRows(rows: ReadonlyArray<ReadonlyArray<Cell>>): Array<Array<string | number | null>> {
    return rows.map((row) => row.map(convertXlsCell));
}

/**
 * Rewrites retired ABSL Azure CDN URLs and Sitecore root-relative paths to `ABSL_BASE_URL`.
 */
export function rewriteAbslDownloadUrl(rawUrl: string): string {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';

    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        try {
            return new URL(trimmed, ABSL_BASE_URL).toString();
        } catch {
            return trimmed;
        }
    }

    try {
        const parsed = new URL(trimmed);
        const retiredOrigin = new URL(ABSL_RETIRED_CDN_ORIGIN).origin.toLowerCase();
        if (
            !parsed.username &&
            !parsed.password &&
            !parsed.port &&
            parsed.origin.toLowerCase() === retiredOrigin
        ) {
            const targetBase = new URL(ABSL_BASE_URL);
            parsed.protocol = targetBase.protocol;
            parsed.hostname = targetBase.hostname;
            parsed.port = targetBase.port;
        }
        return parsed.toString();
    } catch {
        return trimmed;
    }
}

/**
 * Validates that an ABSL download URL uses HTTPS without credentials on an allowed ABSL domain.
 */
export function isAllowedAbslDownloadUrl(rawUrl: string): boolean {
    if (typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;

    try {
        const parsed = new URL(trimmed);
        return (
            parsed.protocol === 'https:' &&
            !parsed.username &&
            !parsed.password &&
            !parsed.port &&
            ALLOWED_ABSL_DOWNLOAD_HOST_REGEX.test(parsed.hostname)
        );
    } catch {
        return false;
    }
}

function extractFallbackSchemeName(rows: ReadonlyArray<ReadonlyArray<AbslCellInput>>): string | undefined {
    const limit = Math.min(rows.length, 4);
    let abslAliasFallback: string | undefined;
    let amcFallback: string | undefined;

    for (let r = 0; r < limit; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;
        for (const rawCell of row) {
            const text = cellToTrimmedText(rawCell)
                .replace(/^scheme(?:\s+name)?\s*:\s*/i, '')
                .trim();
            if (!text || PORTFOLIO_STATEMENT_DATE_REGEX.test(text)) continue;

            if (/aditya\s+birla\s+sun\s+life|birla\s+sun\s+life/i.test(text)) {
                if (!AMC_BANNER_ONLY_REGEX.test(text)) {
                    return text;
                }
                if (!amcFallback) {
                    amcFallback = text;
                }
            } else if (!abslAliasFallback && /\babsl\b/i.test(text) && /\bfund|scheme|etf|plan\b/i.test(text)) {
                abslAliasFallback = text;
            }
        }
    }

    return abslAliasFallback ?? amcFallback;
}

function classifyAbslSectionHeader(label: string): AbslSection | null {
    if (!label) return null;
    if (
        /^Equity\s*(?:&|and)\s*Equity\s*Related\b/i.test(label) ||
        /^(?:Infrastructure\s+Investment\s+Trusts?|Real\s+Estate\s+Investment\s+Trusts?|REITs?(?!\s*-)|InvITs?(?!\s*-))/i.test(
            label
        )
    ) {
        return 'EQUITY';
    }
    if (
        /^(?:Debt\s+Instruments|Securitised\s+Debt|Government\s+Securities|Money\s+Market|Treasury\s+Bills?|Certificates?\s+of\s+Deposits?|Commercial\s+Papers?|STRIPS\b)/i.test(
            label
        )
    ) {
        return 'BOND';
    }
    if (
        /^(?:TREPS|Reverse\s+Repo|Other\s+Current\s+Assets|Cash\s*(?:&|and)\s*Cash\s+Equivalents|Net\s+(?:Current\s+Assets|Receivables?)|Equity\s+Derivatives?|Derivatives?|Futures\b|Hedging\s+Positions?|Fixed\s+Deposits?|Term\s+Deposits?|Margin\b|Corporate\s+Debt\s+Market\s+Development\s+Fund\b|CDMDF\b)/i.test(
            label
        )
    ) {
        return 'IGNORE';
    }
    return null;
}

/**
 * Parses a single ABSL monthly portfolio worksheet into holdings, as-of date, and declared total weight.
 */
export function parseAbslSchemeSheet(
    rows: ReadonlyArray<ReadonlyArray<AbslCellInput>>,
    sheetName?: string
): ParsedAbslSchemeSheet {
    if (!Array.isArray(rows) || rows.length === 0) {
        return { sheetName, holdings: [] };
    }

    const schemeName = extractFallbackSchemeName(rows);
    let asOfDate: string | undefined;
    let headerIdx = -1;
    let nameIdx = -1;
    let isinIdx = -1;
    let industryIdx = -1;
    let weightIdx = -1;

    for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;

        let candidateNameIdx = -1;
        let candidateWeightIdx = -1;
        let candidateIsinIdx = -1;
        let candidateIndustryIdx = -1;

        for (let c = 0; c < row.length; c++) {
            const text = cellToTrimmedText(row[c]);
            if (!text) continue;

            if (!asOfDate) {
                const dateMatch = PORTFOLIO_STATEMENT_DATE_REGEX.exec(text);
                if (dateMatch) {
                    asOfDate = parseAbslDateToIso(dateMatch[1]);
                }
            }

            if (candidateNameIdx === -1 && /name\s+of\s+the\s+instrument/i.test(text)) {
                candidateNameIdx = c;
            }
            if (candidateWeightIdx === -1 && /%\s*to\s*(?:aum|nav)/i.test(text)) {
                candidateWeightIdx = c;
            }
            if (candidateIsinIdx === -1 && /^isin\b/i.test(text)) {
                candidateIsinIdx = c;
            }
            if (candidateIndustryIdx === -1 && /(?:industry|rating)/i.test(text)) {
                candidateIndustryIdx = c;
            }
        }

        if (!asOfDate) {
            const joinedPrefix = row.slice(0, 4).map(cellToTrimmedText).filter(Boolean).join(' ');
            const joinedFull = row.map(cellToTrimmedText).filter(Boolean).join(' ');
            for (const candidateText of [joinedPrefix, joinedFull]) {
                if (!candidateText) continue;
                const dateMatch = PORTFOLIO_STATEMENT_DATE_REGEX.exec(candidateText);
                if (dateMatch) {
                    const parsedDate = parseAbslDateToIso(dateMatch[1]);
                    if (parsedDate) {
                        asOfDate = parsedDate;
                        break;
                    }
                }
            }
        }

        if (candidateNameIdx !== -1 && candidateWeightIdx !== -1) {
            headerIdx = r;
            nameIdx = candidateNameIdx;
            weightIdx = candidateWeightIdx;
            isinIdx = candidateIsinIdx;
            industryIdx = candidateIndustryIdx;
            break;
        }
    }

    if (headerIdx === -1) {
        return {
            sheetName,
            schemeName,
            asOfDate,
            holdings: [],
        };
    }

    const holdings: RawIndianMfHolding[] = [];
    let declaredTotalWeight: number | undefined;
    let section: AbslSection = 'EQUITY';

    for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;

        const nameCell = cellToTrimmedText(row[nameIdx]);
        const isinCell = isinIdx >= 0 ? cellToTrimmedText(row[isinIdx]) : '';
        const weightRaw = row[weightIdx];
        const weightCell = cellToTrimmedText(weightRaw);

        // # Reason: Hard stop at GRAND TOTAL (AUM) so footnotes, Plan/Option NAV tables,
        // and derivative summaries below the portfolio table never leak into holdings.
        const isGrandTotal =
            /^GRAND\s+TOTAL\b/i.test(nameCell) ||
            (!nameCell &&
                row
                    .slice(0, weightIdx)
                    .some((cell) => /^GRAND\s+TOTAL\b/i.test(cellToTrimmedText(cell))));
        if (isGrandTotal) {
            const parsedTotal = parseNumericCell(weightRaw);
            if (parsedTotal !== null && parsedTotal > 0) {
                declaredTotalWeight = parsedTotal;
            }
            break;
        }

        // # Reason: Unify empty-weight and subtotaled section headers so category titles
        // (e.g. Treasury Bills, InvIT, CDMDF) always update `section` and never emit as holdings.
        if (!isinCell) {
            const sectionLabel =
                nameCell ||
                row
                    .slice(0, weightIdx)
                    .map(cellToTrimmedText)
                    .find(Boolean) ||
                '';
            const nextSection = classifyAbslSectionHeader(sectionLabel);
            if (nextSection) {
                section = nextSection;
                continue;
            }
            if (!weightCell) {
                continue;
            }
        }

        if (section === 'IGNORE') {
            continue;
        }

        if (!nameCell || SUBSECTION_LABEL_REGEX.test(nameCell) || isIgnoredSummaryOrCashRow(nameCell)) {
            continue;
        }

        const weight = parseNumericCell(weightRaw);
        if (weight === null || weight <= 0) {
            continue;
        }

        const upperIsin = isinCell.toUpperCase();
        const isin = ISIN_REGEX.test(upperIsin) ? upperIsin : undefined;
        const rawIndustry = industryIdx >= 0 ? cellToTrimmedText(row[industryIdx]) : '';
        const industryOrRating =
            rawIndustry && !/^[-–—]+$/.test(rawIndustry) ? rawIndustry : undefined;

        holdings.push({
            name: nameCell,
            isin,
            industryOrRating,
            rawWeight: weight,
            assetClass: section,
        });
    }

    return {
        sheetName,
        schemeName,
        asOfDate,
        holdings,
        declaredTotalWeight,
    };
}

function extractAbslIndexMap(
    rows: ReadonlyArray<ReadonlyArray<AbslCellInput>>
): Map<string, string> {
    const map = new Map<string, string>();
    if (!Array.isArray(rows) || rows.length === 0) return map;

    let headerIdx = -1;
    let shortCodeIdx = -1;
    let schemeNameIdx = -1;

    for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;

        let candidateShortCodeIdx = -1;
        let candidateSchemeNameIdx = -1;
        for (let c = 0; c < row.length; c++) {
            const text = cellToTrimmedText(row[c]);
            if (!text) continue;
            if (candidateShortCodeIdx === -1 && /scheme\s*short\s*code|short\s*code/i.test(text)) {
                candidateShortCodeIdx = c;
            }
            if (candidateSchemeNameIdx === -1 && /scheme\s*name/i.test(text)) {
                candidateSchemeNameIdx = c;
            }
        }

        if (candidateShortCodeIdx !== -1 && candidateSchemeNameIdx !== -1) {
            headerIdx = r;
            shortCodeIdx = candidateShortCodeIdx;
            schemeNameIdx = candidateSchemeNameIdx;
            break;
        }
    }

    if (headerIdx === -1) return map;

    for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;
        const shortCode = cellToTrimmedText(row[shortCodeIdx]);
        const schemeName = cellToTrimmedText(row[schemeNameIdx]);
        if (!shortCode || !schemeName) continue;
        map.set(shortCode, schemeName);
        map.set(shortCode.toUpperCase(), schemeName);
    }

    return map;
}

function lookupSchemeNameInIndex(indexMap: Map<string, string>, sheetName: string): string | undefined {
    const trimmed = sheetName.trim();
    return indexMap.get(sheetName) ?? indexMap.get(trimmed) ?? indexMap.get(trimmed.toUpperCase());
}

/**
 * Parses an ABSL multi-sheet workbook (using the `Index` sheet when present, or falling back
 * to rows 0..3 per sheet) into normalized scheme portfolio entries.
 */
export function parseAbslWorkbook(
    sheets: ReadonlyArray<{
        name: string;
        rows: ReadonlyArray<ReadonlyArray<AbslCellInput>>;
    }>
): ParsedAbslWorkbookScheme[] {
    if (!Array.isArray(sheets) || sheets.length === 0) return [];

    const indexSheet = sheets.find((sheet) => sheet.name.trim().toLowerCase() === 'index');
    const indexMap = indexSheet ? extractAbslIndexMap(indexSheet.rows) : new Map<string, string>();

    const results: ParsedAbslWorkbookScheme[] = [];
    for (const sheet of sheets) {
        if (sheet.name.trim().toLowerCase() === 'index') {
            continue;
        }

        const parsed = parseAbslSchemeSheet(sheet.rows, sheet.name);
        const schemeName =
            lookupSchemeNameInIndex(indexMap, sheet.name) ?? parsed.schemeName;
        if (!schemeName || parsed.holdings.length === 0) {
            continue;
        }

        results.push({
            sheetName: sheet.name,
            schemeName,
            asOfDate: parsed.asOfDate,
            holdings: parsed.holdings,
            declaredTotalWeight: parsed.declaredTotalWeight,
        });
    }

    return results;
}

async function readResponseBufferWithCap(
    res: Response,
    maxBytes: number,
    label: string
): Promise<Buffer> {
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
                throw new Error(`${label} response body exceeds limit of ${maxBytes} bytes`);
            }
            chunks.push(value);
        }

        return Buffer.concat(chunks, totalBytes);
    }

    const arrayBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (Buffer.byteLength(buf) > maxBytes) {
        throw new Error(
            `${label} payload (${Buffer.byteLength(buf)} bytes) exceeds limit of ${maxBytes} bytes`
        );
    }
    return buf;
}

function isOle2Magic(buf: Buffer): boolean {
    return (
        buf.length >= 4 &&
        buf[0] === 0xd0 &&
        buf[1] === 0xcf &&
        buf[2] === 0x11 &&
        buf[3] === 0xe0
    );
}

function isPkzipMagic(buf: Buffer): boolean {
    return (
        buf.length >= 4 &&
        buf[0] === 0x50 &&
        buf[1] === 0x4b &&
        buf[2] === 0x03 &&
        buf[3] === 0x04
    );
}

function selectSpreadsheetEntryFromZip(entries: Map<string, Buffer>): Buffer {
    const candidates: Array<{ name: string; buf: Buffer; score: number }> = [];

    for (const [rawName, entryBuf] of entries.entries()) {
        const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalized || normalized.endsWith('/')) continue;
        const lower = normalized.toLowerCase();
        const baseName = lower.split('/').pop() ?? '';
        if (lower.startsWith('__macosx/') || lower.includes('/__macosx/') || baseName.startsWith('._')) {
            continue;
        }
        if (!/\.(?:xls|xlsx)$/i.test(baseName)) {
            continue;
        }

        let score = 0;
        if (!/risk-?o-?meter|fut|div/i.test(baseName)) score += 10;
        if (/(?:monthly|portfolio|disclosure)/i.test(baseName)) score += 5;
        if (baseName.endsWith('.xlsx')) score += 1;
        candidates.push({ name: normalized, buf: entryBuf, score });
    }

    candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    if (candidates.length === 0) {
        throw new Error('No .xls or .xlsx entry found in ABSL ZIP archive');
    }
    return candidates[0].buf;
}

function buildAbslCatalogFromWorkbookBuffer(
    rawBuffer: Buffer,
    downloadUrl: string,
    accordionAsOfDate?: string
): CachedAbslWorkbookCatalog {
    let workbookBuffer = rawBuffer;
    const urlPath = downloadUrl.split('?')[0].split('#')[0].toLowerCase();

    if (isPkzipMagic(rawBuffer) && !urlPath.endsWith('.xlsx')) {
        const zipEntries = extractZipEntries(rawBuffer);
        if (!zipEntries.has('xl/workbook.xml')) {
            workbookBuffer = selectSpreadsheetEntryFromZip(zipEntries);
        }
    }

    if (isOle2Magic(workbookBuffer)) {
        const wb = readXls(workbookBuffer);
        const indexSheet = wb.sheets.find((s) => s.name.trim().toLowerCase() === 'index');
        const indexMap = indexSheet
            ? extractAbslIndexMap(convertXlsRows(indexSheet.rows))
            : new Map<string, string>();

        const entries: AbslSheetCatalogEntry[] = [];
        for (const sheet of wb.sheets) {
            if (sheet.name.trim().toLowerCase() === 'index') continue;

            const schemeName =
                lookupSchemeNameInIndex(indexMap, sheet.name) ??
                extractFallbackSchemeName(convertXlsRows(sheet.rows.slice(0, 4)));
            if (!schemeName) continue;

            let cachedParsed: ParsedAbslSchemeSheet | null = null;
            entries.push({
                sheetName: sheet.name,
                schemeName,
                getParsed(): ParsedAbslSchemeSheet {
                    if (!cachedParsed) {
                        cachedParsed = parseAbslSchemeSheet(convertXlsRows(sheet.rows), sheet.name);
                    }
                    return cachedParsed;
                },
            });
        }

        return {
            fetchedAt: Date.now(),
            accordionAsOfDate,
            entries,
        };
    }

    if (isPkzipMagic(workbookBuffer)) {
        const wb = openXlsxWorkbook(workbookBuffer);
        const indexSheetName = wb.sheetNames.find((n) => n.trim().toLowerCase() === 'index');
        const indexRows = indexSheetName ? wb.parseSheet(indexSheetName) : null;
        const indexMap = indexRows ? extractAbslIndexMap(indexRows) : new Map<string, string>();

        const entries: AbslSheetCatalogEntry[] = [];
        for (const sheetName of wb.sheetNames) {
            if (sheetName.trim().toLowerCase() === 'index') continue;

            let preParsedRows: string[][] | null = null;
            let schemeName = lookupSchemeNameInIndex(indexMap, sheetName);
            if (!schemeName) {
                preParsedRows = wb.parseSheet(sheetName);
                if (preParsedRows) {
                    schemeName = extractFallbackSchemeName(preParsedRows.slice(0, 4));
                }
            }
            if (!schemeName) continue;

            let cachedParsed: ParsedAbslSchemeSheet | null = null;
            entries.push({
                sheetName,
                schemeName,
                getParsed(): ParsedAbslSchemeSheet {
                    if (!cachedParsed) {
                        const rows = preParsedRows ?? wb.parseSheet(sheetName) ?? [];
                        cachedParsed = parseAbslSchemeSheet(rows, sheetName);
                    }
                    return cachedParsed;
                },
            });
        }

        return {
            fetchedAt: Date.now(),
            accordionAsOfDate,
            entries,
        };
    }

    throw new Error('Unsupported ABSL workbook format');
}

interface AccordionListItem {
    ResourceLink?: unknown;
    pdfUrl?: unknown;
}

interface AccordionApiResponse {
    AccordionList?: unknown;
}

function selectLatestMonthlyPortfolioItem(
    payload: AccordionApiResponse
): { resourceLink: string; pdfUrl: string; isoDate?: string } | null {
    const list = Array.isArray(payload?.AccordionList)
        ? (payload.AccordionList as AccordionListItem[])
        : [];
    if (list.length === 0) return null;

    const candidates: Array<{
        resourceLink: string;
        pdfUrl: string;
        isoDate?: string;
        isConsolidated: boolean;
        isExcluded: boolean;
    }> = [];

    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.ResourceLink !== 'string' || typeof item.pdfUrl !== 'string') continue;

        const resourceLink = item.ResourceLink.trim();
        const pdfUrl = item.pdfUrl.trim();
        if (!/^Monthly\s+Portfolio/i.test(resourceLink)) continue;

        const cleanPath = pdfUrl.split('?')[0].split('#')[0];
        if (!/\.(?:zip|xlsx?)$/i.test(cleanPath)) continue;

        const fixedLink = resourceLink.replace(/janaury/gi, 'January');
        const isoDate = parseAbslDateToIso(fixedLink);
        const isExcluded =
            EXCLUDED_ABSL_RESOURCE_PATTERN.test(fixedLink) ||
            EXCLUDED_ABSL_RESOURCE_PATTERN.test(pdfUrl);
        candidates.push({
            resourceLink: fixedLink,
            pdfUrl,
            isoDate,
            isConsolidated: !/segregated/i.test(fixedLink),
            isExcluded,
        });
    }

    if (candidates.length === 0) return null;

    const nonExcluded = candidates.filter((c) => !c.isExcluded);
    const pool = nonExcluded.length > 0 ? nonExcluded : candidates;

    pool.sort((a, b) => {
        const dateA = a.isoDate ?? '';
        const dateB = b.isoDate ?? '';
        if (dateA !== dateB) {
            return dateB.localeCompare(dateA);
        }
        if (a.isConsolidated !== b.isConsolidated) {
            return a.isConsolidated ? -1 : 1;
        }
        return 0;
    });

    const winner = pool[0];
    return {
        resourceLink: winner.resourceLink,
        pdfUrl: winner.pdfUrl,
        isoDate: winner.isoDate,
    };
}

async function fetchAndParseAbslWorkbookCatalog(
    ctx: IssuerLookupContext,
    requester: RequesterFn
): Promise<CachedAbslWorkbookCatalog | null> {
    const accordionUrl =
        `${ABSL_ACCORDION_API_URL}?id=${ABSL_ACCORDION_ID}` +
        `&ctype=${encodeURIComponent(ABSL_CTYPE)}&month=%20&year=0`;

    const accordionRes = await requester(accordionUrl, {
        method: 'GET',
        headers: {
            Accept: 'application/json, text/plain, */*',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: `${ABSL_BASE_URL}/`,
            'User-Agent': DEFAULT_USER_AGENT,
        },
        maxResponseBytes: MAX_ACCORDION_JSON_BYTES,
        validateRedirectUrl: isAllowedAbslDownloadUrl,
    });
    if (!accordionRes.ok) {
        await accordionRes.body?.cancel?.().catch(() => {});
        throw new Error(`ABSL accordion API failed with HTTP ${accordionRes.status}`);
    }

    const jsonBuf = await readResponseBufferWithCap(
        accordionRes,
        MAX_ACCORDION_JSON_BYTES,
        'ABSL accordion JSON'
    );
    const payload = JSON.parse(jsonBuf.toString('utf8')) as AccordionApiResponse;
    const selected = selectLatestMonthlyPortfolioItem(payload);
    if (!selected) {
        emitIssuerDiagnostic(
            ctx,
            `[IssuerAdapter:absl] No Monthly Portfolio archive found in AccordionList for ${ctx.symbol}`
        );
        return null;
    }

    const downloadUrl = rewriteAbslDownloadUrl(selected.pdfUrl);
    if (!isAllowedAbslDownloadUrl(downloadUrl)) {
        throw new Error(`Disallowed ABSL download URL: ${downloadUrl}`);
    }

    // # Reason: Sitecore returns HTTP 404 on HEAD requests; always download directly with GET.
    const fileRes = await requester(downloadUrl, {
        method: 'GET',
        headers: {
            Accept: 'application/zip, application/vnd.ms-excel, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/octet-stream, */*',
            Referer: `${ABSL_BASE_URL}/`,
            'User-Agent': DEFAULT_USER_AGENT,
        },
        maxResponseBytes: MAX_ABSL_ZIP_BYTES,
        validateRedirectUrl: isAllowedAbslDownloadUrl,
    });
    if (!fileRes.ok) {
        await fileRes.body?.cancel?.().catch(() => {});
        throw new Error(`ABSL portfolio download failed with HTTP ${fileRes.status}`);
    }

    const fileBuf = await readResponseBufferWithCap(
        fileRes,
        MAX_ABSL_ZIP_BYTES,
        'ABSL portfolio archive'
    );

    return buildAbslCatalogFromWorkbookBuffer(fileBuf, downloadUrl, selected.isoDate);
}

async function getAbslWorkbookCatalog(
    ctx: IssuerLookupContext,
    requester: RequesterFn
): Promise<CachedAbslWorkbookCatalog | null> {
    const now = Date.now();

    if (ctx.fetchFn) {
        const startCustomCache = customFetchCache;
        const cached = startCustomCache.get(ctx.fetchFn);
        if (cached && now - cached.fetchedAt < ABSL_ZIP_CACHE_TTL_MS) {
            return cached;
        }
        const loaded = await fetchAndParseAbslWorkbookCatalog(ctx, requester);
        if (loaded && customFetchCache === startCustomCache) {
            startCustomCache.set(ctx.fetchFn, loaded);
        }
        return loaded;
    }

    const store = getAbslGlobalStore();
    const cached = store.__ascendAbslWorkbookCache;
    if (cached && now - cached.fetchedAt < ABSL_ZIP_CACHE_TTL_MS) {
        return cached;
    }

    if (store.__ascendAbslWorkbookInFlight) {
        return store.__ascendAbslWorkbookInFlight;
    }

    const startEpoch = store.__ascendAbslWorkbookEpoch ?? 0;
    const promise = fetchAndParseAbslWorkbookCatalog(ctx, requester)
        .then((loaded) => {
            if (loaded && (store.__ascendAbslWorkbookEpoch ?? 0) === startEpoch) {
                store.__ascendAbslWorkbookCache = loaded;
            }
            return loaded;
        })
        .finally(() => {
            if (store.__ascendAbslWorkbookInFlight === promise) {
                delete store.__ascendAbslWorkbookInFlight;
            }
        });

    store.__ascendAbslWorkbookInFlight = promise;
    return promise;
}

export const abslAdapter: EtfIssuerAdapter = {
    id: 'absl',

    canHandle(ctx: IssuerLookupContext): boolean {
        if (isUlipSymbol(ctx.symbol) || isKnownUlipYahooSymbol(ctx.symbol)) {
            return false;
        }
        if (ctx.fundName && /\b(life\s+insurance|absli)\b/i.test(ctx.fundName)) {
            return false;
        }
        if (ctx.quoteType) {
            const upperType = ctx.quoteType.trim().toUpperCase();
            if (upperType !== 'ETF' && upperType !== 'MUTUALFUND' && upperType !== 'MUTUAL FUND') {
                return false;
            }
        }

        const isAmfiOrInr =
            isAmfiSymbol(ctx.symbol) || ctx.currency?.trim().toUpperCase() === 'INR';
        if (!isAmfiOrInr) return false;

        return Boolean(ctx.fundName && ABSL_NAME_HINT_REGEX.test(ctx.fundName));
    },

    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const fundName = ctx.fundName?.trim();
        if (!fundName) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:absl] Missing fundName for ABSL lookup (${ctx.symbol})`
            );
            return null;
        }

        const requester = createIssuerRequester(this.id, ctx, ABSL_REQUEST_TIMEOUT_MS);
        if (!requester) return null;

        const catalog = await getAbslWorkbookCatalog(ctx, requester);
        if (!catalog || catalog.entries.length === 0) {
            return null;
        }

        const matched = matchIndianScheme(
            fundName,
            catalog.entries.map((entry) => ({ name: entry.schemeName, value: entry }))
        );
        if (!matched) {
            emitIssuerDiagnostic(
                ctx,
                `[IssuerAdapter:absl] No matching ABSL scheme found for "${fundName}" (${ctx.symbol})`
            );
            return null;
        }

        const parsed = matched.getParsed();
        const asOfDate = parsed.asOfDate ?? catalog.accordionAsOfDate;

        return buildIndianMfAllocationResult({
            providerId: this.id,
            productId: matched.sheetName,
            asOfDate,
            rawHoldings: parsed.holdings,
            declaredTotalWeight: parsed.declaredTotalWeight,
        });
    },
};
