import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import {
    assertAccountAccess,
    assertOwnerAccess,
    buildAccountOwnerWhere,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import { VALID_COST_BASIS_METHODS } from '@/lib/tax-lots';
import { parseStrictActivityDate } from '@/lib/symbol-holdings';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

function validateCashAnchorBalances(raw: unknown): { ok: true; value: Record<string, number> | null } | { ok: false; error: string } {
    if (raw === undefined) return { ok: true, value: null };
    if (raw === null) return { ok: true, value: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: 'cashAnchorBalances must be an object mapping currency code to balance.' };
    }
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const code = k.trim().toUpperCase();
        const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.trim()) : NaN;
        if (!/^[A-Z]{3}$/.test(code) || !Number.isFinite(num) || Math.abs(num) > 1e12) {
            return { ok: false, error: `Invalid cash anchor entry for '${k}'.` };
        }
        out[code] = num;
    }
    return { ok: true, value: Object.keys(out).length > 0 ? out : null };
}

function validateAccountOwners(
    raw: unknown
): { ok: true; owners: Array<{ ownerId: string; ownershipPercent: number }> } | { ok: false; error: string } {
    if (!Array.isArray(raw) || raw.length === 0) {
        return { ok: false, error: 'owners must be a non-empty array when provided.' };
    }
    if (raw.length > 10) {
        return { ok: false, error: 'At most 10 beneficial owners may be linked to one account.' };
    }
    const seen = new Set<string>();
    const out: Array<{ ownerId: string; ownershipPercent: number }> = [];
    let sum = 0;
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') {
            return { ok: false, error: 'Invalid owner split entry.' };
        }
        const ownerId = typeof (entry as { ownerId?: unknown }).ownerId === 'string'
            ? (entry as { ownerId: string }).ownerId.trim()
            : '';
        const pct = Number((entry as { ownershipPercent?: unknown }).ownershipPercent);
        if (!ownerId || seen.has(ownerId) || !Number.isFinite(pct) || pct <= 0 || pct > 100) {
            return { ok: false, error: 'Each owner split requires a unique ownerId and percentage in (0, 100].' };
        }
        seen.add(ownerId);
        sum += pct;
        out.push({ ownerId, ownershipPercent: pct });
    }
    if (Math.abs(sum - 100) > 0.01) {
        return { ok: false, error: `Ownership percentages must sum to 100% (got ${sum.toFixed(2)}%).` };
    }
    return { ok: true, owners: out };
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const { searchParams } = new URL(request.url);
    const platformId = searchParams.get('platformId');
    const includeInactive = searchParams.get('includeInactive') === 'true';

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const ownerWhere = buildAccountOwnerWhere(scope);
        const where: Prisma.AccountWhereInput = {
            ...(ownerWhere ? (ownerWhere as Prisma.AccountWhereInput) : {}),
        };
        if (platformId) where.platformId = platformId;
        if (!includeInactive) where.isActive = true;

        const accounts = await prisma.account.findMany({
            where,
            include: {
                platform: true,
                ownerships: {
                    include: {
                        owner: {
                            select: {
                                id: true,
                                name: true,
                                slug: true,
                                color: true,
                                costBasisMethod: true,
                                taxJurisdiction: true,
                            },
                        },
                    },
                },
            },
            orderBy: { name: 'asc' }
        });

        const visibleAccounts = scope.unrestricted
            ? accounts
            : accounts
                  .filter((acc) => assertAccountAccess(acc, scope, 'READ'))
                  .map((acc) => ({
                      ...acc,
                      ownerships: (acc.ownerships || []).map((o) =>
                          scope.allowedOwnerIds?.has(o.ownerId)
                              ? o
                              : {
                                    ...o,
                                    owner: o.owner
                                        ? { id: o.owner.id, name: o.owner.name, color: o.owner.color }
                                        : o.owner,
                                }
                      ),
                  }));
        return NextResponse.json(visibleAccounts);
    } catch (error) {
        console.error('Error fetching accounts:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'accounts-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            displayName?: unknown;
            type?: unknown;
            platformId?: unknown;
            currency?: unknown;
            cashTrackingMode?: unknown;
            cashAnchorDate?: unknown;
            cashAnchorBalances?: unknown;
            costBasisMethodOverride?: unknown;
            owners?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const cleanName = typeof body.name === 'string' ? body.name.trim() : '';
        const cleanType = typeof body.type === 'string' ? body.type.trim() : '';
        const cleanPlatformId = typeof body.platformId === 'string' ? body.platformId.trim() : '';

        if (!cleanName || !cleanType || !cleanPlatformId) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        const currencyCode = body.currency === undefined || body.currency === null || body.currency === ''
            ? 'USD'
            : typeof body.currency === 'string'
              ? body.currency.trim().toUpperCase()
              : '';
        if (!/^[A-Z]{3}$/.test(currencyCode)) {
            return NextResponse.json({ error: 'Currency must be a valid 3-letter ISO code.' }, { status: 400 });
        }

        const displayName =
            typeof body.displayName === 'string' && body.displayName.trim()
                ? body.displayName.trim().slice(0, 120)
                : null;
        const cashTrackingMode =
            body.cashTrackingMode === 'CASH_TRACKED' ? 'CASH_TRACKED' : 'HOLDINGS_ONLY';
        if (
            body.cashTrackingMode !== undefined &&
            body.cashTrackingMode !== 'HOLDINGS_ONLY' &&
            body.cashTrackingMode !== 'CASH_TRACKED'
        ) {
            return NextResponse.json({ error: 'cashTrackingMode must be HOLDINGS_ONLY or CASH_TRACKED.' }, { status: 400 });
        }

        let cashAnchorDate: Date | null = null;
        if (body.cashAnchorDate !== undefined && body.cashAnchorDate !== null && body.cashAnchorDate !== '') {
            cashAnchorDate = parseStrictActivityDate(body.cashAnchorDate);
            if (!cashAnchorDate) {
                return NextResponse.json({ error: 'Invalid cashAnchorDate.' }, { status: 400 });
            }
        }
        const anchorCheck = validateCashAnchorBalances(body.cashAnchorBalances);
        if (!anchorCheck.ok) {
            return NextResponse.json({ error: anchorCheck.error }, { status: 400 });
        }

        let costBasisMethodOverride: string | null = null;
        if (
            body.costBasisMethodOverride !== undefined &&
            body.costBasisMethodOverride !== null &&
            body.costBasisMethodOverride !== ''
        ) {
            const upper = String(body.costBasisMethodOverride).trim().toUpperCase();
            if (!(VALID_COST_BASIS_METHODS as readonly string[]).includes(upper)) {
                return NextResponse.json({ error: 'Invalid costBasisMethodOverride.' }, { status: 400 });
            }
            costBasisMethodOverride = upper;
        }

        let ownerSplits: Array<{ ownerId: string; ownershipPercent: number }> = [];
        if (body.owners !== undefined && body.owners !== null) {
            const ownerCheck = validateAccountOwners(body.owners);
            if (!ownerCheck.ok) {
                return NextResponse.json({ error: ownerCheck.error }, { status: 400 });
            }
            ownerSplits = ownerCheck.owners;
            if (!scope.unrestricted && !ownerSplits.every((o) => assertOwnerAccess(o.ownerId, scope, 'WRITE'))) {
                return NextResponse.json({ error: 'Forbidden: cannot assign owners outside your manage scope.' }, { status: 403 });
            }
        } else if (!scope.unrestricted) {
            return NextResponse.json({ error: 'Restricted users must explicitly specify permitted owners.' }, { status: 403 });
        }

        if (
            isDemoMode() &&
            (!validateMaxStringLength(cleanName) ||
                !validateMaxStringLength(cleanType) ||
                !validateMaxStringLength(currencyCode, 16))
        ) {
            return NextResponse.json(
                { error: `Account fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72839108)`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const accountCount = await tx.account.count();
                if (accountCount >= DEMO_ENTITY_LIMITS.maxAccounts) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('accounts', DEMO_ENTITY_LIMITS.maxAccounts),
                    };
                }
            }

            const platform = await tx.platform.findUnique({ where: { id: cleanPlatformId }, select: { id: true } });
            if (!platform) {
                return { ok: false as const, response: NextResponse.json({ error: 'Selected platform does not exist.' }, { status: 400 }) };
            }

            if (ownerSplits.length > 0) {
                const existingOwners = await tx.owner.findMany({
                    where: { id: { in: ownerSplits.map((o) => o.ownerId) } },
                    select: { id: true },
                });
                if (existingOwners.length !== ownerSplits.length) {
                    return { ok: false as const, response: NextResponse.json({ error: 'One or more specified owners do not exist.' }, { status: 400 }) };
                }
            }

            const account = await tx.account.create({
                data: {
                    name: cleanName,
                    displayName,
                    type: cleanType,
                    platformId: cleanPlatformId,
                    currency: currencyCode,
                    cashTrackingMode,
                    cashAnchorDate,
                    cashAnchorBalances: anchorCheck.value === null ? Prisma.DbNull : (anchorCheck.value as Prisma.InputJsonValue),
                    costBasisMethodOverride,
                    ...(ownerSplits.length > 0
                        ? {
                              ownerships: {
                                  create: ownerSplits.map((o) => ({
                                      ownerId: o.ownerId,
                                      ownershipPercent: o.ownershipPercent,
                                  })),
                              },
                          }
                        : {}),
                },
                include: {
                    platform: true,
                    ownerships: { include: { owner: { select: { id: true, name: true, slug: true, color: true, costBasisMethod: true, taxJurisdiction: true } } } },
                },
            });
            return { ok: true as const, account };
        });

        if (!txResult.ok) return txResult.response;

        invalidatePortfolioMutationCaches();

        return NextResponse.json(txResult.account);
    } catch (error) {
        console.error('Error creating account:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
