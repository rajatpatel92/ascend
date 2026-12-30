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

const ALLOWED_INVESCO_HOST_REGEX = /^(?:www\.)?invesco\.com$/i;
const MAX_INVESCO_BYTES = 15 * 1024 * 1024;
const INVESCO_TIMEOUT_MS = 12_000;

export const INVESCO_KNOWN_TICKERS = new Set([
    'QQQ', 'QQQM', 'RSP', 'SPHD', 'SPLV', 'RPG', 'RPV', 'PRF', 'SPMO', 'SPHQ',
    'XLG', 'XMHQ', 'PBW', 'TAN', 'PGX', 'BKLN', 'QQQJ', 'QTEC', 'PBE', 'PHO',
    'PJP', 'PSJ', 'PRFZ', 'PXH', 'PIZ', 'PIE', 'IDLV', 'IDMO', 'EEMO',
]);

const INVESCO_NAME_HINT_REGEX = /\b(invesco|powershares)\b/i;

function isAllowedInvescoUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return (
            parsed.protocol === 'https:' &&
            !parsed.username &&
            !parsed.password &&
            ALLOWED_INVESCO_HOST_REGEX.test(parsed.hostname)
        );
    } catch {
        return false;
    }
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string | null> {
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > maxBytes) return null;
    const reader = res.body?.getReader();
    if (!reader) {
        const ab = await res.arrayBuffer();
        return ab.byteLength <= maxBytes ? Buffer.from(ab).toString('utf8') : null;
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
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
}

