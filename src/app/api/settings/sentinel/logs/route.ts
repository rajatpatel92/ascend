import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/api-auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';
import { buildWeeklyDigestSummary, loadSentinelDigestSnapshot } from '@/lib/sentinel-engine';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    const authResult = await requireAuth(request, ['ADMIN'], false);
    if (!authResult.authorized) return authResult.response;

    const rateLimited = checkDemoRateLimit(request, 'sentinel-logs-read', 60, 60_000);
    if (rateLimited) return rateLimited;

    try {
        const [logsRaw, snapshot] = await Promise.all([
            prisma.sentinelEventLog.findMany({
                take: 50,
                orderBy: { createdAt: 'desc' },
                include: {
                    channel: { select: { id: true, name: true, channelType: true } },
                },
            }),
            loadSentinelDigestSnapshot(prisma, new Date()),
        ]);

        const weeklyDigestPreview = buildWeeklyDigestSummary(snapshot);

        return NextResponse.json({
            logs: logsRaw.map((l) => ({
                id: l.id,
                ruleType: l.ruleType,
                channelId: l.channelId,
                channel: l.channel,
                dedupeKey: l.dedupeKey,
                title: l.title,
                summary: l.summary,
                status: l.status,
                errorMessage: l.errorMessage,
                createdAt: l.createdAt.toISOString(),
            })),
            weeklyDigestPreview: {
                ...weeklyDigestPreview,
                snapshot,
            },
        });
    } catch (error) {
        console.error('Error loading sentinel logs:', error);
        return NextResponse.json({ error: 'Failed to load sentinel audit log.' }, { status: 500 });
    }
}
