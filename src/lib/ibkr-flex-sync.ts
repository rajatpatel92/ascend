import { isDemoMode } from './demo-mode.ts';
import { decryptSecret } from './crypto-secrets.ts';
import { parseIbkrFlexXml } from './importers/ibkr-flex.ts';
import { assignImportHashes } from './importers/fingerprint.ts';
import type { ParsedActivityDraft } from './importers/types.ts';

export const IBKR_FLEX_SEND_REQUEST_URL =
    'https://ndcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.SendRequest';

export const ALLOWED_IBKR_FLEX_HOSTS = new Set<string>([
    'gdcdyn.interactivebrokers.com',
    'ndcdyn.interactivebrokers.com',
]);

const MAX_FLEX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MB
const FLEX_TIMEOUT_MS = 20_000;
const FLEX_RETRY_DELAYS_MS = [1500, 3000];

/**
 * Strictly validates that an IBKR Flex retrieval URL uses HTTPS and targets an official IBKR Flex host.
 * Eliminates SSRF via response-injected `<Url>` or HTTP redirects.
 */
export function validateIbkrFlexRetrievalUrl(rawUrl: string): string {
    const trimmed = String(rawUrl || '').trim();
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error('IBKR Flex returned an invalid statement URL.');
    }
    if (parsed.protocol !== 'https:') {
        throw new Error('IBKR Flex statement URL must use HTTPS.');
    }
    if (parsed.username || parsed.password) {
        throw new Error('IBKR Flex statement URL must not contain credentials.');
    }
    if (parsed.port && parsed.port !== '443') {
        throw new Error('IBKR Flex statement URL must use standard HTTPS port 443.');
    }
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_IBKR_FLEX_HOSTS.has(host)) {
        throw new Error(`Rejected untrusted IBKR Flex host: ${host}`);
    }
    return parsed.toString();
}

function extractXmlTagText(xml: string, tag: string): string | null {
    const re = new RegExp(`<${tag}\\b[^>]*>([^<]*)<\\/${tag}>`, 'i');
    const match = xml.match(re);
    return match ? match[1].trim() : null;
}

async function readBoundedResponseText(res: Response): Promise<string> {
    const lenHeader = res.headers.get('content-length');
    if (lenHeader) {
        const declared = Number(lenHeader);
        if (Number.isFinite(declared) && declared > MAX_FLEX_RESPONSE_BYTES) {
            throw new Error('IBKR Flex response exceeds 10 MB safety limit.');
        }
    }
    if (!res.body) {
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_FLEX_RESPONSE_BYTES) {
            throw new Error('IBKR Flex response exceeds 10 MB safety limit.');
        }
        return text;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_FLEX_RESPONSE_BYTES) {
            await reader.cancel().catch(() => {});
            throw new Error('IBKR Flex response exceeds 10 MB safety limit.');
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
}

export interface IbkrFlexSyncResult {
    configId: string;
    parsedCount: number;
    insertedCount: number;
    skippedDuplicates: number;
    warnings: string[];
}

export interface IbkrFlexConfigRow {
    id: string;
    name: string;
    accountId: string | null;
    queryId: string;
    encryptedToken: string;
    tokenIv: string;
    tokenAuthTag: string;
    account?: { id: string; platformId: string; currency: string } | null;
}

export interface IbkrFlexSyncDeps {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prisma: any;
    fetchFn?: typeof fetch;
    invalidateCaches?: () => void;
    sleepFn?: (ms: number) => Promise<void>;
    secretOverride?: string;
}

/**
 * Fetches an IBKR Flex statement XML directly from Interactive Brokers (free Web Service),
 * validates host allowlist & blocks XXE, deduplicates via SHA-256 `importHash`, and persists new rows.
 * Hard-refused in `DEMO_MODE`.
 */
