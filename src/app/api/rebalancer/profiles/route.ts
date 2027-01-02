import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { invalidatePortfolioMutationCaches } from '@/lib/cache-invalidation';
import { pickOwnerIdParam, resolveAccessibleOwnerScope, resolveProfileScopeKey } from '@/lib/household-scope';
import type { RebalanceProfile, RebalanceProfileStore } from '@/lib/rebalance-extensions';
import {
    DEMO_ENTITY_LIMITS,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
    validateMaxStringLength,
} from '@/lib/demo-mode';

const SETTING_KEY = 'rebalancer_profiles_v1';
const MAX_DEMO_TICKER_TARGETS = 50;
const MAX_DEMO_CATEGORY_TARGETS = 20;
const REBALANCER_WRITE_LOCK_ID = 72839105;

function getSettingKey(scopeKey: string): string {
    return scopeKey === 'global' ? SETTING_KEY : `${SETTING_KEY}:${scopeKey}`;
}

interface NormalizedTickerTarget {
    symbol: string;
    targetPercentage: number;
    yearlyDriftAdjustment: number | null;
    lastAdjustmentDate: string | null;
    createdAt: string | null;
}

interface NormalizedCategoryTarget {
    investmentType: string;
    targetPercentage: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readOrSeedStore(client: any = prisma, scopeKey: string = 'global'): Promise<RebalanceProfileStore> {
    const settingKey = getSettingKey(scopeKey);
    const existing = await client.systemSetting.findUnique({
        where: { key: settingKey }
    });

    if (existing?.value) {
        try {
            const parsed = JSON.parse(existing.value) as RebalanceProfileStore;
            if (Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
                return parsed;
            }
        } catch {
            // Fall through to seed from TargetAllocation
        }
    }

    const targets = await client.targetAllocation.findMany({
        where: { scopeKey },
        orderBy: { symbol: 'asc' }
    });

    const defaultProfile: RebalanceProfile = {
        id: 'default',
        name: 'Default Portfolio',
        dimension: 'TICKER',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        tickerTargets: targets.map((t: any) => ({
            symbol: t.symbol,
            targetPercentage: t.targetPercentage,
            yearlyDriftAdjustment: t.yearlyDriftAdjustment,
            lastAdjustmentDate: t.lastAdjustmentDate ? new Date(t.lastAdjustmentDate).toISOString() : null,
            createdAt: t.createdAt ? new Date(t.createdAt).toISOString() : null
        })),
        categoryTargets: [],
        updatedAt: new Date().toISOString()
    };

    return {
        activeProfileId: defaultProfile.id,
        profiles: [defaultProfile]
    };
}

function normalizeTickerTargets(rawTargets: unknown, demo: boolean): { ok: true; items: NormalizedTickerTarget[] } | { ok: false; response: Response } {
    if (!Array.isArray(rawTargets)) {
        return { ok: true, items: [] };
    }
    if (demo && rawTargets.length > MAX_DEMO_TICKER_TARGETS) {
        return { ok: false, response: demoLimitResponse('ticker targets', MAX_DEMO_TICKER_TARGETS) };
    }

    const deduped = new Map<string, NormalizedTickerTarget>();
    for (const raw of rawTargets) {
        if (!raw || typeof raw !== 'object') {
            return { ok: false, response: NextResponse.json({ error: 'Invalid ticker target entry' }, { status: 400 }) };
        }
        const entry = raw as Record<string, unknown>;
        if (typeof entry.symbol !== 'string') {
            return { ok: false, response: NextResponse.json({ error: 'Ticker symbol must be a string' }, { status: 400 }) };
        }
        if (demo && !validateMaxStringLength(entry.symbol, 32)) {
            return { ok: false, response: NextResponse.json({ error: 'Ticker symbol is too long' }, { status: 400 }) };
        }
        const symbol = entry.symbol.trim().toUpperCase();
        if (!symbol) continue;

        const targetPercentage = Number(entry.targetPercentage);
        if (!Number.isFinite(targetPercentage) || targetPercentage < 0 || targetPercentage > 100) {
            return { ok: false, response: NextResponse.json({ error: 'Target percentage must be between 0 and 100' }, { status: 400 }) };
        }

        let yearlyDriftAdjustment: number | null = null;
        if (entry.yearlyDriftAdjustment !== null && entry.yearlyDriftAdjustment !== undefined && entry.yearlyDriftAdjustment !== '') {
            const drift = Number(entry.yearlyDriftAdjustment);
            if (!Number.isFinite(drift) || Math.abs(drift) > 100) {
                return { ok: false, response: NextResponse.json({ error: 'Yearly drift adjustment must be between -100 and 100' }, { status: 400 }) };
            }
            yearlyDriftAdjustment = drift;
        }

        deduped.set(symbol, {
            symbol,
            targetPercentage,
            yearlyDriftAdjustment,
            lastAdjustmentDate: typeof entry.lastAdjustmentDate === 'string' ? entry.lastAdjustmentDate.slice(0, 64) : null,
            createdAt: typeof entry.createdAt === 'string' ? entry.createdAt.slice(0, 64) : null,
        });
    }

    return { ok: true, items: Array.from(deduped.values()) };
}

function normalizeCategoryTargets(rawTargets: unknown, demo: boolean): { ok: true; items: NormalizedCategoryTarget[] } | { ok: false; response: Response } {
    if (!Array.isArray(rawTargets)) {
        return { ok: true, items: [] };
    }
    if (demo && rawTargets.length > MAX_DEMO_CATEGORY_TARGETS) {
        return { ok: false, response: demoLimitResponse('category targets', MAX_DEMO_CATEGORY_TARGETS) };
    }

    const deduped = new Map<string, NormalizedCategoryTarget>();
    for (const raw of rawTargets) {
        if (!raw || typeof raw !== 'object') {
            return { ok: false, response: NextResponse.json({ error: 'Invalid category target entry' }, { status: 400 }) };
        }
        const entry = raw as Record<string, unknown>;
        if (typeof entry.investmentType !== 'string') {
            return { ok: false, response: NextResponse.json({ error: 'Category investmentType must be a string' }, { status: 400 }) };
        }
        if (demo && !validateMaxStringLength(entry.investmentType, 64)) {
            return { ok: false, response: NextResponse.json({ error: 'Category investmentType is too long' }, { status: 400 }) };
        }
        const investmentType = entry.investmentType.trim();
        if (!investmentType) continue;

        const targetPercentage = Number(entry.targetPercentage);
        if (!Number.isFinite(targetPercentage) || targetPercentage < 0 || targetPercentage > 100) {
            return { ok: false, response: NextResponse.json({ error: 'Category target percentage must be between 0 and 100' }, { status: 400 }) };
        }

        deduped.set(investmentType, { investmentType, targetPercentage });
    }

    return { ok: true, items: Array.from(deduped.values()) };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function syncTargetAllocationTx(tx: any, profile: RebalanceProfile, scopeKey: string = 'global'): Promise<void> {
    const deduped = new Map<string, { symbol: string; targetPercentage: number; yearlyDriftAdjustment: number | null }>();
    for (const t of profile.tickerTargets || []) {
        const symbol = typeof t.symbol === 'string' ? t.symbol.trim().toUpperCase() : '';
        if (!symbol) continue;
        deduped.set(symbol, {
            symbol,
            targetPercentage: Number(t.targetPercentage) || 0,
            yearlyDriftAdjustment:
                t.yearlyDriftAdjustment !== null && t.yearlyDriftAdjustment !== undefined
                    ? Number(t.yearlyDriftAdjustment)
                    : null,
        });
    }

    const validTargets = Array.from(deduped.values());
    const symbols = validTargets.map((t) => t.symbol);

    await tx.targetAllocation.deleteMany({
        where: { scopeKey, symbol: { notIn: symbols } }
    });

    for (const t of validTargets) {
        await tx.targetAllocation.upsert({
            where: { scopeKey_symbol: { scopeKey, symbol: t.symbol } },
            create: {
                scopeKey,
                symbol: t.symbol,
                targetPercentage: t.targetPercentage,
                yearlyDriftAdjustment: t.yearlyDriftAdjustment,
                lastAdjustmentDate: new Date()
            },
            update: {
                targetPercentage: t.targetPercentage,
                yearlyDriftAdjustment: t.yearlyDriftAdjustment
            }
        });
    }
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'rebalancer-profiles-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const resolvedScope = resolveProfileScopeKey(searchParams.get('ownerId'), scope, 'READ');
        if (!resolvedScope.ok) {
            return NextResponse.json({ error: resolvedScope.error }, { status: resolvedScope.status });
        }

        const store = await readOrSeedStore(prisma, resolvedScope.scopeKey);
        return NextResponse.json(store);
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'rebalancer-profiles-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const demo = isDemoMode();
        const { searchParams } = new URL(request.url);
        const bounded = await readDemoBoundedJson<{
            activeProfileId?: unknown;
            profile?: unknown;
            activateOnly?: unknown;
            ownerId?: unknown;
        }>(request, 128 * 1024);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const requestedOwnerId = pickOwnerIdParam(body.ownerId, searchParams.get('ownerId'));
        const resolvedScope = resolveProfileScopeKey(requestedOwnerId, scope, 'WRITE');
        if (!resolvedScope.ok) {
            return NextResponse.json({ error: resolvedScope.error }, { status: resolvedScope.status });
        }
        const scopeKey = resolvedScope.scopeKey;
        const settingKey = getSettingKey(scopeKey);

        if (resolvedScope.ownerId && typeof (prisma as { owner?: { findUnique?: unknown } }).owner?.findUnique === 'function') {
            const ownerExists = await prisma.owner.findUnique({ where: { id: resolvedScope.ownerId }, select: { id: true } });
            if (!ownerExists) {
                return NextResponse.json({ error: 'Specified owner does not exist.' }, { status: 404 });
            }
        }

        let incomingProfile: RebalanceProfile | null = null;
        if (body.profile && typeof body.profile === 'object' && !Array.isArray(body.profile)) {
            const raw = body.profile as Record<string, unknown>;
            if (raw.id !== undefined && raw.id !== null && typeof raw.id !== 'string') {
                return NextResponse.json({ error: 'Profile id must be a string' }, { status: 400 });
            }
            if (raw.name !== undefined && raw.name !== null && typeof raw.name !== 'string') {
                return NextResponse.json({ error: 'Profile name must be a string' }, { status: 400 });
            }
            if (
                (typeof raw.id === 'string' && raw.id.length > 80) ||
                (typeof raw.name === 'string' && raw.name.length > DEMO_ENTITY_LIMITS.maxProfileNameLength)
            ) {
                return NextResponse.json(
                    { error: `Profile id and name must be at most ${DEMO_ENTITY_LIMITS.maxProfileNameLength} characters.` },
                    { status: 400 }
                );
            }

            const tickerRes = normalizeTickerTargets(raw.tickerTargets, demo);
            if (!tickerRes.ok) return tickerRes.response;

            const categoryRes = normalizeCategoryTargets(raw.categoryTargets, demo);
            if (!categoryRes.ok) return categoryRes.response;

            const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
            const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
            const VALID_DIMS = new Set([
                'TICKER',
                'CATEGORY',
                'LOOKTHROUGH_GEO',
                'LOOKTHROUGH_SECTOR',
                'UNDERLYING_ASSET_CLASS',
            ]);
            const dimension =
                typeof raw.dimension === 'string' && VALID_DIMS.has(raw.dimension)
                    ? (raw.dimension as RebalanceProfile['dimension'])
                    : 'TICKER';

            let lookThroughTargets: RebalanceProfile['lookThroughTargets'];
            if (raw.lookThroughTargets && typeof raw.lookThroughTargets === 'object' && !Array.isArray(raw.lookThroughTargets)) {
                const sanitized: Record<string, Array<{ bucket: string; targetPercentage: number }>> = {};
                for (const [dimKey, entries] of Object.entries(raw.lookThroughTargets as Record<string, unknown>)) {
                    if (!VALID_DIMS.has(dimKey) || !Array.isArray(entries)) continue;
                    sanitized[dimKey] = entries
                        .slice(0, 30)
                        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
                        .map((e) => ({
                            bucket: String(e.bucket || '').trim().slice(0, 64),
                            targetPercentage: Math.max(0, Math.min(100, Number(e.targetPercentage) || 0)),
                        }))
                        .filter((e) => e.bucket.length > 0);
                }
                lookThroughTargets = sanitized;
            }

            let candidateTickers: Record<string, string> | undefined;
            if (raw.candidateTickers && typeof raw.candidateTickers === 'object' && !Array.isArray(raw.candidateTickers)) {
                const sanitizedMap: Record<string, string> = {};
                for (const [bucket, ticker] of Object.entries(raw.candidateTickers as Record<string, unknown>).slice(0, 40)) {
                    const cleanBucket = bucket.trim().slice(0, 64);
                    const cleanTicker = typeof ticker === 'string' ? ticker.trim().toUpperCase().slice(0, 32) : '';
                    if (cleanBucket && cleanTicker) {
                        sanitizedMap[cleanBucket] = cleanTicker;
                    }
                }
                candidateTickers = sanitizedMap;
            }

            const concentrationCapEnabled = Boolean(raw.concentrationCapEnabled);
            const includeUnvestedEquity = Boolean(raw.includeUnvestedEquity);
            const rawMaxPct = Number(raw.maxSingleStockPercent);
            const maxSingleStockPercent =
                Number.isFinite(rawMaxPct) && rawMaxPct >= 2 && rawMaxPct <= 50
                    ? Math.round(rawMaxPct * 100) / 100
                    : 7.5;

            incomingProfile = {
                id: (demo ? rawId.slice(0, 80) : rawId) || `profile-${Date.now()}`,
                name: (demo ? rawName.slice(0, DEMO_ENTITY_LIMITS.maxProfileNameLength) : rawName) || 'Untitled Profile',
                dimension,
                tickerTargets: tickerRes.items,
                categoryTargets: categoryRes.items,
                ...(lookThroughTargets ? { lookThroughTargets } : {}),
                ...(candidateTickers ? { candidateTickers } : {}),
                concentrationCapEnabled,
                maxSingleStockPercent,
                includeUnvestedEquity,
                updatedAt: new Date().toISOString()
            };
        }

        const requestedActiveId = typeof body.activeProfileId === 'string' ? body.activeProfileId : undefined;

        const txResult = await prisma.$transaction(async (tx) => {
            if (demo) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REBALANCER_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
            }

            const store = await readOrSeedStore(tx, scopeKey);
            const nextProfiles = [...store.profiles];
            let nextActiveId = requestedActiveId || store.activeProfileId;

            if (incomingProfile) {
                const idx = nextProfiles.findIndex((p) => p.id === incomingProfile.id);
                if (idx >= 0) {
                    nextProfiles[idx] = incomingProfile;
                } else {
                    if (demo && nextProfiles.length >= DEMO_ENTITY_LIMITS.maxRebalancerProfiles) {
                        return { ok: false as const, response: demoLimitResponse('rebalancer profiles', DEMO_ENTITY_LIMITS.maxRebalancerProfiles) };
                    }
                    nextProfiles.push(incomingProfile);
                }
                nextActiveId = incomingProfile.id;
            }

            const activeProfile = nextProfiles.find((p) => p.id === nextActiveId) || nextProfiles[0];
            if (!activeProfile) {
                return { ok: false as const, response: NextResponse.json({ error: 'No active profile available' }, { status: 400 }) };
            }
            nextActiveId = activeProfile.id;

            const nextStore: RebalanceProfileStore = {
                activeProfileId: nextActiveId,
                profiles: nextProfiles
            };

            await tx.systemSetting.upsert({
                where: { key: settingKey },
                create: {
                    key: settingKey,
                    value: JSON.stringify(nextStore),
                    description: 'Saved portfolio rebalancer profiles and category targets'
                },
                update: {
                    value: JSON.stringify(nextStore)
                }
            });

            await syncTargetAllocationTx(tx, activeProfile, scopeKey);

            return { ok: true as const, store: nextStore };
        });

        if (!txResult.ok) return txResult.response;
        invalidatePortfolioMutationCaches();
        return NextResponse.json({ success: true, ...txResult.store });
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'rebalancer-profiles-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const profileId = searchParams.get('id')?.trim();
        if (!profileId) {
            return NextResponse.json({ error: 'Profile id is required' }, { status: 400 });
        }

        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const resolvedScope = resolveProfileScopeKey(searchParams.get('ownerId'), scope, 'WRITE');
        if (!resolvedScope.ok) {
            return NextResponse.json({ error: resolvedScope.error }, { status: resolvedScope.status });
        }
        const scopeKey = resolvedScope.scopeKey;
        const settingKey = getSettingKey(scopeKey);

        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REBALANCER_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
            }

