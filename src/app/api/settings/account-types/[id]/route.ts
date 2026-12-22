import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { isValidTaxStatus } from '@/lib/contribution-limits';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength
} from '@/lib/demo-mode';

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

function getPrismaCode(error: unknown): string | undefined {
    if (error && typeof error === 'object' && 'code' in error) {
        return String((error as { code?: unknown }).code);
    }
    return undefined;
}

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'account-types-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            currency?: unknown;
            taxStatus?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const safeName = typeof body.name === 'string' ? body.name.trim() : '';

        if (!safeName) {
            return NextResponse.json({ error: 'Name is required' }, { status: 400 });
        }

        if (isDemoMode() && (!validateMaxStringLength(body.name, 60) || !validateMaxStringLength(body.currency, 16))) {
            return NextResponse.json({ error: 'Account type fields exceed allowed length.' }, { status: 400 });
        }

        const existing = await prisma.accountType.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Account type not found' }, { status: 404 });
        }

        const data: { name: string; currency?: string; taxStatus?: string } = { name: safeName };
        if (typeof body.currency === 'string' && body.currency.trim()) {
            const safeCurr = body.currency.trim().toUpperCase();
            if (!CURRENCY_CODE_RE.test(safeCurr)) {
                return NextResponse.json({ error: 'Currency must be a 3-letter ISO code (e.g. USD, CAD, INR).' }, { status: 400 });
            }
            data.currency = safeCurr;
        }
        if (body.taxStatus !== undefined && body.taxStatus !== null) {
            const candidate = String(body.taxStatus).trim().toUpperCase();
            if (!isValidTaxStatus(candidate)) {
                return NextResponse.json(
                    { error: 'taxStatus must be one of TAX_FREE, TAX_DEFERRED, or TAXABLE.' },
                    { status: 400 }
                );
            }
            data.taxStatus = candidate;
        }

        const nameChanged = safeName !== existing.name;
        const currChanged = data.currency !== undefined && data.currency !== existing.currency;

        const updated = await prisma.$transaction(async (tx) => {
            const row = await tx.accountType.update({
                where: { id },
                data,
                include: {
                    contributionLimits: {
                        orderBy: { taxYear: 'desc' }
                    }
                }
            });

            // Keep referencing Account rows attached when renaming or changing currency
            if (nameChanged || currChanged) {
                await tx.account.updateMany({
                    where: { type: existing.name, currency: existing.currency },
                    data: {
                        type: row.name,
                        ...(currChanged ? { currency: row.currency } : {})
                    }
                });
            }

            return row;
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json(updated);
    } catch (error) {
        if (error instanceof SyntaxError) {
            return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
        }
        const code = getPrismaCode(error);
        if (code === 'P2002') {
            return NextResponse.json(
                { error: 'An account type with this name and currency already exists.' },
                { status: 409 }
            );
        }
        if (code === 'P2025') {
            return NextResponse.json({ error: 'Account type not found' }, { status: 404 });
        }
        console.error('Failed to update account type:', error);
        return NextResponse.json({ error: 'Failed to update account type' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'account-types-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const existing = await prisma.accountType.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Account type not found' }, { status: 404 });
        }

        const linkedAccounts = await prisma.account.count({
            where: { type: existing.name, currency: existing.currency }
        });
        if (linkedAccounts > 0) {
            return NextResponse.json(
                { error: `Cannot delete "${existing.name}" (${existing.currency}) because ${linkedAccounts} account(s) still use it.` },
                { status: 409 }
            );
        }

        await prisma.accountType.delete({
            where: { id }
        });
        invalidatePortfolioMutationCaches();
        return NextResponse.json({ success: true });
    } catch (error) {
        if (getPrismaCode(error) === 'P2025') {
            return NextResponse.json({ error: 'Account type not found' }, { status: 404 });
        }
        console.error('Failed to delete account type:', error);
        return NextResponse.json({ error: 'Failed to delete account type' }, { status: 500 });
    }
}
