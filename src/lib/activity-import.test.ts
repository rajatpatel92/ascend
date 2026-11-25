import test from 'node:test';
import assert from 'node:assert';
import { validateImportRows, type ImportAccountRecord, type ImportPlatformRecord } from './activity-import.ts';

const platforms: ImportPlatformRecord[] = [
    { id: 'plat-ws', name: 'WealthSimple' },
    { id: 'plat-nbdb', name: 'National Bank Direct Brokerage' },
    { id: 'plat-cb', name: 'Coinbase' }
];

const accounts: ImportAccountRecord[] = [
    { id: 'acc-rajat-fhsa-ws', name: 'rajat', type: 'FHSA', platformId: 'plat-ws' },
    { id: 'acc-rajat-tfsa-ws', name: 'rajat', type: 'TFSA', platformId: 'plat-ws' },
    { id: 'acc-rajat-tfsa-nbdb', name: 'rajat', type: 'TFSA', platformId: 'plat-nbdb' },
    { id: 'acc-rajat-nr-ws', name: 'rajat', type: 'Non-Registered', platformId: 'plat-ws' },
    { id: 'acc-rajat-nr-cb', name: 'rajat', type: 'Non-Registered', platformId: 'plat-cb' }
];

test('validateImportRows - split and platform validation', async (t) => {
    await t.test('allows empty Platform for STOCK_SPLIT and SPLIT rows and resolves single-account owner', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2025-08-18',
                    Type: 'STOCK_SPLIT',
                    Symbol: 'ZBAL.TO',
                    Quantity: '3',
                    Price: '0',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'FHSA',
                    Platform: ''
                },
                {
                    Date: '2025-08-19',
                    Type: 'stock split',
                    Symbol: 'ZBAL.TO',
                    Quantity: '2',
                    Price: '0',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'FHSA',
                    Platform: ''
                },
                {
                    Date: '2025-08-20',
                    Type: 'SPLIT',
                    Symbol: 'ZBAL.TO',
                    Quantity: '2',
                    Price: '',
                    Fee: '',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'FHSA',
                    Platform: ''
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(result.valid, true);
        assert.strictEqual(result.errors.length, 0);
        assert.strictEqual(result.data[0].Type, 'STOCK_SPLIT');
        assert.strictEqual(result.data[0].accountId, 'acc-rajat-fhsa-ws');
        assert.strictEqual(result.data[0].platformId, null);
        assert.strictEqual(result.data[1].Type, 'STOCK_SPLIT');
        assert.strictEqual(result.data[1].accountId, 'acc-rajat-fhsa-ws');
        assert.strictEqual(result.data[1].platformId, null);
        assert.strictEqual(result.data[2].Type, 'SPLIT');
        assert.strictEqual(result.data[2].parsedPrice, 0);
        assert.strictEqual(result.data[2].accountId, 'acc-rajat-fhsa-ws');
        assert.strictEqual(result.data[2].platformId, null);
    });

    await t.test('disambiguates unplatformed STOCK_SPLIT across multiple platforms using CSV symbol history', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2024-07-29',
                    Type: 'BUY',
                    Symbol: 'XQQ.TO',
                    Quantity: '15',
                    Price: '144.84',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: 'National Bank Direct Brokerage'
                },
                {
                    Date: '2024-08-09',
                    Type: 'STOCK_SPLIT',
                    Symbol: 'XQQ.TO',
                    Quantity: '3',
                    Price: '0',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: ''
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(result.valid, true);
        assert.strictEqual(result.data[1].accountId, 'acc-rajat-tfsa-nbdb');
        assert.strictEqual(result.data[1].platformId, null);
    });

    await t.test('falls back to null accountId when unplatformed STOCK_SPLIT is ambiguous across platforms', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2024-11-20',
                    Type: 'STOCK_SPLIT',
                    Symbol: 'BTC',
                    Quantity: '0.2',
                    Price: '0',
                    Fee: '0',
                    Currency: 'USD',
                    Username: 'rajat',
                    'Account Type': 'Non-Registered',
                    Platform: ''
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(result.valid, true);
        assert.strictEqual(result.data[0].accountId, null);
        assert.strictEqual(result.data[0].platformId, null);
    });

    await t.test('still requires Platform for non-split rows like BUY and DIVIDEND', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2026-01-01',
                    Type: 'BUY',
                    Symbol: 'XEQT.TO',
                    Quantity: '10',
                    Price: '35',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: ''
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(result.valid, false);
        assert.deepStrictEqual(result.errors, [
            { row: 1, message: 'Missing required field: Platform' }
        ]);
    });

    await t.test('normalizes DRIP aliases and tracks mappedDripCount', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2026-01-05',
                    Type: 'Reinvest',
                    Symbol: 'XEQT.TO',
                    Quantity: '1.5',
                    Price: '40',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: 'WealthSimple'
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(result.valid, true);
        assert.strictEqual(result.mappedDripCount, 1);
        assert.strictEqual(result.data[0].Type, 'DRIP');
        assert.strictEqual(result.data[0].originalType, 'Reinvest');
        assert.strictEqual(result.data[0].accountId, 'acc-rajat-tfsa-ws');
        assert.strictEqual(result.data[0].platformId, 'plat-ws');
    });

    await t.test('rejects invalid symbols, unknown accounts, and mismatched account platforms', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2026-01-05',
                    Type: 'BUY',
                    Symbol: 'BADSYM',
                    Quantity: '1',
                    Price: '10',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'FHSA',
                    Platform: 'Coinbase'
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set(['BADSYM'])
        });

        assert.strictEqual(result.valid, false);
        assert.strictEqual(result.errors.length, 1);
        assert.ok(result.errors[0].message.includes("Symbol 'BADSYM'"));
        assert.ok(result.errors[0].message.includes("not linked to platform 'Coinbase'"));
    });

    await t.test('disambiguates unplatformed split via existingSymbolActivities and prior-date cutoff', () => {
        const result = validateImportRows({
            rows: [
                {
                    Date: '2024-08-09',
                    Type: 'STOCK_SPLIT',
                    Symbol: 'XQQ.TO',
                    Quantity: '3',
                    Price: '0',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: ''
                },
                {
                    Date: '2025-01-01',
                    Type: 'BUY',
                    Symbol: 'XQQ.TO',
                    Quantity: '5',
                    Price: '60',
                    Fee: '0',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: 'WealthSimple'
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set(),
            existingSymbolActivities: [
                { symbol: 'XQQ.TO', accountId: 'acc-rajat-tfsa-nbdb', date: new Date('2024-07-29') }
            ]
        });

        assert.strictEqual(result.valid, true);
        assert.strictEqual(result.data[0].accountId, 'acc-rajat-tfsa-nbdb');
    });

    await t.test('trims Symbol/Currency and rejects malformed dates or partial numbers while keeping exported negative SELL rows valid', () => {
        const validTrimAndNeg = validateImportRows({
            rows: [
                {
                    Date: '2024-05-01',
                    Type: 'SELL',
                    Symbol: ' CASH.TO ',
                    Quantity: '-199',
                    Price: '0',
                    Fee: '1.25',
                    Currency: ' cad ',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: 'National Bank Direct Brokerage'
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(validTrimAndNeg.valid, true);
        assert.strictEqual(validTrimAndNeg.data[0].Symbol, 'CASH.TO');
        assert.strictEqual(validTrimAndNeg.data[0].Currency, 'CAD');
        assert.strictEqual(validTrimAndNeg.data[0].parsedQuantity, -199);
        assert.strictEqual(validTrimAndNeg.data[0].parsedFee, 1.25);

        const invalidInputs = validateImportRows({
            rows: [
                {
                    Date: 'not-a-date',
                    Type: 'BUY',
                    Symbol: 'CASH.TO',
                    Quantity: '10abc',
                    Price: 'Infinity',
                    Fee: 'bad',
                    Currency: 'CAD',
                    Username: 'rajat',
                    'Account Type': 'TFSA',
                    Platform: 'WealthSimple'
                }
            ],
            accounts,
            platforms,
            invalidSymbols: new Set()
        });

        assert.strictEqual(invalidInputs.valid, false);
        assert.ok(invalidInputs.errors[0].message.includes('Invalid Date format'));
        assert.ok(invalidInputs.errors[0].message.includes('Invalid Quantity'));
        assert.ok(invalidInputs.errors[0].message.includes('Invalid Price'));
        assert.ok(invalidInputs.errors[0].message.includes('Invalid Fee'));
    });
});