            const store = await readOrSeedStore(tx, scopeKey);
            if (store.profiles.length <= 1) {
                return { ok: false as const, response: NextResponse.json({ error: 'Cannot delete the last remaining profile' }, { status: 400 }) };
            }

            const remaining = store.profiles.filter((p) => p.id !== profileId);
            if (remaining.length === store.profiles.length) {
                return { ok: false as const, response: NextResponse.json({ error: 'Profile not found' }, { status: 404 }) };
            }

            const nextActiveId = store.activeProfileId === profileId ? remaining[0].id : store.activeProfileId;
            const nextStore: RebalanceProfileStore = {
                activeProfileId: nextActiveId,
                profiles: remaining
            };

            await tx.systemSetting.upsert({
                where: { key: settingKey },
                create: {
                    key: settingKey,
                    value: JSON.stringify(nextStore),
                    description: 'Saved portfolio rebalancer profiles and category targets'
                },
                update: {
                    value: JSON.stringify(nextStore)
                }
            });

            const activeProfile = remaining.find((p) => p.id === nextActiveId) || remaining[0];
            await syncTargetAllocationTx(tx, activeProfile, scopeKey);

            return { ok: true as const, store: nextStore };
        });

        if (!txResult.ok) return txResult.response;
        invalidatePortfolioMutationCaches();
        return NextResponse.json({ success: true, ...txResult.store });
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}
