import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { syncIbkrFlexConfig } from '@/lib/ibkr-flex-sync';
import { demoForbiddenResponse, isDemoMode } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    if (isDemoMode()) {
        return demoForbiddenResponse('IBKR Flex sync is disabled in demo mode.');
    }
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const config = await prisma.ibkrFlexConfig.findUnique({
            where: { id },
            include: {
                account: {
                    select: {
                        id: true,
                        ownerships: { select: { ownerId: true, ownershipPercent: true } },
                    },
                },
            },
        });
        if (!config) {
            return NextResponse.json({ error: 'IBKR Flex configuration not found.' }, { status: 404 });
        }
        if (!scope.unrestricted && !assertAccountAccess(config.account, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const result = await syncIbkrFlexConfig(id, {
            prisma,
            invalidateCaches: invalidatePortfolioMutationCaches,
        });
        return NextResponse.json({ success: true, ...result });
    } catch (error) {
        const message = error instanceof Error ? error.message : 'IBKR Flex sync failed.';
        console.error('IBKR Flex manual sync failed:', message);
        return NextResponse.json({ error: message }, { status: 502 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    if (isDemoMode()) {
        return demoForbiddenResponse('IBKR Flex integration is disabled in demo mode.');
    }
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const config = await prisma.ibkrFlexConfig.findUnique({
            where: { id },
            include: {
                account: {
                    select: {
                        id: true,
                        ownerships: { select: { ownerId: true, ownershipPercent: true } },
                    },
                },
            },
        });
        if (!config) {
            return NextResponse.json({ error: 'IBKR Flex configuration not found.' }, { status: 404 });
        }
        if (!scope.unrestricted && !assertAccountAccess(config.account, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        await prisma.ibkrFlexConfig.delete({ where: { id } });
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error deleting IBKR Flex config:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
