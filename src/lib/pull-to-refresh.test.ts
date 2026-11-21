import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    PULL_REFRESH_MAX_PX,
    PULL_REFRESH_THRESHOLD_PX,
    computeDampedPullDistance,
    shouldActivatePullGesture,
    shouldTriggerPullRefresh,
} from './pull-to-refresh.ts';

describe('pull-to-refresh helpers', () => {
    it('exports expected threshold and max constants', () => {
        assert.equal(PULL_REFRESH_THRESHOLD_PX, 68);
        assert.equal(PULL_REFRESH_MAX_PX, 100);
    });

    describe('computeDampedPullDistance', () => {
        it('returns 0 for zero, negative, and non-finite inputs', () => {
            assert.equal(computeDampedPullDistance(0), 0);
            assert.equal(computeDampedPullDistance(-1), 0);
            assert.equal(computeDampedPullDistance(-250), 0);
            assert.equal(computeDampedPullDistance(Number.NaN), 0);
            assert.equal(computeDampedPullDistance(Number.POSITIVE_INFINITY), 0);
            assert.equal(computeDampedPullDistance(Number.NEGATIVE_INFINITY), 0);
            assert.equal(computeDampedPullDistance(50, 0), 0);
            assert.equal(computeDampedPullDistance(50, -10), 0);
            assert.equal(computeDampedPullDistance(50, Number.NaN), 0);
        });

        it('is strictly monotonic on positive inputs and bounded by maxPx', () => {
            const samples = [1, 10, 30, 68, 100, 213, 500, 1000, 10000];
            let prev = 0;

            for (const delta of samples) {
                const damped = computeDampedPullDistance(delta);
                assert.ok(damped > prev, `expected damped(${delta})=${damped} > ${prev}`);
                assert.ok(
                    damped < PULL_REFRESH_MAX_PX,
                    `expected damped(${delta})=${damped} < ${PULL_REFRESH_MAX_PX}`,
                );
                prev = damped;
            }

            assert.ok(computeDampedPullDistance(Number.MAX_VALUE) <= PULL_REFRESH_MAX_PX);
        });

        it('supports a custom maxPx cap', () => {
            const customMax = 140;
            const damped = computeDampedPullDistance(140, customMax);
            assert.equal(damped, 70);
            assert.ok(computeDampedPullDistance(5000, customMax) < customMax);
        });
    });

    describe('shouldActivatePullGesture', () => {
        it('returns true for clear downward vertical pulls', () => {
            assert.equal(shouldActivatePullGesture(0, 11), true);
            assert.equal(shouldActivatePullGesture(5, 20), true);
            assert.equal(shouldActivatePullGesture(-6, 15), true);
            assert.equal(shouldActivatePullGesture(10, 15.1), true);
        });

        it('rejects small movements, upward pulls, and diagonal or horizontal swipes', () => {
            assert.equal(shouldActivatePullGesture(0, 10), false);
            assert.equal(shouldActivatePullGesture(0, 0), false);
            assert.equal(shouldActivatePullGesture(0, -15), false);
            assert.equal(shouldActivatePullGesture(10, 15), false);
            assert.equal(shouldActivatePullGesture(-10, 15), false);
            assert.equal(shouldActivatePullGesture(20, 20), false);
            assert.equal(shouldActivatePullGesture(-25, 30), false);
        });

        it('rejects non-finite deltas', () => {
            assert.equal(shouldActivatePullGesture(Number.NaN, 20), false);
            assert.equal(shouldActivatePullGesture(0, Number.NaN), false);
            assert.equal(shouldActivatePullGesture(Number.POSITIVE_INFINITY, 100), false);
            assert.equal(shouldActivatePullGesture(0, Number.POSITIVE_INFINITY), false);
        });
    });

    describe('shouldTriggerPullRefresh', () => {
        it('matches the exact threshold boundary', () => {
            assert.equal(shouldTriggerPullRefresh(0), false);
            assert.equal(shouldTriggerPullRefresh(67.99), false);
            assert.equal(shouldTriggerPullRefresh(68), true);
            assert.equal(shouldTriggerPullRefresh(68.01), true);
            assert.equal(shouldTriggerPullRefresh(100), true);
        });

        it('supports custom thresholds and rejects non-finite values', () => {
            assert.equal(shouldTriggerPullRefresh(49, 50), false);
            assert.equal(shouldTriggerPullRefresh(50, 50), true);
            assert.equal(shouldTriggerPullRefresh(Number.NaN), false);
            assert.equal(shouldTriggerPullRefresh(Number.POSITIVE_INFINITY), false);
            assert.equal(shouldTriggerPullRefresh(75, Number.NaN), false);
        });
    });
});
