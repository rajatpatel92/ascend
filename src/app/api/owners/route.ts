import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { resolveAccessibleOwnerScope } from '@/lib/household-scope';
import { VALID_COST_BASIS_METHODS, VALID_TAX_JURISDICTIONS } from '@/lib/tax-lots';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const OWNERS_WRITE_LOCK_ID = 72839109;
const DEFAULT_OWNER_COLORS = [
    '#3b82f6', // blue
    '#10b981', // emerald
    '#f59e0b', // amber
    '#8b5cf6', // violet
    '#ec4899', // pink
    '#06b6d4', // cyan
    '#f97316', // orange
    '#6366f1', // indigo
] as const;

function slugifyOwnerName(name: string): string {
    const cleaned = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return cleaned || `owner-${Date.now()}`;
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'owners-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const where = scope.unrestricted
            ? {}
            : { id: { in: Array.from(scope.allowedOwnerIds || []) } };

        const owners = await prisma.owner.findMany({
            where,
            include: {
                _count: { select: { accounts: true } },
            },
            orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
        });

        return NextResponse.json(owners);
    } catch (error) {
        console.error('Error fetching owners:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'owners-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        if (!scope.unrestricted) {
            return NextResponse.json({ error: 'Only unrestricted users or admins can create household owners.' }, { status: 403 });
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
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const taxJurisdiction = typeof body.taxJurisdiction === 'string'
            ? body.taxJurisdiction.trim().toUpperCase()
            : 'CA';
        const costBasisMethod = typeof body.costBasisMethod === 'string'
            ? body.costBasisMethod.trim().toUpperCase()
            : taxJurisdiction === 'IN'
              ? 'INDIA_FIFO'
              : taxJurisdiction === 'US'
                ? 'FIFO'
                : 'CRA_ACB';

        let marginalTaxRate: number | null = null;
        if (body.marginalTaxRate !== undefined && body.marginalTaxRate !== null && body.marginalTaxRate !== '') {
            const parsed = Number(body.marginalTaxRate);
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
                return NextResponse.json({ error: 'marginalTaxRate must be between 0 and 100.' }, { status: 400 });
            }
            marginalTaxRate = Math.round(parsed * 100) / 100;
        }

        let capitalGainsInclusion: number | null = null;
        if (body.capitalGainsInclusion !== undefined && body.capitalGainsInclusion !== null && body.capitalGainsInclusion !== '') {
            const parsed = Number(body.capitalGainsInclusion);
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
                return NextResponse.json({ error: 'capitalGainsInclusion must be between 0 and 100.' }, { status: 400 });
            }
            capitalGainsInclusion = Math.round(parsed * 100) / 100;
        }

        let color: string | null = null;
        if (body.color !== undefined && body.color !== null && body.color !== '') {
            if (typeof body.color !== 'string' || !HEX_COLOR_RE.test(body.color.trim())) {
                return NextResponse.json({ error: 'color must be a valid #RRGGBB hex string.' }, { status: 400 });
            }
            color = body.color.trim();
        }

        if (body.isDefault !== undefined && typeof body.isDefault !== 'boolean') {
            return NextResponse.json({ error: 'isDefault must be a boolean.' }, { status: 400 });
        }
        const isDefault = body.isDefault === true;

        if (!name || name.length > 80 || !validateMaxStringLength(name, 80)) {
            return NextResponse.json({ error: 'Owner name is required (max 80 chars).' }, { status: 400 });
        }
        if (!(VALID_TAX_JURISDICTIONS as readonly string[]).includes(taxJurisdiction)) {
            return NextResponse.json({ error: 'taxJurisdiction must be CA, US, or IN.' }, { status: 400 });
        }
        if (!(VALID_COST_BASIS_METHODS as readonly string[]).includes(costBasisMethod)) {
            return NextResponse.json({ error: 'Invalid costBasisMethod.' }, { status: 400 });
        }

        const txResult = await prisma.$transaction(async (tx) => {
            try {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(${OWNERS_WRITE_LOCK_ID})`;
            } catch {
                // Ignore for non-Postgres test doubles
            }

            if (isDemoMode()) {
                const count = await tx.owner.count();
                if (count >= DEMO_ENTITY_LIMITS.maxOwners) {
                    return { ok: false as const, response: demoLimitResponse('household owners', DEMO_ENTITY_LIMITS.maxOwners) };
                }
            }

            let slug = slugifyOwnerName(name);
            const existingSlug = await tx.owner.findUnique({ where: { slug }, select: { id: true } });
            if (existingSlug) {
                slug = `${slug.slice(0, 52)}-${Date.now().toString(36).slice(-6)}-${Math.random().toString(36).slice(2, 5)}`;
            }

            let resolvedColor = color;
            if (!resolvedColor) {
                const existingOwners = await tx.owner.findMany({ select: { color: true } });
                const usedColors = new Set(
                    existingOwners
                        .map((o) => o.color?.trim().toLowerCase())
                        .filter((c): c is string => Boolean(c))
                );
                resolvedColor =
                    DEFAULT_OWNER_COLORS.find((c) => !usedColors.has(c.toLowerCase())) ??
                    DEFAULT_OWNER_COLORS[existingOwners.length % DEFAULT_OWNER_COLORS.length];
            }

            if (isDefault) {
                await tx.owner.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
            }
            const created = await tx.owner.create({
                data: {
                    name,
                    slug,
                    taxJurisdiction,
                    costBasisMethod,
                    marginalTaxRate,
                    capitalGainsInclusion,
                    color: resolvedColor,
                    isDefault,
                },
            });
            return { ok: true as const, created };
        });

        if (!txResult.ok) return txResult.response;

        invalidatePortfolioMutationCaches();
        return NextResponse.json(txResult.created, { status: 201 });
    } catch (error) {
        const prismaCode = (error as { code?: string } | null)?.code;
        if (prismaCode === 'P2002') {
            return NextResponse.json({ error: 'Owner slug conflict. Please retry.' }, { status: 409 });
        }
        console.error('Error creating owner:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
