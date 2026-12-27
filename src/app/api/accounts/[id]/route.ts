import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import {
    assertAccountAccess,
    assertOwnerAccess,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import { VALID_COST_BASIS_METHODS } from '@/lib/tax-lots';
import { parseStrictActivityDate } from '@/lib/symbol-holdings';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

function validateCashAnchorBalances(raw: unknown): { ok: true; provided: boolean; value: Record<string, number> | null } | { ok: false; error: string } {
    if (raw === undefined) return { ok: true, provided: false, value: null };
    if (raw === null) return { ok: true, provided: true, value: null };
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
    return { ok: true, provided: true, value: Object.keys(out).length > 0 ? out : null };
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

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'accounts-write', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.account.findUnique({
            where: { id },
            include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
        });
        if (!existing) {
            return NextResponse.json({ error: 'Account not found' }, { status: 404 });
        }
        if (!assertAccountAccess(existing, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            displayName?: unknown;
            type?: unknown;
            platformId?: unknown;
            currency?: unknown;
            isActive?: unknown;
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

        let cleanCurrency: string | undefined;
        if (body.currency !== undefined && body.currency !== null && body.currency !== '') {
            if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency.trim().toUpperCase())) {
                return NextResponse.json({ error: 'Currency must be a valid 3-letter ISO code.' }, { status: 400 });
            }
            cleanCurrency = body.currency.trim().toUpperCase();
        }

        if (
            isDemoMode() &&
            (!validateMaxStringLength(cleanName) ||
                !validateMaxStringLength(cleanType) ||
                !validateMaxStringLength(cleanCurrency, 16))
        ) {
            return NextResponse.json(
                { error: `Account fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        const updateData: Prisma.AccountUpdateInput = {
            name: cleanName,
            type: cleanType,
            platform: { connect: { id: cleanPlatformId } },
            currency: cleanCurrency,
            isActive: body.isActive !== undefined ? Boolean(body.isActive) : undefined,
        };

        if (body.displayName !== undefined) {
            updateData.displayName =
                typeof body.displayName === 'string' && body.displayName.trim()
                    ? body.displayName.trim().slice(0, 120)
                    : null;
        }
        if (body.cashTrackingMode !== undefined) {
            if (body.cashTrackingMode !== 'HOLDINGS_ONLY' && body.cashTrackingMode !== 'CASH_TRACKED') {
                return NextResponse.json({ error: 'cashTrackingMode must be HOLDINGS_ONLY or CASH_TRACKED.' }, { status: 400 });
            }
            updateData.cashTrackingMode = body.cashTrackingMode;
        }
        if (body.cashAnchorDate !== undefined) {
            if (body.cashAnchorDate === null || body.cashAnchorDate === '') {
                updateData.cashAnchorDate = null;
            } else {
                const parsed = parseStrictActivityDate(body.cashAnchorDate);
                if (!parsed) return NextResponse.json({ error: 'Invalid cashAnchorDate.' }, { status: 400 });
                updateData.cashAnchorDate = parsed;
            }
        }
        const anchorCheck = validateCashAnchorBalances(body.cashAnchorBalances);
        if (!anchorCheck.ok) {
            return NextResponse.json({ error: anchorCheck.error }, { status: 400 });
        }
        if (anchorCheck.provided) {
            updateData.cashAnchorBalances =
                anchorCheck.value === null ? Prisma.DbNull : (anchorCheck.value as Prisma.InputJsonValue);
        }
        if (body.costBasisMethodOverride !== undefined) {
            if (body.costBasisMethodOverride === null || body.costBasisMethodOverride === '') {
                updateData.costBasisMethodOverride = null;
            } else {
                const upper = String(body.costBasisMethodOverride).trim().toUpperCase();
                if (!(VALID_COST_BASIS_METHODS as readonly string[]).includes(upper)) {
                    return NextResponse.json({ error: 'Invalid costBasisMethodOverride.' }, { status: 400 });
                }
                updateData.costBasisMethodOverride = upper;
            }
        }

        let ownerSplits: Array<{ ownerId: string; ownershipPercent: number }> | null = null;
        if (body.owners !== undefined) {
            if (Array.isArray(body.owners) && body.owners.length === 0) {
                if (!scope.unrestricted) {
                    return NextResponse.json({ error: 'Forbidden: restricted users cannot remove all owners from an account.' }, { status: 403 });
                }
                ownerSplits = [];
            } else {
                const ownerCheck = validateAccountOwners(body.owners);
                if (!ownerCheck.ok) {
                    return NextResponse.json({ error: ownerCheck.error }, { status: 400 });
                }
                ownerSplits = ownerCheck.owners;
                if (!scope.unrestricted && !ownerSplits.every((o) => assertOwnerAccess(o.ownerId, scope, 'WRITE'))) {
                    return NextResponse.json({ error: 'Forbidden: cannot assign owners outside your manage scope.' }, { status: 403 });
                }
            }
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const txScope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            const txExisting = await tx.account.findUnique({
                where: { id },
                include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
            });
            if (!txExisting) {
                return { ok: false as const, status: 404, error: 'Account not found' };
            }
            if (!assertAccountAccess(txExisting, txScope, 'WRITE')) {
                return { ok: false as const, status: 403, error: 'Forbidden' };
            }

            const platform = await tx.platform.findUnique({ where: { id: cleanPlatformId }, select: { id: true } });
            if (!platform) {
                return { ok: false as const, status: 400, error: 'Selected platform does not exist.' };
            }

            if (ownerSplits !== null) {
                if (ownerSplits.length > 0) {
                    const existingOwners = await tx.owner.findMany({
                        where: { id: { in: ownerSplits.map((o) => o.ownerId) } },
                        select: { id: true },
                    });
                    if (existingOwners.length !== ownerSplits.length) {
                        return { ok: false as const, status: 400, error: 'One or more specified owners do not exist.' };
                    }
                }
                await tx.accountOwnership.deleteMany({ where: { accountId: id } });
                if (ownerSplits.length > 0) {
                    await tx.accountOwnership.createMany({
                        data: ownerSplits.map((o) => ({
                            accountId: id,
                            ownerId: o.ownerId,
                            ownershipPercent: o.ownershipPercent,
                        })),
                    });
                }
            }
            const account = await tx.account.update({
                where: { id },
                data: updateData,
                include: {
                    platform: true,
                    ownerships: { include: { owner: { select: { id: true, name: true, slug: true, color: true, costBasisMethod: true, taxJurisdiction: true } } } },
                },
            });
            return { ok: true as const, account };
        });

        if (!txResult.ok) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        invalidatePortfolioMutationCaches();

        return NextResponse.json(txResult.account);
    } catch (error) {
        console.error('Error updating account:', error);
        return NextResponse.json({ error: 'Failed to update account' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'accounts-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;

        // Disable any IBKR Flex auto-sync configs referencing this account before deleting (Phase 1 LOW finding)
        const txResult = await prisma.$transaction(async (tx) => {
            const scope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            const account = await tx.account.findUnique({
                where: { id },
                include: {
                    activities: { select: { id: true }, take: 1 },
                    ownerships: { select: { ownerId: true, ownershipPercent: true } },
                }
            });

            if (!account) {
                return { ok: false as const, status: 404, error: 'Account not found' };
            }
            if (!assertAccountAccess(account, scope, 'WRITE')) {
                return { ok: false as const, status: 403, error: 'Forbidden' };
            }
            if (account.activities.length > 0) {
                return { ok: false as const, status: 400, error: 'Cannot delete account with associated activities' };
            }

            await tx.ibkrFlexConfig.updateMany({
                where: { accountId: id },
                data: { autoSyncEnabled: false, accountId: null },
            });
            await tx.account.delete({ where: { id } });
            return { ok: true as const };
        });

        if (!txResult.ok) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        invalidatePortfolioMutationCaches();

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error deleting account:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
