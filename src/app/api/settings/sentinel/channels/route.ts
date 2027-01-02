import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import {
    DEMO_ENTITY_LIMITS,
    DEMO_MAX_BODY_BYTES,
    checkDemoRateLimit,
    demoLimitResponse,
    isDemoMode,
    readDemoBoundedJson,
} from '@/lib/demo-mode';
import {
    VALID_SENTINEL_CHANNEL_TYPES,
    decryptChannelConfig,
    encryptChannelConfig,
    maskChannelConfig,
    validateSentinelUrl,
    validateSmtpHost,
    type SentinelChannelConfig,
    type SentinelChannelType,
} from '@/lib/sentinel-engine';

export const dynamic = 'force-dynamic';
const SENTINEL_CHANNEL_LOCK_ID = 30201;

function validateAndExtractConfig(
    channelType: SentinelChannelType,
    raw: Record<string, unknown>
): { ok: true; config: SentinelChannelConfig } | { ok: false; error: string } {
    if (channelType === 'NTFY') {
        const serverUrl = typeof raw.serverUrl === 'string' && raw.serverUrl.trim() ? raw.serverUrl.trim() : 'https://ntfy.sh';
        const urlCheck = validateSentinelUrl(serverUrl);
        if (!urlCheck.ok) return urlCheck;
        const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
        if (!topic || !/^[a-zA-Z0-9._-]{2,80}$/.test(topic)) {
            return { ok: false, error: 'Valid ntfy topic (2–80 alphanumeric, ., _, -) is required.' };
        }
        const authToken = typeof raw.authToken === 'string' && raw.authToken.trim() ? raw.authToken.trim() : undefined;
        return { ok: true, config: { serverUrl: urlCheck.url.toString().replace(/\/+$/, ''), topic, authToken } };
    }
    if (channelType === 'TELEGRAM') {
        const botToken = typeof raw.botToken === 'string' ? raw.botToken.trim() : '';
        const chatId = typeof raw.chatId === 'string' ? raw.chatId.trim() : '';
        if (!botToken || botToken.length < 10) return { ok: false, error: 'Valid Telegram botToken is required.' };
        if (!chatId) return { ok: false, error: 'Telegram chatId is required.' };
        return { ok: true, config: { botToken, chatId } };
    }
    if (channelType === 'SMTP') {
        const hostCheck = validateSmtpHost(typeof raw.host === 'string' ? raw.host : '');
        if (!hostCheck.ok) return hostCheck;
        const port = raw.port !== undefined && raw.port !== '' ? Number(raw.port) : raw.secure ? 465 : 587;
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            return { ok: false, error: 'SMTP port must be between 1 and 65535.' };
        }
        const from = typeof raw.from === 'string' ? raw.from.trim() : '';
        const to = typeof raw.to === 'string' ? raw.to.trim() : '';
        if (!from || !from.includes('@') || !to || !to.includes('@')) {
            return { ok: false, error: 'Valid SMTP from and to email addresses are required.' };
        }
        const username = typeof raw.username === 'string' && raw.username.trim() ? raw.username.trim() : undefined;
        const password = typeof raw.password === 'string' && raw.password.trim() ? raw.password.trim() : undefined;
        return {
            ok: true,
            config: { host: hostCheck.host, port, secure: Boolean(raw.secure), username, password, from, to },
        };
    }
    // DISCORD / SLACK
    const webhookUrl = typeof raw.webhookUrl === 'string' ? raw.webhookUrl.trim() : '';
    const check = validateSentinelUrl(webhookUrl);
    if (!check.ok) return check;
    return { ok: true, config: { webhookUrl: check.url.toString() } };
}

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-channels-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const rows = await prisma.sentinelChannel.findMany({ orderBy: { createdAt: 'asc' } });
        const channels = rows.map((row) => {
            let masked = { endpointHint: 'Encrypted', lastFour: null as string | null };
            try {
                const dec = decryptChannelConfig(row);
                masked = maskChannelConfig(row.channelType as SentinelChannelType, dec);
            } catch {
                // Keep safe fallback if secret key rotated
            }
            return {
                id: row.id,
                name: row.name,
                channelType: row.channelType,
                isEnabled: row.isEnabled,
                masked,
                lastTestAt: row.lastTestAt ? row.lastTestAt.toISOString() : null,
                lastTestStatus: row.lastTestStatus,
                createdAt: row.createdAt.toISOString(),
                updatedAt: row.updatedAt.toISOString(),
            };
        });
        return NextResponse.json({ channels, demoMode: isDemoMode() });
    } catch (error) {
        console.error('Error loading sentinel channels:', error);
        return NextResponse.json({ error: 'Failed to load sentinel channels.' }, { status: 500 });
    }
}

export async function POST(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-channels-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const maxLen = isDemoMode() ? DEMO_ENTITY_LIMITS.maxStringLength : 120;
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > maxLen) {
            return NextResponse.json({ error: `name is required and must be at most ${maxLen} characters.` }, { status: 400 });
        }

        const rawType = typeof body.channelType === 'string' ? body.channelType.trim().toUpperCase() : '';
        if (!(VALID_SENTINEL_CHANNEL_TYPES as readonly string[]).includes(rawType)) {
            return NextResponse.json({ error: 'channelType must be NTFY, TELEGRAM, DISCORD, SLACK, or SMTP.' }, { status: 400 });
        }
        const channelType = rawType as SentinelChannelType;

        const rawConfig = body.config && typeof body.config === 'object' ? (body.config as Record<string, unknown>) : {};
        const validated = validateAndExtractConfig(channelType, rawConfig);
        if (!validated.ok) {
            return NextResponse.json({ error: validated.error }, { status: 400 });
        }

        let encrypted;
        try {
            encrypted = encryptChannelConfig(validated.config);
        } catch (err) {
            return NextResponse.json(
                { error: err instanceof Error ? err.message : 'Encryption secret unavailable.' },
                { status: 500 }
            );
        }

        const txResult = await prisma.$transaction(async (tx) => {
            if (isDemoMode()) {
                try {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SENTINEL_CHANNEL_LOCK_ID})`;
                } catch {
                    // Ignore for non-Postgres test doubles
                }
                const count = await tx.sentinelChannel.count();
                if (count >= DEMO_ENTITY_LIMITS.maxSentinelChannels) {
                    return {
                        ok: false as const,
                        response: demoLimitResponse('sentinel channels', DEMO_ENTITY_LIMITS.maxSentinelChannels),
                    };
                }
            }
            const created = await tx.sentinelChannel.create({
                data: {
                    name,
                    channelType,
                    isEnabled: body.isEnabled !== false,
                    encryptedConfig: encrypted.encryptedConfig,
                    configIv: encrypted.configIv,
                    configAuthTag: encrypted.configAuthTag,
                },
            });
            return { ok: true as const, created };
        });

        if (!txResult.ok) return txResult.response;
        const row = txResult.created;
        return NextResponse.json(
            {
                id: row.id,
                name: row.name,
                channelType: row.channelType,
                isEnabled: row.isEnabled,
                masked: maskChannelConfig(channelType, validated.config),
                lastTestAt: null,
                lastTestStatus: null,
                createdAt: row.createdAt.toISOString(),
                updatedAt: row.updatedAt.toISOString(),
            },
            { status: 201 }
        );
    } catch (error) {
        console.error('Error creating sentinel channel:', error);
        return NextResponse.json({ error: 'Failed to create sentinel channel.' }, { status: 500 });
    }
}
