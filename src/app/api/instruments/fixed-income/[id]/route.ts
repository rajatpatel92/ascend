import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { assertAccountAccess, assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';
import {
    VALID_COMPOUNDING_MODES,
    VALID_FIXED_INCOME_TYPES,
    evaluateFixedIncomeInstrument,
    type CompoundingMode,
    type FixedIncomeType,
} from '@/lib/fixed-income';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));

function parseUtcDateParam(raw: unknown): Date | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed);
    return Number.isNaN(d.getTime()) ? null : d;
}

export async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fixed-income-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        const existing = await prisma.fixedIncomeInstrument.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Fixed-income instrument not found.' }, { status: 404 });
        }
        if (!assertOwnerAccess(existing.ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const data: Record<string, unknown> = {};
        const maxLen = isDemoMode() ? DEMO_ENTITY_LIMITS.maxStringLength : 160;

        if (body.ownerId !== undefined) {
            const nextOwnerId = typeof body.ownerId === 'string' ? body.ownerId.trim() : '';
            if (!nextOwnerId) {
                return NextResponse.json({ error: 'ownerId cannot be empty.' }, { status: 400 });
            }
            if (!assertOwnerAccess(nextOwnerId, scope, 'WRITE')) {
                return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            }
            const ownerExists = await prisma.owner.findUnique({ where: { id: nextOwnerId }, select: { id: true } });
            if (!ownerExists) {
                return NextResponse.json({ error: 'Owner not found.' }, { status: 404 });
            }
            data.ownerId = nextOwnerId;
        }

        if (body.accountId !== undefined) {
            const nextAccountId =
                typeof body.accountId === 'string' && body.accountId.trim().length > 0
                    ? body.accountId.trim()
                    : null;
            if (nextAccountId) {
                const account = await prisma.account.findUnique({
                    where: { id: nextAccountId },
                    include: { ownerships: { select: { ownerId: true, ownershipPercent: true } } },
                });
                if (!account) {
                    return NextResponse.json({ error: 'Account not found.' }, { status: 404 });
                }
                if (!assertAccountAccess(account, scope, 'WRITE')) {
                    return NextResponse.json({ error: 'Forbidden: cannot attach instrument to this account.' }, { status: 403 });
                }
            }
            data.accountId = nextAccountId;
        }

        if (body.name !== undefined) {
            const nextName = typeof body.name === 'string' ? body.name.trim() : '';
            if (!nextName || nextName.length > maxLen) {
                return NextResponse.json({ error: `name must be non-empty and at most ${maxLen} characters.` }, { status: 400 });
            }
            data.name = nextName;
        }

        if (body.issuer !== undefined) {
            const nextIssuer = typeof body.issuer === 'string' ? body.issuer.trim() : '';
            if (!nextIssuer || nextIssuer.length > maxLen) {
                return NextResponse.json({ error: `issuer must be non-empty and at most ${maxLen} characters.` }, { status: 400 });
            }
            data.issuer = nextIssuer;
        }

        if (body.instrumentType !== undefined) {
            const nextType = typeof body.instrumentType === 'string' ? body.instrumentType.trim().toUpperCase() : '';
            if (!(VALID_FIXED_INCOME_TYPES as readonly string[]).includes(nextType)) {
                return NextResponse.json(
                    { error: 'instrumentType must be GIC, FD, TBILL, BOND, PPF, EPF, or SGB.' },
                    { status: 400 }
                );
            }
            data.instrumentType = nextType as FixedIncomeType;
        }

        if (body.compounding !== undefined) {
            const nextComp = typeof body.compounding === 'string' ? body.compounding.trim().toUpperCase() : '';
            if (!(VALID_COMPOUNDING_MODES as readonly string[]).includes(nextComp)) {
                return NextResponse.json(
                    { error: 'compounding must be ANNUAL, SEMI_ANNUAL, QUARTERLY, MONTHLY, SIMPLE, or AT_MATURITY.' },
                    { status: 400 }
                );
            }
            data.compounding = nextComp as CompoundingMode;
        }

        if (body.currency !== undefined) {
            const nextCur = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
            if (!SUPPORTED_CURRENCY_CODES.has(nextCur)) {
                return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
            }
            data.currency = nextCur;
        }

        if (body.principal !== undefined) {
            const n = Number(body.principal);
            if (!Number.isFinite(n) || n <= 0) {
                return NextResponse.json({ error: 'principal must be positive.' }, { status: 400 });
            }
            data.principal = n;
        }

        if (body.faceValue !== undefined) {
            if (body.faceValue === null || body.faceValue === '') {
                data.faceValue = null;
            } else {
                const n = Number(body.faceValue);
                if (!Number.isFinite(n) || n <= 0) {
                    return NextResponse.json({ error: 'faceValue must be positive.' }, { status: 400 });
                }
                data.faceValue = n;
            }
        }

        if (body.couponRate !== undefined) {
            const n = Number(body.couponRate);
            if (!Number.isFinite(n) || n < 0 || n > 100) {
                return NextResponse.json({ error: 'couponRate must be between 0 and 100.' }, { status: 400 });
            }
            data.couponRate = n;
        }

        const nextIssueDate = body.issueDate !== undefined ? parseUtcDateParam(body.issueDate) : existing.issueDate;
        const nextMaturityDate =
            body.maturityDate !== undefined ? parseUtcDateParam(body.maturityDate) : existing.maturityDate;
        if (!nextIssueDate || !nextMaturityDate) {
            return NextResponse.json({ error: 'Invalid issueDate or maturityDate.' }, { status: 400 });
        }
        if (nextMaturityDate.getTime() < nextIssueDate.getTime()) {
            return NextResponse.json({ error: 'maturityDate cannot be earlier than issueDate.' }, { status: 400 });
        }
        if (body.issueDate !== undefined) data.issueDate = nextIssueDate;
        if (body.maturityDate !== undefined) data.maturityDate = nextMaturityDate;

        if (body.taxTag !== undefined) {
            data.taxTag =
                typeof body.taxTag === 'string' && body.taxTag.trim().length > 0
                    ? body.taxTag.trim().slice(0, 60)
                    : null;
        }

        if (body.isActive !== undefined) {
            data.isActive = Boolean(body.isActive);
        }

        if (body.notes !== undefined) {
            data.notes =
                typeof body.notes === 'string' && body.notes.trim().length > 0
                    ? body.notes.trim().slice(0, 500)
                    : null;
        }

        const updated = await prisma.fixedIncomeInstrument.update({
            where: { id },
            data,
            include: {
                owner: { select: { id: true, name: true, taxJurisdiction: true } },
                account: { select: { id: true, name: true, type: true, currency: true } },
            },
        });

        const valuation = evaluateFixedIncomeInstrument(
            {
                id: updated.id,
                ownerId: updated.ownerId,
                accountId: updated.accountId,
                name: updated.name,
                instrumentType: updated.instrumentType as FixedIncomeType,
                issuer: updated.issuer,
                currency: updated.currency.toUpperCase(),
                principal: updated.principal,
                faceValue: updated.faceValue,
                couponRate: updated.couponRate,
                compounding: updated.compounding as CompoundingMode,
                issueDate: updated.issueDate.toISOString().slice(0, 10),
                maturityDate: updated.maturityDate.toISOString().slice(0, 10),
                taxTag: updated.taxTag,
                isActive: updated.isActive,
                notes: updated.notes,
                accountType: updated.account?.type ?? null,
            },
            new Date()
        );

        return NextResponse.json({
            ...updated,
            issueDate: updated.issueDate.toISOString().slice(0, 10),
            maturityDate: updated.maturityDate.toISOString().slice(0, 10),
            createdAt: updated.createdAt.toISOString(),
            updatedAt: updated.updatedAt.toISOString(),
            valuation,
        });
    } catch (error) {
        console.error('Error updating fixed-income instrument:', error);
        return NextResponse.json({ error: 'Failed to update fixed-income instrument.' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fixed-income-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.fixedIncomeInstrument.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Fixed-income instrument not found.' }, { status: 404 });
        }
        if (!assertOwnerAccess(existing.ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        await prisma.fixedIncomeInstrument.delete({ where: { id } });
        return NextResponse.json({ success: true, id });
    } catch (error) {
        console.error('Error deleting fixed-income instrument:', error);
        return NextResponse.json({ error: 'Failed to delete fixed-income instrument.' }, { status: 500 });
    }
}
