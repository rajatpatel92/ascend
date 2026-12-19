import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEMO_FX_SPECS,
    DEMO_SYMBOL_CATALOG,
    buildUnadjustedDemoHistory,
    computeNextDemoResetAt,
    generateDemoIntradaySeries,
    generateDemoPriceHistory,
    getDemoSplitDate,
    lookupDemoPriceAtDate,
    searchDemoCatalog,
} from '../../prisma/demo-seed-data.ts';
import { SUPPORTED_CURRENCIES } from './currencies.ts';

describe('demo-seed-data generators', () => {
    const fixedNow = new Date('2026-12-18T16:00:00.000Z');

    it('covers all supported currencies (USD + FX specs)', () => {
        const fxSet = new Set(['USD', ...DEMO_FX_SPECS.map((f) => f.currency)]);
        for (const curr of SUPPORTED_CURRENCIES) {
            assert.ok(fxSet.has(curr.code), `Missing FX spec for ${curr.code}`);
        }
    });

    it('generates deterministic 5Y price history anchored to current price and prior day', () => {
        const h1 = generateDemoPriceHistory('AAPL', 242.65, 0.56, 0.145, 0.0128, fixedNow, 5);
        const h2 = generateDemoPriceHistory('AAPL', 242.65, 0.56, 0.145, 0.0128, fixedNow, 5);
        assert.deepEqual(h1, h2);

        const dateKeys = Object.keys(h1).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
        assert.ok(dateKeys.length > 1200, `Expected >1200 trading days, got ${dateKeys.length}`);
        assert.equal(h1[dateKeys[dateKeys.length - 1]], 242.65);
        assert.ok(h1['1W'] > 0 && h1['1M'] > 0 && h1['1Y'] > 0 && h1['YTD'] > 0);
    });

    it('un-adjusts pre-split NVDA daily prices cleanly without altering post-split values', () => {
        const adjusted = generateDemoPriceHistory('NVDA', 141.80, 2.35, 0.42, 0.024, fixedNow, 5);
        const splitInfo = getDemoSplitDate('NVDA', fixedNow)!;
        const splitIso = splitInfo.date.toISOString().split('T')[0];
        const unadjusted = buildUnadjustedDemoHistory('NVDA', adjusted, fixedNow);

        const preKey = Object.keys(unadjusted).filter((k) => k < splitIso).sort().pop()!;
        const postKey = Object.keys(unadjusted).filter((k) => k >= splitIso).sort()[0]!;

        assert.ok(Math.abs(unadjusted[preKey] - adjusted[preKey] * splitInfo.ratio) < 0.01);
        assert.equal(unadjusted[postKey], adjusted[postKey]);
        assert.equal('1Y' in unadjusted, false);
    });

    it('synthesizes deterministic 15-minute intraday series anchored from prevClose to currentPrice', () => {
        const pts = generateDemoIntradaySeries('MSFT', 448.30, 5.05, fixedNow);
        assert.equal(pts.length, 27);
        assert.equal(pts[0].value, 443.25);
        assert.equal(pts[pts.length - 1].value, 448.30);
        assert.deepEqual(pts, generateDemoIntradaySeries('MSFT', 448.30, 5.05, fixedNow));
    });

    it('searches catalog case-insensitively and excludes index symbols', () => {
        const apple = searchDemoCatalog('apple');
        assert.ok(apple.some((item) => item.symbol === 'AAPL'));

        const amfi = searchDemoCatalog('parag parikh');
        assert.ok(amfi.some((item) => item.symbol === '122639.AMFI'));

        const idx = searchDemoCatalog('^gspc');
        assert.equal(idx.length, 0);

        const empty = searchDemoCatalog('   ');
        assert.equal(empty.length, 0);
    });

    it('looks up closest historical price at or before a given date', () => {
        const sample = { '2025-01-02': 100, '2025-01-05': 105, '1Y': 99 };
        assert.equal(lookupDemoPriceAtDate(sample, new Date('2025-01-04T00:00:00Z')), 100);
        assert.equal(lookupDemoPriceAtDate(sample, new Date('2025-01-06T00:00:00Z')), 105);
        assert.equal(lookupDemoPriceAtDate(sample, new Date('2024-06-01T00:00:00Z')), 100);
    });

    it('has all initial portfolio symbols with valid positive prices', () => {
        const initial = DEMO_SYMBOL_CATALOG.filter((s) => s.inInitialPortfolio);
        assert.ok(initial.length >= 12);
        for (const s of initial) {
            assert.ok(s.price > 0, `${s.symbol} must have positive price`);
        }
    });

    it('computes UTC cron-aligned next demo reset timestamps', () => {
        assert.equal(
            computeNextDemoResetAt(new Date('2026-12-18T14:23:15.000Z'), 1).toISOString(),
            '2026-12-18T15:00:00.000Z'
        );
        assert.equal(
            computeNextDemoResetAt(new Date('2026-12-18T14:00:00.000Z'), 1).toISOString(),
            '2026-12-18T15:00:00.000Z'
        );
        assert.equal(
            computeNextDemoResetAt(new Date('2026-12-18T14:23:00.000Z'), 6).toISOString(),
            '2026-12-18T18:00:00.000Z'
        );
        assert.equal(
            computeNextDemoResetAt(new Date('2026-12-18T23:45:00.000Z'), 6).toISOString(),
            '2026-12-19T00:00:00.000Z'
        );
        assert.equal(
            computeNextDemoResetAt(new Date('2026-12-18T14:23:00.000Z'), 99).toISOString(),
            '2026-12-19T00:00:00.000Z'
        );
    });
});
