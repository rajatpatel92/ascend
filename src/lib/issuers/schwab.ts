import Papa from 'papaparse';
import {
    inferSingleCountryFromFundName,
    normalizeSectorName,
    resolveIso2CountryName,
} from '../look-through.ts';
import { createIssuerRequester } from './http.ts';
import { mergeAndCapHoldings, roundHoldingWeight } from './holdings.ts';
import {
    MAX_UNDERLYING_HOLDINGS,
    type AllocationWeightEntry,
    type EtfIssuerAdapter,
    type IssuerAllocationResult,
    type IssuerLookupContext,
    type UnderlyingHoldingEntry,
} from './types.ts';
import { openXlsxWorkbook } from './xlsx.ts';

const ALLOWED_SCHWAB_HOST_REGEX = /^(?:www\.)?(?:schwabassetmanagement\.com|schwab\.com)$/i;
const MAX_SCHWAB_BYTES = 15 * 1024 * 1024;
const SCHWAB_TIMEOUT_MS = 12_000;

export const SCHWAB_KNOWN_TICKERS = new Set([
    'SCHD', 'SCHB', 'SCHG', 'SCHX', 'SCHF', 'SCHE', 'SCHA', 'SCHM', 'SCHV', 'SCHZ',
    'SCHP', 'SCHO', 'SCHR', 'SCHI', 'SCHJ', 'SCHQ', 'SCHH', 'SCHC', 'SCHK', 'SCHY',
    'FNDA', 'FNDB', 'FNDC', 'FNDE', 'FNDF', 'FNDX',
]);

const SCHWAB_NAME_HINT_REGEX = /\bschwab\b/i;

function isAllowedSchwabUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return (
            parsed.protocol === 'https:' &&
            !parsed.username &&
            !parsed.password &&
            ALLOWED_SCHWAB_HOST_REGEX.test(parsed.hostname)
        );
    } catch {
        return false;
    }
}

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > maxBytes) return null;
    const reader = res.body?.getReader();
    if (!reader) {
        const ab = await res.arrayBuffer();
        return ab.byteLength <= maxBytes ? Buffer.from(ab) : null;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
}

function parseWeight(raw: string | undefined): number | null {
    if (!raw) return null;
    const cleaned = raw.replace(/[%,\s]/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '--') return null;
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
}

function normalizeMap(totals: Map<string, number>): AllocationWeightEntry[] {
    let sum = 0;
    for (const v of totals.values()) sum += v;
    if (sum <= 0) return [];
    return Array.from(totals.entries())
        .map(([k, v]) => ({ k, w: roundHoldingWeight(v / sum) }))
        .filter((e) => e.w >= 1e-6)
        .sort((a, b) => b.w - a.w || a.k.localeCompare(b.k))
        .map((e) => ({ [e.k]: e.w }));
}

