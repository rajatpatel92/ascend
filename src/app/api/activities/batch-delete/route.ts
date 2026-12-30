import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertAccountAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export async function POST(req: Request) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'activities-batch-delete', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ ids?: unknown }>(req, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const { ids } = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id.trim().length > 0)) {
            return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
        }

        const normalizedIds = Array.from(new Set(ids.map((id: string) => id.trim())));

        if (isDemoMode() && normalizedIds.length > DEMO_ENTITY_LIMITS.maxBatchIdsDemo) {
            return NextResponse.json(
                { error: `Demo mode limits batch delete to ${DEMO_ENTITY_LIMITS.maxBatchIdsDemo} activities per request.` },
                { status: 400 }
            );
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const scope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            if (!scope.unrestricted) {
                const targets = await tx.activity.findMany({
                    where: { id: { in: normalizedIds } },
                    select: {
                        id: true,
                        account: {
                            select: {
                                id: true,
                                ownerships: { select: { ownerId: true, ownershipPercent: true } },
                            },
                        },
                    },
                });
                const unauthorized = targets.some((t) => !assertAccountAccess(t.account, scope, 'WRITE'));
                if (unauthorized) {
                    return { ok: false as const, status: 403, error: 'Forbidden: you do not have manage access to one or more selected activities.' };
                }
                const allowedIds = targets.map((t) => t.id);
                if (allowedIds.length === 0) {
                    return { ok: true as const, count: 0 };
                }
                const res = await tx.activity.deleteMany({
                    where: { id: { in: allowedIds } },
                });
                return { ok: true as const, count: res.count };
            }

            const res = await tx.activity.deleteMany({
                where: { id: { in: normalizedIds } },
            });
            return { ok: true as const, count: res.count };
        });

        if (!txResult.ok) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        if (txResult.count > 0) {
            invalidatePortfolioMutationCaches();
        }

        return NextResponse.json({ count: txResult.count });
    } catch (error) {
        console.error('Failed to batch delete activities:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
