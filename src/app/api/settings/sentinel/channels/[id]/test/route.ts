import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import {
    decryptChannelConfig,
    dispatchSentinelMessage,
    type SentinelChannelType,
} from '@/lib/sentinel-engine';

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> }
) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-test-ping', 10, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const { id } = await context.params;
        const channel = await prisma.sentinelChannel.findUnique({ where: { id } });
        if (!channel) {
            return NextResponse.json({ error: 'Sentinel channel not found.' }, { status: 404 });
        }

        let config;
        try {
            config = decryptChannelConfig(channel);
        } catch {
            return NextResponse.json({ error: 'Failed to decrypt stored channel credentials.' }, { status: 500 });
        }

        const now = new Date();
        const title = 'Ascend Sentinel Test Ping';
        const summary = `Self-hosted alert test for "${channel.name}" (${channel.channelType}) at ${now.toISOString()}.`;
        const dispatchRes = await dispatchSentinelMessage(
            channel.channelType as SentinelChannelType,
            config,
            { title, summary }
        );

        await prisma.sentinelChannel.update({
            where: { id: channel.id },
            data: { lastTestAt: now, lastTestStatus: dispatchRes.status },
        });

        const log = await prisma.sentinelEventLog.create({
            data: {
                ruleType: 'TEST_PING',
                channelId: channel.id,
                dedupeKey: `TEST_PING:${channel.id}:${now.getTime()}`,
                title,
                summary,
                status: dispatchRes.status,
                errorMessage: dispatchRes.errorMessage,
            },
        });

        return NextResponse.json({
            status: dispatchRes.status,
            errorMessage: dispatchRes.errorMessage,
            lastTestAt: now.toISOString(),
            logId: log.id,
        });
    } catch (error) {
        console.error('Error testing sentinel channel:', error);
        return NextResponse.json({ error: 'Failed to send test ping.' }, { status: 500 });
    }
}
