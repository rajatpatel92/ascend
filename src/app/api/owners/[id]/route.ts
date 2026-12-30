import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { assertOwnerAccess, resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { VALID_COST_BASIS_METHODS, VALID_TAX_JURISDICTIONS } from '@/lib/tax-lots';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'owners-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!assertOwnerAccess(id, scope, 'WRITE')) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const existing = await prisma.owner.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Owner not found' }, { status: 404 });
        }

        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            taxJurisdiction?: unknown;
            costBasisMethod?: unknown;
            marginalTaxRate?: unknown;
            capitalGainsInclusion?: unknown;
            color?: unknown;
            isDefault?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const updateData: {
            name?: string;
            taxJurisdiction?: string;
            costBasisMethod?: string;
            marginalTaxRate?: number | null;
            capitalGainsInclusion?: number | null;
            color?: string | null;
            isDefault?: boolean;
        } = {};

        if (body.name !== undefined) {
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            if (!name || name.length > 80) {
                return NextResponse.json({ error: 'Owner name must be 1-80 characters.' }, { status: 400 });
            }
            updateData.name = name;
        }
        if (body.taxJurisdiction !== undefined) {
            const jur = typeof body.taxJurisdiction === 'string' ? body.taxJurisdiction.trim().toUpperCase() : '';
            if (!(VALID_TAX_JURISDICTIONS as readonly string[]).includes(jur)) {
                return NextResponse.json({ error: 'taxJurisdiction must be CA, US, or IN.' }, { status: 400 });
            }
            updateData.taxJurisdiction = jur;
        }
        if (body.costBasisMethod !== undefined) {
            const method = typeof body.costBasisMethod === 'string' ? body.costBasisMethod.trim().toUpperCase() : '';
            if (!(VALID_COST_BASIS_METHODS as readonly string[]).includes(method)) {
                return NextResponse.json({ error: 'Invalid costBasisMethod.' }, { status: 400 });
            }
            updateData.costBasisMethod = method;
        }
        if (body.marginalTaxRate !== undefined) {
            if (body.marginalTaxRate === null || body.marginalTaxRate === '') {
                updateData.marginalTaxRate = null;
            } else {
                const parsed = Number(body.marginalTaxRate);
                if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
                    return NextResponse.json({ error: 'marginalTaxRate must be between 0 and 100.' }, { status: 400 });
                }
                updateData.marginalTaxRate = Math.round(parsed * 100) / 100;
            }
        }
        if (body.capitalGainsInclusion !== undefined) {
            if (body.capitalGainsInclusion === null || body.capitalGainsInclusion === '') {
                updateData.capitalGainsInclusion = null;
            } else {
                const parsed = Number(body.capitalGainsInclusion);
                if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
                    return NextResponse.json({ error: 'capitalGainsInclusion must be between 0 and 100.' }, { status: 400 });
                }
                updateData.capitalGainsInclusion = Math.round(parsed * 100) / 100;
            }
        }
        if (body.color !== undefined) {
            if (body.color === null || body.color === '') {
                updateData.color = null;
            } else if (typeof body.color === 'string' && HEX_COLOR_RE.test(body.color.trim())) {
                updateData.color = body.color.trim();
            } else {
                return NextResponse.json({ error: 'color must be a valid #RRGGBB hex string.' }, { status: 400 });
            }
        }
        if (body.isDefault !== undefined) {
            if (typeof body.isDefault !== 'boolean') {
                return NextResponse.json({ error: 'isDefault must be a boolean.' }, { status: 400 });
            }
            if (!scope.unrestricted) {
                return NextResponse.json({ error: 'Only unrestricted users can change default owner.' }, { status: 403 });
            }
            updateData.isDefault = body.isDefault;
        }

        const updated = await prisma.$transaction(async (tx) => {
            if (updateData.isDefault === true) {
                await tx.owner.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } });
            }
            return tx.owner.update({ where: { id }, data: updateData });
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json(updated);
    } catch (error) {
        console.error('Error updating owner:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'owners-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await params;
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            return NextResponse.json({ error: 'Only unrestricted users or admins can delete household owners.' }, { status: 403 });
        }

        const txResult = await prisma.$transaction(async (tx) => {
            const existing = await tx.owner.findUnique({ where: { id }, select: { id: true } });
            if (!existing) {
                return { ok: false as const, status: 404, error: 'Owner not found' };
            }

            const deleted = await tx.owner.deleteMany({
                where: {
                    id,
                    accounts: { none: {} },
                },
            });
            if (deleted.count === 0) {
                return {
                    ok: false as const,
                    status: 400,
                    error: 'Cannot delete an owner linked to existing accounts. Reassign those accounts first.',
                };
            }

            // Clean up any owner-scoped targets and saved profiles
            const ownerScopeKey = `owner:${id}`;
            await Promise.all([
                tx.targetAllocation.deleteMany({ where: { scopeKey: ownerScopeKey } }),
                tx.systemSetting.deleteMany({
                    where: {
                        key: {
                            in: [
                                `rebalancer_profiles_v1:${ownerScopeKey}`,
                                `fire_profiles_v1:${ownerScopeKey}`,
                            ],
                        },
                    },
                }),
            ]);

            return { ok: true as const };
        }, { isolationLevel: 'Serializable' });

        if (!txResult.ok) {
            return NextResponse.json({ error: txResult.error }, { status: txResult.status });
        }

        invalidatePortfolioMutationCaches();
        return NextResponse.json({ success: true });
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2034') {
            return NextResponse.json({ error: 'Concurrent owner update conflict. Please retry.' }, { status: 409 });
        }
        console.error('Error deleting owner:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