function buildFromRows(
    rows: string[][],
    symbol: string,
    fundName?: string | null
): IssuerAllocationResult | null {
    if (rows.length < 2) return null;
    let headerIdx = -1;
    let nameIdx = -1;
    let tickerIdx = -1;
    let isinIdx = -1;
    let sectorIdx = -1;
    let countryIdx = -1;
    let weightIdx = -1;

    for (let i = 0; i < Math.min(rows.length, 20); i += 1) {
        const lower = rows[i].map((c) => String(c || '').trim().toLowerCase());
        const wIdx = lower.findIndex(
            (h) => h.includes('percent of assets') || h.includes('% of net assets') || h.includes('weight')
        );
        const nIdx = lower.findIndex(
            (h) => h === 'description' || h.includes('security name') || h === 'name' || h.includes('holding')
        );
        if (wIdx >= 0 && nIdx >= 0) {
            headerIdx = i;
            nameIdx = nIdx;
            weightIdx = wIdx;
            tickerIdx = lower.findIndex((h) => h === 'symbol' || h === 'ticker');
            isinIdx = lower.findIndex((h) => h.includes('isin'));
            sectorIdx = lower.findIndex((h) => h.includes('sector'));
            countryIdx = lower.findIndex((h) => h.includes('country'));
            break;
        }
    }
    if (headerIdx < 0 || nameIdx < 0 || weightIdx < 0) return null;

    const defaultCountry = inferSingleCountryFromFundName(fundName) || 'United States';
    const entries: UnderlyingHoldingEntry[] = [];
    const countryTotals = new Map<string, number>();
    const sectorTotals = new Map<string, number>();

    for (let i = headerIdx + 1; i < rows.length; i += 1) {
        const row = rows[i];
        const name = String(row[nameIdx] || '').trim();
        if (!name || /^(?:total|cash|us dollar|other)/i.test(name)) continue;
        const rawWeight = parseWeight(row[weightIdx]);
        if (!rawWeight) continue;

        const weightFrac = rawWeight > 1.5 ? rawWeight / 100 : rawWeight;
        const ticker = tickerIdx >= 0 ? String(row[tickerIdx] || '').trim().toUpperCase() : '';
        const isinRaw = isinIdx >= 0 ? String(row[isinIdx] || '').trim().toUpperCase() : '';
        const isin = /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isinRaw) ? isinRaw : undefined;
        const rawSector = sectorIdx >= 0 ? String(row[sectorIdx] || '').trim() : '';
        const rawCountry = countryIdx >= 0 ? String(row[countryIdx] || '').trim() : '';
        const country =
            rawCountry || (isin ? resolveIso2CountryName(isin.slice(0, 2)) : null) || defaultCountry;
        const sector =
            rawSector && !/^(?:-|n\/a|unassigned|cash)$/i.test(rawSector)
                ? normalizeSectorName(rawSector)
                : undefined;

        const entry: UnderlyingHoldingEntry = {
            name,
            weight: weightFrac,
            country,
            assetClass: 'EQUITY',
            source: 'schwab',
        };
        if (ticker && ticker !== '--' && ticker !== '-') entry.ticker = ticker;
        if (isin) entry.isin = isin;
        if (sector) entry.sector = sector;
        entries.push(entry);

        countryTotals.set(country, (countryTotals.get(country) || 0) + weightFrac);
        if (sector) sectorTotals.set(sector, (sectorTotals.get(sector) || 0) + weightFrac);
    }

    const topHoldings = mergeAndCapHoldings(entries, MAX_UNDERLYING_HOLDINGS);
    if (topHoldings.length === 0) return null;

    const countryAllocations = normalizeMap(countryTotals);
    const sectorAllocations = normalizeMap(sectorTotals);
    return {
        providerId: 'schwab',
        productId: symbol.toUpperCase(),
        countryAllocations: countryAllocations.length > 0 ? countryAllocations : [{ [defaultCountry]: 1 }],
        ...(sectorAllocations.length > 0 ? { sectorAllocations } : {}),
        topHoldings,
        holdingsCount: topHoldings.length,
    };
}

export function parseSchwabHoldingsBuffer(
    buf: Buffer,
    symbol: string,
    fundName?: string | null
): IssuerAllocationResult | null {
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
        const wb = openXlsxWorkbook(buf);
        if (wb.sheetNames.length === 0) return null;
        const rows = wb.parseSheet(wb.sheetNames[0]);
        return rows ? buildFromRows(rows, symbol, fundName) : null;
    }
    const text = buf.toString('utf8');
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: true });
    return Array.isArray(parsed.data) ? buildFromRows(parsed.data, symbol, fundName) : null;
}

export const schwabAdapter: EtfIssuerAdapter = {
    id: 'schwab',
    canHandle(ctx: IssuerLookupContext): boolean {
        const sym = ctx.symbol.trim().toUpperCase().replace(/\.(?:TO|NE|V)$/i, '');
        if (SCHWAB_KNOWN_TICKERS.has(sym)) return true;
        return Boolean(ctx.fundName && SCHWAB_NAME_HINT_REGEX.test(ctx.fundName));
    },
    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const sym = ctx.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!sym) return null;
        const url = `https://www.schwabassetmanagement.com/sites/g/files/eyrktu361/files/product_files/${encodeURIComponent(sym)}_FundHoldings.CSV`;
        if (!isAllowedSchwabUrl(url)) return null;

        const requester = createIssuerRequester('schwab', ctx, SCHWAB_TIMEOUT_MS);
        if (!requester) return null;

        const res = await requester(url, {
            maxResponseBytes: MAX_SCHWAB_BYTES,
            validateRedirectUrl: isAllowedSchwabUrl,
            headers: {
                Accept: 'text/csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, */*',
                Referer: 'https://www.schwabassetmanagement.com/',
            },
        });
        if (!res.ok) return null;
        const buf = await readBoundedBytes(res, MAX_SCHWAB_BYTES);
        if (!buf || buf.length === 0) return null;
        return parseSchwabHoldingsBuffer(buf, sym, ctx.fundName);
    },
};
