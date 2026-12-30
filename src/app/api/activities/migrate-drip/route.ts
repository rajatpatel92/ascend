import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import {
    assertAccountAccess,
    buildActivityOwnerWhere,
    resolveAccessibleOwnerScope,
} from '@/lib/household-scope';
import { scanDripCandidates } from '@/lib/drip-migration';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

export async function GET(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const ownerWhere = buildActivityOwnerWhere(scope);
        const activities = await prisma.activity.findMany({
            where: {
                type: { in: ['DIVIDEND', 'BUY', 'DRIP'] },
                investmentId: { not: null },
                ...(ownerWhere ? ownerWhere : {}),
            },
            orderBy: { date: 'desc' },
            include: {
                investment: { select: { symbol: true, name: true } },
                account: { select: { name: true, type: true } },
                platform: { select: { name: true } }
            }
        });

        const securityActivities = activities.filter(
            (a): a is typeof a & { investmentId: string; investment: NonNullable<typeof a.investment> } =>
                Boolean(a.investmentId && a.investment)
        );
        const result = scanDripCandidates(securityActivities);
        return NextResponse.json(result);
    } catch (error) {
        console.error('DRIP migration scan failed:', error);
        return NextResponse.json({ error: 'Failed to scan activities for DRIP matches.' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const authResult = await requireAuth(req, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(req, 'activities-migrate-drip', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{ ids?: unknown }>(req, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data;
        const rawIds: unknown = body && typeof body === 'object' ? body.ids : undefined;

        if (!Array.isArray(rawIds) || rawIds.length === 0) {
            return NextResponse.json({ error: 'Please select at least one activity to migrate.' }, { status: 400 });
        }

        const ids = Array.from(
            new Set(
                rawIds
                    .filter((id): id is string => typeof id === 'string')
                    .map((id) => id.trim())
                    .filter(Boolean)
            )
        );

        if (ids.length === 0) {
            return NextResponse.json({ error: 'No valid activity IDs provided.' }, { status: 400 });
        }

        if (isDemoMode() && ids.length > DEMO_ENTITY_LIMITS.maxBatchIdsDemo) {
            return NextResponse.json(
                { error: `Demo mode limits DRIP migration to ${DEMO_ENTITY_LIMITS.maxBatchIdsDemo} activities per request.` },
                { status: 400 }
            );
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const scope = await resolveAccessibleOwnerScope(authResult.auth, tx);
            if (!scope.unrestricted) {
                const targets = await tx.activity.findMany({
                    where: { id: { in: ids } },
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
                if (targets.some((t) => !assertAccountAccess(t.account, scope, 'WRITE'))) {
                    return { ok: false as const, status: 403, error: 'Forbidden: you do not have manage access to one or more selected activities.' };
                }
            }

            await tx.activityType.upsert({
                where: { name: 'DRIP' },
                update: {},
                create: { name: 'DRIP', behavior: 'ADD', isSystem: true }
            });

            // Guard with type: 'BUY' so only BUY rows can ever be migrated by this endpoint.
            const res = await tx.activity.updateMany({
                where: {
                    id: { in: ids },
                    type: 'BUY'
                },
                data: { type: 'DRIP' }
            });

            return { ok: true as const, updatedCount: res.count };
        });

        if (!txResult.ok) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        if (txResult.updatedCount > 0) {
            invalidatePortfolioMutationCaches();
        }

        return NextResponse.json({
            success: true,
            updatedCount: txResult.updatedCount
        });
    } catch (error) {
        console.error('DRIP migration update failed:', error);
        return NextResponse.json({ error: 'Failed to migrate selected activities to DRIP.' }, { status: 500 });
    }
}
