import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { isValidTaxStatus, normalizeTaxStatus } from '@/lib/contribution-limits';
import {
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength
} from '@/lib/demo-mode';

const MAX_DEMO_ACCOUNT_TYPES = 40;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

function getPrismaCode(error: unknown): string | undefined {
    if (error && typeof error === 'object' && 'code' in error) {
        return String((error as { code?: unknown }).code);
    }
    return undefined;
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }
    try {
        const types = await prisma.accountType.findMany({
            include: {
                contributionLimits: {
                    orderBy: { taxYear: 'desc' }
                }
            },
            orderBy: { name: 'asc' }
        });
        return NextResponse.json(types);
    } catch (error) {
        console.error('Failed to fetch account types:', error);
        return NextResponse.json({ error: 'Failed to fetch account types' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const rateLimited = checkDemoRateLimit(request, 'account-types-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            name?: unknown;
            currency?: unknown;
            taxStatus?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const safeName = typeof body.name === 'string' ? body.name.trim() : '';
        if (!safeName) {
            return NextResponse.json({ error: 'Name is required' }, { status: 400 });
        }

        if (isDemoMode() && (!validateMaxStringLength(body.name, 60) || !validateMaxStringLength(body.currency, 16))) {
            return NextResponse.json({ error: 'Account type fields exceed allowed length.' }, { status: 400 });
        }

        const safeCurrency = typeof body.currency === 'string' && body.currency.trim()
            ? body.currency.trim().toUpperCase()
            : 'USD';
        if (!CURRENCY_CODE_RE.test(safeCurrency)) {
            return NextResponse.json({ error: 'Currency must be a 3-letter ISO code (e.g. USD, CAD, INR).' }, { status: 400 });
        }

        if (body.taxStatus !== undefined && body.taxStatus !== null && !isValidTaxStatus(String(body.taxStatus).trim().toUpperCase())) {
            return NextResponse.json(
                { error: 'taxStatus must be one of TAX_FREE, TAX_DEFERRED, or TAXABLE.' },
                { status: 400 }
            );
        }

        if (isDemoMode()) {
            const count = await prisma.accountType.count();
            if (count >= MAX_DEMO_ACCOUNT_TYPES) {
                return demoLimitResponse('account types', MAX_DEMO_ACCOUNT_TYPES);
            }
        }

        const newType = await prisma.accountType.create({
            data: {
                name: safeName,
                currency: safeCurrency,
                taxStatus: normalizeTaxStatus(body.taxStatus, 'TAXABLE')
            },
            include: {
                contributionLimits: {
                    orderBy: { taxYear: 'desc' }
                }
            }
        });
        invalidatePortfolioMutationCaches();
        return NextResponse.json(newType);
    } catch (error) {
        if (error instanceof SyntaxError) {
            return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
        }
        if (getPrismaCode(error) === 'P2002') {
            return NextResponse.json(
                { error: 'An account type with this name and currency already exists.' },
                { status: 409 }
            );
        }
        console.error('Failed to create account type:', error);
        return NextResponse.json({ error: 'Failed to create account type' }, { status: 500 });
    }
}
