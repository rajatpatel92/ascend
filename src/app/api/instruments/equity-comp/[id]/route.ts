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
    VALID_EQUITY_GRANT_TYPES,
    sanitizeVestSchedule,
    type EquityGrantType,
    type EquityVestTranche,
} from '@/lib/equity-comp';

const SUPPORTED_CURRENCY_CODES = new Set(SUPPORTED_CURRENCIES.map((c) => c.code));
const SYMBOL_REGEX = /^[A-Z0-9._^-]{1,20}$/;

function mergePreservingPostedTranches(
    existing: EquityVestTranche[],
    incoming: EquityVestTranche[]
): EquityVestTranche[] {
    const postedById = new Map<string, EquityVestTranche>();
    for (const t of existing) {
        if (t.status === 'POSTED' || t.postedActivityHash) {
            postedById.set(t.id, t);
        }
    }
    const merged: EquityVestTranche[] = [];
    const seen = new Set<string>();
    for (const item of incoming) {
        const posted = postedById.get(item.id);
        if (posted) {
            merged.push(posted);
        } else {
            merged.push(item);
        }
        seen.add(item.id);
    }
    // Never silently drop already-posted ledger-linked tranches
    for (const [id, posted] of postedById.entries()) {
        if (!seen.has(id)) merged.push(posted);
    }
    return merged.sort((a, b) => a.vestDate.localeCompare(b.vestDate));
}

