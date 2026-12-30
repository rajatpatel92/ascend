import Papa from 'papaparse';
import { isDripAlias, normalizeActivityType, PURE_CASH_ACTIVITY_TYPES } from '../activity-helpers.ts';

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) on untrusted text cells.
 * Never mutates numeric values or pure empty strings.
 */
export function neutralizeCsvFormula(raw: string | null | undefined): string {
    if (!raw) return '';
    const s = String(raw);
    if (/^[=+\-@\t\r]/.test(s)) {
        return `'${s}`;
    }
    return s;
}

/**
 * Strips leading UTF-8 BOM and normalizes CRLF/CR line endings.
 */
export function cleanTextPayload(raw: string): string {
    return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * Detects whether a delimited text file primarily uses comma, semicolon, or tab.
 */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
    const firstLines = cleanTextPayload(text)
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .slice(0, 5);
    if (firstLines.length === 0) return ',';
    const counts = { ',': 0, ';': 0, '\t': 0 };
    for (const line of firstLines) {
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                inQuotes = !inQuotes;
            } else if (!inQuotes && (ch === ',' || ch === ';' || ch === '\t')) {
                counts[ch] += 1;
            }
        }
    }
    if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';';
    if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) return '\t';
    return ',';
}

export interface DelimitedParseResult {
    headers: string[];
    rows: Record<string, string>[];
    errors: Array<{ row: number; message: string }>;
}

/**
 * Parses CSV/TSV/semicolon-delimited text into trimmed string-keyed objects.
 */
export function parseDelimitedTable(
    rawText: string,
    options?: {
        delimiter?: ',' | ';' | '\t' | 'AUTO';
        maxRows?: number;
        skipHeaderPredicate?: (line: string) => boolean;
    }
): DelimitedParseResult {
    let text = cleanTextPayload(rawText);
    if (options?.skipHeaderPredicate) {
        const lines = text.split('\n');
        let startIdx = 0;
        while (startIdx < lines.length && (!lines[startIdx].trim() || options.skipHeaderPredicate(lines[startIdx]))) {
            startIdx += 1;
        }
        text = lines.slice(startIdx).join('\n');
    }

    const delimiter =
        !options?.delimiter || options.delimiter === 'AUTO'
            ? detectDelimiter(text)
            : options.delimiter;

    const result = Papa.parse<Record<string, unknown>>(text, {
        header: true,
        skipEmptyLines: 'greedy',
        delimiter,
        preview: options?.maxRows ? options.maxRows + 1 : undefined,
        transformHeader: (h) => h.replace(/^\uFEFF/, '').trim(),
    });

    const headers = (result.meta.fields || []).map((h) => h.trim()).filter(Boolean);
    const rows: Record<string, string>[] = [];
    for (const rawRow of result.data || []) {
        const cleanRow: Record<string, string> = {};
        let hasAny = false;
        for (const key of Object.keys(rawRow || {})) {
            const val = rawRow[key];
            const str = val === null || val === undefined ? '' : String(val).trim();
            cleanRow[key.trim()] = str;
            if (str) hasAny = true;
        }
        if (hasAny) rows.push(cleanRow);
    }

    return {
        headers,
        rows,
        errors: (result.errors || [])
            .filter((e) => e.code !== 'TooFewFields' && e.code !== 'TooManyFields')
            .map((e) => ({ row: (e.row ?? 0) + 1, message: e.message })),
    };
}

/**
 * Case-insensitive header lookup helper across candidate aliases.
 */
export function pickCell(row: Record<string, string>, aliases: readonly string[]): string {
    const keys = Object.keys(row);
    const lowerMap = new Map<string, string>();
    for (const k of keys) {
        lowerMap.set(k.toLowerCase().replace(/\s+/g, ' ').trim(), row[k]);
    }
    for (const alias of aliases) {
        const norm = alias.toLowerCase().replace(/\s+/g, ' ').trim();
        const val = lowerMap.get(norm);
        if (val !== undefined && val !== '') return val.trim();
    }
    return '';
}

/**
 * Parses localized financial numbers including `$1,234.56`, `(123.45)`, EU `1.234,56`, and trailing minus.
 */
