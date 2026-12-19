import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { sanitizeThemePreference, type ThemePreferenceV2 } from '@/lib/themes';
import { checkDemoRateLimit, isDemoMode, readDemoBoundedText } from '@/lib/demo-mode';

const SETTING_PREFIX = 'user_theme_v1:';
const MAX_PAYLOAD_BYTES = 32 * 1024;

function getUserThemeKey(userId: string): string {
    return `${SETTING_PREFIX}${userId}`;
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'user-theme-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    const userId = authResult.auth.userId;
    if (!userId) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const setting = await prisma.systemSetting.findUnique({
            where: { key: getUserThemeKey(userId) },
        });

        if (!setting?.value) {
            return NextResponse.json({ preference: null });
        }

        const parsed: unknown = JSON.parse(setting.value);
        const preference: ThemePreferenceV2 = sanitizeThemePreference(parsed);
        return NextResponse.json({ preference });
    } catch {
        return NextResponse.json({ preference: null });
    }
}

export async function PUT(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN', 'EDITOR', 'VIEWER'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'user-theme-write', 30, 60_000);
    if (rateLimited) return rateLimited;

    const userId = authResult.auth.userId;
    if (!userId) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let rawText = '';
    try {
        const bounded = await readDemoBoundedText(request, MAX_PAYLOAD_BYTES);
        if (!bounded.ok) return bounded.response;
        rawText = bounded.text;
    } catch {
        return NextResponse.json({ error: 'Unable to read request body' }, { status: 400 });
    }

    if (Buffer.byteLength(rawText, 'utf8') > MAX_PAYLOAD_BYTES) {
        return NextResponse.json({ error: 'Theme payload exceeds 32KB limit' }, { status: 400 });
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ error: 'Theme preference must be a JSON object' }, { status: 400 });
    }

    const sanitized = sanitizeThemePreference(parsed);
    const preference: ThemePreferenceV2 = {
        ...sanitized,
        updatedAt: sanitized.updatedAt > 0 ? sanitized.updatedAt : Date.now(),
    };

    if (isDemoMode()) {
        return NextResponse.json({ success: true, preference, demoLocalOnly: true });
    }

    try {
        const key = getUserThemeKey(userId);
        await prisma.systemSetting.upsert({
            where: { key },
            create: {
                key,
                value: JSON.stringify(preference),
                description: 'Per-user Ascend theme preference',
            },
            update: {
                value: JSON.stringify(preference),
            },
        });

        return NextResponse.json({ success: true, preference });
    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Internal Server Error';
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}
