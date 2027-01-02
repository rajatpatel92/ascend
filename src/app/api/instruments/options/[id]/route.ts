import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { assertAccountAccess, assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    readDemoBoundedJson,
} from '@/lib/demo-mode';
import {
    VALID_OPTION_SIDES,
    VALID_OPTION_TYPES,
    type OptionSide,
    type OptionType,
} from '@/lib/options-wheel';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));
const SYMBOL_REGEX = /^[A-Z0-9._^-]{1,20}$/;

function parseUtcDate(raw: unknown): Date | null {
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

    const rateLimited = checkDemoRateLimit(request, 'options-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.optionContract.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Option contract not found.' }, { status: 404 });
        }
        if (!assertOwnerAccess(existing.ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (existing.status === 'ASSIGNED' && body.status !== undefined && body.status !== 'ASSIGNED') {
            return NextResponse.json(
                { error: 'Assigned option contracts are linked to ledger activities and cannot be reopened.' },
                { status: 400 }
            );
        }

        const data: Record<string, unknown> = {};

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
                    return NextResponse.json({ error: 'Forbidden: cannot attach contract to this account.' }, { status: 403 });
                }
            }
            data.accountId = nextAccountId;
        }

        if (body.underlyingSymbol !== undefined) {
            const sym = typeof body.underlyingSymbol === 'string' ? body.underlyingSymbol.trim().toUpperCase() : '';
            if (!sym || !SYMBOL_REGEX.test(sym)) {
                return NextResponse.json({ error: 'Valid underlyingSymbol is required.' }, { status: 400 });
            }
            data.underlyingSymbol = sym;
        }

        if (body.optionType !== undefined) {
            const t = typeof body.optionType === 'string' ? body.optionType.trim().toUpperCase() : '';
            if (!(VALID_OPTION_TYPES as readonly string[]).includes(t)) {
                return NextResponse.json({ error: 'optionType must be CALL or PUT.' }, { status: 400 });
            }
            data.optionType = t as OptionType;
        }

        if (body.side !== undefined) {
            const s = typeof body.side === 'string' ? body.side.trim().toUpperCase() : '';
            if (!(VALID_OPTION_SIDES as readonly string[]).includes(s)) {
                return NextResponse.json({ error: 'side must be SHORT or LONG.' }, { status: 400 });
            }
            data.side = s as OptionSide;
        }

        if (body.strikePrice !== undefined) {
            const n = Number(body.strikePrice);
            if (!Number.isFinite(n) || n <= 0) {
                return NextResponse.json({ error: 'strikePrice must be positive.' }, { status: 400 });
            }
            data.strikePrice = n;
        }

        if (body.expiryDate !== undefined) {
            const d = parseUtcDate(body.expiryDate);
            if (!d) return NextResponse.json({ error: 'Invalid expiryDate.' }, { status: 400 });
            data.expiryDate = d;
        }

        if (body.openedAt !== undefined) {
            const d = parseUtcDate(body.openedAt);
            if (!d) return NextResponse.json({ error: 'Invalid openedAt.' }, { status: 400 });
            data.openedAt = d;
        }

        if (body.contracts !== undefined) {
            const n = Number(body.contracts);
            if (!Number.isInteger(n) || n <= 0 || n > 10000) {
                return NextResponse.json({ error: 'contracts must be a positive integer.' }, { status: 400 });
            }
            data.contracts = n;
        }

        if (body.multiplier !== undefined) {
            const n = Number(body.multiplier);
            if (!Number.isInteger(n) || n <= 0 || n > 10000) {
                return NextResponse.json({ error: 'multiplier must be a positive integer.' }, { status: 400 });
            }
            data.multiplier = n;
        }

        if (body.openPremium !== undefined) {
            const n = Number(body.openPremium);
            if (!Number.isFinite(n) || n < 0) {
                return NextResponse.json({ error: 'openPremium must be non-negative.' }, { status: 400 });
            }
            data.openPremium = n;
        }

        if (body.openFees !== undefined) {
            const n = Number(body.openFees);
            if (!Number.isFinite(n) || n < 0) {
                return NextResponse.json({ error: 'openFees must be non-negative.' }, { status: 400 });
            }
            data.openFees = n;
        }

        if (body.currency !== undefined) {
            const c = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
            if (!SUPPORTED_CURRENCY_CODES.has(c)) {
                return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
            }
            data.currency = c;
        }

        if (body.notes !== undefined) {
            data.notes =
                typeof body.notes === 'string' && body.notes.trim().length > 0
                    ? body.notes.trim().slice(0, 500)
                    : null;
        }

        const updated = await prisma.optionContract.update({
            where: { id },
            data,
            include: {
                owner: { select: { id: true, name: true, taxJurisdiction: true } },
                account: { select: { id: true, name: true, type: true, currency: true } },
            },
        });

        return NextResponse.json({
            ...updated,
            expiryDate: updated.expiryDate.toISOString().slice(0, 10),
            openedAt: updated.openedAt.toISOString().slice(0, 10),
            closedAt: updated.closedAt ? updated.closedAt.toISOString().slice(0, 10) : null,
            createdAt: updated.createdAt.toISOString(),
            updatedAt: updated.updatedAt.toISOString(),
        });
    } catch (error) {
        console.error('Error updating option contract:', error);
        return NextResponse.json({ error: 'Failed to update option contract.' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'options-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.optionContract.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Option contract not found.' }, { status: 404 });
        }
        if (!assertOwnerAccess(existing.ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        await prisma.optionContract.delete({ where: { id } });
        return NextResponse.json({ success: true, id });
    } catch (error) {
        console.error('Error deleting option contract:', error);
        return NextResponse.json({ error: 'Failed to delete option contract.' }, { status: 500 });
    }
}
