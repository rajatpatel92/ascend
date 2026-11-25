import { sanitizeRelativeCallbackPath } from './auth-session.ts';

export interface DomainCheckResult {
    allowed: boolean;
    hostname: string;
}

export function extractHostname(hostHeader: string | null | undefined): string {
    const raw = (hostHeader || '').trim();
    if (!raw) return '';
    if (raw.startsWith('[')) {
        const endIdx = raw.indexOf(']');
        if (endIdx !== -1) {
            return raw.slice(0, endIdx + 1);
        }
    }
    return raw.split(':')[0] || '';
}

export function checkAllowedDomain(
    hostHeader: string | null | undefined,
    allowedDomainsEnv: string | undefined
): DomainCheckResult {
    const allowedDomains = (allowedDomainsEnv || '')
        .split(',')
        .map((domain) => domain.trim())
        .filter((domain) => domain.length > 0);

    const hostname = extractHostname(hostHeader);

    if (allowedDomains.length > 0 && !allowedDomains.includes(hostname)) {
        return { allowed: false, hostname };
    }

    return { allowed: true, hostname };
}

export function buildProxyLoginRedirectUrl(nextUrl: URL, hasSessionCookie: boolean): URL {
    const loginUrl = new URL(nextUrl.toString());
    loginUrl.pathname = '/login';
    loginUrl.search = '';
    loginUrl.hash = '';

    loginUrl.searchParams.set('reason', hasSessionCookie ? 'expired' : 'unauthorized');

    const relativeTarget = `${nextUrl.pathname}${nextUrl.search}`;
    const safeCallback = sanitizeRelativeCallbackPath(relativeTarget);
    if (safeCallback) {
        loginUrl.searchParams.set('callbackUrl', safeCallback);
    }

    return loginUrl;
}
