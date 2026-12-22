import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { validateContributionLimitPayload } from '@/lib/contribution-limits';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    readDemoBoundedJson
} from '@/lib/demo-mode';

function getPrismaCode(error: unknown): string | undefined {
    if (error && typeof error === 'object' && 'code' in error) {
        return String((error as { code?: unknown }).code);
    }
    return undefined;
}

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string; limitId: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'account-type-limits-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id: accountTypeId, limitId } = await params;
        const existing = await prisma.accountTypeContributionLimit.findFirst({
            where: { id: limitId, accountTypeId }
        });
        if (!existing) {
            return NextResponse.json({ error: 'Contribution limit not found' }, { status: 404 });
        }

        const bounded = await readDemoBoundedJson(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const validated = validateContributionLimitPayload(bounded.data);
        if (!validated.ok || !validated.data) {
            return NextResponse.json({ error: validated.error || 'Invalid contribution limit.' }, { status: 400 });
        }

        const { taxYear, limitAmount, windowStart, windowEnd } = validated.data;

        if (taxYear !== existing.taxYear) {
            const duplicate = await prisma.accountTypeContributionLimit.findFirst({
                where: { accountTypeId, taxYear, NOT: { id: limitId } },
                select: { id: true }
            });
            if (duplicate) {
                return NextResponse.json(
                    { error: `A contribution limit for tax year ${taxYear} already exists.` },
                    { status: 409 }
                );
            }
        }

        const updated = await prisma.accountTypeContributionLimit.update({
            where: { id: limitId },
            data: { taxYear, limitAmount, windowStart, windowEnd }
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
                { error: 'A contribution limit for this tax year already exists.' },
                { status: 409 }
            );
        }
        if (code === 'P2025') {
            return NextResponse.json({ error: 'Contribution limit not found' }, { status: 404 });
        }
        console.error('Failed to update contribution limit:', error);
        return NextResponse.json({ error: 'Failed to update contribution limit' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string; limitId: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'account-type-limits-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id: accountTypeId, limitId } = await params;
        const existing = await prisma.accountTypeContributionLimit.findFirst({
            where: { id: limitId, accountTypeId },
            select: { id: true }
        });
        if (!existing) {
            return NextResponse.json({ error: 'Contribution limit not found' }, { status: 404 });
        }

        await prisma.accountTypeContributionLimit.delete({
            where: { id: limitId }
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json({ success: true });
    } catch (error) {
        if (getPrismaCode(error) === 'P2025') {
            return NextResponse.json({ error: 'Contribution limit not found' }, { status: 404 });
        }
        console.error('Failed to delete contribution limit:', error);
        return NextResponse.json({ error: 'Failed to delete contribution limit' }, { status: 500 });
    }
}
