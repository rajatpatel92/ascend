import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import Papa from 'papaparse';
import { MarketDataService } from '@/lib/market-data';
import { requireAuth } from '@/lib/api-auth';
import { getAmfiCatalog } from '@/lib/amfi';
import {
    assertAccountAccess,
    buildAccountOwnerWhere,
    buildActivityOwnerWhere,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import { isSplitActivityType } from '@/lib/activity-helpers';
import { validateImportRows, type ExistingSymbolActivityHint } from '@/lib/activity-import';
import { detectAndParseImport } from '@/lib/importers/detector';
import { assignImportHashes } from '@/lib/importers/fingerprint';
import { IMPORT_FORMAT_LABELS, type CustomColumnMapping, type ImportFormatId } from '@/lib/importers/types';
import {
    DEMO_ENTITY_LIMITS,
    checkDemoRateLimit,
    isDemoMode,
} from '@/lib/demo-mode';

const MAX_PROD_BODY_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DEMO_BODY_BYTES = 128 * 1024; // 128 KB JSON envelope (64 KB content check below)

async function readBoundedImportJson(req: NextRequest, demo: boolean): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: NextResponse }> {
    const limit = demo ? MAX_DEMO_BODY_BYTES : MAX_PROD_BODY_BYTES;
    const lenHeader = req.headers.get('content-length');
    if (lenHeader) {
        const declared = Number(lenHeader);
        if (Number.isFinite(declared) && declared > limit) {
            return {
                ok: false,
                response: NextResponse.json(
                    { error: demo ? 'Demo mode limits import payloads to 128 KB.' : 'Import payload exceeds 10 MB limit.' },
                    { status: 413 }
                ),
            };
        }
    }
    const text = await req.text();
    if (Buffer.byteLength(text, 'utf8') > limit) {
        return {
            ok: false,
            response: NextResponse.json(
                { error: demo ? 'Demo mode limits import payloads to 128 KB.' : 'Import payload exceeds 10 MB limit.' },
                { status: 413 }
            ),
        };
    }
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, response: NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 }) };
        }
        return { ok: true, data: parsed as Record<string, unknown> };
    } catch {
        return { ok: false, response: NextResponse.json({ error: 'Malformed JSON body.' }, { status: 400 }) };
    }
}