export function parseLocalizedNumber(
    raw: string | number | null | undefined,
    locale: 'AUTO' | 'US' | 'EU' = 'AUTO'
): number {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : Number.NaN;
    if (raw === null || raw === undefined) return Number.NaN;

    let s = String(raw).trim();
    if (!s || s === '-' || s === '--' || s.toUpperCase() === 'N/A') return Number.NaN;

    let negative = false;
    if (/^\(.*\)$/.test(s)) {
        negative = true;
        s = s.slice(1, -1).trim();
    }
    // Remove currency symbols/codes and non-breaking spaces
    s = s
        .replace(/[\u00A0\s']/g, '')
        .replace(/^(?:USD|CAD|INR|EUR|GBP|CHF|JPY|AUD|HKD|SGD)/i, '')
        .replace(/[$€£¥₹]/g, '');

    if (s.startsWith('-')) {
        negative = true;
        s = s.slice(1);
    } else if (s.startsWith('+')) {
        s = s.slice(1);
    } else if (s.endsWith('-')) {
        negative = true;
        s = s.slice(0, -1);
    }

    if (!s) return Number.NaN;

    const hasComma = s.includes(',');
    const hasDot = s.includes('.');

    if (locale === 'EU') {
        s = s.replace(/\./g, '').replace(/,/g, '.');
    } else if (locale === 'US') {
        s = s.replace(/,/g, '');
    } else if (hasComma && hasDot) {
        const lastComma = s.lastIndexOf(',');
        const lastDot = s.lastIndexOf('.');
        if (lastComma > lastDot) {
            // 1.234,56
            s = s.replace(/\./g, '').replace(/,/g, '.');
        } else {
            // 1,234.56
            s = s.replace(/,/g, '');
        }
    } else if (hasComma && !hasDot) {
        const parts = s.split(',');
        if (parts.length === 2 && parts[1].length <= 2) {
            // Likely European decimal: 123,45
            s = `${parts[0]}.${parts[1]}`;
        } else if (parts.length >= 2 && parts.slice(1).every((p) => p.length === 3)) {
            // Thousands separator: 1,234 or 1,234,567
            s = parts.join('');
        } else {
            s = s.replace(/,/g, '.');
        }
    }

    if (!/^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) return Number.NaN;
    const val = Number(s);
    if (!Number.isFinite(val)) return Number.NaN;
    return negative ? -val : val;
}

const MONTH_NAMES: Record<string, number> = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12,
};

function formatValidUtcDate(year: number, month: number, day: number): string | null {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
        return null;
    }
    return dt.toISOString().slice(0, 10);
}

/**
 * Parses common broker date strings into canonical UTC YYYY-MM-DD.
 * Handles ISO (`2025-04-15`), compact IBKR (`20250415`), `MM/DD/YYYY`, `DD/MM/YYYY`, `DD-MMM-YYYY`, and Excel serials.
 */
export function parseBrokerDate(
    raw: string | number | Date | null | undefined,
    format: 'AUTO' | 'ISO' | 'MDY' | 'DMY' = 'AUTO'
): string | null {
    if (raw === null || raw === undefined) return null;
    if (raw instanceof Date) {
        return Number.isNaN(raw.getTime()) ? null : raw.toISOString().slice(0, 10);
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
        // Excel serial date (epoch 1899-12-30)
        const utcMs = Math.round((raw - 25569) * 86400 * 1000);
        const dt = new Date(utcMs);
        return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
    }

    const s = String(raw).trim();
    if (!s) return null;

    // 1. Compact YYYYMMDD (or YYYYMMDD;HHMMSS from IBKR Flex)
    const compact = s.match(/^(\d{4})(\d{2})(\d{2})(?:[;\sT]\d{2}:?\d{2}:?\d{2}.*)?$/);
    if (compact) {
        return formatValidUtcDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
    }

    // 2. ISO YYYY-MM-DD or YYYY/MM/DD (with optional time)
    const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
    if (iso) {
        return formatValidUtcDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    }

    // 3. DD-MMM-YYYY or DD MMM YYYY (e.g. 15-Apr-2025)
    const dmyText = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]*(\d{2,4})$/);
    if (dmyText) {
        const month = MONTH_NAMES[dmyText[2].toLowerCase()];
        let year = Number(dmyText[3]);
        if (year < 100) year += year >= 70 ? 1900 : 2000;
        if (month) return formatValidUtcDate(year, month, Number(dmyText[1]));
    }

    // 4. MMM DD, YYYY (e.g. Apr 15, 2025)
    const mdyText = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})$/);
    if (mdyText) {
        const month = MONTH_NAMES[mdyText[1].toLowerCase()];
        let year = Number(mdyText[3]);
        if (year < 100) year += year >= 70 ? 1900 : 2000;
        if (month) return formatValidUtcDate(year, month, Number(mdyText[2]));
    }

    // 5. Numeric slash/dash/dot dates: MM/DD/YYYY vs DD/MM/YYYY
    const slash = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s.*)?$/);
    if (slash) {
        const a = Number(slash[1]);
        const b = Number(slash[2]);
        let year = Number(slash[3]);
        if (year < 100) year += year >= 70 ? 1900 : 2000;
        if (format === 'DMY') return formatValidUtcDate(year, b, a);
        if (format === 'MDY') return formatValidUtcDate(year, a, b);
        if (a > 12 && b <= 12) return formatValidUtcDate(year, b, a);
        return formatValidUtcDate(year, a, b);
    }

    // 6. Excel numeric string
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
        const serial = Number(s);
        if (serial > 20000 && serial < 80000) {
            const dt = new Date(Math.round((serial - 25569) * 86400 * 1000));
            return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
        }
    }

    const fallback = new Date(s);
    return Number.isNaN(fallback.getTime()) ? null : fallback.toISOString().slice(0, 10);
}

