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
    VALID_OPTION_SIDES,
    VALID_OPTION_STATUSES,
    VALID_OPTION_TYPES,
    evaluateOptionContract,
    summarizeOptionsPortfolio,
    type OptionContractRecord,
    type OptionSide,
    type OptionStatus,
    type OptionType,
} from '@/lib/options-wheel';

export const dynamic = 'force-dynamic';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));
const SYMBOL_REGEX = /^[A-Z0-9._^-]{1,20}$/;
const OPTION_WRITE_LOCK_ID = 30103;

function toOptionRecord(row: {
    id: string;
    ownerId: string;
    accountId: string | null;
    underlyingSymbol: string;
    optionType: string;
    side: string;
    strikePrice: number;
    expiryDate: Date;
    contracts: number;
    multiplier: number;
    openPremium: number;
    openFees: number;
    closePremium: number | null;
    closeFees: number | null;
    status: string;
    openedAt: Date;
    closedAt: Date | null;
    linkedActivityId: string | null;
    rolledToId: string | null;
    currency: string;
    notes: string | null;
}): OptionContractRecord {
    const rawType = String(row.optionType || 'PUT').trim().toUpperCase();
    const optionType: OptionType = (VALID_OPTION_TYPES as readonly string[]).includes(rawType)
        ? (rawType as OptionType)
        : 'PUT';
    const rawSide = String(row.side || 'SHORT').trim().toUpperCase();
    const side: OptionSide = (VALID_OPTION_SIDES as readonly string[]).includes(rawSide)
        ? (rawSide as OptionSide)
        : 'SHORT';
    const rawStatus = String(row.status || 'OPEN').trim().toUpperCase();
    const status: OptionStatus = (VALID_OPTION_STATUSES as readonly string[]).includes(rawStatus)
        ? (rawStatus as OptionStatus)
        : 'OPEN';

    return {
        id: row.id,
        ownerId: row.ownerId,
        accountId: row.accountId,
        underlyingSymbol: row.underlyingSymbol.toUpperCase(),
        optionType,
        side,
        strikePrice: row.strikePrice,
        expiryDate: row.expiryDate.toISOString().slice(0, 10),
        contracts: row.contracts,
        multiplier: row.multiplier,
        openPremium: row.openPremium,
        openFees: row.openFees,
        closePremium: row.closePremium,
        closeFees: row.closeFees ?? 0,
        status,
        openedAt: row.openedAt.toISOString().slice(0, 10),
        closedAt: row.closedAt ? row.closedAt.toISOString().slice(0, 10) : null,
        linkedActivityId: row.linkedActivityId,
        rolledToId: row.rolledToId,
        currency: row.currency.toUpperCase(),
        notes: row.notes,
    };
}

