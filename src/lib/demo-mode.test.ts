import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_DEMO_PASSWORD,
    DEFAULT_DEMO_USERNAME,
    DEMO_MAX_BODY_BYTES,
    checkDemoContentLength,
    checkDemoRateLimit,
    checkMemoryRateLimit,
    extractTrustedClientIp,
    getDemoCredentials,
    getDemoPublicConfig,
    getDemoResetIntervalHours,
    getDemoWebsiteUrl,
    isDemoMode,
    readDemoBoundedJson,
    readDemoBoundedText,
    resetMemoryRateLimitForTests,
    validateMaxStringLength,
} from './demo-mode.ts';

describe('demo-mode configuration helpers', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        resetMemoryRateLimitForTests();
        delete process.env.DEMO_MODE;
        delete process.env.DEMO_USERNAME;
        delete process.env.DEMO_PASSWORD;
        delete process.env.DEMO_RESET_INTERVAL_HOURS;
        delete process.env.DEMO_WEBSITE_URL;
        delete process.env.TRUST_CF_HEADERS;
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        resetMemoryRateLimitForTests();
    });

    it('defaults DEMO_MODE to false and hides credentials', () => {
        assert.equal(isDemoMode(), false);
        const cfg = getDemoPublicConfig();
        assert.equal(cfg.enabled, false);
        assert.equal(cfg.username, undefined);
        assert.equal(cfg.password, undefined);
        assert.equal(cfg.websiteUrl, 'https://ascend.air0.net');
    });

    it('enables demo mode only for truthy "true" string (case-insensitive)', () => {
        process.env.DEMO_MODE = 'TRUE';
        assert.equal(isDemoMode(), true);
        const cfg = getDemoPublicConfig();
        assert.equal(cfg.enabled, true);
        assert.equal(cfg.username, DEFAULT_DEMO_USERNAME);
        assert.equal(cfg.password, DEFAULT_DEMO_PASSWORD);
        assert.equal(cfg.resetIntervalHours, 1);

        process.env.DEMO_MODE = '1';
        assert.equal(isDemoMode(), false);
        process.env.DEMO_MODE = 'false';
        assert.equal(isDemoMode(), false);
    });

    it('reads custom credentials and clamps reset interval between 1 and 24 hours', () => {
        process.env.DEMO_USERNAME = ' guest ';
        process.env.DEMO_PASSWORD = ' SecretDemoPass! ';
        assert.deepEqual(getDemoCredentials(), {
            username: 'guest',
            password: 'SecretDemoPass!',
        });

        process.env.DEMO_RESET_INTERVAL_HOURS = '0';
        assert.equal(getDemoResetIntervalHours(), 1);
        process.env.DEMO_RESET_INTERVAL_HOURS = '48';
        assert.equal(getDemoResetIntervalHours(), 24);
        process.env.DEMO_RESET_INTERVAL_HOURS = '3';
        assert.equal(getDemoResetIntervalHours(), 3);
        process.env.DEMO_RESET_INTERVAL_HOURS = 'abc';
        assert.equal(getDemoResetIntervalHours(), 1);
    });

    it('sanitizes DEMO_WEBSITE_URL to http/https origins only', () => {
        process.env.DEMO_WEBSITE_URL = 'javascript:alert(1)';
        assert.equal(getDemoWebsiteUrl(), 'https://ascend.air0.net');

        process.env.DEMO_WEBSITE_URL = 'https://ascend.air0.net/';
        assert.equal(getDemoWebsiteUrl(), 'https://ascend.air0.net');
    });

    it('validates max string lengths cleanly', () => {
        assert.equal(validateMaxStringLength(undefined, 10), true);
        assert.equal(validateMaxStringLength(null, 10), true);
        assert.equal(validateMaxStringLength('abc', 10), true);
        assert.equal(validateMaxStringLength('a'.repeat(11), 10), false);
        assert.equal(validateMaxStringLength(' '.repeat(20) + 'a', 10), false);
        assert.equal(validateMaxStringLength(123, 10), false);
    });
});