export async function syncIbkrFlexConfig(
    configId: string,
    deps: IbkrFlexSyncDeps
): Promise<IbkrFlexSyncResult> {
    if (isDemoMode()) {
        throw new Error('IBKR Flex sync is strictly disabled in DEMO_MODE.');
    }

    const fetchFn = deps.fetchFn ?? globalThis.fetch;
    const sleepFn = deps.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

    const config: IbkrFlexConfigRow | null = await deps.prisma.ibkrFlexConfig.findUnique({
        where: { id: configId },
        include: {
            account: { select: { id: true, platformId: true, currency: true } },
        },
    });
    if (!config) {
        throw new Error('IBKR Flex configuration not found.');
    }

    const queryId = String(config.queryId || '').trim();
    if (!/^\d{4,20}$/.test(queryId)) {
        throw new Error('Invalid IBKR Flex Query ID format.');
    }

    let token: string;
    try {
        token = decryptSecret(
            {
                encrypted: config.encryptedToken,
                iv: config.tokenIv,
                authTag: config.tokenAuthTag,
            },
            deps.secretOverride
        );
    } catch {
        throw new Error('Failed to decrypt stored IBKR Flex token. Verify NEXTAUTH_SECRET matches.');
    }

    const recordError = async (message: string) => {
        try {
            await deps.prisma.ibkrFlexConfig.update({
                where: { id: config.id },
                data: {
                    lastSyncAt: new Date(),
                    lastSyncStatus: 'ERROR',
                    lastSyncError: message.slice(0, 500),
                },
            });
        } catch {
            // Best-effort status persistence
        }
    };

    try {
        // Step 1: SendRequest
        const sendUrl = new URL(IBKR_FLEX_SEND_REQUEST_URL);
        sendUrl.searchParams.set('t', token);
        sendUrl.searchParams.set('q', queryId);
        sendUrl.searchParams.set('v', '3');

        const sendRes = await fetchFn(sendUrl.toString(), {
            method: 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(FLEX_TIMEOUT_MS),
        });
        if (!sendRes.ok) {
            throw new Error(`IBKR Flex SendRequest failed with HTTP ${sendRes.status}.`);
        }
        const sendXml = await readBoundedResponseText(sendRes);
        if (/<!DOCTYPE\b|<!ENTITY\b/i.test(sendXml)) {
            throw new Error('Rejected XML payload: DOCTYPE and ENTITY declarations are forbidden.');
        }

        const status = extractXmlTagText(sendXml, 'Status');
        if (status !== 'Success') {
            const errCode = extractXmlTagText(sendXml, 'ErrorCode') || 'UNKNOWN';
            const errMsg = extractXmlTagText(sendXml, 'ErrorMessage') || 'SendRequest rejected.';
            throw new Error(`IBKR Flex error (${errCode}): ${errMsg}`);
        }

        const referenceCode = extractXmlTagText(sendXml, 'ReferenceCode');
        const rawRetrievalBase = extractXmlTagText(sendXml, 'Url');
        if (!referenceCode || !/^[a-zA-Z0-9_-]+$/.test(referenceCode) || !rawRetrievalBase) {
            throw new Error('IBKR Flex response missing valid ReferenceCode or Url.');
        }

        const safeRetrievalBase = validateIbkrFlexRetrievalUrl(rawRetrievalBase);
        const getUrl = new URL(safeRetrievalBase);
        getUrl.searchParams.set('t', token);
        getUrl.searchParams.set('q', referenceCode);
        getUrl.searchParams.set('v', '3');

        // Step 2: GetStatement (retry briefly on IBKR code 1019 = still generating)
        let statementXml = '';
        for (let attempt = 0; attempt <= FLEX_RETRY_DELAYS_MS.length; attempt++) {
            const getRes = await fetchFn(getUrl.toString(), {
                method: 'GET',
                redirect: 'error',
                signal: AbortSignal.timeout(FLEX_TIMEOUT_MS),
            });
            if (!getRes.ok) {
                throw new Error(`IBKR Flex GetStatement failed with HTTP ${getRes.status}.`);
            }
            statementXml = await readBoundedResponseText(getRes);
            if (/<!DOCTYPE\b|<!ENTITY\b/i.test(statementXml)) {
                throw new Error('Rejected XML payload: DOCTYPE and ENTITY declarations are forbidden.');
            }
            const errCode = extractXmlTagText(statementXml, 'ErrorCode');
            if (errCode === '1019' && attempt < FLEX_RETRY_DELAYS_MS.length) {
                await sleepFn(FLEX_RETRY_DELAYS_MS[attempt]);
                continue;
            }
            if (errCode && !/<FlexQueryResponse\b|<FlexStatements\b/i.test(statementXml)) {
                const errMsg = extractXmlTagText(statementXml, 'ErrorMessage') || 'Statement retrieval failed.';
                throw new Error(`IBKR Flex statement error (${errCode}): ${errMsg}`);
            }
            break;
        }

        // Step 3: Parse & hash drafts deterministically
        const bundle = parseIbkrFlexXml(statementXml);
        const hashedDrafts = assignImportHashes(bundle.drafts, {
            targetAccountId: config.accountId,
            platformSlug: 'interactive-brokers',
        });

        // Step 4: Ensure Investments & Currencies exist in batch
        const symbolSet = new Set<string>();
        const currencySet = new Set<string>();
        for (const d of hashedDrafts) {
            if (d.currency) currencySet.add(d.currency);
            if (d.symbol && !d.isCashEntry) symbolSet.add(d.symbol);
        }

        if (currencySet.size > 0 && deps.prisma.currency?.createMany) {
            await deps.prisma.currency.createMany({
                data: Array.from(currencySet).map((code) => ({ code, rateToBase: 1.0 })),
                skipDuplicates: true,
            });
        }

        const investmentBySymbol = new Map<string, { id: string }>();
        if (symbolSet.size > 0) {
            const symbols = Array.from(symbolSet);
            const existing = await deps.prisma.investment.findMany({
                where: { symbol: { in: symbols } },
                select: { id: true, symbol: true },
            });
            for (const inv of existing) investmentBySymbol.set(inv.symbol, inv);

            const missing = symbols.filter((s) => !investmentBySymbol.has(s));
            if (missing.length > 0 && deps.prisma.investment?.createMany) {
                const sampleBySym = new Map<string, ParsedActivityDraft>();
                for (const d of hashedDrafts) {
                    if (d.symbol && !sampleBySym.has(d.symbol)) sampleBySym.set(d.symbol, d);
                }
                await deps.prisma.investment.createMany({
                    data: missing.map((symbol) => {
                        const s = sampleBySym.get(symbol);
                        return {
                            symbol,
                            name: s?.name || symbol,
                            type: s?.investmentType || 'EQUITY',
                            currencyCode: s?.currency || 'USD',
                        };
                    }),
                    skipDuplicates: true,
                });
                const refreshed = await deps.prisma.investment.findMany({
                    where: { symbol: { in: missing } },
                    select: { id: true, symbol: true },
                });
                for (const inv of refreshed) investmentBySymbol.set(inv.symbol, inv);
            }
        }

        const rowsToInsert = hashedDrafts.map((d) => ({
            date: new Date(`${d.date}T12:00:00.000Z`),
            type: d.type,
            quantity: d.quantity,
            price: d.price,
            fee: d.fee,
            currency: d.currency,
            investmentId: d.symbol && !d.isCashEntry ? investmentBySymbol.get(d.symbol)?.id ?? null : null,
            accountId: config.accountId ?? null,
            platformId: config.account?.platformId ?? null,
            fxRateToUsd: d.fxRateToUsd ?? null,
            fxRateToAccount: d.fxRateToAccount ?? null,
            fxRateSource: d.fxRateSource ?? null,
            importHash: d.importHash ?? null,
            externalRef: d.externalRef ?? null,
            notes: d.notes ?? null,
            ...(d.meta ? { meta: d.meta } : {}),
        }));

        const createRes = rowsToInsert.length > 0
            ? await deps.prisma.activity.createMany({
                  data: rowsToInsert,
                  skipDuplicates: true,
              })
            : { count: 0 };

        const insertedCount = createRes?.count ?? 0;
        const skippedDuplicates = Math.max(0, rowsToInsert.length - insertedCount);

        await deps.prisma.ibkrFlexConfig.update({
            where: { id: config.id },
            data: {
                lastSyncAt: new Date(),
                lastSyncStatus: 'SUCCESS',
                lastSyncError: null,
            },
        });

        if (insertedCount > 0 && deps.invalidateCaches) {
            deps.invalidateCaches();
        }

        return {
            configId: config.id,
            parsedCount: hashedDrafts.length,
            insertedCount,
            skippedDuplicates,
            warnings: bundle.warnings.map((w) => `Row ${w.row}: ${w.message}`),
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unknown IBKR Flex sync error.';
        await recordError(msg);
        throw err;
    }
}
