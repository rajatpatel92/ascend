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
    VALID_COMPOUNDING_MODES,
    VALID_FIXED_INCOME_REGIONS,
    VALID_FIXED_INCOME_TYPES,
    buildFixedIncomeLadder,
    evaluateFixedIncomeInstrument,
    summarizeFixedIncomePortfolio,
    type CompoundingMode,
    type FixedIncomeRecord,
    type FixedIncomeRegion,
    type FixedIncomeType,
    type LadderHorizonMonths,
} from '@/lib/fixed-income';

export const dynamic = 'force-dynamic';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));
const FIXED_INCOME_WRITE_LOCK_ID = 30102;

function toFixedIncomeRecord(row: {
    id: string;
    ownerId: string;
    accountId: string | null;
    name: string;
    instrumentType: string;
    issuer: string;
    currency: string;
    principal: number;
    faceValue: number | null;
    couponRate: number;
    compounding: string;
    issueDate: Date;
    maturityDate: Date;
    taxTag: string | null;
    isActive: boolean;
    notes: string | null;
    account?: { type: string } | null;
}): FixedIncomeRecord {
    const rawType = String(row.instrumentType || 'GIC').trim().toUpperCase();
    const instrumentType: FixedIncomeType = (VALID_FIXED_INCOME_TYPES as readonly string[]).includes(rawType)
        ? (rawType as FixedIncomeType)
        : 'GIC';
    const rawComp = String(row.compounding || 'ANNUAL').trim().toUpperCase();
    const compounding: CompoundingMode = (VALID_COMPOUNDING_MODES as readonly string[]).includes(rawComp)
        ? (rawComp as CompoundingMode)
        : 'ANNUAL';
    return {
        id: row.id,
        ownerId: row.ownerId,
        accountId: row.accountId,
        name: row.name,
        instrumentType,
        issuer: row.issuer,
        currency: row.currency.toUpperCase(),
        principal: row.principal,
        faceValue: row.faceValue,
        couponRate: row.couponRate,
        compounding,
        issueDate: row.issueDate.toISOString().slice(0, 10),
        maturityDate: row.maturityDate.toISOString().slice(0, 10),
        taxTag: row.taxTag,
        isActive: row.isActive,
        notes: row.notes,
        accountType: row.account?.type ?? null,
    };
}

