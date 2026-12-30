import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { DEMO_MAX_BODY_BYTES, checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';
export const MER_OVERRIDES_SETTING_KEY = 'mer_overrides_v1';

function parseMerOverridesMap(rawValue: string | null | undefined): Record<string, number> {
    if (!rawValue) return {};
    try {
        const parsed = JSON.parse(rawValue);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const out: Record<string, number> = {};
        for (const [key, val] of Object.entries(parsed)) {
            const sym = key.trim().toUpperCase();
            const num = Number(val);
            if (sym && sym.length <= 32 && Number.isFinite(num) && num >= 0 && num <= 0.25) {
                out[sym] = num;
            }
        }
        return out;
    } catch {
        return {};
    }
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'mer-overrides-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const setting = await prisma.systemSetting.findUnique({
            where: { key: MER_OVERRIDES_SETTING_KEY },
            select: { value: true },
        });
        const overrides = parseMerOverridesMap(setting?.value);
        return NextResponse.json({ overrides });
    } catch (error) {
        console.error('Error loading MER overrides:', error);
        return NextResponse.json({ error: 'Failed to load MER overrides.' }, { status: 500 });
    }
}

export async function PUT(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'mer-overrides-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<{
            symbol?: unknown;
            expenseRatioPercent?: unknown;
            remove?: unknown;
        }>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;

        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};
        const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
        if (!symbol || symbol.length > 32) {
            return NextResponse.json({ error: 'Valid symbol is required.' }, { status: 400 });
        }

        const existingSetting = await prisma.systemSetting.findUnique({
            where: { key: MER_OVERRIDES_SETTING_KEY },
            select: { value: true },
        });
        const nextMap = parseMerOverridesMap(existingSetting?.value);

        if (body.remove === true || body.expenseRatioPercent === null || body.expenseRatioPercent === '') {
            delete nextMap[symbol];
        } else {
            const pct = Number(body.expenseRatioPercent);
            if (!Number.isFinite(pct) || pct < 0 || pct > 5) {
                return NextResponse.json(
                    { error: 'Expense ratio (MER %) must be between 0 and 5.' },
                    { status: 400 }
                );
            }
            nextMap[symbol] = Math.round((pct / 100) * 1_000_000) / 1_000_000;
        }

        await prisma.systemSetting.upsert({
            where: { key: MER_OVERRIDES_SETTING_KEY },
            update: { value: JSON.stringify(nextMap) },
            create: {
                key: MER_OVERRIDES_SETTING_KEY,
                value: JSON.stringify(nextMap),
                description: 'User-configured ETF/fund MER expense ratio overrides (decimal fraction)',
            },
        });

        invalidatePortfolioMutationCaches();
        return NextResponse.json({ overrides: nextMap });
    } catch (error) {
        console.error('Error saving MER override:', error);
        return NextResponse.json({ error: 'Failed to save MER override.' }, { status: 500 });
    }
}
