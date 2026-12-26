import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAppVersionInfo } from './app-version.ts';

test('resolveAppVersionInfo normalizes SemVer and formats stable release info', () => {
    const info = resolveAppVersionInfo({
        NEXT_PUBLIC_APP_VERSION: 'v1.3.0',
        NEXT_PUBLIC_GIT_SHA: 'e42f5f9abcdef',
        NEXT_PUBLIC_RELEASE_CHANNEL: 'stable',
    });

    assert.deepEqual(info, {
        version: '1.3.0',
        gitSha: 'e42f5f9',
        channel: 'stable',
        displayLabel: 'v1.3.0 (e42f5f9)',
    });
});

test('resolveAppVersionInfo formats bleeding-edge latest builds and handles missing metadata', () => {
    const latest = resolveAppVersionInfo({
        NEXT_PUBLIC_APP_VERSION: '1.2.3',
        NEXT_PUBLIC_GIT_SHA: 'abc1234',
        NEXT_PUBLIC_RELEASE_CHANNEL: 'latest',
    });
    assert.equal(latest.channel, 'latest');
    assert.equal(latest.displayLabel, 'v1.2.3 (abc1234)');

    const minimal = resolveAppVersionInfo({
        NEXT_PUBLIC_APP_VERSION: '1.2.3',
    });
    assert.deepEqual(minimal, {
        version: '1.2.3',
        gitSha: null,
        channel: null,
        displayLabel: 'v1.2.3',
    });

    const fallback = resolveAppVersionInfo({
        NEXT_PUBLIC_APP_VERSION: '   ',
        NEXT_PUBLIC_RELEASE_CHANNEL: 'unknown',
    });
    assert.deepEqual(fallback, {
        version: '0.0.0',
        gitSha: null,
        channel: null,
        displayLabel: 'v0.0.0',
    });
});
