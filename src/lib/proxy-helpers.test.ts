import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildProxyLoginRedirectUrl,
    checkAllowedDomain,
    extractHostname,
} from './proxy-helpers.ts';

describe('proxy-helpers', () => {
    it('extracts hostname cleanly from host headers including ports and IPv6', () => {
        assert.equal(extractHostname('localhost:3000'), 'localhost');
        assert.equal(extractHostname('ascend.example.com'), 'ascend.example.com');
        assert.equal(extractHostname('[::1]:3000'), '[::1]');
        assert.equal(extractHostname(null), '');
    });

    it('enforces ALLOWED_DOMAINS whitelist when configured', () => {
        assert.deepEqual(checkAllowedDomain('evil.com:3000', 'localhost,ascend.local'), {
            allowed: false,
            hostname: 'evil.com',
        });
        assert.deepEqual(checkAllowedDomain('localhost:3000', 'localhost, ascend.local'), {
            allowed: true,
            hostname: 'localhost',
        });
        assert.deepEqual(checkAllowedDomain('anything.com', ''), {
            allowed: true,
            hostname: 'anything.com',
        });
    });

    it('builds login redirect URLs with reason and relative callbackUrl', () => {
        const rootRedirect = buildProxyLoginRedirectUrl(new URL('http://localhost:3000/'), false);
        assert.equal(rootRedirect.toString(), 'http://localhost:3000/login?reason=unauthorized');

        const expiredRedirect = buildProxyLoginRedirectUrl(
            new URL('http://localhost:3000/activities?range=1Y'),
            true
        );
        assert.equal(
            expiredRedirect.toString(),
            'http://localhost:3000/login?reason=expired&callbackUrl=%2Factivities%3Frange%3D1Y'
        );
    });
});
