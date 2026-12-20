import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    computeDriftStripWeight,
    shouldShowDriftStripLabel,
} from './rebalance-strip.ts';

describe('computeDriftStripWeight', () => {
    it('uses positive targetPercent over currentPercent', () => {
        assert.equal(computeDriftStripWeight({ targetPercent: 12.5, currentPercent: 8 }), 12.5);
    });

    it('falls back to currentPercent when targetPercent is zero or negative', () => {
        assert.equal(computeDriftStripWeight({ targetPercent: 0, currentPercent: 6.4 }), 6.4);
        assert.equal(computeDriftStripWeight({ targetPercent: -3, currentPercent: 4.2 }), 4.2);
    });

    it('floors small, zero, negative, and non-finite inputs at 1', () => {
        assert.equal(computeDriftStripWeight({ targetPercent: 0.4, currentPercent: 0.2 }), 1);
        assert.equal(computeDriftStripWeight({ targetPercent: 0, currentPercent: 0 }), 1);
        assert.equal(computeDriftStripWeight({ targetPercent: Number.NaN, currentPercent: -5 }), 1);
    });
});

describe('shouldShowDriftStripLabel', () => {
    it('shows short 3-4 character tickers at 6% normalized share and hides below 6%', () => {
        assert.equal(shouldShowDriftStripLabel('RY', 6, 100), true);
        assert.equal(shouldShowDriftStripLabel('MSFT', 6, 100), true);
        assert.equal(shouldShowDriftStripLabel('MSFT', 5.9, 100), false);
    });

    it('guards 6-char ENB.TO (hidden at 6%, shown at 8%)', () => {
        assert.equal(shouldShowDriftStripLabel('ENB.TO', 6, 100), false);
        assert.equal(shouldShowDriftStripLabel('ENB.TO', 8, 100), true);
    });

    it('guards 7-char BTC-USD (hidden at 7%, shown at 9%)', () => {
        assert.equal(shouldShowDriftStripLabel('BTC-USD', 7, 100), false);
        assert.equal(shouldShowDriftStripLabel('BTC-USD', 9, 100), true);
    });

    it('guards 11-char 122639.AMFI (hidden at 10%, shown at 12.5%)', () => {
        assert.equal(shouldShowDriftStripLabel('122639.AMFI', 10, 100), false);
        assert.equal(shouldShowDriftStripLabel('122639.AMFI', 12.5, 100), true);
    });

    it('normalizes when totalStripWeight exceeds 100', () => {
        // Raw weight 7 out of 140 total is only 5% share, so it must remain hidden
        assert.equal(shouldShowDriftStripLabel('NVDA', 7, 140), false);
        // Raw weight 14 out of 140 total is 10% share, so NVDA fits cleanly
        assert.equal(shouldShowDriftStripLabel('NVDA', 14, 140), true);
    });

    it('returns false for empty/whitespace symbols or non-positive/non-finite weights', () => {
        assert.equal(shouldShowDriftStripLabel('', 25, 100), false);
        assert.equal(shouldShowDriftStripLabel('   ', 25, 100), false);
        assert.equal(shouldShowDriftStripLabel('AAPL', 0, 100), false);
        assert.equal(shouldShowDriftStripLabel('AAPL', 25, 0), false);
        assert.equal(shouldShowDriftStripLabel('AAPL', Number.NaN, 100), false);
    });
});
