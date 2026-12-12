import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    AMFI_CATALOG_TTL_MS,
    AMFI_NAV_ALL_URL,
    MAX_AMFI_RESPONSE_BYTES,
    MFAPI_BASE_URL,
    extractAmfiSchemeCode,
    fetchAmfiHistory,
    formatAmfiSymbol,
    getAmfiCatalog,
    getAmfiQuote,
    isAmfiSymbol,
    parseAmfiDateToIso,
    parseAmfiNavAllText,
    resetAmfiCacheForTests,
    searchAmfiSchemes,
} from './amfi.ts';

const SAMPLE_NAV_ALL = `\uFEFFScheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date

Open Ended Schemes(Other Scheme - Index Funds)

UTI Mutual Fund

120716;INF789F01XA0;-;UTI Nifty 50 Index Fund;Direct Plan;Growth;168.4321;11-Dec-2026
120717;INF789F01XB8;INF789F01XC6;UTI Nifty 50 Index Fund;Direct Plan;IDCW Option;88.1234;11-Dec-2026
100817;INF789F01448;-;UTI Nifty 50 Index Fund;Regular Plan;Growth;159.5000;11-Dec-2026
120718;INF789F01XD4;-;UTI Nifty Next 50 Index Fund - Direct Plan - Growth;Direct Plan;Growth;24.5500;11-Dec-2026
120719;INF789F01XE2;-;UTI Broken NAV Scheme;Direct Plan;Growth;N.A.;11-Dec-2026

Open Ended Schemes(Equity Scheme - Flexi Cap Fund)

Aditya Birla Sun Life Mutual Fund

120564;INF209K01XX1;-;Aditya Birla Sun Life Flexi Cap Fund;Direct Plan;GROWTH;1740.2500;11-Dec-2026
103174;INF209K01017;-;Aditya Birla Sun Life Flexi Cap Fund;Regular Plan;Growth;1520.1000;11-Dec-2026

PPFAS Mutual Fund

122639;INF879O01027;-;Parag Parikh Flexi Cap Fund;Direct Plan;Growth;84.1200;11-Dec-2026

Motilal Oswal Mutual Fund

147622;INF247L01AK4;-;Motilal Oswal Midcap Fund;Direct Plan;Growth;112.3400;11-Dec-2026

Close Ended Schemes(Equity Scheme - ELSS)

DSP Mutual Fund

1234;INF740K01011;-;DSP Tax Saver Fund;Direct Plan;Growth;45.6700;11-Dec-2026
`;