function parseUtcDateParam(raw: unknown): Date | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fixed-income-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const rawCurrency = searchParams.get('currency')?.trim().toUpperCase();
        const targetCurrency = rawCurrency || 'CAD';
        if (!SUPPORTED_CURRENCY_CODES.has(targetCurrency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }

        const ownerId = searchParams.get('ownerId')?.trim() || null;
        const rawType = searchParams.get('instrumentType')?.trim().toUpperCase() || null;
        if (rawType && !(VALID_FIXED_INCOME_TYPES as readonly string[]).includes(rawType)) {
            return NextResponse.json({ error: 'Invalid instrumentType filter.' }, { status: 400 });
        }

        const rawRegion = searchParams.get('region')?.trim().toUpperCase() || 'ALL';
        if (!(VALID_FIXED_INCOME_REGIONS as readonly string[]).includes(rawRegion)) {
            return NextResponse.json({ error: 'region must be ALL, CA, US, or IN.' }, { status: 400 });
        }
        const regionFilter = rawRegion as FixedIncomeRegion;

        const rawHorizon = Number(searchParams.get('horizonMonths') || 12);
        const horizonMonths: LadderHorizonMonths = rawHorizon === 24 ? 24 : rawHorizon === 60 ? 60 : 12;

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

        if (rawType) {
            where.instrumentType = rawType;
        }

        const rows = await prisma.fixedIncomeInstrument.findMany({
            where,
            include: {
                owner: { select: { id: true, name: true, taxJurisdiction: true } },
                account: { select: { id: true, name: true, type: true, currency: true } },
            },
            orderBy: [{ maturityDate: 'asc' }, { name: 'asc' }],
        });

        const uniqueCurrencies = Array.from(
            new Set(rows.map((r) => r.currency.trim().toUpperCase()).filter((c) => c && c !== targetCurrency))
        );
        const fxRatesToTarget: Record<string, number> = { [targetCurrency]: 1 };
        const fxWarnings: string[] = [];

        await Promise.all(
            uniqueCurrencies.map(async (cur) => {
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
            const cur = (currency || 'CAD').trim().toUpperCase();
            if (cur === targetCurrency) return amount;
            return amount * (fxRatesToTarget[cur] ?? 1);
        };

        const asOfDate = new Date();
        const evaluatedAll = rows.map((row) => {
            const record = toFixedIncomeRecord(row);
            const valuation = evaluateFixedIncomeInstrument(record, asOfDate);
            return {
                row,
                record,
                valuation,
                principalDisplay: fxToTarget(record.principal, record.currency),
                accruedDisplay: fxToTarget(valuation.accruedInterestNative, record.currency),
                cleanValueDisplay: fxToTarget(valuation.cleanValueNative, record.currency),
                maturityValueDisplay: fxToTarget(valuation.maturityValueNative, record.currency),
                annualInterestDisplay: fxToTarget(valuation.annualInterestNative, record.currency),
            };
        });

        const filtered =
            regionFilter === 'ALL'
                ? evaluatedAll
                : evaluatedAll.filter((item) => item.valuation.region === regionFilter);

        const instruments = filtered.map((item) => ({
            ...item.record,
            createdAt: item.row.createdAt.toISOString(),
            updatedAt: item.row.updatedAt.toISOString(),
            owner: item.row.owner,
            account: item.row.account,
            valuation: item.valuation,
            principalDisplay: item.principalDisplay,
            accruedDisplay: item.accruedDisplay,
            cleanValueDisplay: item.cleanValueDisplay,
            maturityValueDisplay: item.maturityValueDisplay,
            annualInterestDisplay: item.annualInterestDisplay,
        }));

        const summary = summarizeFixedIncomePortfolio(filtered);
        const ladder = buildFixedIncomeLadder(
            filtered.map((item) => item.record),
            { horizonMonths, asOfDate, fxToTarget }
        );

        return NextResponse.json({
            currency: targetCurrency,
            region: regionFilter,
            horizonMonths,
            instruments,
            summary,
            ladder,
            fxRatesToTarget,
            fxWarnings,
        });
    } catch (error) {
        console.error('Error loading fixed-income instruments:', error);
        return NextResponse.json({ error: 'Failed to load fixed-income instruments.' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fixed-income-write', 30, 60_000);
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
                return NextResponse.json({ error: 'Forbidden: cannot attach instrument to this account.' }, { status: 403 });
            }
        }

        const maxLen = isDemoMode() ? DEMO_ENTITY_LIMITS.maxStringLength : 160;
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > maxLen) {
            return NextResponse.json({ error: `name is required and must be at most ${maxLen} characters.` }, { status: 400 });
        }

        const issuer = typeof body.issuer === 'string' ? body.issuer.trim() : '';
        if (!issuer || issuer.length > maxLen) {
            return NextResponse.json({ error: `issuer is required and must be at most ${maxLen} characters.` }, { status: 400 });
        }

        const rawType = typeof body.instrumentType === 'string' ? body.instrumentType.trim().toUpperCase() : '';
        if (!(VALID_FIXED_INCOME_TYPES as readonly string[]).includes(rawType)) {
            return NextResponse.json(
                { error: 'instrumentType must be GIC, FD, TBILL, BOND, PPF, EPF, or SGB.' },
                { status: 400 }
            );
        }
        const instrumentType = rawType as FixedIncomeType;

        const rawComp =
            typeof body.compounding === 'string' && body.compounding.trim()
                ? body.compounding.trim().toUpperCase()
                : instrumentType === 'BOND' || instrumentType === 'SGB'
                  ? 'SEMI_ANNUAL'
                  : instrumentType === 'TBILL'
                    ? 'AT_MATURITY'
                    : 'ANNUAL';
        if (!(VALID_COMPOUNDING_MODES as readonly string[]).includes(rawComp)) {
            return NextResponse.json(
                { error: 'compounding must be ANNUAL, SEMI_ANNUAL, QUARTERLY, MONTHLY, SIMPLE, or AT_MATURITY.' },
                { status: 400 }
            );
        }
        const compounding = rawComp as CompoundingMode;

        const currency =
            typeof body.currency === 'string' && body.currency.trim()
                ? body.currency.trim().toUpperCase()
                : instrumentType === 'GIC'
                  ? 'CAD'
                  : instrumentType === 'TBILL'
                    ? 'USD'
                    : instrumentType === 'FD' || instrumentType === 'PPF' || instrumentType === 'EPF' || instrumentType === 'SGB'
                      ? 'INR'
                      : 'CAD';
        if (!SUPPORTED_CURRENCY_CODES.has(currency)) {
            return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
        }

        const principal = Number(body.principal);
        if (!Number.isFinite(principal) || principal <= 0) {
            return NextResponse.json({ error: 'principal must be a positive number.' }, { status: 400 });
        }

        const faceValue =
            body.faceValue !== undefined && body.faceValue !== null && body.faceValue !== ''
                ? Number(body.faceValue)
                : null;
        if (faceValue !== null && (!Number.isFinite(faceValue) || faceValue <= 0)) {
            return NextResponse.json({ error: 'faceValue must be a positive number.' }, { status: 400 });
        }

        const couponRate =
            body.couponRate !== undefined && body.couponRate !== null && body.couponRate !== ''
                ? Number(body.couponRate)
                : 0;
        if (!Number.isFinite(couponRate) || couponRate < 0 || couponRate > 100) {
            return NextResponse.json({ error: 'couponRate must be between 0 and 100.' }, { status: 400 });
        }

        const issueDate = parseUtcDateParam(body.issueDate);
        const maturityDate = parseUtcDateParam(body.maturityDate);
        if (!issueDate || !maturityDate) {
            return NextResponse.json({ error: 'Valid issueDate and maturityDate are required.' }, { status: 400 });
        }
        if (maturityDate.getTime() < issueDate.getTime()) {
            return NextResponse.json({ error: 'maturityDate cannot be earlier than issueDate.' }, { status: 400 });
        }

        const taxTag =
            typeof body.taxTag === 'string' && body.taxTag.trim().length > 0
                ? body.taxTag.trim().slice(0, 60)
                : null;
        const isActive = body.isActive !== false;
        const notes =
            typeof body.notes === 'string' && body.notes.trim().length > 0 ? body.notes.trim().slice(0, 500) : null;

        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FIXED_INCOME_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.fixedIncomeInstrument.count();
                if (count >= DEMO_ENTITY_LIMITS.maxFixedIncomeInstruments) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse(
                            'fixed-income instruments',
                            DEMO_ENTITY_LIMITS.maxFixedIncomeInstruments
                        ),
                    };
                }
            }

            const row = await tx.fixedIncomeInstrument.create({
                data: {
                    ownerId,
                    accountId,
                    name,
                    instrumentType,
                    issuer,
                    currency,
                    principal,
                    faceValue,
                    couponRate,
                    compounding,
                    issueDate,
                    maturityDate,
                    taxTag,
                    isActive,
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
        const record = toFixedIncomeRecord(created);
        const valuation = evaluateFixedIncomeInstrument(record, new Date());

        return NextResponse.json(
            {
                ...record,
                createdAt: created.createdAt.toISOString(),
                updatedAt: created.updatedAt.toISOString(),
                owner: created.owner,
                account: created.account,
                valuation,
            },
            { status: 201 }
        );
    } catch (error) {
        console.error('Error creating fixed-income instrument:', error);
        return NextResponse.json({ error: 'Failed to create fixed-income instrument.' }, { status: 500 });
    }
}
