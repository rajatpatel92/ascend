import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/api-auth';
import { formatSyncRunLogText, getLastFullSyncLogSnapshot } from '@/lib/sync-state';
import { demoForbiddenResponse, isDemoMode } from '@/lib/demo-mode';

export const dynamic = 'force-dynamic';

function buildLogFilename(isoTimestamp: string): string {
    const parsed = new Date(isoTimestamp);
    if (Number.isNaN(parsed.getTime())) {
        return 'ascend-market-sync-log.txt';
    }
    const yyyy = parsed.getUTCFullYear();
    const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(parsed.getUTCDate()).padStart(2, '0');
    const hh = String(parsed.getUTCHours()).padStart(2, '0');
    const min = String(parsed.getUTCMinutes()).padStart(2, '0');
    const ss = String(parsed.getUTCSeconds()).padStart(2, '0');
    return `ascend-market-sync-log-${yyyy}${mm}${dd}-${hh}${min}${ss}.txt`;
}

export async function GET(request: Request) {
    if (isDemoMode()) {
        return demoForbiddenResponse('Sync log downloads are disabled in demo mode.');
    }
    const authResult = await requireAuth(request, ['ADMIN'], true);
    if (!authResult.authorized) {
        return authResult.response;
    }

    const snapshot = getLastFullSyncLogSnapshot();
    if (!snapshot || snapshot.lines.length === 0) {
        return NextResponse.json(
            { error: 'No market sync run log is available yet.' },
            {
                status: 404,
                headers: {
                    'Cache-Control': 'no-store',
                },
            }
        );
    }

    const body = formatSyncRunLogText(snapshot);
    const filename = buildLogFilename(snapshot.finishedAt ?? snapshot.startedAt);

    return new Response(body, {
        status: 200,
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        },
    });
}
