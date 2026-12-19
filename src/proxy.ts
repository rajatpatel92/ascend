import { NextRequest, NextResponse } from 'next/server';
import NextAuth from 'next-auth';
import { authConfig } from './auth.config';
import { hasSessionCookieName } from './lib/auth-session';
import { buildProxyLoginRedirectUrl, checkAllowedDomain } from './lib/proxy-helpers';
import { isDemoMode } from './lib/demo-mode';

const { auth } = NextAuth(authConfig);

const authProxy = auth((req) => {
    const pathname = req.nextUrl.pathname;

    if (pathname.startsWith('/api/auth') || pathname === '/login' || pathname.startsWith('/login/') || pathname === '/robots.txt') {
        return NextResponse.next();
    }

    if (!req.auth?.user) {
        const hasSessionCookie = hasSessionCookieName(
            req.cookies.getAll().map((cookie) => cookie.name)
        );
        const loginUrl = buildProxyLoginRedirectUrl(req.nextUrl, hasSessionCookie);
        return NextResponse.redirect(loginUrl);
    }

    return NextResponse.next();
});

export default async function proxy(req: NextRequest, event: unknown) {
    const domainCheck = checkAllowedDomain(
        req.headers.get('host'),
        process.env.ALLOWED_DOMAINS
    );

    if (!domainCheck.allowed) {
        console.warn(`[Security] Blocked access attempt from unauthorized domain: ${domainCheck.hostname}`);
        return new NextResponse(`Forbidden: Unauthorized Domain (${domainCheck.hostname})`, { status: 403 });
    }

    const res = await (authProxy as (req: NextRequest, event: unknown) => Response | Promise<Response>)(req, event);
    if (isDemoMode() && res instanceof Response) {
        try {
            res.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
            return res;
        } catch {
            const headers = new Headers(res.headers);
            headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
            return new Response(res.body, {
                status: res.status,
                statusText: res.statusText,
                headers,
            });
        }
    }
    return res;
}

export const config = {
    // https://nextjs.org/docs/app/building-your-application/routing/middleware#matcher
    matcher: ['/((?!api|_next/static|_next/image|favicon.ico|favicon.svg|favicon.png|icon.png|icon-192.png|logo.png|logo.jpg|sw.js|workbox-.*|manifest.json).*)'],
};