export async function POST(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'activities-import-validate', 10, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const demo = isDemoMode();
        const bounded = await readBoundedImportJson(req, demo);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data;
        const rawContent =
            typeof body.content === 'string'
                ? body.content
                : typeof body.csvContent === 'string'
                  ? body.csvContent
                  : '';
        const base64Xlsx = typeof body.base64Xlsx === 'string' ? body.base64Xlsx : undefined;
        const fileName = typeof body.fileName === 'string' ? body.fileName : '';
        const formatHint = typeof body.formatHint === 'string' ? (body.formatHint as ImportFormatId) : undefined;
        const targetAccountId = typeof body.targetAccountId === 'string' && body.targetAccountId.trim()
            ? body.targetAccountId.trim()
            : null;
        const templateMapping =
            body.templateMapping && typeof body.templateMapping === 'object' && !Array.isArray(body.templateMapping)
                ? (body.templateMapping as CustomColumnMapping)
                : undefined;

        if (!rawContent && !base64Xlsx) {
            return NextResponse.json({ error: 'No import content provided' }, { status: 400 });
        }

        const maxRows = demo
            ? DEMO_ENTITY_LIMITS.maxImportRowsDemo
            : DEMO_ENTITY_LIMITS.maxImportRowsProd;

        if (demo && rawContent.length > 65_536) {
            return NextResponse.json(
                { error: 'Demo mode limits CSV imports to 64 KB per request.' },
                { status: 400 }
            );
        }
        if (demo && base64Xlsx && base64Xlsx.length > 88_000) {
            return NextResponse.json(
                { error: 'Demo mode limits XLSX imports to 64 KB per request.' },
                { status: 400 }
            );
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const accountWhere = buildAccountOwnerWhere(scope);
        const activityWhere = buildActivityOwnerWhere(scope);

        const [accounts, platforms] = await Promise.all([
            prisma.account.findMany({
                ...(accountWhere ? { where: accountWhere as never } : {}),
                include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
            }),
            prisma.platform.findMany(),
        ]);

        const targetAccount = targetAccountId ? accounts.find((a) => a.id === targetAccountId) || null : null;
        if (targetAccountId && (!targetAccount || !assertAccountAccess(targetAccount, scope, 'WRITE'))) {
            return NextResponse.json(
                { error: 'Forbidden: target account not found or outside your manage scope.' },
                { status: 403 }
            );
        }

        // Load AMFI catalog strictly outside DEMO_MODE when parsing India CAS files
        let amfiByIsin: ReadonlyMap<string, { symbol: string; schemeName?: string; displayName?: string }> | undefined;
        if (!demo && (formatHint === 'INDIA_CAS_CSV' || /isin/i.test(rawContent.slice(0, 1024)))) {
            try {
                const catalog = await getAmfiCatalog();
                amfiByIsin = catalog.byIsin;
            } catch {
                // Non-fatal fallback; rows retain INF* ISIN warning
            }
        }

        const detected = detectAndParseImport({
            content: rawContent || undefined,
            fileName,
            base64Xlsx,
            formatHint,
            templateMapping,
            amfiByIsin,
            maxRows,
        });

        // 1. Unrecognized CSV/TSV -> prompt Visual Column Mapper
        if (detected.format === 'UNKNOWN_CSV') {
            return NextResponse.json({
                valid: false,
                detectedFormat: 'UNKNOWN_CSV',
                detectedFormatLabel: IMPORT_FORMAT_LABELS.UNKNOWN_CSV,
                headers: detected.headers || [],
                sampleRows: detected.sampleRows || [],
                errors: [],
                data: [],
                totalRows: 0,
            });
        }

        // 2. Classic Ascend standard CSV path (100% backward-compatible)
        if (detected.format === 'ASCEND_CSV') {
            const parseResult = Papa.parse(rawContent, {
                header: true,
                skipEmptyLines: true,
                preview: maxRows + 1,
                transformHeader: (h) => h.trim(),
            });

            if (parseResult.errors.length > 0) {
                return NextResponse.json({
                    valid: false,
                    detectedFormat: 'ASCEND_CSV',
                    detectedFormatLabel: IMPORT_FORMAT_LABELS.ASCEND_CSV,
                    errors: parseResult.errors.map((e) => ({ row: e.row, message: e.message })),
                }, { status: 400 });
            }

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const rows = parseResult.data as any[];
            if (rows.length > maxRows) {
                return NextResponse.json(
                    { error: `CSV import exceeds maximum of ${maxRows} rows per request.` },
                    { status: 400 }
                );
            }

            const uniqueSymbols = Array.from(new Set(rows.map((r) => r.Symbol?.toString().trim()).filter((s) => s)));
            if (demo && uniqueSymbols.length > DEMO_ENTITY_LIMITS.maxImportSymbolsDemo) {
                return NextResponse.json(
                    { error: `Demo mode limits CSV imports to ${DEMO_ENTITY_LIMITS.maxImportSymbolsDemo} unique symbols per request.` },
                    { status: 400 }
                );
            }

            const invalidSymbols = new Set<string>();
            await Promise.all(uniqueSymbols.map(async (symbol) => {
                const data = await MarketDataService.getPrice(symbol);
                if (!data) invalidSymbols.add(symbol);
            }));

            const unplatformedSplitSymbols = Array.from(new Set(
                rows
                    .filter((r) => isSplitActivityType(r?.Type) && (!r?.Platform || String(r.Platform).trim() === ''))
                    .map((r) => r?.Symbol?.toString().trim())
                    .filter((s): s is string => Boolean(s))
            ));

            let existingSymbolActivities: ExistingSymbolActivityHint[] = [];
            if (unplatformedSplitSymbols.length > 0) {
                const existing = await prisma.activity.findMany({
                    where: {
                        investment: { symbol: { in: unplatformedSplitSymbols } },
                        accountId: { not: null },
                        ...(activityWhere ? activityWhere : {}),
                    },
                    select: {
                        accountId: true,
                        date: true,
                        investment: { select: { symbol: true } },
                    },
                });
                existingSymbolActivities = existing
                    .filter((a): a is typeof a & { investment: NonNullable<typeof a.investment> } => Boolean(a.investment))
                    .map((a) => ({
                        symbol: a.investment.symbol,
                        accountId: a.accountId,
                        date: a.date,
                    }));
            }

            const result = validateImportRows({
                rows,
                accounts,
                platforms,
                invalidSymbols,
                existingSymbolActivities,
            });

            // Compute deterministic importHash values and check duplicates in ONE query
            const hashedDrafts = assignImportHashes(
                result.data.map((row, idx) => ({
                    rowNumber: idx + 1,
                    date: row.parsedDate instanceof Date ? row.parsedDate.toISOString().slice(0, 10) : String(row.Date || ''),
                    type: row.Type,
                    symbol: row.Symbol ? String(row.Symbol).trim().toUpperCase() : null,
                    quantity: row.parsedQuantity,
                    price: row.parsedPrice,
                    fee: row.parsedFee,
                    currency: row.Currency ? String(row.Currency).trim().toUpperCase() : 'USD',
                    platformHint: row.Platform ? String(row.Platform).trim() : null,
                })),
                {
                    accountIdForDraft: (d) => result.data[d.rowNumber - 1]?.accountId || targetAccountId,
                }
            );
            const candidateHashes = hashedDrafts.map((d) => d.importHash!).filter(Boolean);
            let existingHashes = new Set<string>();
            if (candidateHashes.length > 0 && typeof prisma.activity?.findMany === 'function') {
                const dupRows = await prisma.activity.findMany({
                    where: { importHash: { in: candidateHashes } },
                    select: { importHash: true },
                });
                existingHashes = new Set(dupRows.map((r) => r.importHash).filter((h): h is string => Boolean(h)));
            }

            let duplicateCount = 0;
            const enrichedData = result.data.map((row, idx) => {
                const importHash = hashedDrafts[idx]?.importHash || null;
                const isDuplicate = Boolean(importHash && existingHashes.has(importHash));
                if (isDuplicate) duplicateCount += 1;
                return { ...row, importHash, isDuplicate };
            });

            return NextResponse.json({
                ...result,
                data: enrichedData,
                detectedFormat: 'ASCEND_CSV',
                detectedFormatLabel: IMPORT_FORMAT_LABELS.ASCEND_CSV,
                duplicateCount,
                cashEntryCount: 0,
            });
        }

        // 3. Universal native broker / migration / custom-mapped formats
        if (detected.drafts.length > maxRows) {
            return NextResponse.json(
                { error: `Import exceeds maximum of ${maxRows} rows per request.` },
                { status: 400 }
            );
        }

        const uniqueSymbols = Array.from(
            new Set(
                detected.drafts
                    .filter((d) => d.symbol && !d.isCashEntry)
                    .map((d) => d.symbol!)
            )
        );
        if (demo && uniqueSymbols.length > DEMO_ENTITY_LIMITS.maxImportSymbolsDemo) {
            return NextResponse.json(
                { error: `Demo mode limits imports to ${DEMO_ENTITY_LIMITS.maxImportSymbolsDemo} unique symbols per request.` },
                { status: 400 }
            );
        }

        const invalidSymbols = new Set<string>();
        await Promise.all(uniqueSymbols.map(async (symbol) => {
            try {
                const data = await MarketDataService.getPrice(symbol);
                if (!data) invalidSymbols.add(symbol);
            } catch {
                invalidSymbols.add(symbol);
            }
        }));

        const platformByName = new Map(platforms.map((p) => [p.name.toLowerCase(), p]));
        const hashedDrafts = assignImportHashes(detected.drafts, {
            targetAccountId,
            platformSlug: detected.defaultPlatformSlug || null,
        });

        const candidateHashes = hashedDrafts.map((d) => d.importHash!).filter(Boolean);
        let existingHashes = new Set<string>();
        if (candidateHashes.length > 0 && typeof prisma.activity?.findMany === 'function') {
            const dupRows = await prisma.activity.findMany({
                where: { importHash: { in: candidateHashes } },
                select: { importHash: true },
            });
            existingHashes = new Set(dupRows.map((r) => r.importHash).filter((h): h is string => Boolean(h)));
        }

        const errors: Array<{ row: number; message: string }> = [];
        let duplicateCount = 0;
        let mappedDripCount = 0;
        let cashEntryCount = 0;

        const data = hashedDrafts.map((d) => {
            const isDuplicate = Boolean(d.importHash && existingHashes.has(d.importHash));
            if (isDuplicate) duplicateCount += 1;
            if (d.dripAliasMapped) mappedDripCount += 1;
            if (d.isCashEntry || !d.symbol) cashEntryCount += 1;

            if (!isDuplicate && d.symbol && !d.isCashEntry && invalidSymbols.has(d.symbol)) {
                errors.push({ row: d.rowNumber, message: `Symbol '${d.symbol}' could not be resolved by market data.` });
            }

            const matchedPlatform = d.platformHint ? platformByName.get(d.platformHint.toLowerCase()) : undefined;
            const resolvedAccountId = targetAccount?.id ?? null;
            const resolvedPlatformId = targetAccount?.platformId ?? matchedPlatform?.id ?? null;

            return {
                Date: d.date,
                Type: d.type,
                originalType: d.originalType,
                Symbol: d.isCashEntry ? null : d.symbol,
                Name: d.name || undefined,
                'Investment Type': d.investmentType || undefined,
                Quantity: d.quantity,
                Price: d.price,
                Fee: d.fee,
                Currency: d.currency,
                parsedDate: new Date(`${d.date}T12:00:00.000Z`),
                parsedQuantity: d.quantity,
                parsedPrice: d.price,
                parsedFee: d.fee,
                accountId: resolvedAccountId,
                platformId: resolvedPlatformId,
                fxRateToUsd: d.fxRateToUsd ?? null,
                fxRateToAccount: d.fxRateToAccount ?? null,
                fxRateSource: d.fxRateSource ?? null,
                externalRef: d.externalRef ?? null,
                notes: d.notes ?? null,
                meta: d.meta ?? null,
                importHash: d.importHash ?? null,
                isDuplicate,
                isCashEntry: Boolean(d.isCashEntry || !d.symbol),
            };
        });

        return NextResponse.json({
            valid: errors.length === 0,
            errors,
            warnings: detected.warnings,
            data,
            totalRows: data.length,
            detectedFormat: detected.format,
            detectedFormatLabel: detected.label,
            duplicateCount,
            mappedDripCount,
            cashEntryCount,
        });
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Internal Server Error';
        if (message.includes('Rejected XML payload') || message.includes('Invalid IBKR Flex XML') || message.includes('Invalid XLSX archive')) {
            return NextResponse.json({ error: message }, { status: 400 });
        }
        console.error('Validation error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
