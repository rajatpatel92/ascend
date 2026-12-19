import type { NextRequest } from 'next/server';
import { handlers } from '@/auth';
import { checkDemoRateLimit } from '@/lib/demo-mode';

export const GET = handlers.GET;

export async function POST(req: NextRequest) {
    const rateLimited = checkDemoRateLimit(req, 'auth-login', 15, 60_000);
    if (rateLimited) return rateLimited;
    return handlers.POST(req);
}
