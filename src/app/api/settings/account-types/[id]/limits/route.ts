import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { validateContributionLimitPayload } from '@/lib/contribution-limits';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson
} from '@/lib/demo-mode';

const MAX_DEMO_LIMITS_PER_TYPE = 30;

function getPrismaCode(error: unknown): string | undefined {
    if (error && typeof error === 'object' && 'code' in error) {
        return String((error as { code?: unknown }).code);
    }
    return undefined;
}

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'account-type-limits-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id: accountTypeId } = await params;
        const accountType = await prisma.accountType.findUnique({
            where: { id: accountTypeId },
            select: { id: true }
        });
        if (!accountType) {
            return NextResponse.json({ error: 'Account type not found' }, { status: 404 });
        }

        const bounded = await readDemoBoundedJson(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const validated = validateContributionLimitPayload(bounded.data);
        if (!validated.ok || !validated.data) {
            return NextResponse.json({ error: validated.error || 'Invalid contribution limit.' }, { status: 400 });
        }

        const { taxYear, limitAmount, windowStart, windowEnd } = validated.data;

        if (isDemoMode()) {
            const existingRow = await prisma.accountTypeContributionLimit.findFirst({
                where: { accountTypeId, taxYear },
                select: { id: true }
            });
            if (!existingRow) {
                const count = await prisma.accountTypeContributionLimit.count({ where: { accountTypeId } });
                if (count >= MAX_DEMO_LIMITS_PER_TYPE) {
                    return demoLimitResponse('contribution limit years', MAX_DEMO_LIMITS_PER_TYPE);
                }
            }
        }

        const saved = await prisma.accountTypeContributionLimit.upsert({
            where: {
                accountTypeId_taxYear: {
                    accountTypeId,
                    taxYear
                }
            },
            update: {
                limitAmount,
                windowStart,
                windowEnd
            },
            create: {
                accountTypeId,
                taxYear,
                limitAmount,
                windowStart,
                windowEnd
            }
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json(saved);
    } catch (error) {
        if (error instanceof SyntaxError) {
            return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
        }
        if (getPrismaCode(error) === 'P2002') {
            return NextResponse.json(
                { error: 'A contribution limit for this tax year already exists.' },
                { status: 409 }
            );
        }
        console.error('Failed to save contribution limit:', error);
        return NextResponse.json({ error: 'Failed to save contribution limit' }, { status: 500 });
    }
}
