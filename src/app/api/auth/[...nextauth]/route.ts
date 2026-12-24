import { NextRequest } from 'next/server';
import { handlers } from '@/auth';
import { checkDemoRateLimit, isDemoMode, readDemoBoundedText } from '@/lib/demo-mode';
import { DEMO_X_ROBOTS_TAG } from '@/lib/root-metadata';

const AUTH_MAX_BODY_BYTES = 16 * 1024;

export async function GET(req: NextRequest) {
    const rateLimited = checkDemoRateLimit(req, 'auth-read', 60, 60_000);
    if (rateLimited) return rateLimited;
    const res = await handlers.GET(req);
    if (isDemoMode() && res instanceof Response) {
        const headers = new Headers(res.headers);
        headers.set('X-Robots-Tag', DEMO_X_ROBOTS_TAG);
        return new Response(res.body, {
            status: res.status,
            statusText: res.statusText,
            headers,
        });
    }
    return res;
}

export async function POST(req: NextRequest) {
    const rateLimited = checkDemoRateLimit(req, 'auth-login', 15, 60_000);
    if (rateLimited) return rateLimited;

    if (!isDemoMode()) {
        return handlers.POST(req);
    }

    const bounded = await readDemoBoundedText(req, AUTH_MAX_BODY_BYTES);
    if (!bounded.ok) return bounded.response;

    const headers = new Headers(req.headers);
    headers.delete('transfer-encoding');
    headers.set('content-length', String(new TextEncoder().encode(bounded.text).byteLength));

    const boundedReq = new NextRequest(req.url, {
        method: req.method,
        headers,
        body: bounded.text,
    });
    return handlers.POST(boundedReq);
}

