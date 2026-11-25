import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    INACTIVITY_TIMEOUT_MS,
    buildLoginUrl,
    getAuthReasonMessage,
    hasSessionCookieName,
    isInactivityExpired,
    normalizeAuthReason,
    parseLastActivityTimestamp,
    sanitizeRelativeCallbackPath,
    shouldEnforceInactivity,
} from './auth-session.ts';

describe('auth-session helpers', () => {
    it('normalizes valid auth logout reasons and rejects unknown ones', () => {
        assert.equal(normalizeAuthReason('inactivity'), 'inactivity');
        assert.equal(normalizeAuthReason(' EXPIRED '), 'expired');
        assert.equal(normalizeAuthReason('unauthorized'), 'unauthorized');
        assert.equal(normalizeAuthReason('signed_out'), 'signed_out');
        assert.equal(normalizeAuthReason('unknown'), null);
        assert.equal(normalizeAuthReason(null), null);
    });

    it('returns clear messaging for each logout/unauthorized reason', () => {
        assert.match(getAuthReasonMessage('inactivity')?.title ?? '', /inactivity/i);
        assert.match(getAuthReasonMessage('expired')?.title ?? '', /expired/i);
        assert.match(getAuthReasonMessage('unauthorized')?.title ?? '', /not logged in/i);
        assert.match(getAuthReasonMessage('signed_out')?.title ?? '', /signed out/i);
        assert.equal(getAuthReasonMessage(null), null);
    });

    it('sanitizes relative callback paths and blocks unsafe or redundant targets', () => {
        assert.equal(sanitizeRelativeCallbackPath('/activities?range=1Y'), '/activities?range=1Y');
        assert.equal(sanitizeRelativeCallbackPath('/settings/users'), '/settings/users');
        assert.equal(sanitizeRelativeCallbackPath('/'), null);
        assert.equal(sanitizeRelativeCallbackPath('/login'), null);
        assert.equal(sanitizeRelativeCallbackPath('/login?reason=expired'), null);
        assert.equal(sanitizeRelativeCallbackPath('//evil.com'), null);
        assert.equal(sanitizeRelativeCallbackPath('/\\evil.com'), null);
        assert.equal(sanitizeRelativeCallbackPath('https://evil.com/activities'), null);
    });

    it('builds login URLs cleanly with reason and safe callbackUrl', () => {
        assert.equal(buildLoginUrl('unauthorized', '/'), '/login?reason=unauthorized');
        assert.equal(
            buildLoginUrl('expired', '/activities?filter=buy'),
            '/login?reason=expired&callbackUrl=%2Factivities%3Ffilter%3Dbuy'
        );
        assert.equal(
            buildLoginUrl('inactivity', 'https://evil.com'),
            '/login?reason=inactivity'
        );
    });

    it('evaluates inactivity timestamps and enforcement rules accurately', () => {
        assert.equal(parseLastActivityTimestamp('1700000000000'), 1700000000000);
        assert.equal(parseLastActivityTimestamp('0'), null);
        assert.equal(parseLastActivityTimestamp('-100'), null);
        assert.equal(parseLastActivityTimestamp('not-a-number'), null);

        const now = 1_700_000_000_000;
        assert.equal(isInactivityExpired(null, now), false);
        assert.equal(isInactivityExpired(now - INACTIVITY_TIMEOUT_MS + 1000, now), false);
        assert.equal(isInactivityExpired(now - INACTIVITY_TIMEOUT_MS, now), true);
        assert.equal(isInactivityExpired(now - INACTIVITY_TIMEOUT_MS - 5000, now), true);

        assert.equal(shouldEnforceInactivity('authenticated', null), true);
        assert.equal(shouldEnforceInactivity('authenticated', 'false'), true);
        assert.equal(shouldEnforceInactivity('authenticated', 'true'), false);
        assert.equal(shouldEnforceInactivity('unauthenticated', 'false'), false);
        assert.equal(shouldEnforceInactivity('loading', null), false);
    });

    it('detects standard and chunked NextAuth session cookie names', () => {
        assert.equal(hasSessionCookieName(['authjs.csrf-token']), false);
        assert.equal(hasSessionCookieName(['authjs.session-token']), true);
        assert.equal(hasSessionCookieName(['__Secure-authjs.session-token.0']), true);
        assert.equal(hasSessionCookieName(['next-auth.session-token']), true);
        assert.equal(hasSessionCookieName(['__Secure-next-auth.session-token.1']), true);
    });
});
