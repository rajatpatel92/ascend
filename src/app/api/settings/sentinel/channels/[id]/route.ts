import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { DEMO_MAX_BODY_BYTES, checkDemoRateLimit, readDemoBoundedJson } from '@/lib/demo-mode';
import {
    decryptChannelConfig,
    encryptChannelConfig,
    maskChannelConfig,
    validateSentinelUrl,
    validateSmtpHost,
    type SentinelChannelConfig,
    type SentinelChannelType,
} from '@/lib/sentinel-engine';

export async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-channels-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const existing = await prisma.sentinelChannel.findUnique({ where: { id } });
        if (!existing) {
            return NextResponse.json({ error: 'Sentinel channel not found.' }, { status: 404 });
        }

        const bounded = await readDemoBoundedJson<Record<string, unknown>>(request, DEMO_MAX_BODY_BYTES);
        if (!bounded.ok) return bounded.response;
        const body = bounded.data && typeof bounded.data === 'object' ? bounded.data : {};

        const data: Record<string, unknown> = {};
        if (body.name !== undefined) {
            const nextName = typeof body.name === 'string' ? body.name.trim() : '';
            if (!nextName || nextName.length > 120) {
                return NextResponse.json({ error: 'name must be 1–120 characters.' }, { status: 400 });
            }
            data.name = nextName;
        }
        if (body.isEnabled !== undefined) {
            data.isEnabled = Boolean(body.isEnabled);
        }

        let nextConfig: SentinelChannelConfig | null = null;
        if (body.config && typeof body.config === 'object') {
            const rawCfg = body.config as Record<string, unknown>;
            let currentCfg: SentinelChannelConfig = {};
            try {
                currentCfg = decryptChannelConfig(existing);
            } catch {
                currentCfg = {};
            }
            nextConfig = { ...currentCfg };
            const chType = existing.channelType as SentinelChannelType;
            if (chType === 'NTFY') {
                if (rawCfg.serverUrl !== undefined) {
                    const chk = validateSentinelUrl(String(rawCfg.serverUrl));
                    if (!chk.ok) return NextResponse.json({ error: chk.error }, { status: 400 });
                    nextConfig.serverUrl = chk.url.toString().replace(/\/+$/, '');
                }
                if (rawCfg.topic !== undefined) {
                    const topic = String(rawCfg.topic).trim();
                    if (!topic || !/^[a-zA-Z0-9._-]{2,80}$/.test(topic)) {
                        return NextResponse.json(
                            { error: 'Valid ntfy topic (2–80 alphanumeric, ., _, -) is required.' },
                            { status: 400 }
                        );
                    }
                    nextConfig.topic = topic;
                }
                if (rawCfg.authToken !== undefined) nextConfig.authToken = String(rawCfg.authToken).trim() || undefined;
            } else if (chType === 'TELEGRAM') {
                if (rawCfg.botToken !== undefined && String(rawCfg.botToken).trim()) {
                    const botToken = String(rawCfg.botToken).trim();
                    if (botToken.length < 10) {
                        return NextResponse.json({ error: 'Valid Telegram botToken is required.' }, { status: 400 });
                    }
                    nextConfig.botToken = botToken;
                }
                if (rawCfg.chatId !== undefined) {
                    const chatId = String(rawCfg.chatId).trim();
                    if (!chatId) {
                        return NextResponse.json({ error: 'Telegram chatId is required.' }, { status: 400 });
                    }
                    nextConfig.chatId = chatId;
                }
            } else if (chType === 'SMTP') {
                if (rawCfg.host !== undefined) {
                    const chk = validateSmtpHost(String(rawCfg.host));
                    if (!chk.ok) return NextResponse.json({ error: chk.error }, { status: 400 });
                    nextConfig.host = chk.host;
                }
                if (rawCfg.port !== undefined) {
                    const port = Number(rawCfg.port);
                    if (!Number.isInteger(port) || port < 1 || port > 65535) {
                        return NextResponse.json({ error: 'SMTP port must be between 1 and 65535.' }, { status: 400 });
                    }
                    nextConfig.port = port;
                }
                if (rawCfg.secure !== undefined) nextConfig.secure = Boolean(rawCfg.secure);
                if (rawCfg.from !== undefined) {
                    const from = String(rawCfg.from).trim();
                    if (!from || !from.includes('@') || /[\r\n\s]/.test(from)) {
                        return NextResponse.json({ error: 'Valid SMTP from email address is required.' }, { status: 400 });
                    }
                    nextConfig.from = from;
                }
                if (rawCfg.to !== undefined) {
                    const to = String(rawCfg.to).trim();
                    if (!to || !to.includes('@') || /[\r\n\s]/.test(to)) {
                        return NextResponse.json({ error: 'Valid SMTP to email address is required.' }, { status: 400 });
                    }
                    nextConfig.to = to;
                }
                if (rawCfg.username !== undefined) nextConfig.username = String(rawCfg.username).trim() || undefined;
                if (rawCfg.password !== undefined && String(rawCfg.password).trim()) nextConfig.password = String(rawCfg.password).trim();
            } else if (rawCfg.webhookUrl !== undefined) {
                const chk = validateSentinelUrl(String(rawCfg.webhookUrl));
                if (!chk.ok) return NextResponse.json({ error: chk.error }, { status: 400 });
                nextConfig.webhookUrl = chk.url.toString();
            }
            const enc = encryptChannelConfig(nextConfig);
            data.encryptedConfig = enc.encryptedConfig;
            data.configIv = enc.configIv;
            data.configAuthTag = enc.configAuthTag;
        }

        const updated = await prisma.sentinelChannel.update({ where: { id }, data });
        let masked = { endpointHint: 'Encrypted', lastFour: null as string | null };
        try {
            const dec = nextConfig ?? decryptChannelConfig(updated);
            masked = maskChannelConfig(updated.channelType as SentinelChannelType, dec);
        } catch {
            // safe fallback
        }
        return NextResponse.json({
            id: updated.id,
            name: updated.name,
            channelType: updated.channelType,
            isEnabled: updated.isEnabled,
            masked,
            lastTestAt: updated.lastTestAt ? updated.lastTestAt.toISOString() : null,
            lastTestStatus: updated.lastTestStatus,
            createdAt: updated.createdAt.toISOString(),
            updatedAt: updated.updatedAt.toISOString(),
        });
    } catch (error) {
        console.error('Error updating sentinel channel:', error);
        return NextResponse.json({ error: 'Failed to update sentinel channel.' }, { status: 500 });
    }
}

export async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-channels-write', 20, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const existing = await prisma.sentinelChannel.findUnique({ where: { id }, select: { id: true } });
        if (!existing) {
            return NextResponse.json({ error: 'Sentinel channel not found.' }, { status: 404 });
        }
        await prisma.sentinelChannel.delete({ where: { id } });
        return NextResponse.json({ success: true, id });
    } catch (error) {
        console.error('Error deleting sentinel channel:', error);
        return NextResponse.json({ error: 'Failed to delete sentinel channel.' }, { status: 500 });
    }
}