describe('demo-mode rate limiting', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        resetMemoryRateLimitForTests();
        process.env.DEMO_MODE = 'true';
        delete process.env.TRUST_CF_HEADERS;
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        resetMemoryRateLimitForTests();
    });

    it('prefers CF-Connecting-IP when trusted and rejects malformed values', () => {
        const req = new Request('https://ascend-demo.air0.net/api/test', {
            headers: {
                'cf-connecting-ip': '203.0.113.10',
                'x-forwarded-for': '198.51.100.1, 198.51.100.2',
            },
        });
        assert.equal(extractTrustedClientIp(req), '203.0.113.10');

        process.env.TRUST_CF_HEADERS = 'false';
        assert.equal(extractTrustedClientIp(req), '198.51.100.2');

        const spoofed = new Request('https://ascend-demo.air0.net/api/test', {
            headers: {
                'cf-connecting-ip': 'invalid header!!<script>',
                'x-forwarded-for': 'bad-ip, 2001:db8::1',
            },
        });
        process.env.TRUST_CF_HEADERS = 'true';
        assert.equal(extractTrustedClientIp(spoofed), '2001:db8::1');
    });

    it('enforces fixed-window limits and resets after window expiry', () => {
        const r1 = checkMemoryRateLimit('auth:1.2.3.4', 2, 10_000, 1000);
        const r2 = checkMemoryRateLimit('auth:1.2.3.4', 2, 10_000, 2000);
        const r3 = checkMemoryRateLimit('auth:1.2.3.4', 2, 10_000, 3000);
        const r4 = checkMemoryRateLimit('auth:1.2.3.4', 2, 10_000, 11_500);

        assert.equal(r1.allowed, true);
        assert.equal(r1.remaining, 1);
        assert.equal(r2.allowed, true);
        assert.equal(r2.remaining, 0);
        assert.equal(r3.allowed, false);
        assert.equal(r3.retryAfterSec, 8);
        assert.equal(r4.allowed, true);
        assert.equal(r4.remaining, 1);
    });

    it('returns 429 response with Retry-After in demo mode and null outside demo mode', () => {
        const req = new Request('https://ascend-demo.air0.net/api/search?q=AAPL', {
            headers: { 'cf-connecting-ip': '198.51.100.42' },
        });
        assert.equal(checkDemoRateLimit(req, 'search', 1, 60_000), null);
        const blocked = checkDemoRateLimit(req, 'search', 1, 60_000);
        assert.ok(blocked);
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get('Retry-After')) >= 1);

        process.env.DEMO_MODE = 'false';
        assert.equal(checkDemoRateLimit(req, 'search', 1, 60_000), null);
    });

    it('bounds memory map size to prevent IP-spoofing heap exhaustion', () => {
        for (let i = 0; i < 5200; i++) {
            const res = checkMemoryRateLimit(`flood:10.0.${Math.floor(i / 256)}.${i % 256}`, 5, 60_000, 1000);
            assert.equal(res.allowed, true);
        }
        // New keys still succeed without error
        const last = checkMemoryRateLimit('flood:fresh', 1, 60_000, 1000);
        assert.equal(last.allowed, true);
        const blocked = checkMemoryRateLimit('flood:fresh', 1, 60_000, 1001);
        assert.equal(blocked.allowed, false);
    });
});

describe('demo-mode streaming body limits', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        process.env.DEMO_MODE = 'true';
    });

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it('rejects oversized Content-Length in demo mode and allows outside demo mode', () => {
        const req = new Request('https://ascend-demo.air0.net/api/activities', {
            method: 'POST',
            headers: { 'content-length': String(DEMO_MAX_BODY_BYTES + 1) },
            body: 'x',
        });
        const blocked = checkDemoContentLength(req);
        assert.ok(blocked);
        assert.equal(blocked.status, 413);

        const okReq = new Request('https://ascend-demo.air0.net/api/activities', {
            method: 'POST',
            headers: { 'content-length': String(DEMO_MAX_BODY_BYTES) },
            body: 'x',
        });
        assert.equal(checkDemoContentLength(okReq), null);

        const multiReq = new Request('https://ascend-demo.air0.net/api/activities', {
            method: 'POST',
            headers: { 'content-length': `10, ${DEMO_MAX_BODY_BYTES + 5}` },
            body: 'x',
        });
        assert.equal(checkDemoContentLength(multiReq)?.status, 413);

        process.env.DEMO_MODE = 'false';
        assert.equal(checkDemoContentLength(req), null);
    });

    it('cancels oversized chunked ReadableStream without Content-Length', async () => {
        let cancelled = false;
        let pulls = 0;
        const chunk = new Uint8Array(64);
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulls += 1;
                if (pulls > 10) {
                    controller.close();
                    return;
                }
                controller.enqueue(chunk);
            },
            cancel() {
                cancelled = true;
            },
        });

        const req = new Request('https://ascend-demo.air0.net/api/activities', {
            method: 'POST',
            body: stream,
            duplex: 'half',
        } as RequestInit & { duplex: 'half' });

        const result = await readDemoBoundedText(req, 100);
        assert.equal(result.ok, false);
        assert.equal(result.response.status, 413);
        assert.equal(cancelled, true);
        assert.ok(pulls <= 2);
    });

    it('parses valid JSON, returns 400 on malformed JSON, and bypasses cap outside demo mode', async () => {
        const validReq = new Request('https://ascend-demo.air0.net/api/test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ hello: 'world' }),
        });
        const valid = await readDemoBoundedJson<{ hello: string }>(validReq, 100);
        assert.equal(valid.ok, true);
        assert.deepEqual(valid.data, { hello: 'world' });

        const badReq = new Request('https://ascend-demo.air0.net/api/test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{not-json',
        });
        const bad = await readDemoBoundedJson(badReq, 100);
        assert.equal(bad.ok, false);
        assert.equal(bad.response.status, 400);

        const oversizedText = JSON.stringify({ data: 'a'.repeat(200) });
        const overReq = new Request('https://ascend-demo.air0.net/api/test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: oversizedText,
        });
        const over = await readDemoBoundedJson(overReq, 100);
        assert.equal(over.ok, false);
        assert.equal(over.response.status, 413);

        process.env.DEMO_MODE = 'false';
        const bypassReq = new Request('https://ascend-demo.air0.net/api/test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: oversizedText,
        });
        const bypassed = await readDemoBoundedJson<{ data: string }>(bypassReq, 100);
        assert.equal(bypassed.ok, true);
        assert.equal(bypassed.data.data.length, 200);
    });
});