function parseWeight(raw: unknown): number | null {
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null;
    if (typeof raw !== 'string') return null;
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

function buildResult(
    symbol: string,
    defaultCountry: string,
    rawEntries: Array<{
        name: string;
        ticker?: string;
        isin?: string;
        sector?: string;
        country?: string;
        weight: number;
    }>
): IssuerAllocationResult | null {
    if (rawEntries.length === 0) return null;
    const totalRaw = rawEntries.reduce((s, r) => s + r.weight, 0);
    const divisor = totalRaw > 1.5 ? 100 : 1;

    const entries: UnderlyingHoldingEntry[] = [];
    const countryTotals = new Map<string, number>();
    const sectorTotals = new Map<string, number>();

    for (const r of rawEntries) {
        const w = r.weight / divisor;
        if (w <= 0) continue;
        const isin = r.isin && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(r.isin) ? r.isin : undefined;
        const country =
            r.country?.trim() ||
            (isin ? resolveIso2CountryName(isin.slice(0, 2)) : null) ||
            defaultCountry;
        const sector =
            r.sector && !/^(?:-|n\/a|unassigned|cash)$/i.test(r.sector.trim())
                ? normalizeSectorName(r.sector.trim())
                : undefined;

        const entry: UnderlyingHoldingEntry = {
            name: r.name.trim(),
            weight: w,
            country,
            assetClass: 'EQUITY',
            source: 'invesco',
        };
        if (r.ticker && r.ticker !== '-') entry.ticker = r.ticker.trim().toUpperCase();
        if (isin) entry.isin = isin;
        if (sector) entry.sector = sector;
        entries.push(entry);

        countryTotals.set(country, (countryTotals.get(country) || 0) + w);
        if (sector) sectorTotals.set(sector, (sectorTotals.get(sector) || 0) + w);
    }

    const topHoldings = mergeAndCapHoldings(entries, MAX_UNDERLYING_HOLDINGS);
    if (topHoldings.length === 0) return null;

    const countryAllocations = normalizeMap(countryTotals);
    const sectorAllocations = normalizeMap(sectorTotals);
    return {
        providerId: 'invesco',
        productId: symbol.toUpperCase(),
        countryAllocations: countryAllocations.length > 0 ? countryAllocations : [{ [defaultCountry]: 1 }],
        ...(sectorAllocations.length > 0 ? { sectorAllocations } : {}),
        topHoldings,
        holdingsCount: topHoldings.length,
    };
}

export function parseInvescoHoldingsPayload(
    rawText: string,
    symbol: string,
    fundName?: string | null
): IssuerAllocationResult | null {
    const trimmed = rawText.trim();
    if (!trimmed) return null;
    const defaultCountry = inferSingleCountryFromFundName(fundName) || 'United States';

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed) as unknown;
            const list = Array.isArray(parsed)
                ? parsed
                : Array.isArray((parsed as { holdings?: unknown[] })?.holdings)
                  ? (parsed as { holdings: unknown[] }).holdings
                  : Array.isArray((parsed as { data?: unknown[] })?.data)
                    ? (parsed as { data: unknown[] }).data
                    : [];
            const mapped = list
                .map((item) => {
                    const rec = (item || {}) as Record<string, unknown>;
                    const name = String(rec.name ?? rec.securityName ?? rec.holdingName ?? '').trim();
                    const weight = parseWeight(rec.weight ?? rec.percent ?? rec.percentage ?? rec.pctOfNetAssets);
                    if (!name || !weight || /^(?:total|cash)/i.test(name)) return null;
                    return {
                        name,
                        ticker: rec.ticker ? String(rec.ticker) : undefined,
                        isin: rec.isin ? String(rec.isin).toUpperCase() : undefined,
                        sector: rec.sector ? String(rec.sector) : undefined,
                        country: rec.country ? String(rec.country) : undefined,
                        weight,
                    };
                })
                .filter((x): x is NonNullable<typeof x> => x !== null);
            return buildResult(symbol, defaultCountry, mapped);
        } catch {
            return null;
        }
    }

    const csv = Papa.parse<string[]>(trimmed, { skipEmptyLines: true });
    const rows = csv.data;
    if (!Array.isArray(rows) || rows.length < 2) return null;

    let headerIdx = -1;
    let nameIdx = -1;
    let tickerIdx = -1;
    let isinIdx = -1;
    let sectorIdx = -1;
    let countryIdx = -1;
    let weightIdx = -1;

    for (let i = 0; i < Math.min(rows.length, 15); i += 1) {
        const lower = rows[i].map((c) => String(c || '').trim().toLowerCase());
        const wIdx = lower.findIndex((h) => h.includes('weight') || h.includes('% of fund') || h === '%');
        const nIdx = lower.findIndex((h) => h.includes('name') || h.includes('holding') || h.includes('security'));
        if (wIdx >= 0 && nIdx >= 0) {
            headerIdx = i;
            nameIdx = nIdx;
            weightIdx = wIdx;
            tickerIdx = lower.findIndex((h) => h.includes('ticker') || h.includes('symbol'));
            isinIdx = lower.findIndex((h) => h.includes('isin'));
            sectorIdx = lower.findIndex((h) => h.includes('sector'));
            countryIdx = lower.findIndex((h) => h.includes('country') || h.includes('location'));
            break;
        }
    }
    if (headerIdx < 0 || nameIdx < 0 || weightIdx < 0) return null;

    const mapped = [];
    for (let i = headerIdx + 1; i < rows.length; i += 1) {
        const row = rows[i];
        const name = String(row[nameIdx] || '').trim();
        if (!name || /^(?:total|cash|us dollar)/i.test(name)) continue;
        const weight = parseWeight(row[weightIdx]);
        if (!weight) continue;
        mapped.push({
            name,
            ticker: tickerIdx >= 0 ? String(row[tickerIdx] || '') : undefined,
            isin: isinIdx >= 0 ? String(row[isinIdx] || '').toUpperCase() : undefined,
            sector: sectorIdx >= 0 ? String(row[sectorIdx] || '') : undefined,
            country: countryIdx >= 0 ? String(row[countryIdx] || '') : undefined,
            weight,
        });
    }
    return buildResult(symbol, defaultCountry, mapped);
}

export const invescoAdapter: EtfIssuerAdapter = {
    id: 'invesco',
    canHandle(ctx: IssuerLookupContext): boolean {
        const sym = ctx.symbol.trim().toUpperCase().replace(/\.(?:TO|NE|V)$/i, '');
        if (INVESCO_KNOWN_TICKERS.has(sym)) return true;
        return Boolean(ctx.fundName && INVESCO_NAME_HINT_REGEX.test(ctx.fundName));
    },
    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        const sym = ctx.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!sym) return null;
        const url = `https://www.invesco.com/us/financial-products/etfs/holdings/main/holdings/0?audienceType=Investor&action=download&ticker=${encodeURIComponent(sym)}`;
        if (!isAllowedInvescoUrl(url)) return null;

        const requester = createIssuerRequester('invesco', ctx, INVESCO_TIMEOUT_MS);
        if (!requester) return null;

        const res = await requester(url, {
            maxResponseBytes: MAX_INVESCO_BYTES,
            validateRedirectUrl: isAllowedInvescoUrl,
            headers: {
                Accept: 'text/csv, application/json, */*',
                Referer: 'https://www.invesco.com/',
            },
        });
        if (!res.ok) return null;
        const text = await readBoundedText(res, MAX_INVESCO_BYTES);
        if (!text) return null;
        return parseInvescoHoldingsPayload(text, sym, ctx.fundName);
    },
};
