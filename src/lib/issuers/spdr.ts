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

const ALLOWED_SPDR_HOST_REGEX = /^(?:www\.)?ssga\.com$/i;
const MAX_SPDR_BYTES = 15 * 1024 * 1024;
const SPDR_TIMEOUT_MS = 12_000;

export const SPDR_KNOWN_TICKERS = new Set([
    'SPY', 'SPLG', 'XLK', 'XLF', 'XLV', 'XLE', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC',
    'GLD', 'GLDM', 'MDY', 'SPYG', 'SPYV', 'SPYD', 'SPTM', 'SPDW', 'SPEM', 'SPAB', 'BIL',
    'SJNK', 'JNK', 'DIA', 'KRE', 'XBI', 'XOP', 'XME', 'XHB', 'XRT', 'SDY',
]);

const SPDR_NAME_HINT_REGEX = /\b(spdr|state\s+street)\b/i;

function isAllowedSpdrUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return (
            parsed.protocol === 'https:' &&
            !parsed.username &&
            !parsed.password &&
            ALLOWED_SPDR_HOST_REGEX.test(parsed.hostname)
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

export function parseSpdrXlsxHoldings(
    buffer: Buffer | Uint8Array,
    symbol: string,
    fundName?: string | null
): IssuerAllocationResult | null {
    const wb = openXlsxWorkbook(buffer);
    if (wb.sheetNames.length === 0) return null;
    const rows = wb.parseSheet(wb.sheetNames[0]);
    if (!rows || rows.length === 0) return null;

    let headerIdx = -1;
    let nameIdx = -1;
    let tickerIdx = -1;
    let idIdx = -1;
    let weightIdx = -1;
    let sectorIdx = -1;
    let countryIdx = -1;

    for (let i = 0; i < Math.min(rows.length, 25); i += 1) {
        const lower = rows[i].map((c) => c.trim().toLowerCase());
        const wIdx = lower.findIndex((h) => h.includes('weight'));
        const nIdx = lower.findIndex((h) => h === 'name' || h.includes('holding') || h.includes('security'));
        if (wIdx >= 0 && nIdx >= 0) {
            headerIdx = i;
            nameIdx = nIdx;
            weightIdx = wIdx;
            tickerIdx = lower.findIndex((h) => h === 'ticker' || h === 'symbol');
            idIdx = lower.findIndex((h) => h.includes('identifier') || h.includes('isin') || h.includes('cusip'));
            sectorIdx = lower.findIndex((h) => h.includes('sector'));
            countryIdx = lower.findIndex((h) => h.includes('country') || h.includes('domicile'));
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
        const name = (row[nameIdx] || '').trim();
        if (!name || /^(?:total|cash|us dollar|other)/i.test(name)) continue;
        const rawWeight = parseWeight(row[weightIdx]);
        if (!rawWeight) continue;

        const ticker = tickerIdx >= 0 ? (row[tickerIdx] || '').trim().toUpperCase() : '';
        const idVal = idIdx >= 0 ? (row[idIdx] || '').trim().toUpperCase() : '';
        const isin = /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(idVal) ? idVal : undefined;
        const rawSector = sectorIdx >= 0 ? (row[sectorIdx] || '').trim() : '';
        const rawCountry = countryIdx >= 0 ? (row[countryIdx] || '').trim() : '';
        const isinCountry = isin ? resolveIso2CountryName(isin.slice(0, 2)) : null;
        const country = rawCountry || isinCountry || defaultCountry;
        const mappedSector = rawSector && !/^(?:-|n\/a|unassigned|cash)$/i.test(rawSector)
            ? normalizeSectorName(rawSector)
            : undefined;

        const weightFrac = rawWeight > 1.5 ? rawWeight / 100 : rawWeight;
        const entry: UnderlyingHoldingEntry = {
            name,
            weight: weightFrac,
            country,
            assetClass: 'EQUITY',
            source: 'spdr',
        };
        if (ticker && ticker !== '-') entry.ticker = ticker;
        if (isin) entry.isin = isin;
        if (mappedSector) entry.sector = mappedSector;
        entries.push(entry);

        countryTotals.set(country, (countryTotals.get(country) || 0) + weightFrac);
        if (mappedSector) {
            sectorTotals.set(mappedSector, (sectorTotals.get(mappedSector) || 0) + weightFrac);
        }
    }

    const topHoldings = mergeAndCapHoldings(entries, MAX_UNDERLYING_HOLDINGS);
    if (topHoldings.length === 0) return null;

    const countryAllocations = normalizeMap(countryTotals);
    const sectorAllocations = normalizeMap(sectorTotals);
    return {
        providerId: 'spdr',
        productId: symbol.toUpperCase(),
        countryAllocations: countryAllocations.length > 0 ? countryAllocations : [{ [defaultCountry]: 1 }],
        ...(sectorAllocations.length > 0 ? { sectorAllocations } : {}),
        topHoldings,
        holdingsCount: topHoldings.length,
    };
}

export const spdrAdapter: EtfIssuerAdapter = {
    id: 'spdr',
    canHandle(ctx: IssuerLookupContext): boolean {
        const sym = ctx.symbol.trim().toUpperCase().replace(/\.(?:TO|NE|V)$/i, '');
        if (SPDR_KNOWN_TICKERS.has(sym)) return true;
        return Boolean(ctx.fundName && SPDR_NAME_HINT_REGEX.test(ctx.fundName));
    },
    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const sym = ctx.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!sym) return null;
        const url = `https://www.ssga.com/us/en/intermediary/etfs/library-content/products/fund-data/etfs/us/holdings-daily-us-en-${sym.toLowerCase()}.xlsx`;
        if (!isAllowedSpdrUrl(url)) return null;

        const requester = createIssuerRequester('spdr', ctx, SPDR_TIMEOUT_MS);
        if (!requester) return null;

        const res = await requester(url, {
            maxResponseBytes: MAX_SPDR_BYTES,
            validateRedirectUrl: isAllowedSpdrUrl,
            headers: {
                Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, */*',
                Referer: 'https://www.ssga.com/',
            },
        });
        if (!res.ok) return null;
        const buf = await readBoundedBytes(res, MAX_SPDR_BYTES);
        if (!buf || buf.length < 22) return null;
        return parseSpdrXlsxHoldings(buf, sym, ctx.fundName);
    },
};
