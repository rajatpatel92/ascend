import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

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
        const bounded = await readDemoBoundedJson<{
            name?: string;
            type?: string;
            platformId?: string;
            currency?: string;
            isActive?: boolean;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const { name, type, platformId, currency, isActive } =
            bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (!name || !type || !platformId) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        if (
            isDemoMode() &&
            (!validateMaxStringLength(name) ||
                !validateMaxStringLength(type) ||
                !validateMaxStringLength(currency, 16))
        ) {
            return NextResponse.json(
                { error: `Account fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        const updated = await prisma.account.update({
            where: { id },
            data: { 
                name, 
                type, 
                platformId, 
                currency,
                isActive: isActive !== undefined ? isActive : undefined
            }
        });

        invalidatePortfolioMutationCaches();

        return NextResponse.json(updated);
    } catch (error) {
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

        // Check if account has activities
        const account = await prisma.account.findUnique({
            where: { id },
            include: { activities: true }
        });

        if (!account) {
            return NextResponse.json({ error: 'Account not found' }, { status: 404 });
        }

        if (account.activities.length > 0) {
            return NextResponse.json({ error: 'Cannot delete account with associated activities' }, { status: 400 });
        }

        await prisma.account.delete({
            where: { id },
        });

        invalidatePortfolioMutationCaches();

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error deleting account:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
