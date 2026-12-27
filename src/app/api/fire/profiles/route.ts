import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { pickOwnerIdParam, resolveAccessibleOwnerScope, resolveProfileScopeKey } from '@/lib/household-scope';
import {
    createDefaultFireProfile,
    normalizeFireCurrency,
    sanitizeFireProfile,
    type FireProfile,
    type FireProfileStore
} from '@/lib/fire-profiles';
import {
    DEMO_ENTITY_LIMITS,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';

const SETTING_KEY = 'fire_profiles_v1';
const FIRE_WRITE_LOCK_ID = 72839106;

function getSettingKey(scopeKey: string): string {
    return scopeKey === 'global' ? SETTING_KEY : `${SETTING_KEY}:${scopeKey}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readOrSeedStore(seedCurrency = 'CAD', client: any = prisma, scopeKey: string = 'global'): Promise<FireProfileStore> {
    const existing = await client.systemSetting.findUnique({
        where: { key: getSettingKey(scopeKey) }
    });

    const normalizedSeedCurrency = normalizeFireCurrency(seedCurrency);

    if (existing?.value) {
        try {
            const parsed = JSON.parse(existing.value) as Partial<FireProfileStore>;
            if (Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
                const profiles = parsed.profiles.map((p) =>
                    sanitizeFireProfile(p, normalizedSeedCurrency)
                );
                const activeExists = profiles.some((p) => p.id === parsed.activeProfileId);
                return {
                    activeProfileId: activeExists && parsed.activeProfileId
                        ? parsed.activeProfileId
                        : profiles[0].id,
                    profiles
                };
            }
        } catch {
            // Fall through to seed default profile
        }
    }

    const defaultProfile = createDefaultFireProfile(normalizedSeedCurrency);
    return {
        activeProfileId: defaultProfile.id,
        profiles: [defaultProfile]
    };
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fire-profiles-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { searchParams } = new URL(request.url);
        const scope = await resolveAccessibleOwnerScope(authResult.auth, prisma);
        const resolvedScope = resolveProfileScopeKey(searchParams.get('ownerId'), scope, 'READ');
        if (!resolvedScope.ok) {
            return NextResponse.json({ error: resolvedScope.error }, { status: resolvedScope.status });
        }

        const seedCurrency = normalizeFireCurrency(searchParams.get('currency'));
        const store = await readOrSeedStore(seedCurrency, prisma, resolvedScope.scopeKey);
        return NextResponse.json(store);
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fire-profiles-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const demo = isDemoMode();
        const { searchParams } = new URL(request.url);
        const bounded = await readDemoBoundedJson<{
            activeProfileId?: string;
            profile?: Partial<FireProfile>;
            activateOnly?: boolean;
            currency?: string;
            ownerId?: string;
        }>(request, 64 * 1024);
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

        const seedCurrency = normalizeFireCurrency(
            body.profile?.currency ?? body.currency
        );

        const txResult = await prisma.$transaction(async (tx) => {
            if (demo) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FIRE_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
            }

            const store = await readOrSeedStore(seedCurrency, tx, scopeKey);
            const nextProfiles = [...store.profiles];
            let nextActiveId = body.activeProfileId || store.activeProfileId;

            if (!body.activateOnly && body.profile && typeof body.profile === 'object') {
                const incoming = sanitizeFireProfile(body.profile, seedCurrency);
                const idx = nextProfiles.findIndex((p) => p.id === incoming.id);
                if (idx >= 0) {
                    nextProfiles[idx] = incoming;
                } else {
                    if (demo && nextProfiles.length >= DEMO_ENTITY_LIMITS.maxFireProfiles) {
                        return { ok: false as const, response: demoLimitResponse('FIRE profiles', DEMO_ENTITY_LIMITS.maxFireProfiles) };
                    }
                    nextProfiles.push(incoming);
                }
                nextActiveId = incoming.id;
            } else if (body.activateOnly && body.activeProfileId) {
                const exists = nextProfiles.some((p) => p.id === body.activeProfileId);
                if (!exists) {
                    return { ok: false as const, response: NextResponse.json({ error: 'Profile not found' }, { status: 404 }) };
                }
            }

            const activeProfile = nextProfiles.find((p) => p.id === nextActiveId) || nextProfiles[0];
            if (!activeProfile) {
                return { ok: false as const, response: NextResponse.json({ error: 'No active profile available' }, { status: 400 }) };
            }

            const nextStore: FireProfileStore = {
                activeProfileId: activeProfile.id,
                profiles: nextProfiles
            };

            await tx.systemSetting.upsert({
                where: { key: settingKey },
                create: {
                    key: settingKey,
                    value: JSON.stringify(nextStore),
                    description: 'Saved FIRE independence planner simulation profiles'
                },
                update: {
                    value: JSON.stringify(nextStore)
                }
            });

            return { ok: true as const, store: nextStore };
        });

        if (!txResult.ok) return txResult.response;
        return NextResponse.json({ success: true, ...txResult.store });
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}

export async function DELETE(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR'], true);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'fire-profiles-write', 30, 60_000);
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
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FIRE_WRITE_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
            }

            const store = await readOrSeedStore('CAD', tx, scopeKey);
            if (store.profiles.length <= 1) {
                return { ok: false as const, response: NextResponse.json({ error: 'Cannot delete the last remaining profile' }, { status: 400 }) };
            }

            const remaining = store.profiles.filter((p) => p.id !== profileId);
            if (remaining.length === store.profiles.length) {
                return { ok: false as const, response: NextResponse.json({ error: 'Profile not found' }, { status: 404 }) };
            }

            const nextActiveId = store.activeProfileId === profileId ? remaining[0].id : store.activeProfileId;
            const nextStore: FireProfileStore = {
                activeProfileId: nextActiveId,
                profiles: remaining
            };

            await tx.systemSetting.upsert({
                where: { key: settingKey },
                create: {
                    key: settingKey,
                    value: JSON.stringify(nextStore),
                    description: 'Saved FIRE independence planner simulation profiles'
                },
                update: {
                    value: JSON.stringify(nextStore)
                }
            });

            return { ok: true as const, store: nextStore };
        });

        if (!txResult.ok) return txResult.response;
        return NextResponse.json({ success: true, ...txResult.store });
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}
