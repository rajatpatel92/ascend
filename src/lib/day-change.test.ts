import test from 'node:test';
import assert from 'node:assert';
import { calculateHoldingDayChange, isPurchasePriceWithinDayMovement } from './day-change.ts';
import { buildBehaviorMap } from './activity-helpers.ts';

const defaultBehaviorMap = buildBehaviorMap([
    { name: 'BUY', behavior: 'ADD' },
    { name: 'SELL', behavior: 'REMOVE' },
    { name: 'DRIP', behavior: 'ADD' },
    { name: 'SPLIT', behavior: 'SPLIT' },
    { name: 'DIVIDEND', behavior: 'NEUTRAL' },
]);

test('isPurchasePriceWithinDayMovement', () => {
    // Up day: prevClose = 100, price = 110, regularMarketChange = +10
    assert.strictEqual(isPurchasePriceWithinDayMovement(108, 110, 10), true);
    assert.strictEqual(isPurchasePriceWithinDayMovement(110, 110, 10), true);
    assert.strictEqual(isPurchasePriceWithinDayMovement(100, 110, 10), true);
    // Bought at intraday high above current price, within magnitude of daily move
    assert.strictEqual(isPurchasePriceWithinDayMovement(112, 110, 10), true);
    // Outside daily movement magnitude
    assert.strictEqual(isPurchasePriceWithinDayMovement(95, 110, 10), false);
    assert.strictEqual(isPurchasePriceWithinDayMovement(125, 110, 10), false);

    // Down day: prevClose = 100, price = 90, regularMarketChange = -10
    assert.strictEqual(isPurchasePriceWithinDayMovement(92, 90, -10), true);
    assert.strictEqual(isPurchasePriceWithinDayMovement(88, 90, -10), true);
    assert.strictEqual(isPurchasePriceWithinDayMovement(100, 90, -10), true);
    assert.strictEqual(isPurchasePriceWithinDayMovement(105, 90, -10), false);

    // Invalid / edge inputs
    assert.strictEqual(isPurchasePriceWithinDayMovement(0, 110, 10), false);
    assert.strictEqual(isPurchasePriceWithinDayMovement(-5, 110, 10), false);
    assert.strictEqual(isPurchasePriceWithinDayMovement(110, 110, 0), false);
    assert.strictEqual(isPurchasePriceWithinDayMovement(Number.NaN, 110, 10), false);
});

test('calculateHoldingDayChange - newly purchased today uses price minus purchase price when within day movement', () => {
    const marketTime = new Date('2026-12-03T18:30:00.000Z');

    // Up day: prevClose 100 -> current 110 (+10). Bought 100 shares today at 108 => +200 (not +1000)
    const upGain = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(upGain, 200);

    // Bought at exact current price => 0 impact
    const flatBuy = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 110 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(flatBuy, 0);

    // Bought at intraday high (112) on an up day (+10) => -200 loss
    const boughtHigh = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 112 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(boughtHigh, -200);

    // Down day: prevClose 100 -> current 90 (-10). Bought 100 shares today at 92 => -200 (not -1000)
    const downLoss = calculateHoldingDayChange({
        quantity: 100,
        price: 90,
        regularMarketChange: -10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 92 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(downLoss, -200);

    // Down day dip buy: bought at 88, bounced to 90 => +200 gain
    const dipBuy = calculateHoldingDayChange({
        quantity: 100,
        price: 90,
        regularMarketChange: -10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 88 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(dipBuy, 200);
});

test('calculateHoldingDayChange - mixes prior-day holdings with same-day purchases and sells', () => {
    const marketTime = new Date('2026-12-03T18:30:00.000Z');

    // Held 50 shares before today, bought 50 today at 108 (price=110, change=+10)
    // Prior 50 * 10 = 500; Today 50 * (110 - 108) = 100 => total 600
    const mixed = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-11-01T00:00:00.000Z'), quantity: 50, price: 90 },
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 50, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(mixed, 600);

    // Multiple lots purchased today
    const multiLots = calculateHoldingDayChange({
        quantity: 20,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 10, price: 104 },
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 10, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(multiLots, 80); // 10*(110-104) + 10*(110-108) = 60 + 20

    // Bought 30 today at 108, sold 10 today => 20 remaining today shares * (110 - 108) = 40
    const buyThenPartialSell = calculateHoldingDayChange({
        quantity: 20,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 30, price: 108 },
            { type: 'SELL', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 10, price: 109 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(buyThenPartialSell, 40);

    // Held 50 prior, bought 30 today at 108, sold 20 today (FIFO removes 20 from prior)
    // Remaining: 30 prior * 10 + 30 today * (110 - 108) = 300 + 60 = 360
    const priorBuyAndSell = calculateHoldingDayChange({
        quantity: 60,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-11-01T00:00:00.000Z'), quantity: 50, price: 90 },
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 30, price: 108 },
            { type: 'SELL', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 20, price: 109 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(priorBuyAndSell, 360);
});

test('calculateHoldingDayChange - handles prior-only holdings, off-market prices, future buys, and splits safely', () => {
    const marketTime = new Date('2026-12-03T18:30:00.000Z');

    // Prior-only holding (fast path)
    const priorOnly = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-02T00:00:00.000Z'), quantity: 100, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(priorOnly, 1000);

    // Off-market or zero purchase price today falls back to regularMarketChange
    const zeroPriceTransfer = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 0 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(zeroPriceTransfer, 1000);

    const stalePriceToday = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 50 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(stalePriceToday, 1000);

    // Purchase dated AFTER quote's trading day (e.g. next-day pre-market entry while quote is prior close) => 0
    const futureBuy = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: new Date('2026-12-02T21:00:00.000Z'),
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(futureBuy, 0);

    // Historical split before today still works because quantity is already split-adjusted
    const historicalSplit = calculateHoldingDayChange({
        quantity: 120, // 50 pre-split * 2 = 100 prior + 20 bought today
        price: 110,
        regularMarketChange: 10,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-01-10T00:00:00.000Z'), quantity: 50, price: 150 },
            { type: 'SPLIT', date: new Date('2026-06-01T00:00:00.000Z'), quantity: 2, price: 0 },
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 20, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(historicalSplit, 1040); // 100 * 10 + 20 * (110 - 108) = 1000 + 40

    // Zero regularMarketChange (e.g. 24-hour rule) returns 0
    const staleQuote = calculateHoldingDayChange({
        quantity: 100,
        price: 110,
        regularMarketChange: 0,
        regularMarketTime: marketTime,
        activities: [
            { type: 'BUY', date: new Date('2026-12-03T00:00:00.000Z'), quantity: 100, price: 108 },
        ],
        behaviorMap: defaultBehaviorMap,
    });
    assert.strictEqual(staleQuote, 0);
});