describe('amfi', () => {
    beforeEach(() => {
        resetAmfiCacheForTests();
    });

    afterEach(() => {
        resetAmfiCacheForTests();
    });

    test('symbol helpers validate, extract, and format .AMFI symbols', () => {
        assert.equal(isAmfiSymbol('120716.AMFI'), true);
        assert.equal(isAmfiSymbol(' 120716.amfi '), true);
        assert.equal(isAmfiSymbol('1234.AMFI'), true);
        assert.equal(isAmfiSymbol('1234567.AMFI'), true);
        assert.equal(isAmfiSymbol('123.AMFI'), false);
        assert.equal(isAmfiSymbol('12345678.AMFI'), false);
        assert.equal(isAmfiSymbol('120716'), false);
        assert.equal(isAmfiSymbol('RELIANCE.NS'), false);
        assert.equal(isAmfiSymbol('AAPL'), false);
        assert.equal(isAmfiSymbol(null), false);
        assert.equal(isAmfiSymbol(undefined), false);
        assert.equal(isAmfiSymbol(''), false);

        assert.equal(extractAmfiSchemeCode('120716.AMFI'), '120716');
        assert.equal(extractAmfiSchemeCode('  120564.amfi '), '120564');
        assert.equal(extractAmfiSchemeCode('120716'), null);
        assert.equal(extractAmfiSchemeCode('AAPL'), null);

        assert.equal(formatAmfiSymbol(120716), '120716.AMFI');
        assert.equal(formatAmfiSymbol(' 120564 '), '120564.AMFI');
    });

    test('parseAmfiDateToIso parses DD-Mon-YYYY, DD-MM-YYYY, and YYYY-MM-DD and rejects invalid calendar dates', () => {
        assert.equal(parseAmfiDateToIso('11-Dec-2026'), '2026-12-11');
        assert.equal(parseAmfiDateToIso('1-jan-2025'), '2025-01-01');
        assert.equal(parseAmfiDateToIso('29-FEB-2024'), '2024-02-29');
        assert.equal(parseAmfiDateToIso('10-12-2026'), '2026-12-10');
        assert.equal(parseAmfiDateToIso('5-3-2026'), '2026-03-05');
        assert.equal(parseAmfiDateToIso('2026-12-10'), '2026-12-10');

        // Invalid calendar dates and malformed strings
        assert.equal(parseAmfiDateToIso('2026-02-30'), null);
        assert.equal(parseAmfiDateToIso('29-Feb-2026'), null);
        assert.equal(parseAmfiDateToIso('31-Apr-2026'), null);
        assert.equal(parseAmfiDateToIso('10-13-2026'), null);
        assert.equal(parseAmfiDateToIso('2026-13-01'), null);
        assert.equal(parseAmfiDateToIso('00-12-2026'), null);
        assert.equal(parseAmfiDateToIso('32-01-2026'), null);
        assert.equal(parseAmfiDateToIso('11-Foo-2026'), null);
        assert.equal(parseAmfiDateToIso('11-constructor-2026'), null);
        assert.equal(parseAmfiDateToIso('not-a-date'), null);
        assert.equal(parseAmfiDateToIso(''), null);
    });

    test('parseAmfiNavAllText parses 8-col and 6-col rows, skips invalid rows, deduplicates displayName, and prefers Direct+Growth on ISIN collision', () => {
        const legacyAndCollisionText = [
            'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date',
            'Open Ended Schemes(Equity Scheme - Large Cap Fund)',
            'HDFC Mutual Fund',
            // 6-col legacy Regular Growth sharing ISIN INF179K01BB8
            '100100;inf179k01bb8;-;HDFC Top 100 Fund - Regular Plan - Growth;900.5;10-12-2026',
            // 6-col legacy Direct Growth sharing the same ISIN (should win in byIsin)
            '119062;INF179K01BB8;-;HDFC Top 100 Fund - Direct Plan - Growth;1050.25;10-Dec-2026',
            // Invalid code / negative NAV / invalid date / N.A.
            '99;INF179K01000;-;Too Short Code;10.0;10-Dec-2026',
            '119063;INF179K01001;-;Zero NAV;0;10-Dec-2026',
            '119064;INF179K01002;-;Bad Date;10.5;2026-02-30',
            '119065;INVALIDISIN;-;Valid NAV Bad ISIN;25.00;10-Dec-2026',
        ].join('\n');

        const parsedSample = parseAmfiNavAllText(SAMPLE_NAV_ALL);
        assert.equal(parsedSample.entries.length, 9);
        assert.equal(parsedSample.byCode.has('120719'), false);

        const utiNifty = parsedSample.byCode.get('120716');
        assert.ok(utiNifty);
        assert.equal(utiNifty.symbol, '120716.AMFI');
        assert.equal(utiNifty.displayName, 'UTI Nifty 50 Index Fund - Direct Plan - Growth');
        assert.equal(utiNifty.amc, 'UTI Mutual Fund');
        assert.equal(utiNifty.category, 'Open Ended Schemes(Other Scheme - Index Funds)');
        assert.equal(utiNifty.isinGrowth, 'INF789F01XA0');
        assert.equal(utiNifty.isinDivReinvestment, undefined);
        assert.equal(utiNifty.nav, 168.4321);
        assert.equal(utiNifty.navDate, '2026-12-11');
        assert.equal(utiNifty.navTime.toISOString(), '2026-12-11T16:00:00.000Z');
        assert.equal(utiNifty.isDirect, true);
        assert.equal(utiNifty.isGrowth, true);

        // Deduplicated Plan/Option when already present in schemeName
        const next50 = parsedSample.byCode.get('120718');
        assert.ok(next50);
        assert.equal(next50.displayName, 'UTI Nifty Next 50 Index Fund - Direct Plan - Growth');

        const idcw = parsedSample.byCode.get('120717');
        assert.ok(idcw);
        assert.equal(idcw.isinGrowth, 'INF789F01XB8');
        assert.equal(idcw.isinDivReinvestment, 'INF789F01XC6');
        assert.equal(idcw.isDirect, true);
        assert.equal(idcw.isGrowth, false);

        // Legacy 6-col + ISIN collision preference
        const parsedLegacy = parseAmfiNavAllText(legacyAndCollisionText);
        assert.equal(parsedLegacy.entries.length, 3);
        const preferred = parsedLegacy.byIsin.get('INF179K01BB8');
        assert.ok(preferred);
        assert.equal(preferred.schemeCode, '119062');
        assert.equal(parsedLegacy.byCode.get('119065')?.isinGrowth, undefined);

        // 7-col trailing-semicolon legacy row, duplicate schemeCode deduplication, and option-authoritative isGrowth
        const edgeRowsText = [
            'Open Ended Schemes(Equity)',
            'HDFC Mutual Fund',
            // 7-col trailing-semicolon legacy row
            '100101;INF179K01CC6;-;HDFC Legacy Trailing Fund - Direct Plan - Growth;42.5000;10-Dec-2026;',
            // Duplicate schemeCode: older row first, newer row second -> keep newer, only 1 entry
            '100102;INF179K01CD4;-;HDFC Duplicate Fund;Direct Plan;Growth;100.00;09-Dec-2026',
            '100102;INF179K01CD4;-;HDFC Duplicate Fund;Direct Plan;Growth;102.50;11-Dec-2026',
            // Duplicate schemeCode: newer row first, older row second -> keep newer, only 1 entry
            '100103;INF179K01CE2;-;HDFC Reverse Dup Fund;Direct Plan;Growth;55.00;11-Dec-2026',
            '100103;INF179K01CE2;-;HDFC Reverse Dup Fund;Direct Plan;Growth;52.00;08-Dec-2026',
            // "HDFC Growth Fund" with explicit IDCW Option must NOT be tagged isGrowth=true
            '100104;INF179K01CF9;-;HDFC Growth Fund;Direct Plan;IDCW Option;30.00;11-Dec-2026',
            // 6-col legacy "HDFC Growth Fund" (empty option) falls back to schemeName
            '100105;INF179K01CG7;-;HDFC Growth Fund;90.00;11-Dec-2026',
        ].join('\n');
        const parsedEdge = parseAmfiNavAllText(edgeRowsText);
        assert.equal(parsedEdge.entries.length, 5);
        assert.equal(parsedEdge.byCode.get('100101')?.nav, 42.5);
        assert.equal(parsedEdge.byCode.get('100101')?.isGrowth, true);
        assert.equal(parsedEdge.byCode.get('100102')?.nav, 102.5);
        assert.equal(parsedEdge.byCode.get('100102')?.navDate, '2026-12-11');
        assert.equal(parsedEdge.byCode.get('100103')?.nav, 55);
        assert.equal(parsedEdge.byCode.get('100103')?.navDate, '2026-12-11');
        assert.equal(parsedEdge.entries.filter((e) => e.schemeCode === '100102').length, 1);
        assert.equal(parsedEdge.entries.filter((e) => e.schemeCode === '100103').length, 1);
        assert.equal(parsedEdge.byCode.get('100104')?.isGrowth, false);
        assert.equal(parsedEdge.byCode.get('100105')?.isGrowth, true);
    });

    test('getAmfiCatalog caches within TTL, coalesces concurrent requests, enforces 10 MB cap, and falls back to stale cache', async (t) => {
        let fetchCount = 0;
        const mockGlobalFetch = t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            assert.equal(url, AMFI_NAV_ALL_URL);
            fetchCount++;
            await new Promise((resolve) => setTimeout(resolve, 15));
            return new Response(SAMPLE_NAV_ALL, { status: 200 });
        });

        // Concurrent calls coalesce into a single fetch
        const [c1, c2] = await Promise.all([getAmfiCatalog(), getAmfiCatalog()]);
        assert.equal(fetchCount, 1);
        assert.strictEqual(c1, c2);

        // Subsequent cached call hits memory without fetch
        const c3 = await getAmfiCatalog();
        assert.equal(fetchCount, 1);
        assert.strictEqual(c3, c1);
        mockGlobalFetch.mock.restore();

        // Force refresh failure degrades gracefully to stale cache and logs warning
        const warnCalls: string[] = [];
        t.mock.method(console, 'warn', (...args: unknown[]) => {
            warnCalls.push(args.map(String).join(' '));
        });

        const stale = await getAmfiCatalog({
            forceRefresh: true,
            fetchFn: async () => new Response('Upstream Unavailable', { status: 503 }),
        });
        assert.strictEqual(stale, c1);
        assert.ok(warnCalls.some((msg) => msg.includes('falling back to stale cached catalog')));

        // Expired TTL also triggers refresh and degrades to stale cache on network error
        (globalThis as { __ascendAmfiCatalog?: { fetchedAt: number } }).__ascendAmfiCatalog!.fetchedAt =
            Date.now() - AMFI_CATALOG_TTL_MS - 1_000;
        const staleOnThrow = await getAmfiCatalog({
            fetchFn: async () => {
                throw new Error('ECONNRESET');
            },
        });
        assert.strictEqual(staleOnThrow, c1);

        // HTTP 200 HTML/empty body falls back to stale cache instead of poisoning cache
        const staleOnHtml = await getAmfiCatalog({
            forceRefresh: true,
            fetchFn: async () => new Response('<html><body>Maintenance</body></html>', { status: 200 }),
        });
        assert.strictEqual(staleOnHtml, c1);
        assert.equal((globalThis as { __ascendAmfiCatalog?: unknown }).__ascendAmfiCatalog, c1);

        // Clean cache rejects HTTP 200 HTML/empty body with 0 valid rows
        resetAmfiCacheForTests();
        await assert.rejects(
            () =>
                getAmfiCatalog({
                    fetchFn: async () => new Response('<html><body>Maintenance</body></html>', { status: 200 }),
                }),
            /0 valid scheme rows/
        );
        await assert.rejects(
            () =>
                getAmfiCatalog({
                    fetchFn: async () => new Response('', { status: 200 }),
                }),
            /0 valid scheme rows/
        );

        // Post-reset stale flight epoch guard: a flight started before reset cannot repopulate cache
        resetAmfiCacheForTests();
        let releaseStaleFlight!: () => void;
        const staleFlightStarted = new Promise<void>((resolve) => {
            releaseStaleFlight = resolve;
        });
        const slowFetch: typeof fetch = async () => {
            await staleFlightStarted;
            return new Response(SAMPLE_NAV_ALL, { status: 200 });
        };
        const stalePromise = getAmfiCatalog({ fetchFn: slowFetch });
        resetAmfiCacheForTests();
        releaseStaleFlight();
        await stalePromise;
        assert.equal((globalThis as { __ascendAmfiCatalog?: unknown }).__ascendAmfiCatalog, undefined);

        // Clean cache enforces Content-Length cap and streaming body cap
        resetAmfiCacheForTests();
        await assert.rejects(
            () =>
                getAmfiCatalog({
                    fetchFn: async () =>
                        new Response('tiny', {
                            status: 200,
                            headers: { 'content-length': String(MAX_AMFI_RESPONSE_BYTES + 1) },
                        }),
                }),
            /Content-Length/
        );

        resetAmfiCacheForTests();
        const oversizedStream = new ReadableStream<Uint8Array>({
            start(controller) {
                const chunk = new Uint8Array(2 * 1024 * 1024);
                for (let i = 0; i < 6; i++) {
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        });
        await assert.rejects(
            () =>
                getAmfiCatalog({
                    fetchFn: async () => new Response(oversizedStream, { status: 200 }),
                }),
            /exceeded limit/
        );
    });

    test('searchAmfiSchemes supports exact code/ISIN fast-paths, AMC aliases, and ranking', async () => {
        let calls = 0;
        const fetchFn: typeof fetch = async () => {
            calls++;
            return new Response(SAMPLE_NAV_ALL, { status: 200 });
        };

        // Short / separator-only queries
        assert.deepEqual(await searchAmfiSchemes('', 10, { fetchFn }), []);
        assert.deepEqual(await searchAmfiSchemes(' a ', 10, { fetchFn }), []);
        assert.deepEqual(await searchAmfiSchemes('---', 10, { fetchFn }), []);
        assert.equal(calls, 0);

        // Exact scheme code & .AMFI symbol
        const bySymbol = await searchAmfiSchemes('120716.amfi', 10, { fetchFn });
        assert.deepEqual(bySymbol, [
            {
                symbol: '120716.AMFI',
                name: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
                exchange: 'AMFI',
                type: 'MUTUALFUND',
            },
        ]);

        const by4DigitCode = await searchAmfiSchemes('1234', 10, { fetchFn });
        assert.equal(by4DigitCode[0]?.symbol, '1234.AMFI');

        const missingCode = await searchAmfiSchemes('999999', 10, { fetchFn });
        assert.deepEqual(missingCode, []);

        // Exact ISIN (case-insensitive)
        const byIsin = await searchAmfiSchemes('inf789f01xc6', 10, { fetchFn });
        assert.equal(byIsin.length, 1);
        assert.equal(byIsin[0]?.symbol, '120717.AMFI');

        // Missing / prototype-property query ('constructor') does not throw
        const constructorQuery = await searchAmfiSchemes('constructor', 10, { fetchFn });
        assert.deepEqual(constructorQuery, []);

        // AMC shorthand aliases: absl, ppfas, mosl, dsp
        const abslResults = await searchAmfiSchemes('absl flexi cap', 10, { fetchFn });
        assert.equal(abslResults.length, 2);
        // Direct + Growth ranks above Regular + Growth
        assert.equal(abslResults[0]?.symbol, '120564.AMFI');
        assert.equal(abslResults[1]?.symbol, '103174.AMFI');

        const ppfasResults = await searchAmfiSchemes('ppfas flexi', 10, { fetchFn });
        assert.equal(ppfasResults[0]?.symbol, '122639.AMFI');

        const moslResults = await searchAmfiSchemes('mosl midcap', 10, { fetchFn });
        assert.equal(moslResults[0]?.symbol, '147622.AMFI');

        const dspResults = await searchAmfiSchemes('dsp tax', 10, { fetchFn });
        assert.equal(dspResults[0]?.symbol, '1234.AMFI');

        // Direct + Growth ranks ahead of Direct + IDCW and Regular + Growth
        const utiNiftyResults = await searchAmfiSchemes('uti nifty 50', 2, { fetchFn });
        assert.equal(utiNiftyResults.length, 2);
        assert.equal(utiNiftyResults[0]?.symbol, '120716.AMFI');

        // Open Ended beats Close Ended / Interval for equivalent schemes, tie-breaking alphabetically
        resetAmfiCacheForTests();
        const rankingCatalog = [
            'Open Ended Schemes(Equity)',
            'ICICI Mutual Fund',
            '111111;INF109K01001;-;ICICI Alpha Fund;Direct Plan;Growth;100;11-Dec-2026',
            'Close Ended Schemes(Equity)',
            'ICICI Mutual Fund',
            '222222;INF109K01002;-;ICICI Beta Fund;Direct Plan;Growth;100;11-Dec-2026',
            'Interval Fund Schemes(Debt)',
            'SBI Mutual Fund',
            '333333;INF200K01001;-;SBI Gamma Fund;Direct Plan;Growth;100;11-Dec-2026',
            'Open Ended Schemes(Equity)',
            'HDFC Mutual Fund',
            '444444;INF179K01001;-;HDFC Zeta Fund;Direct Plan;Growth;100;11-Dec-2026',
            '444445;INF179K01002;-;HDFC Beta Fund;Direct Plan;Growth;100;11-Dec-2026',
        ].join('\n');
        const closeVsOpen = await searchAmfiSchemes('fund', 10, {
            fetchFn: async () => new Response(rankingCatalog, { status: 200 }),
        });
        assert.equal(closeVsOpen[0]?.symbol, '444445.AMFI'); // HDFC Beta (same length as HDFC Zeta, alphabetically first)
        assert.equal(closeVsOpen[1]?.symbol, '444444.AMFI'); // HDFC Zeta
        assert.equal(closeVsOpen[2]?.symbol, '111111.AMFI'); // ICICI Alpha (longer by 1 char)
        assert.ok(closeVsOpen.findIndex((r) => r.symbol === '222222.AMFI') > 2); // Close Ended penalized
        // Duplicate schemeCode in catalog produces only one search result
        resetAmfiCacheForTests();
        const dupSearchCatalog = [
            'Open Ended Schemes(Equity)',
            'HDFC Mutual Fund',
            '777001;INF179K01Z01;-;HDFC Unique Dup Scheme;Direct Plan;Growth;100;10-Dec-2026',
            '777001;INF179K01Z01;-;HDFC Unique Dup Scheme;Direct Plan;Growth;105;11-Dec-2026',
        ].join('\n');
        const dupResults = await searchAmfiSchemes('unique dup', 10, {
            fetchFn: async () => new Response(dupSearchCatalog, { status: 200 }),
        });
        assert.equal(dupResults.length, 1);
        assert.equal(dupResults[0]?.symbol, '777001.AMFI');
    });

    test('fetchAmfiHistory parses DD-MM-YYYY, deduplicates, sorts ascending, and merges newer AMFI NAV', async (t) => {
        const fetchFn: typeof fetch = async (input) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url === `${MFAPI_BASE_URL}/120716`) {
                return new Response(
                    JSON.stringify({
                        status: 'SUCCESS',
                        data: [
                            { date: '10-12-2026', nav: '167.0000' },
                            { date: '08-12-2026', nav: '165.0000' },
                            { date: '09-12-2026', nav: '166.1000' },
                            { date: '09-12-2026', nav: '166.2500' }, // duplicate date: keep last
                            { date: '30-02-2026', nav: '100.0000' }, // invalid calendar date
                            { date: '07-12-2026', nav: 'N.A.' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === AMFI_NAV_ALL_URL) {
                return new Response(SAMPLE_NAV_ALL, { status: 200 });
            }
            return new Response('Not found', { status: 404 });
        };

        const history = await fetchAmfiHistory('120716', { fetchFn });
        assert.deepEqual(history, [
            { date: '2026-12-08', nav: 165 },
            { date: '2026-12-09', nav: 166.25 },
            { date: '2026-12-10', nav: 167 },
            { date: '2026-12-11', nav: 168.4321 },
        ]);

        // Fail-soft catalog merge when AMFI is temporarily down
        resetAmfiCacheForTests();
        const warnLogs: string[] = [];
        t.mock.method(console, 'warn', (...args: unknown[]) => {
            warnLogs.push(args.map(String).join(' '));
        });
        const historyWithoutAmfi = await fetchAmfiHistory('120716', {
            fetchFn: async (input) => {
                const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
                if (url === `${MFAPI_BASE_URL}/120716`) {
                    return new Response(
                        JSON.stringify({ data: [{ date: '10-12-2026', nav: '167.0000' }] }),
                        { status: 200 }
                    );
                }
                return new Response('AMFI down', { status: 503 });
            },
        });
        assert.deepEqual(historyWithoutAmfi, [{ date: '2026-12-10', nav: 167 }]);
        assert.ok(warnLogs.some((m) => m.includes('Skipping catalog merge')));

        // Invalid scheme codes throw immediately before making network requests
        await assert.rejects(() => fetchAmfiHistory('abc', { fetchFn }), /Invalid AMFI scheme code/);
        await assert.rejects(() => fetchAmfiHistory('123', { fetchFn }), /Invalid AMFI scheme code/);
        await assert.rejects(() => fetchAmfiHistory('../etc', { fetchFn }), /Invalid AMFI scheme code/);
        await assert.rejects(() => fetchAmfiHistory('', { fetchFn }), /Invalid AMFI scheme code/);

        // Throws on MFAPI error / bad JSON / bad shape / oversized Content-Length
        await assert.rejects(
            () =>
                fetchAmfiHistory('120716', {
                    fetchFn: async () => new Response('Server Error', { status: 500 }),
                }),
            /HTTP 500/
        );
        await assert.rejects(
            () =>
                fetchAmfiHistory('120716', {
                    fetchFn: async () => new Response('{bad json', { status: 200 }),
                }),
            SyntaxError
        );
        await assert.rejects(
            () =>
                fetchAmfiHistory('120716', {
                    fetchFn: async () => new Response(JSON.stringify({ status: 'FAIL' }), { status: 200 }),
                }),
            /Invalid MFAPI history response shape/
        );
        await assert.rejects(
            () =>
                fetchAmfiHistory('120716', {
                    fetchFn: async () =>
                        new Response('{}', {
                            status: 200,
                            headers: { 'content-length': String(MAX_AMFI_RESPONSE_BYTES + 1) },
                        }),
                }),
            /Content-Length/
        );
    });

    test('getAmfiQuote computes change from cachedHistory without MFAPI, falls back to MFAPI history and /latest', async (t) => {
        const requestedUrls: string[] = [];
        const fetchFn: typeof fetch = async (input) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            requestedUrls.push(url);
            if (url === AMFI_NAV_ALL_URL) {
                return new Response(SAMPLE_NAV_ALL, { status: 200 });
            }
            if (url === `${MFAPI_BASE_URL}/120716`) {
                return new Response(
                    JSON.stringify({
                        status: 'SUCCESS',
                        data: [
                            { date: '11-12-2026', nav: '168.4321' },
                            { date: '10-12-2026', nav: '166.7645' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === `${MFAPI_BASE_URL}/999001/latest`) {
                throw new Error('Unexpected call to MFAPI /latest endpoint');
            }
            if (url === `${MFAPI_BASE_URL}/999001`) {
                return new Response(
                    JSON.stringify({
                        status: 'SUCCESS',
                        meta: {
                            fund_house: 'UTI Mutual Fund',
                            scheme_category: 'Debt Scheme - Closed',
                            scheme_name: 'UTI Closed Fund - Direct - Growth',
                            isin_growth: 'INF789F01ZZ9',
                        },
                        data: [
                            { date: '11-12-2026', nav: '110.0000' },
                            { date: '10-12-2026', nav: '100.0000' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            return new Response('Not found', { status: 404 });
        };

        // Non-AMFI symbol returns null immediately
        assert.equal(await getAmfiQuote('AAPL', { fetchFn }), null);
        assert.equal(requestedUrls.length, 0);

        // Cached history path: never hits MFAPI
        const quoteWithCache = await getAmfiQuote('120716.amfi', {
            fetchFn,
            cachedHistory: {
                '1M': 160,
                '2026-12-09': 165,
                '2026-12-10': 166.7645,
                '2026-12-11': 168.4321,
                '2026-12-12': 999, // >= navDate must be ignored
            },
        });
        assert.ok(quoteWithCache);
        assert.equal(quoteWithCache.symbol, '120716.AMFI');
        assert.equal(quoteWithCache.schemeCode, '120716');
        assert.equal(quoteWithCache.currency, 'INR');
        assert.equal(quoteWithCache.price, 168.4321);
        assert.equal(quoteWithCache.navDate, '2026-12-11');
        assert.equal(quoteWithCache.change, 1.6676);
        assert.equal(quoteWithCache.changePercent, 1);
        assert.equal(quoteWithCache.isin, 'INF789F01XA0');
        assert.equal(requestedUrls.filter((u) => u.includes('mfapi.in')).length, 0);

        // Zero-change / -0 normalization check
        const flatQuote = await getAmfiQuote('120716.AMFI', {
            fetchFn,
            cachedHistory: { '2026-12-10': 168.43210001 },
        });
        assert.ok(flatQuote);
        assert.equal(Object.is(flatQuote.change, 0), true);
        assert.equal(Object.is(flatQuote.changePercent, 0), true);

        // Stale cachedHistory (> 5 calendar days old) is rejected and falls back to MFAPI history
        const mfapiCallsBeforeStale = requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/120716`).length;
        const quoteWithStaleCache = await getAmfiQuote('120716.AMFI', {
            fetchFn,
            cachedHistory: { '2026-12-01': 150.0 }, // 10 days before 2026-12-11
        });
        assert.ok(quoteWithStaleCache);
        assert.equal(quoteWithStaleCache.change, 1.6676);
        assert.equal(
            requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/120716`).length - mfapiCallsBeforeStale,
            1
        );

        // Cached history within 5 calendar days (e.g., long weekend/holiday) is accepted without MFAPI
        const mfapiCallsBeforeHoliday = requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/120716`).length;
        const quoteWith5DayCache = await getAmfiQuote('120716.AMFI', {
            fetchFn,
            cachedHistory: { '2026-12-06': 160.0 }, // 5 days before 2026-12-11
        });
        assert.ok(quoteWith5DayCache);
        assert.equal(quoteWith5DayCache.change, 8.4321);
        assert.equal(requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/120716`).length, mfapiCallsBeforeHoliday);

        // previousCloseHint within <= 5 days is used when cachedHistory is stale/missing (without hitting MFAPI)
        const mfapiCallsBeforeHint = requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/120716`).length;
        const quoteFromHint = await getAmfiQuote('120716.AMFI', {
            fetchFn,
            cachedHistory: { '2026-12-01': 150.0 },
            previousCloseHint: {
                price: 166.7645,
                marketTime: new Date('2026-12-10T16:00:00.000Z'),
            },
        });
        assert.ok(quoteFromHint);
        assert.equal(quoteFromHint.change, 1.6676);
        assert.equal(requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/120716`).length, mfapiCallsBeforeHint);

        // Stale (> 5 days) or same-day previousCloseHint falls back to MFAPI
        const quoteFromStaleHint = await getAmfiQuote('120716.AMFI', {
            fetchFn,
            previousCloseHint: {
                price: 150.0,
                marketTime: new Date('2026-12-01T16:00:00.000Z'),
            },
        });
        assert.ok(quoteFromStaleHint);
        assert.equal(quoteFromStaleHint.change, 1.6676);

        // No prior date in cachedHistory -> falls back to MFAPI history without re-fetching AMFI
        const amfiCallsBefore = requestedUrls.filter((u) => u === AMFI_NAV_ALL_URL).length;
        const quoteFromHistory = await getAmfiQuote('120716.AMFI', {
            fetchFn,
            forceRefresh: true,
            cachedHistory: { '2026-12-11': 168.4321 },
        });
        assert.ok(quoteFromHistory);
        assert.equal(quoteFromHistory.change, 1.6676);
        assert.equal(
            requestedUrls.filter((u) => u === AMFI_NAV_ALL_URL).length - amfiCallsBefore,
            1
        );

        // Scheme missing from AMFI catalog -> falls back to single MFAPI /mf/{code} call (never /latest)
        const mfapi999CallsBefore = requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/999001`).length;
        const closedQuote = await getAmfiQuote('999001.AMFI', { fetchFn });
        assert.ok(closedQuote);
        assert.equal(closedQuote.symbol, '999001.AMFI');
        assert.equal(closedQuote.name, 'UTI Closed Fund - Direct - Growth');
        assert.equal(closedQuote.amc, 'UTI Mutual Fund');
        assert.equal(closedQuote.category, 'Debt Scheme - Closed');
        assert.equal(closedQuote.isin, 'INF789F01ZZ9');
        assert.equal(closedQuote.price, 110);
        assert.equal(closedQuote.change, 10);
        assert.equal(closedQuote.changePercent, 10);
        assert.equal(closedQuote.currency, 'INR');
        assert.equal(closedQuote.marketTime.toISOString(), '2026-12-11T16:00:00.000Z');
        assert.equal(requestedUrls.filter((u) => u === `${MFAPI_BASE_URL}/999001`).length - mfapi999CallsBefore, 1);
        assert.equal(requestedUrls.some((u) => u.endsWith('/latest')), false);

        // AMFI catalog fails -> falls back to single MFAPI /mf/{code} call without re-hitting AMFI
        resetAmfiCacheForTests();
        const warnLogs: string[] = [];
        t.mock.method(console, 'warn', (...args: unknown[]) => {
            warnLogs.push(args.map(String).join(' '));
        });
        let amfiAttempts = 0;
        const fallbackQuote = await getAmfiQuote('999001.AMFI', {
            fetchFn: async (input) => {
                const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
                if (url === AMFI_NAV_ALL_URL) {
                    amfiAttempts++;
                    return new Response('Down', { status: 503 });
                }
                return fetchFn(input);
            },
        });
        assert.ok(fallbackQuote);
        assert.equal(amfiAttempts, 1);
        assert.equal(fallbackQuote.price, 110);
        assert.equal(fallbackQuote.change, 10);

        // Catalog failure + MFAPI /latest failure -> returns null cleanly
        resetAmfiCacheForTests();
        const unavailableQuote = await getAmfiQuote('120716.AMFI', {
            fetchFn: async () => new Response('Down', { status: 503 }),
        });
        assert.equal(unavailableQuote, null);
        assert.ok(warnLogs.length >= 2);
    });
});
