import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { VALID_TAX_PROXY_JURISDICTIONS, normalizeProxySymbol } from '@/lib/tax-proxy-defaults';
import { DEMO_MAX_BODY_BYTES, checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-proxies-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.taxProxyPair.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Tax proxy pair not found.' }, { status: 404 });
        }
        if (existing.ownerId ? !assertOwnerAccess(existing.ownerId, scope, 'WRITE') : !scope.unrestricted) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const bounded = await readDemoBoundedJson<{
            sourceSymbol?: unknown;
            proxySymbol?: unknown;
            jurisdiction?: unknown;
            reason?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const nextSource =
            body.sourceSymbol !== undefined ? normalizeProxySymbol(body.sourceSymbol) : existing.sourceSymbol;
        const nextProxy =
            body.proxySymbol !== undefined ? normalizeProxySymbol(body.proxySymbol) : existing.proxySymbol;
        const nextJur =
            body.jurisdiction !== undefined && typeof body.jurisdiction === 'string'
                ? body.jurisdiction.trim().toUpperCase()
                : existing.jurisdiction;
        const nextReason =
            body.reason !== undefined
                ? typeof body.reason === 'string'
                    ? body.reason.trim().slice(0, 240) || null
                    : null
                : existing.reason;

        if (!nextSource || !nextProxy || nextSource === nextProxy) {
            return NextResponse.json(
                { error: 'Source and proxy symbols must be non-empty and distinct.' },
                { status: 400 }
            );
        }
        if (!(VALID_TAX_PROXY_JURISDICTIONS as readonly string[]).includes(nextJur)) {
            return NextResponse.json({ error: 'jurisdiction must be CA, US, or IN.' }, { status: 400 });
        }

        const updated = await prisma.taxProxyPair.update({
            where: { id },
            data: {
                sourceSymbol: nextSource,
                proxySymbol: nextProxy,
                jurisdiction: nextJur,
                reason: nextReason,
            },
            include: { owner: { select: { id: true, name: true } } },
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json(updated);
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
            return NextResponse.json({ error: 'Duplicate proxy pair already exists.' }, { status: 409 });
        }
        console.error('Error updating tax proxy pair:', error);
        return NextResponse.json({ error: 'Failed to update tax proxy pair.' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'tax-proxies-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const existing = await prisma.taxProxyPair.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Tax proxy pair not found.' }, { status: 404 });
        }
        if (existing.ownerId ? !assertOwnerAccess(existing.ownerId, scope, 'WRITE') : !scope.unrestricted) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        await prisma.taxProxyPair.delete({ where: { id } });
        invalidatePortfolioMutationCaches();
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Error deleting tax proxy pair:', error);
        return NextResponse.json({ error: 'Failed to delete tax proxy pair.' }, { status: 500 });
    }
}
