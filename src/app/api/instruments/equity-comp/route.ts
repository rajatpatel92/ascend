import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { MarketDataService } from '@/lib/market-data';
import { assertAccountAccess, assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';
import {
    VALID_EQUITY_GRANT_TYPES,
    VALID_VEST_FREQUENCIES,
    buildQuarterlyWaterfall,
    computeGrantSummary,
    generateVestSchedule,
    sanitizeVestSchedule,
    summarizeUnvestedEquityBySymbol,
    type EquityGrantRecord,
    type EquityGrantType,
    type VestFrequency,
} from '@/lib/equity-comp';

export const dynamic = 'force-dynamic';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));
const SYMBOL_REGEX = /^[A-Z0-9._^-]{1,20}$/;

function toGrantRecord(row: {
    id: string;
    ownerId: string;
    accountId: string | null;
    symbol: string;
    grantType: string;
    grantName: string;
    grantDate: Date;
    totalShares: number;
    vestedShares: number;
    strikePrice: number | null;
    esppDiscountPct: number | null;
    offeringStartPrice: number | null;
    withholdingTaxPct: number;
    vestSchedule: unknown;
    currency: string;
    notes: string | null;
}): EquityGrantRecord {
    const rawType = String(row.grantType || 'RSU').trim().toUpperCase();
    const grantType: EquityGrantType = (VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(rawType)
        ? (rawType as EquityGrantType)
        : 'RSU';
    return {
        id: row.id,
        ownerId: row.ownerId,
        accountId: row.accountId,
        symbol: row.symbol.toUpperCase(),
        grantType,
        grantName: row.grantName,
        grantDate: row.grantDate.toISOString().slice(0, 10),
        totalShares: row.totalShares,
        vestedShares: row.vestedShares,
        strikePrice: row.strikePrice,
        esppDiscountPct: row.esppDiscountPct,
        offeringStartPrice: row.offeringStartPrice,
        withholdingTaxPct: row.withholdingTaxPct,
        vestSchedule: sanitizeVestSchedule(row.vestSchedule),
        currency: row.currency.toUpperCase(),
        notes: row.notes,
    };
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'equity-comp-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawCurrency = searchParams.get('currency')?.trim().toUpperCase();
        const targetCurrency = rawCurrency || 'USD';
        if (!SUPPORTED_CURRENCY_CODES.has(targetCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }

        const ownerId = searchParams.get('ownerId')?.trim() || null;
        const rawGrantType = searchParams.get('grantType')?.trim().toUpperCase() || null;
        if (rawGrantType && !(VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(rawGrantType)) {
            return NextResponse.json({ error: 'Invalid grantType filter.' }, { status: 400 });
        }

        const rawWithholding = searchParams.get('withholdingTaxPct');
        const overrideWithholdingPct =
            rawWithholding !== null && rawWithholding.trim() !== '' && Number.isFinite(Number(rawWithholding))
                ? Math.max(0, Math.min(100, Number(rawWithholding)))
                : null;

        const rawOverridePrice = searchParams.get('overridePrice');
        const overridePrice =
            rawOverridePrice !== null && rawOverridePrice.trim() !== '' && Number(rawOverridePrice) > 0 && Number.isFinite(Number(rawOverridePrice))
                ? Number(rawOverridePrice)
                : null;
        const overrideSymbol = searchParams.get('overrideSymbol')?.trim().toUpperCase() || null;

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const where: Record<string, unknown> = {};

        if (ownerId) {
            if (!assertOwnerAccess(ownerId, scope, 'READ')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }
            where.ownerId = ownerId;
        } else if (!scope.unrestricted) {
            where.ownerId = { in: Array.from(scope.allowedOwnerIds || []) };
        }

        if (rawGrantType) {
            where.grantType = rawGrantType;
        }

        const rows = await prisma.equityGrant.findMany({
            where,
            include: {
                owner: { select: { id: true, name: true, taxJurisdiction: true } },
                account: { select: { id: true, name: true, type: true, currency: true } },
            },
            orderBy: [{ symbol: 'asc' }, { grantDate: 'asc' }],
        });

        const uniqueSymbols = Array.from(new Set(rows.map((r) => r.symbol.trim().toUpperCase()).filter(Boolean)));
        const uniqueCurrencies = Array.from(
            new Set(rows.map((r) => r.currency.trim().toUpperCase()).filter((c) => c && c !== targetCurrency))
        );

        const priceBySymbol: Record<string, number> = {};
        const priceCurrencyBySymbol: Record<string, string> = {};
        if (uniqueSymbols.length > 0) {
            const cachedRows = await prisma.marketDataCache.findMany({
                where: { symbol: { in: uniqueSymbols } },
                select: { symbol: true, price: true, currency: true },
            });
            for (const c of cachedRows) {
                if (typeof c.price === 'number' && Number.isFinite(c.price) && c.price > 0) {
                    const sym = c.symbol.toUpperCase();
                    priceBySymbol[sym] = c.price;
                    if (c.currency) {
                        priceCurrencyBySymbol[sym] = c.currency.toUpperCase();
                    }
                }
            }
            const missingSymbols = uniqueSymbols.filter((s) => !(priceBySymbol[s] > 0));
            if (missingSymbols.length > 0) {
                await Promise.all(
                    missingSymbols.map(async (sym) => {
                        try {
                            const md = await MarketDataService.getPrice(sym, { includeHoldings: false });
                            if (md && typeof md.price === 'number' && Number.isFinite(md.price) && md.price > 0) {
                                priceBySymbol[sym] = md.price;
                                if (md.currency) {
                                    priceCurrencyBySymbol[sym] = md.currency.toUpperCase();
                                }
                            }
                        } catch {
                            // Keep missing symbol price at 0
                        }
                    })
                );
            }
        }

        const allFxCurrencies = Array.from(
            new Set([...uniqueCurrencies, ...Object.values(priceCurrencyBySymbol)].filter((c) => c && c !== targetCurrency))
        );
        const fxRatesToTarget: Record<string, number> = { [targetCurrency]: 1 };
        await Promise.all(
            allFxCurrencies.map(async (cur) => {
                try {
                    const rate = await MarketDataService.getExchangeRate(cur, targetCurrency);
                    fxRatesToTarget[cur] = rate && rate > 0 ? rate : 1;
                } catch {
                    fxRatesToTarget[cur] = 1;
                }
            })
        );

        const fxToTarget = (amount: number, currency: string): number => {
            const cur = (currency || 'USD').trim().toUpperCase();
            if (cur === targetCurrency) return amount;
            return amount * (fxRatesToTarget[cur] ?? 1);
        };

        const convertCurrency = (amount: number, fromCurr: string, toCurr: string): number => {
            const from = (fromCurr || 'USD').trim().toUpperCase();
            const to = (toCurr || 'USD').trim().toUpperCase();
            if (from === to) return amount;
            const fromRate = fxRatesToTarget[from] ?? 1;
            const toRate = fxRatesToTarget[to] ?? 1;
            return toRate > 0 ? (amount * fromRate) / toRate : amount;
        };

        const records: EquityGrantRecord[] = rows.map(toGrantRecord);
        const priceByGrantId: Record<string, number> = {};
        const effectivePriceByGrantId: Record<string, number> = {};
        for (const rec of records) {
            const rawSpot = priceBySymbol[rec.symbol] ?? 0;
            const quoteCur = priceCurrencyBySymbol[rec.symbol] ?? rec.currency;
            const normalizedSpot = rawSpot > 0 ? convertCurrency(rawSpot, quoteCur, rec.currency) : 0;
            priceByGrantId[rec.id] = normalizedSpot;
            effectivePriceByGrantId[rec.id] =
                overridePrice !== null && (!overrideSymbol || overrideSymbol === rec.symbol)
                    ? overridePrice
                    : normalizedSpot;
        }

        const grants = rows.map((row, idx) => {
            const rec = records[idx];
            const spot = effectivePriceByGrantId[rec.id] ?? 0;
            const summary = computeGrantSummary(rec, spot, overrideWithholdingPct);
            return {
                ...rec,
                createdAt: row.createdAt.toISOString(),
                updatedAt: row.updatedAt.toISOString(),
                owner: row.owner,
                account: row.account,
                summary,
                vestedValueDisplay: fxToTarget(summary.vestedValue, rec.currency),
                unvestedGrossValueDisplay: fxToTarget(summary.unvestedGrossValue, rec.currency),
                unvestedNetValueDisplay: fxToTarget(summary.unvestedNetValue, rec.currency),
            };
        });

        const waterfall = buildQuarterlyWaterfall(records, {
            priceBySymbol,
            priceByGrantId,
            fxToTarget,
            quarters: 8,
            overrideWithholdingPct,
            priceOverrideSymbol: overrideSymbol,
            overridePrice,
        });

        const next12MonthsNetValueDisplay = waterfall
            .slice(0, 4)
            .reduce((sum, q) => sum + q.rsuNetValue + q.esppGainValue + q.optionSpreadNetValue, 0);
        const next12MonthsTrancheCount = waterfall.slice(0, 4).reduce((sum, q) => sum + q.trancheCount, 0);

        const unvestedBySymbol = summarizeUnvestedEquityBySymbol(
            records,
            priceBySymbol,
            fxToTarget,
            effectivePriceByGrantId
        );

        return NextResponse.json({
            currency: targetCurrency,
            grants,
            waterfall,
            totals: {
                vestedValueDisplay: grants.reduce((s, g) => s + g.vestedValueDisplay, 0),
                unvestedGrossValueDisplay: grants.reduce((s, g) => s + g.unvestedGrossValueDisplay, 0),
                unvestedNetValueDisplay: grants.reduce((s, g) => s + g.unvestedNetValueDisplay, 0),
                next12MonthsNetValueDisplay,
                next12MonthsTrancheCount,
                grantCount: grants.length,
            },
            unvestedBySymbol,
            priceBySymbol,
            fxRatesToTarget,
        });
    } catch (error) {
        console.error('Error loading equity grants:', error);
        return NextResponse.json({ error: 'Failed to load equity grants.' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'equity-comp-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const ownerId = typeof body.ownerId === 'string' ? body.ownerId.trim() : '';
        if (!ownerId) {
            return NextResponse.json({ error: 'ownerId is required.' }, { status: 400 });
        }
        if (!assertOwnerAccess(ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const ownerExists = await prisma.owner.findUnique({ where: { id: ownerId }, select: { id: true } });
        if (!ownerExists) {
            return NextResponse.json({ error: 'Owner not found.' }, { status: 404 });
        }

        const accountId =
            typeof body.accountId === 'string' && body.accountId.trim().length > 0 ? body.accountId.trim() : null;
        if (accountId) {
            const account = await prisma.account.findUnique({
                where: { id: accountId },
                include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
            });
            if (!account) {
                return NextResponse.json({ error: 'Account not found.' }, { status: 404 });
            }
            if (!assertAccountAccess(account, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden: cannot attach grant to this account.' }, { status: 403 });
            }
        }

        const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
        if (!symbol || !SYMBOL_REGEX.test(symbol)) {
            return NextResponse.json({ error: 'Valid ticker symbol is required.' }, { status: 400 });
        }

        const grantTypeRaw = typeof body.grantType === 'string' ? body.grantType.trim().toUpperCase() : '';
        if (!(VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(grantTypeRaw)) {
            return NextResponse.json({ error: 'grantType must be RSU, ESPP, ISO, or NSO.' }, { status: 400 });
        }
        const grantType = grantTypeRaw as EquityGrantType;

        const maxNameLen = isDemoMode() ? DEMO_ENTITY_LIMITS.maxStringLength : 160;
        const grantName = typeof body.grantName === 'string' ? body.grantName.trim() : '';
        if (!grantName || grantName.length > maxNameLen) {
            return NextResponse.json(
                { error: `grantName is required and must be at most ${maxNameLen} characters.` },
                { status: 400 }
            );
        }

        const grantDateRaw = typeof body.grantDate === 'string' ? body.grantDate.trim() : '';
        const grantDate = new Date(/^\d{4}-\d{2}-\d{2}$/.test(grantDateRaw) ? `${grantDateRaw}T00:00:00.000Z` : grantDateRaw);
        if (!grantDateRaw || Number.isNaN(grantDate.getTime())) {
            return NextResponse.json({ error: 'Valid grantDate is required.' }, { status: 400 });
        }

        const totalShares = Number(body.totalShares);
        if (!Number.isFinite(totalShares) || totalShares <= 0) {
            return NextResponse.json({ error: 'totalShares must be a positive number.' }, { status: 400 });
        }

        const currency =
            typeof body.currency === 'string' && body.currency.trim()
                ? body.currency.trim().toUpperCase()
                : 'USD';
        if (!SUPPORTED_CURRENCY_CODES.has(currency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }

        const strikePrice =
            body.strikePrice !== undefined && body.strikePrice !== null && body.strikePrice !== ''
                ? Number(body.strikePrice)
                : null;
        if (strikePrice !== null && (!Number.isFinite(strikePrice) || strikePrice < 0)) {
            return NextResponse.json({ error: 'strikePrice must be a non-negative number.' }, { status: 400 });
        }

        const esppDiscountPct =
            body.esppDiscountPct !== undefined && body.esppDiscountPct !== null && body.esppDiscountPct !== ''
                ? Number(body.esppDiscountPct)
                : null;
        if (esppDiscountPct !== null && (!Number.isFinite(esppDiscountPct) || esppDiscountPct < 0 || esppDiscountPct > 100)) {
            return NextResponse.json({ error: 'esppDiscountPct must be between 0 and 100.' }, { status: 400 });
        }

        const offeringStartPrice =
            body.offeringStartPrice !== undefined && body.offeringStartPrice !== null && body.offeringStartPrice !== ''
                ? Number(body.offeringStartPrice)
                : null;
        if (offeringStartPrice !== null && (!Number.isFinite(offeringStartPrice) || offeringStartPrice <= 0)) {
            return NextResponse.json({ error: 'offeringStartPrice must be positive.' }, { status: 400 });
        }

        const defaultWithholding = grantType === 'RSU' ? 42 : grantType === 'NSO' ? 35 : 0;
        const withholdingTaxPct =
            body.withholdingTaxPct !== undefined && body.withholdingTaxPct !== null && body.withholdingTaxPct !== ''
                ? Number(body.withholdingTaxPct)
                : defaultWithholding;
        if (!Number.isFinite(withholdingTaxPct) || withholdingTaxPct < 0 || withholdingTaxPct > 100) {
            return NextResponse.json({ error: 'withholdingTaxPct must be between 0 and 100.' }, { status: 400 });
        }

        const notes =
            typeof body.notes === 'string' && body.notes.trim().length > 0 ? body.notes.trim().slice(0, 500) : null;

        let vestSchedule = sanitizeVestSchedule(body.vestSchedule);
        if (vestSchedule.length === 0) {
            const cfg =
                body.scheduleConfig && typeof body.scheduleConfig === 'object'
                    ? (body.scheduleConfig as Record<string, unknown>)
                    : {};
            const rawFreq = typeof cfg.frequency === 'string' ? cfg.frequency.trim().toUpperCase() : '';
            const frequency: VestFrequency = (VALID_VEST_FREQUENCIES as readonly string[]).includes(rawFreq)
                ? (rawFreq as VestFrequency)
                : grantType === 'ESPP'
                  ? 'ONCE'
                  : 'QUARTERLY';
            const totalMonths =
                cfg.totalMonths !== undefined && Number.isFinite(Number(cfg.totalMonths))
                    ? Math.max(1, Math.min(120, Math.round(Number(cfg.totalMonths))))
                    : grantType === 'ESPP'
                      ? 6
                      : 48;
            const cliffMonths =
                cfg.cliffMonths !== undefined && Number.isFinite(Number(cfg.cliffMonths))
                    ? Math.max(0, Math.min(totalMonths, Math.round(Number(cfg.cliffMonths))))
                    : grantType === 'ESPP'
                      ? 0
                      : 12;
            const cliffPct =
                cfg.cliffPct !== undefined && Number.isFinite(Number(cfg.cliffPct))
                    ? Math.max(0, Math.min(100, Number(cfg.cliffPct)))
                    : grantType === 'ESPP'
                      ? 0
                      : 25;

            vestSchedule = generateVestSchedule({
                grantDate,
                totalShares,
                cliffMonths,
                cliffPct,
                totalMonths,
                frequency,
                idPrefix: symbol.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'tr',
            });
        }

        const computedVested = vestSchedule
            .filter((t) => t.status === 'VESTED' || t.status === 'POSTED')
            .reduce((sum, t) => sum + t.shares, 0);
        const explicitVested =
            body.vestedShares !== undefined && body.vestedShares !== null && body.vestedShares !== ''
                ? Number(body.vestedShares)
                : null;
        if (explicitVested !== null && (!Number.isFinite(explicitVested) || explicitVested < 0)) {
            return NextResponse.json({ error: 'vestedShares must be non-negative.' }, { status: 400 });
        }
        const vestedShares = explicitVested !== null ? Math.min(totalShares, explicitVested) : computedVested;

        const EQUITY_WRITE_LOCK_ID = 30101;
        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${EQUITY_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.equityGrant.count();
                if (count >= DEMO_ENTITY_LIMITS.maxEquityGrants) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('equity grants', DEMO_ENTITY_LIMITS.maxEquityGrants),
                    };
                }
            }

            const row = await tx.equityGrant.create({
                data: {
                    ownerId,
                    accountId,
                    symbol,
                    grantType,
                    grantName,
                    grantDate,
                    totalShares,
                    vestedShares,
                    strikePrice,
                    esppDiscountPct,
                    offeringStartPrice,
                    withholdingTaxPct,
                    vestSchedule: JSON.parse(JSON.stringify(vestSchedule)),
                    currency,
                    notes,
                },
                include: {
                    owner: { select: { id: true, name: true, taxJurisdiction: true } },
                    account: { select: { id: true, name: true, type: true, currency: true } },
                },
            });
            return { ok: true as const, created: row };
        });

        if (!txResult.ok) return txResult.response;
        const created = txResult.created;

        return NextResponse.json(
            {
                ...toGrantRecord(created),
                createdAt: created.createdAt.toISOString(),
                updatedAt: created.updatedAt.toISOString(),
                owner: created.owner,
                account: created.account,
            },
            { status: 201 }
        );
    } catch (error) {
        console.error('Error creating equity grant:', error);
        return NextResponse.json({ error: 'Failed to create equity grant.' }, { status: 500 });
    }
}