/**
 * Normalizes a currency code to 3 uppercase letters when valid.
 */
export function normalizeCurrency(raw: string | null | undefined, fallback = 'USD'): string {
    const cleaned = String(raw || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
    if (/^[A-Z]{3}$/.test(cleaned)) return cleaned;
    return fallback;
}

/**
 * Normalizes a Canadian/Indian/US ticker symbol safely.
 */
export function normalizeBrokerSymbol(
    raw: string | null | undefined,
    options?: { exchange?: string | null; defaultSuffix?: string | null }
): string {
    let sym = String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/^\$+/, '')
        .replace(/\s+/g, '');
    if (!sym) return '';

    // Normalize Questrade/TSX share class separators like BRK/B or RCI.B.TO
    const ex = String(options?.exchange || '').trim().toUpperCase();
    if (ex === 'NSE' && !sym.endsWith('.NS')) {
        sym = `${sym.replace(/-EQ$/, '')}.NS`;
    } else if (ex === 'BSE' && !sym.endsWith('.BO')) {
        sym = `${sym.replace(/-EQ$/, '')}.BO`;
    } else if ((ex === 'TSX' || ex === 'TSXV' || ex === 'TSE') && !sym.includes('.')) {
        sym = `${sym}${ex === 'TSXV' ? '.V' : '.TO'}`;
    } else if (options?.defaultSuffix && !sym.includes('.')) {
        sym = `${sym}${options.defaultSuffix}`;
    }
    return sym;
}

/**
 * Maps common brokerage action labels to canonical Ascend activity types.
 */
