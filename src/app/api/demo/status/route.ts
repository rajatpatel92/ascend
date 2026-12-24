import { NextResponse } from 'next/server';
import { checkDemoRateLimit, getDemoWebsiteUrl, isDemoMode } from '@/lib/demo-mode';
import { getDemoResetStatus } from '@/lib/demo-reset';
import { DEMO_X_ROBOTS_TAG } from '@/lib/root-metadata';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    if (!isDemoMode()) {
        return NextResponse.json({ enabled: false });
    }

    const rateLimited = checkDemoRateLimit(request, 'demo-status', 60, 60_000);
    if (rateLimited) return rateLimited;

    const status = await getDemoResetStatus();
    return NextResponse.json(
        {
            enabled: true,
            resetIntervalHours: status.resetIntervalHours,
            lastResetAt: status.lastResetAt,
            nextResetAt: status.nextResetAt,
            websiteUrl: getDemoWebsiteUrl(),
        },
        {
            headers: {
                'Cache-Control': 'no-store',
                'X-Robots-Tag': DEMO_X_ROBOTS_TAG,
            },
        }
    );
}