function parseUtcDate(raw: unknown): Date | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'options-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawCurrency = searchParams.get('currency')?.trim().toUpperCase();
        const targetCurrency = rawCurrency || 'USD';
        if (!SUPPORTED_CURRENCY_CODES.has(targetCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }

        const ownerId = searchParams.get('ownerId')?.trim() || null;
        const statusFilter = searchParams.get('status')?.trim().toUpperCase() || 'ALL';
        if (statusFilter !== 'ALL' && statusFilter !== 'OPEN' && statusFilter !== 'CLOSED') {
            return NextResponse.json({ error: 'status must be ALL, OPEN, or CLOSED.' }, { status: 400 });
        }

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

        const rows = await prisma.optionContract.findMany({
            where,
            include: {
                owner: { select: { id: true, name: true, taxJurisdiction: true } },
                account: { select: { id: true, name: true, type: true, currency: true } },
            },
            orderBy: [{ expiryDate: 'asc' }, { underlyingSymbol: 'asc' }],
        });

        const uniqueSymbols = Array.from(
            new Set(rows.map((r) => r.underlyingSymbol.trim().toUpperCase()).filter(Boolean))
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
                    if (c.currency) priceCurrencyBySymbol[sym] = c.currency.toUpperCase();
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
                                if (md.currency) priceCurrencyBySymbol[sym] = md.currency.toUpperCase();
                            }
                        } catch {
                            // Keep missing spot price at 0
                        }
                    })
                );
            }
        }

        const allFxCurrencies = Array.from(
            new Set(
                [...rows.map((r) => r.currency.trim().toUpperCase()), ...Object.values(priceCurrencyBySymbol)].filter(
                    (c) => c && c !== targetCurrency
                )
            )
        );
        const fxRatesToTarget: Record<string, number> = { [targetCurrency]: 1 };
        const fxWarnings: string[] = [];

        await Promise.all(
            allFxCurrencies.map(async (cur) => {
                try {
                    const rate = await MarketDataService.getExchangeRate(cur, targetCurrency);
                    if (rate && rate > 0) {
                        fxRatesToTarget[cur] = rate;
                    } else {
                        fxWarnings.push(`${cur} -> ${targetCurrency}`);
                        fxRatesToTarget[cur] = 1;
                    }
                } catch {
                    fxWarnings.push(`${cur} -> ${targetCurrency}`);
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

        const asOfDate = new Date();
        const evaluatedAll = rows.map((row) => {
            const record = toOptionRecord(row);
            const rawSpot = priceBySymbol[record.underlyingSymbol] ?? 0;
            const quoteCur = priceCurrencyBySymbol[record.underlyingSymbol] ?? record.currency;
            const spotInContractCurrency = rawSpot > 0 ? convertCurrency(rawSpot, quoteCur, record.currency) : 0;
            const evaluation = evaluateOptionContract(record, spotInContractCurrency, asOfDate);

            return {
                row,
                record,
                evaluation,
                netCreditDisplay: fxToTarget(evaluation.netCreditNative, record.currency),
                realizedPnlDisplay: fxToTarget(evaluation.realizedPnlNative, record.currency),
                collateralDisplay: fxToTarget(evaluation.collateralNative, record.currency),
            };
        });

        const summary = summarizeOptionsPortfolio(evaluatedAll, asOfDate);

        const serializeItem = (item: (typeof evaluatedAll)[number]) => ({
            ...item.record,
            createdAt: item.row.createdAt.toISOString(),
            updatedAt: item.row.updatedAt.toISOString(),
            owner: item.row.owner,
            account: item.row.account,
            evaluation: item.evaluation,
            netCreditDisplay: item.netCreditDisplay,
            realizedPnlDisplay: item.realizedPnlDisplay,
            collateralDisplay: item.collateralDisplay,
        });

        const openContracts = evaluatedAll.filter((i) => i.record.status === 'OPEN').map(serializeItem);
        const closedContracts = evaluatedAll
            .filter((i) => i.record.status !== 'OPEN')
            .sort((a, b) => {
                const aDate = String(a.record.closedAt || a.record.expiryDate);
                const bDate = String(b.record.closedAt || b.record.expiryDate);
                return bDate.localeCompare(aDate);
            })
            .map(serializeItem);

        const contracts =
            statusFilter === 'OPEN'
                ? openContracts
                : statusFilter === 'CLOSED'
                  ? closedContracts
                  : [...openContracts, ...closedContracts];

        return NextResponse.json({
            currency: targetCurrency,
            status: statusFilter,
            contracts,
            openContracts,
            closedContracts,
            summary,
            priceBySymbol,
            fxRatesToTarget,
            fxWarnings,
        });
    } catch (error) {
        console.error('Error loading option contracts:', error);
        return NextResponse.json({ error: 'Failed to load option contracts.' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'options-write', 30, 60_000);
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
                return NextResponse.json({ error: 'Forbidden: cannot attach contract to this account.' }, { status: 403 });
            }
        }

        const underlyingSymbol =
            typeof body.underlyingSymbol === 'string' ? body.underlyingSymbol.trim().toUpperCase() : '';
        if (!underlyingSymbol || !SYMBOL_REGEX.test(underlyingSymbol)) {
            return NextResponse.json({ error: 'Valid underlyingSymbol is required.' }, { status: 400 });
        }

        const rawType = typeof body.optionType === 'string' ? body.optionType.trim().toUpperCase() : '';
        if (!(VALID_OPTION_TYPES as readonly string[]).includes(rawType)) {
            return NextResponse.json({ error: 'optionType must be CALL or PUT.' }, { status: 400 });
        }
        const optionType = rawType as OptionType;

        const rawSide = typeof body.side === 'string' ? body.side.trim().toUpperCase() : 'SHORT';
        if (!(VALID_OPTION_SIDES as readonly string[]).includes(rawSide)) {
            return NextResponse.json({ error: 'side must be SHORT or LONG.' }, { status: 400 });
        }
        const side = rawSide as OptionSide;

        const strikePrice = Number(body.strikePrice);
        if (!Number.isFinite(strikePrice) || strikePrice <= 0) {
            return NextResponse.json({ error: 'strikePrice must be positive.' }, { status: 400 });
        }

        const expiryDate = parseUtcDate(body.expiryDate);
        const openedAt = body.openedAt !== undefined && body.openedAt !== '' ? parseUtcDate(body.openedAt) : new Date();
        if (!expiryDate || !openedAt) {
            return NextResponse.json({ error: 'Valid expiryDate (and openedAt if supplied) are required.' }, { status: 400 });
        }

        const contracts = Number(body.contracts);
        if (!Number.isInteger(contracts) || contracts <= 0 || contracts > 10000) {
            return NextResponse.json({ error: 'contracts must be a positive integer.' }, { status: 400 });
        }

        const multiplier =
            body.multiplier !== undefined && body.multiplier !== null && body.multiplier !== ''
                ? Number(body.multiplier)
                : 100;
        if (!Number.isInteger(multiplier) || multiplier <= 0 || multiplier > 10000) {
            return NextResponse.json({ error: 'multiplier must be a positive integer.' }, { status: 400 });
        }

        const openPremium = Number(body.openPremium);
        if (!Number.isFinite(openPremium) || openPremium < 0) {
            return NextResponse.json({ error: 'openPremium must be non-negative.' }, { status: 400 });
        }

        const openFees =
            body.openFees !== undefined && body.openFees !== null && body.openFees !== ''
                ? Number(body.openFees)
                : 0;
        if (!Number.isFinite(openFees) || openFees < 0) {
            return NextResponse.json({ error: 'openFees must be non-negative.' }, { status: 400 });
        }

        const currency =
            typeof body.currency === 'string' && body.currency.trim()
                ? body.currency.trim().toUpperCase()
                : 'USD';
        if (!SUPPORTED_CURRENCY_CODES.has(currency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }

        const notes =
            typeof body.notes === 'string' && body.notes.trim().length > 0 ? body.notes.trim().slice(0, 500) : null;

        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${OPTION_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.optionContract.count();
                if (count >= DEMO_ENTITY_LIMITS.maxOptionContracts) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('option contracts', DEMO_ENTITY_LIMITS.maxOptionContracts),
                    };
                }
            }

            const row = await tx.optionContract.create({
                data: {
                    ownerId,
                    accountId,
                    underlyingSymbol,
                    optionType,
                    side,
                    strikePrice,
                    expiryDate,
                    contracts,
                    multiplier,
                    openPremium,
                    openFees,
                    closeFees: 0,
                    status: 'OPEN',
                    openedAt,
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
        const record = toOptionRecord(created);
        const evaluation = evaluateOptionContract(record, 0, new Date());

        return NextResponse.json(
            {
                ...record,
                createdAt: created.createdAt.toISOString(),
                updatedAt: created.updatedAt.toISOString(),
                owner: created.owner,
                account: created.account,
                evaluation,
            },
            { status: 201 }
        );
    } catch (error) {
        console.error('Error creating option contract:', error);
        return NextResponse.json({ error: 'Failed to create option contract.' }, { status: 500 });
    }
}