export function mapBrokerActionType(rawAction: string): {
    type: string;
    dripAliasMapped: boolean;
    isCashHint: boolean;
} {
    const raw = String(rawAction || '').trim();
    const upper = raw.toUpperCase();

    if (isDripAlias(raw) || /\bDRIP\b/.test(upper) || /REINVEST/.test(upper)) {
        return { type: 'DRIP', dripAliasMapped: true, isCashHint: false };
    }
    if (/\bRETURN OF CAPITAL\b|\bROC\b|\bNON[-\s]?TAXABLE DIST/.test(upper)) {
        return { type: 'RETURN_OF_CAPITAL', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bPHANTOM\b|\bREINVESTED DIST\b|\bNOTIONAL DIST/.test(upper)) {
        return { type: 'PHANTOM_DIST', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bWITHHOLD|\bNON[-\s]?RESIDENT TAX|\bFOREIGN TAX|\bWHT\b|\bTAX WITHHELD\b/.test(upper)) {
        return { type: 'TAX_WITHHELD', dripAliasMapped: false, isCashHint: true };
    }
    if (/\bSPLIT\b|\bCONSOLIDATION\b/.test(upper)) {
        return { type: 'STOCK_SPLIT', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bFX\b|\bEXCHANGE\b|\bCONVERT|\bCONVERSION\b/.test(upper)) {
        return { type: 'FX_CONVERSION', dripAliasMapped: false, isCashHint: true };
    }
    if (/\bDIVIDEND\b|\bDIV\b|\bDIST(?:RIBUTION)?\b|\bIDCW\b/.test(upper)) {
        return { type: 'DIVIDEND', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bINTEREST\b|\bINT\b|\bCOUPON\b|\bCASH INTEREST\b/.test(upper)) {
        return { type: 'INTEREST', dripAliasMapped: false, isCashHint: true };
    }
    if (/\bFEE\b|\bCOMMISSION\b|\bADR FEE\b|\bMANAGEMENT FEE\b|\bSTAMP DUTY\b/.test(upper)) {
        return { type: 'ACCOUNT_FEE', dripAliasMapped: false, isCashHint: true };
    }
    if (/\bCONTRIB(?:UTION)?\b|\bDEPOSIT\b|\bEFT\b|\bCONT\b|\bCASH IN\b|\bBILL PAYMENT\b/.test(upper)) {
        return { type: 'DEPOSIT', dripAliasMapped: false, isCashHint: true };
    }
    if (/\bWITHDRAW(?:AL)?\b|\bWD\b|\bCASH OUT\b|\bDEBIT\b/.test(upper)) {
        return { type: 'WITHDRAWAL', dripAliasMapped: false, isCashHint: true };
    }
    if (/\bTRANSFER[\s_-]*IN\b|\bTFR[\s_-]*IN\b|\bSWITCH[\s_-]*IN\b/.test(upper)) {
        return { type: 'TRANSFER_IN', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bTRANSFER[\s_-]*OUT\b|\bTFR[\s_-]*OUT\b|\bSWITCH[\s_-]*OUT\b/.test(upper)) {
        return { type: 'TRANSFER_OUT', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bBUY\b|\bBOT\b|\bPURCHASE\b|\bSIP\b|\bYOU BOUGHT\b/.test(upper)) {
        return { type: 'BUY', dripAliasMapped: false, isCashHint: false };
    }
    if (/\bSELL\b|\bSLD\b|\bREDEMPTION\b|\bREDEEM\b|\bYOU SOLD\b/.test(upper)) {
        return { type: 'SELL', dripAliasMapped: false, isCashHint: false };
    }

    const normalized = normalizeActivityType(raw);
    return {
        type: normalized,
        dripAliasMapped: false,
        isCashHint: PURE_CASH_ACTIVITY_TYPES.has(normalized),
    };
}

/**
 * Parses a matrix of XLSX worksheet rows (`string[][]`) into header + object records,
 * skipping optional preamble rows until a row matches one of the known header needles.
 */
export function matrixToRecords(
    matrix: string[][],
    headerMatchNeedles: readonly string[],
    maxRows?: number
): DelimitedParseResult {
    let headerIdx = -1;
    for (let i = 0; i < Math.min(matrix.length, 30); i++) {
        const joined = matrix[i].map((c) => c.toLowerCase().trim()).join(' | ');
        if (headerMatchNeedles.every((needle) => joined.includes(needle.toLowerCase()))) {
            headerIdx = i;
            break;
        }
    }
    if (headerIdx < 0) {
        headerIdx = matrix.findIndex((r) => r.filter((c) => c.trim().length > 0).length >= 3);
    }
    if (headerIdx < 0) return { headers: [], rows: [], errors: [] };

    const headers = matrix[headerIdx].map((h) => h.trim());
    const rows: Record<string, string>[] = [];
    const limit = maxRows ? Math.min(matrix.length, headerIdx + 1 + maxRows + 1) : matrix.length;
    for (let i = headerIdx + 1; i < limit; i++) {
        const raw = matrix[i];
        if (!raw || raw.every((c) => !String(c || '').trim())) continue;
        const obj: Record<string, string> = {};
        for (let c = 0; c < headers.length; c++) {
            const key = headers[c];
            if (!key) continue;
            obj[key] = raw[c] === undefined || raw[c] === null ? '' : String(raw[c]).trim();
        }
        rows.push(obj);
    }
    return { headers: headers.filter(Boolean), rows, errors: [] };
}
