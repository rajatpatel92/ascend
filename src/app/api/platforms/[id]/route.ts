import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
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
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'platforms-write', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            return NextResponse.json({ error: 'Forbidden: only unrestricted users can modify platforms.' }, { status: 403 });
        }
        const { id } = await params;
        const bounded = await readDemoBoundedJson<{ name?: string; currency?: string }>(
            request,
            DEMO_MAX_BODY_BYTES
        );
        if (!bounded.ok) return bounded.response;
        const { name, currency } =
            bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 });

        if (
            isDemoMode() &&
            (!validateMaxStringLength(name) || !validateMaxStringLength(currency, 16))
        ) {
            return NextResponse.json(
                { error: `Platform fields must be at most ${DEMO_ENTITY_LIMITS.maxStringLength} characters.` },
                { status: 400 }
            );
        }

        const slug = name.toLowerCase().replace(/\s+/g, '-');

        const updated = await prisma.platform.update({
            where: { id },
            data: { name, slug, currency }
        });
        invalidatePortfolioMutationCaches();

        return NextResponse.json(updated);
    } catch {
        return NextResponse.json({ error: 'Failed to update platform' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'platforms-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            return NextResponse.json({ error: 'Forbidden: only unrestricted users can delete platforms.' }, { status: 403 });
        }
        const { id } = await params;

        // Check if platform has activities
        const platform = await prisma.platform.findUnique({
            where: { id },
            include: { activities: true }
        });

        if (!platform) {
            return NextResponse.json({ error: 'Platform not found' }, { status: 404 });
        }

        if (platform.activities.length > 0) {
            return NextResponse.json({ error: 'Cannot delete platform with associated activities' }, { status: 400 });
        }

        await prisma.platform.delete({
            where: { id },
        });
        invalidatePortfolioMutationCaches();

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error deleting platform:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
