import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEMO_X_ROBOTS_TAG,
    buildRobotsConfig,
    buildRootMetadata,
} from './root-metadata.ts';

describe('buildRootMetadata & buildRobotsConfig', () => {
    const originalDemoMode = process.env.DEMO_MODE;

    beforeEach(() => {
        delete process.env.DEMO_MODE;
    });

    afterEach(() => {
        if (originalDemoMode === undefined) {
            delete process.env.DEMO_MODE;
        } else {
            process.env.DEMO_MODE = originalDemoMode;
        }
    });

    it('omits robots noindex directives when DEMO_MODE is disabled', () => {
        const meta = buildRootMetadata();
        assert.equal(meta.title, 'Ascend');
        assert.equal(meta.robots, undefined);
        assert.deepEqual(buildRobotsConfig(), {
            rules: {
                userAgent: '*',
                allow: '/',
            },
        });
    });

    it('emits strict noindex, nofollow, noarchive directives when DEMO_MODE=true', () => {
        process.env.DEMO_MODE = 'true';
        const meta = buildRootMetadata();
        assert.deepEqual(meta.robots, {
            index: false,
            follow: false,
            noarchive: true,
            nosnippet: true,
            noimageindex: true,
            googleBot: {
                index: false,
                follow: false,
                noarchive: true,
                nosnippet: true,
                noimageindex: true,
            },
        });
        assert.equal(
            DEMO_X_ROBOTS_TAG,
            'noindex, nofollow, noarchive, nosnippet, noimageindex'
        );
        assert.deepEqual(buildRobotsConfig(), {
            rules: {
                userAgent: '*',
                allow: '/',
                disallow: '/api/',
            },
        });
    });

    it('respects explicit boolean argument override', () => {
        process.env.DEMO_MODE = 'true';
        assert.equal(buildRootMetadata(false).robots, undefined);
        assert.ok(buildRootMetadata(true).robots);
        assert.deepEqual(buildRobotsConfig(false), {
            rules: { userAgent: '*', allow: '/' },
        });
    });
});
