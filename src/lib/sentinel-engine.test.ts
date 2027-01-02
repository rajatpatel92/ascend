import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildWeeklyDigestSummary,
    decryptChannelConfig,
    dispatchSentinelMessage,
    encryptChannelConfig,
    evaluateSentinelRules,
    maskChannelConfig,
    validateSentinelUrl,
    validateSmtpHost,
} from './sentinel-engine.ts';

test('validateSentinelUrl blocks non-HTTP schemes, credentials, cloud metadata, loopback, RFC-1918, and IPv4-mapped IPv6', () => {
    assert.equal(validateSentinelUrl('file:///etc/passwd').ok, false);
    assert.equal(validateSentinelUrl('https://user:pass@example.com/hook').ok, false);
    assert.equal(validateSentinelUrl('http://169.254.169.254/latest/meta-data/').ok, false);
    assert.equal(validateSentinelUrl('http://metadata.google.internal/computeMetadata/v1/').ok, false);
    assert.equal(validateSentinelUrl('http://0.0.0.0/hook').ok, false);
    assert.equal(validateSentinelUrl('http://127.0.0.1:8080/ntfy').ok, false);
    assert.equal(validateSentinelUrl('http://10.0.0.5/hook').ok, false);
    assert.equal(validateSentinelUrl('http://172.16.0.1/hook').ok, false);
    assert.equal(validateSentinelUrl('http://192.168.1.2/hook').ok, false);
    assert.equal(validateSentinelUrl('http://[::1]/hook').ok, false);
    assert.equal(validateSentinelUrl('http://[fe80::1]/hook').ok, false);
    assert.equal(validateSentinelUrl('http://[::ffff:127.0.0.1]/hook').ok, false);
    assert.equal(validateSentinelUrl('http://[::ffff:169.254.169.254]/hook').ok, false);
    assert.equal(validateSentinelUrl('http://[::ffff:7f00:1]/hook').ok, false);
    assert.equal(validateSentinelUrl('http://[0:0:0:0:0:ffff:169.254.169.254]/latest/meta-data/').ok, false);
    assert.equal(validateSentinelUrl('http://[0000:0000:0000:0000:0000:0000:0000:0001]/hook').ok, false);

    // Public HTTPS allowed
    assert.equal(validateSentinelUrl('https://ntfy.sh/my-secret-topic').ok, true);

    // When allowPrivate=true, loopback/LAN allowed BUT metadata remains strictly blocked!
    assert.equal(validateSentinelUrl('http://192.168.1.10:8080/ntfy', { allowPrivate: true }).ok, true);
    assert.equal(validateSentinelUrl('http://127.0.0.1:8080/ntfy', { allowPrivate: true }).ok, true);
    assert.equal(validateSentinelUrl('http://169.254.169.254/latest/meta-data/', { allowPrivate: true }).ok, false);
    assert.equal(validateSentinelUrl('http://[::ffff:169.254.169.254]/hook', { allowPrivate: true }).ok, false);
    assert.equal(validateSentinelUrl('http://[0:0:0:0:0:ffff:169.254.169.254]/hook', { allowPrivate: true }).ok, false);
    assert.equal(validateSmtpHost('169.254.169.254', { allowPrivate: true }).ok, false);
    assert.equal(validateSmtpHost('smtp.fastmail.com').ok, true);
});

test('encryptChannelConfig / decryptChannelConfig round-trips and maskChannelConfig hides secrets', () => {
    const prev = process.env.NEXTAUTH_SECRET;
    process.env.NEXTAUTH_SECRET = 'test-secret-key-at-least-32-chars-long!!';
    try {
        const cfg = { webhookUrl: 'https://discord.com/api/webhooks/12345/super-secret-token-9876' };
        const enc = encryptChannelConfig(cfg);
        assert.ok(enc.encryptedConfig && enc.configIv && enc.configAuthTag);
        assert.ok(!enc.encryptedConfig.includes('super-secret-token'));
        const dec = decryptChannelConfig(enc);
        assert.deepEqual(dec, cfg);

        const masked = maskChannelConfig('DISCORD', cfg);
        assert.ok(!JSON.stringify(masked).includes('super-secret-token'));
        assert.equal(masked.lastFour, '9876');
    } finally {
        if (prev === undefined) delete process.env.NEXTAUTH_SECRET;
        else process.env.NEXTAUTH_SECRET = prev;
    }
});

test('dispatchSentinelMessage returns SKIPPED_DEMO in DEMO_MODE with zero egress', async () => {
    const prev = process.env.DEMO_MODE;
    process.env.DEMO_MODE = 'true';
    try {
        const res = await dispatchSentinelMessage(
            'DISCORD',
            { webhookUrl: 'https://discord.com/api/webhooks/1/abc' },
            { title: 'Test', summary: 'Hello' }
        );
        assert.deepEqual(res, { status: 'SKIPPED_DEMO', errorMessage: null });
    } finally {
        if (prev === undefined) delete process.env.DEMO_MODE;
        else process.env.DEMO_MODE = prev;
    }
});

test('evaluateSentinelRules and buildWeeklyDigestSummary emit deterministic dedupeKeys', () => {
    const snapshot = {
        currency: 'CAD',
        asOfDate: '2027-01-03',
        upcomingVests: [{ symbol: 'MSFT', grantName: '2025 Refresh', vestDate: '2027-01-10', shares: 40 }],
        upcomingMaturities: [{ name: 'EQ GIC', issuer: 'EQ Bank', maturityDate: '2027-01-20', daysLeft: 17, amount: 35000, currency: 'CAD' }],
        expiringOptions: [{ symbol: 'AAPL', optionType: 'PUT', side: 'SHORT', strikePrice: 210, expiryDate: '2027-01-15', dte: 12 }],
        contributionDeadlines: [{ label: 'RRSP Deadline', deadlineDate: '2027-03-01', daysLeft: 57 }],
        openGrantCount: 1,
        activeFixedIncomeCount: 1,
        openOptionCount: 1,
    };

    const messages = evaluateSentinelRules(snapshot, [
        { ruleType: 'RSU_VEST', isEnabled: true, paramsJson: { leadDays: 14 } },
        { ruleType: 'MATURITY', isEnabled: true, paramsJson: { leadDays: 30 } },
        { ruleType: 'OPTION_EXPIRY', isEnabled: true, paramsJson: { leadDays: 14 } },
        { ruleType: 'CONTRIBUTION_DEADLINE', isEnabled: true, paramsJson: { leadDays: 30 } }, // 57 > 30 -> excluded
        { ruleType: 'WEEKLY_DIGEST', isEnabled: true, paramsJson: {} },
    ]);

    assert.equal(messages.length, 4);
    assert.equal(messages[0].dedupeKey, 'RSU_VEST:MSFT:2027-01-10');
    assert.equal(messages[1].dedupeKey, 'MATURITY:EQ GIC:2027-01-20');
    assert.equal(messages[2].dedupeKey, 'OPTION_EXPIRY:AAPL:210:2027-01-15');
    assert.ok(messages[3].dedupeKey.startsWith('WEEKLY_DIGEST:global:2026-W53') || messages[3].dedupeKey.startsWith('WEEKLY_DIGEST:global:2027-W01'));

    const digest = buildWeeklyDigestSummary(snapshot);
    assert.ok(digest.summary.includes('MSFT'));
    assert.ok(digest.summary.includes('EQ GIC'));
});