export async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'equity-comp-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);

        const existing = await prisma.equityGrant.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Equity grant not found.' }, { status: 404 });
        }
        if (!assertOwnerAccess(existing.ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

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
                    return NextResponse.json({ error: 'Forbidden: cannot attach grant to this account.' }, { status: 403 });
                }
            }
            data.accountId = nextAccountId;
        }

        if (body.symbol !== undefined) {
            const nextSymbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
            if (!nextSymbol || !SYMBOL_REGEX.test(nextSymbol)) {
                return NextResponse.json({ error: 'Valid ticker symbol is required.' }, { status: 400 });
            }
            data.symbol = nextSymbol;
        }

        if (body.grantType !== undefined) {
            const nextType = typeof body.grantType === 'string' ? body.grantType.trim().toUpperCase() : '';
            if (!(VALID_EQUITY_GRANT_TYPES as readonly string[]).includes(nextType)) {
                return NextResponse.json({ error: 'grantType must be RSU, ESPP, ISO, or NSO.' }, { status: 400 });
            }
            data.grantType = nextType as EquityGrantType;
        }

        if (body.grantName !== undefined) {
            const maxLen = isDemoMode() ? DEMO_ENTITY_LIMITS.maxStringLength : 160;
            const nextName = typeof body.grantName === 'string' ? body.grantName.trim() : '';
            if (!nextName || nextName.length > maxLen) {
                return NextResponse.json(
                    { error: `grantName must be non-empty and at most ${maxLen} characters.` },
                    { status: 400 }
                );
            }
            data.grantName = nextName;
        }

        if (body.grantDate !== undefined) {
            const raw = typeof body.grantDate === 'string' ? body.grantDate.trim() : '';
            const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00.000Z` : raw);
            if (!raw || Number.isNaN(parsed.getTime())) {
                return NextResponse.json({ error: 'Invalid grantDate.' }, { status: 400 });
            }
            data.grantDate = parsed;
        }

        if (body.totalShares !== undefined) {
            const n = Number(body.totalShares);
            if (!Number.isFinite(n) || n <= 0) {
                return NextResponse.json({ error: 'totalShares must be positive.' }, { status: 400 });
            }
            data.totalShares = n;
        }

        if (body.strikePrice !== undefined) {
            if (body.strikePrice === null || body.strikePrice === '') {
                data.strikePrice = null;
            } else {
                const n = Number(body.strikePrice);
                if (!Number.isFinite(n) || n < 0) {
                    return NextResponse.json({ error: 'strikePrice must be non-negative.' }, { status: 400 });
                }
                data.strikePrice = n;
            }
        }

        if (body.esppDiscountPct !== undefined) {
            if (body.esppDiscountPct === null || body.esppDiscountPct === '') {
                data.esppDiscountPct = null;
            } else {
                const n = Number(body.esppDiscountPct);
                if (!Number.isFinite(n) || n < 0 || n > 100) {
                    return NextResponse.json({ error: 'esppDiscountPct must be between 0 and 100.' }, { status: 400 });
                }
                data.esppDiscountPct = n;
            }
        }

        if (body.offeringStartPrice !== undefined) {
            if (body.offeringStartPrice === null || body.offeringStartPrice === '') {
                data.offeringStartPrice = null;
            } else {
                const n = Number(body.offeringStartPrice);
                if (!Number.isFinite(n) || n <= 0) {
                    return NextResponse.json({ error: 'offeringStartPrice must be positive.' }, { status: 400 });
                }
                data.offeringStartPrice = n;
            }
        }

        if (body.withholdingTaxPct !== undefined) {
            const n = Number(body.withholdingTaxPct);
            if (!Number.isFinite(n) || n < 0 || n > 100) {
                return NextResponse.json({ error: 'withholdingTaxPct must be between 0 and 100.' }, { status: 400 });
            }
            data.withholdingTaxPct = n;
        }

        if (body.currency !== undefined) {
            const nextCur = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
            if (!SUPPORTED_CURRENCY_CODES.has(nextCur)) {
                return NextResponse.json({ error: 'Unsupported currency code.' }, { status: 400 });
            }
            data.currency = nextCur;
        }

        if (body.notes !== undefined) {
            data.notes =
                typeof body.notes === 'string' && body.notes.trim().length > 0
                    ? body.notes.trim().slice(0, 500)
                    : null;
        }

        let nextSchedule: EquityVestTranche[] | null = null;
        if (body.vestSchedule !== undefined) {
            const sanitized = sanitizeVestSchedule(body.vestSchedule);
            const existingSchedule = sanitizeVestSchedule(existing.vestSchedule);
            nextSchedule = mergePreservingPostedTranches(existingSchedule, sanitized);
            data.vestSchedule = JSON.parse(JSON.stringify(nextSchedule));
        }

        if (body.vestedShares !== undefined) {
            const n = Number(body.vestedShares);
            if (!Number.isFinite(n) || n < 0) {
                return NextResponse.json({ error: 'vestedShares must be non-negative.' }, { status: 400 });
            }
            data.vestedShares = n;
        } else if (nextSchedule) {
            data.vestedShares = nextSchedule
                .filter((t) => t.status === 'VESTED' || t.status === 'POSTED')
                .reduce((s, t) => s + t.shares, 0);
        }

        const updated = await prisma.equityGrant.update({
            where: { id },
            data,
            include: {
                owner: { select: { id: true, name: true, taxJurisdiction: true } },
                account: { select: { id: true, name: true, type: true, currency: true } },
            },
        });

        return NextResponse.json({
            ...updated,
            grantDate: updated.grantDate.toISOString().slice(0, 10),
            vestSchedule: sanitizeVestSchedule(updated.vestSchedule),
            createdAt: updated.createdAt.toISOString(),
            updatedAt: updated.updatedAt.toISOString(),
        });
    } catch (error) {
        console.error('Error updating equity grant:', error);
        return NextResponse.json({ error: 'Failed to update equity grant.' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'equity-comp-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.equityGrant.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Equity grant not found.' }, { status: 404 });
        }
        if (!assertOwnerAccess(existing.ownerId, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        await prisma.equityGrant.delete({ where: { id } });
        return NextResponse.json({ success: true, id });
    } catch (error) {
        console.error('Error deleting equity grant:', error);
        return NextResponse.json({ error: 'Failed to delete equity grant.' }, { status: 500 });
    }
}
