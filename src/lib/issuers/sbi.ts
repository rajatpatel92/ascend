import { isAmfiSymbol } from '../amfi.ts';
import { isKnownUlipYahooSymbol, isUlipSymbol } from '../ulip.ts';
import { createIssuerRequester } from './http.ts';
import {
    buildIndianMfAllocationResult,
    matchIndianScheme,
    parseSebiWorkbookSchemes,
    type ParsedIndianWorkbookScheme,
} from './indian-mf.ts';
import type { EtfIssuerAdapter, IssuerAllocationResult, IssuerLookupContext } from './types.ts';
import { extractZipEntries, openXlsxWorkbook } from './xlsx.ts';

export const SBI_PORTFOLIO_DISCLOSURE_URL = 'https://www.sbimf.com/portfolios';
const ALLOWED_SBI_HOST_REGEX = /^(?:(?:www|cms)\.)?sbimf\.com$/i;
const SBI_NAME_HINT_REGEX = /\bsbi\b/i;
const MAX_SBI_BYTES = 20 * 1024 * 1024;
const SBI_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SBI_TIMEOUT_MS = 18_000;

interface CacheEntry { fetchedAt: number; schemes: ParsedIndianWorkbookScheme[] }
let cached: CacheEntry | null = null;

export function resetSbiCacheForTests(): void {
    cached = null;
}

export function isAllowedSbiUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password && ALLOWED_SBI_HOST_REGEX.test(parsed.hostname);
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

export function parseSbiDisclosureArchive(buf: Buffer, defaultSchemeName?: string): ParsedIndianWorkbookScheme[] {
    if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) return [];
    const entries = extractZipEntries(buf);
    const xlsxBuffers: Buffer[] = [];
    for (const [name, data] of entries.entries()) {
        if (/\.xlsx$/i.test(name) && !/risk-?o-?meter/i.test(name)) xlsxBuffers.push(data);
    }
    if (xlsxBuffers.length > 0) {
        const out: ParsedIndianWorkbookScheme[] = [];
        for (const xb of xlsxBuffers) out.push(...parseSebiWorkbookSchemes(openXlsxWorkbook(xb), { defaultSchemeName }));
        return out;
    }
    return parseSebiWorkbookSchemes(openXlsxWorkbook(buf), { defaultSchemeName });
}

export const sbiAdapter: EtfIssuerAdapter = {
    id: 'sbi',
    canHandle(ctx: IssuerLookupContext): boolean {
        const isIndian = isAmfiSymbol(ctx.symbol) || isUlipSymbol(ctx.symbol) || isKnownUlipYahooSymbol(ctx.symbol);
        return isIndian && Boolean(ctx.fundName && SBI_NAME_HINT_REGEX.test(ctx.fundName));
    },
    async fetchAllocations(ctx: IssuerLookupContext): Promise<IssuerAllocationResult | null> {
        if (!ctx.fundName) return null;
        const useCache = !ctx.fetchFn;
        let schemes = useCache && cached && Date.now() - cached.fetchedAt < SBI_CACHE_TTL_MS ? cached.schemes : null;

        if (!schemes) {
            if (!isAllowedSbiUrl(SBI_PORTFOLIO_DISCLOSURE_URL)) return null;
            const requester = createIssuerRequester('sbi', ctx, SBI_TIMEOUT_MS);
            if (!requester) return null;
            const res = await requester(SBI_PORTFOLIO_DISCLOSURE_URL, {
                maxResponseBytes: MAX_SBI_BYTES,
                validateRedirectUrl: isAllowedSbiUrl,
                headers: { Accept: 'application/zip, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, */*' },
            });
            if (!res.ok) return null;
            const buf = await readBoundedBytes(res, MAX_SBI_BYTES);
            if (!buf) return null;
            schemes = parseSbiDisclosureArchive(buf, ctx.fundName);
            if (useCache && schemes.length > 0) cached = { fetchedAt: Date.now(), schemes };
        }

        const matched = matchIndianScheme(
            ctx.fundName,
            schemes.map((s) => ({ name: s.schemeName, value: s }))
        );
        if (!matched) return null;
        return buildIndianMfAllocationResult({
            providerId: 'sbi',
            productId: matched.sheetName,
            asOfDate: matched.asOfDate,
            rawHoldings: matched.holdings,
            declaredTotalWeight: matched.declaredTotalWeight,
        });
    },
};
