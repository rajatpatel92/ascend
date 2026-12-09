import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import { getHostCircuitStatus, resetHostCircuitBreakersForTests } from './http.ts';
import {
    CIBC_DAILY_HOLDINGS_XLSX_URL,
    CIBC_ETF_UNIVERSE_ID,
    CIBC_MORNINGSTAR_TOKEN_URL,
    KNOWN_CIBC_ETF_ISIN_TO_SEC_ID,
    KNOWN_CIBC_ETF_SEC_IDS,
    KNOWN_CIBC_SEC_ID_TO_TICKER,
    MAX_CIBC_XLSX_BYTES,
    MORNINGSTAR_MULTI_SECURITIES_URL,
    MORNINGSTAR_SCREENER_URL,
    cibcAdapter,
    cleanCibcXlsxSecurityName,
    parseCibcDailyXlsxSheet,
    parseCibcMorningstarSnapshot,
    resetCibcCachesForTests,
    resolveCibcTickerCandidates,
    type MorningstarSecuritySnapshot,
} from './cibc.ts';

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
    });
}

function binaryResponse(buf: Buffer, status = 200): Response {
    return new Response(new Uint8Array(buf), {
        status,
        headers: {
            'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
    });
}

function makeFakeJwt(expEpochSeconds: number): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ exp: expEpochSeconds })).toString('base64url');
    return `${header}.${payload}.fakesig`;
}

function xmlEscape(val: string): string {
    return val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function buildMultiSheetXlsxBuffer(
    sheets: Array<{ name: string; rows: Array<Array<string | number>> }>
): Buffer {
    const sheetEntries = sheets.map((s, idx) => ({
        name: s.name,
        rId: `rId${idx + 1}`,
        sheetId: idx + 1,
        path: `xl/worksheets/sheet${idx + 1}.xml`,
        relTarget: `worksheets/sheet${idx + 1}.xml`,
        rows: s.rows,
    }));

    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries
        .map(
            (s) =>
                `<sheet name="${xmlEscape(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`
        )
        .join('')}</sheets></workbook>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetEntries
        .map((s) => `<Relationship Id="${s.rId}" Target="${s.relTarget}"/>`)
        .join('')}</Relationships>`;

    const files = [
        { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
        { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
        ...sheetEntries.map((s) => {
            const rowXml = s.rows
                .map((cells, rIdx) => {
                    const cellXml = cells
                        .map((cell, cIdx) => {
                            const col = String.fromCharCode(65 + cIdx);
                            const ref = `${col}${rIdx + 1}`;
                            if (typeof cell === 'number') {
                                return `<c r="${ref}"><v>${cell}</v></c>`;
                            }
                            return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(cell)}</t></is></c>`;
                        })
                        .join('');
                    return `<row r="${rIdx + 1}">${cellXml}</row>`;
                })
                .join('');
            const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
            return { name: s.path, content: Buffer.from(sheetXml, 'utf8') };
        }),
    ];

    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const compressed = deflateRawSync(file.content);

        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(file.content.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(local, 30);
        localChunks.push(local, compressed);

        const central = Buffer.alloc(46 + nameBuf.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(file.content.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        nameBuf.copy(central, 46);
        centralChunks.push(central);

        offset += local.length + compressed.length;
    }

    const centralDir = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...localChunks, centralDir, eocd]);
}

describe('CIBC Asset Management direct-issuer adapter', () => {
    beforeEach(() => {
        resetHostCircuitBreakersForTests();
        resetCibcCachesForTests();
    });

    describe('1. Catalogue maps, ticker candidate resolution & canHandle', () => {
        test('exports all 61 verified ETFs with consistent reverse secId mapping', () => {
            assert.strictEqual(Object.keys(KNOWN_CIBC_ETF_SEC_IDS).length, 61);
            assert.strictEqual(Object.keys(KNOWN_CIBC_ETF_ISIN_TO_SEC_ID).length, 61);
            assert.strictEqual(KNOWN_CIBC_SEC_ID_TO_TICKER['0P0001NB0O'], 'CEMI');
            assert.strictEqual(KNOWN_CIBC_SEC_ID_TO_TICKER['0P0001QCWR'], 'CSBI');
            assert.strictEqual(KNOWN_CIBC_SEC_ID_TO_TICKER['0P0001NB0N'], 'CGBI');
            assert.strictEqual(KNOWN_CIBC_ETF_SEC_IDS['CUDC.F'], '0P0001XD10');
            assert.strictEqual(KNOWN_CIBC_ETF_ISIN_TO_SEC_ID['CA17165F1018'], '0P0001XD10');
        });

        test('resolves Canadian suffixes and ordered class variants', () => {
            assert.deepStrictEqual(resolveCibcTickerCandidates('cuei.to'), ['CUEI']);
            assert.deepStrictEqual(resolveCibcTickerCandidates('CCGP.NE'), ['CCGP']);
            assert.deepStrictEqual(resolveCibcTickerCandidates('CUDC-F.TO'), [
                'CUDC-F',
                'CUDC.F',
                'CUDC',
            ]);
            assert.deepStrictEqual(resolveCibcTickerCandidates('CTUE-U.TO'), [
                'CTUE-U',
                'CTUE.U',
                'CTUE',
            ]);
            assert.strictEqual(resolveCibcTickerCandidates('CAD=X'), null);
            assert.strictEqual(resolveCibcTickerCandidates('^GSPTSE'), null);
            assert.strictEqual(resolveCibcTickerCandidates('SPY'), null);
        });

        test('handles CIBC/Avantis/Counterpoint ETFs and rejects equities, non-CIBC C* tickers, and cash/bullion', () => {
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CUEI.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC U.S. Equity Index ETF',
                }),
                true
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CACE.TO',
                    quoteType: 'ETF',
                    fundName: 'Avantis CIBC Canadian Equity ETF',
                }),
                true
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CACE.TO',
                    quoteType: 'ETF',
                    fundName: 'Avantis Canadian Equity ETF',
                }),
                true
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CCGP.NE',
                    quoteType: 'ETF',
                    fundName: 'Counterpoint Global CIBC International Equity Pool',
                }),
                true
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CUDC-F.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC U.S. Equity Covered Call ETF (CAD-Hedged)',
                }),
                true
            );
            // Known ticker without fundName works, while unknown C* ETFs without fundName are rejected
            assert.strictEqual(
                cibcAdapter.canHandle({ symbol: 'CUEI.TO', quoteType: 'ETF' }),
                true
            );
            assert.strictEqual(
                cibcAdapter.canHandle({ symbol: 'CDZ.TO', quoteType: 'ETF' }),
                false
            );
            assert.strictEqual(
                cibcAdapter.canHandle({ symbol: 'CUD.TO', quoteType: 'ETF' }),
                false
            );
            // Equity & non-geographic cash/money-market/bullion rejections
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CM.TO',
                    quoteType: 'EQUITY',
                    fundName: 'Canadian Imperial Bank of Commerce',
                }),
                false
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CCAD.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC Canadian Short-Term Bond Cash Management ETF',
                }),
                false
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CUSD.U.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC USD Money Market ETF',
                }),
                false
            );
            assert.strictEqual(
                cibcAdapter.canHandle({
                    symbol: 'CGLD.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC Physical Gold Bullion ETF',
                }),
                false
            );
        });
    });

    describe('2. Direct equity ETF (CUEI.TO)', () => {
        test('parses ISO-3 countries, GICS sectors, dual-class shares, cash/futures exclusion & asOfDate', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    assert.ok(url.includes(`ids=${encodeURIComponent('0P0001M12L')}`) || url.includes('ids=0P0001M12L'));
                    const snapshot: MorningstarSecuritySnapshot = {
                        Id: '0P0001M12L',
                        Portfolios: [
                            {
                                Date: '2026-11-15T00:00:00',
                                AssetAllocations: [
                                    {
                                        Type: 'MorningstarUSA5',
                                        SalePosition: 'N',
                                        BreakdownValues: [
                                            { Type: '1', Value: 97.5 },
                                            { Type: '2', Value: 1.5 },
                                            { Type: '3', Value: 0 },
                                            { Type: '4', Value: 1.0 },
                                        ],
                                    },
                                ],
                                CountryExposure: [
                                    {
                                        Type: 'Equity',
                                        SalePosition: 'N',
                                        NotClassified: 0.5,
                                        BreakdownValues: [
                                            { Type: 'USA', Value: 97.0 },
                                            { Type: 'IRL', Value: 2.0 },
                                            { Type: 'CYM', Value: 1.0 }, // Excluded offshore domicile
                                        ],
                                    },
                                ],
                                GlobalStockSectorBreakdown: [
                                    {
                                        Type: 'Equity',
                                        SalePosition: 'N',
                                        NotClassified: 1.0,
                                        BreakdownValues: [
                                            { Type: '311', Value: 34.0 },
                                            { Type: '103', Value: 14.0 },
                                            { Type: '206', Value: 12.0 },
                                            { Type: '308', Value: 10.0 },
                                            { Type: '102', Value: 10.0 },
                                            { Type: '310', Value: 8.0 },
                                            { Type: '205', Value: 5.0 },
                                            { Type: '309', Value: 3.0 },
                                            { Type: '101', Value: 2.0 },
                                            { Type: '207', Value: 1.0 },
                                            { Type: '104', Value: 1.0 },
                                        ],
                                    },
                                ],
                                HoldingAggregates: [
                                    { SalePosition: 'N', HoldingsType: 'Stock', NumberOfHoldings: 4 },
                                ],
                                Holdings: [
                                    {
                                        SecurityName: 'Apple Inc',
                                        HoldingType: 'E',
                                        Weighting: 35.0,
                                        Ticker: 'AAPL',
                                        ISIN: 'US0378331005',
                                        Country: 'USA',
                                        Sector: '311',
                                    },
                                    {
                                        SecurityName: 'Microsoft Corp',
                                        HoldingType: 'E',
                                        Weighting: 32.0,
                                        Ticker: 'MSFT',
                                        ISIN: 'US5949181045',
                                        Country: 'USA',
                                        Sector: '311',
                                    },
                                    {
                                        SecurityName: 'Alphabet Inc Class A',
                                        HoldingType: 'E',
                                        Weighting: 12.0,
                                        Ticker: 'GOOGL',
                                        ISIN: 'US02079K3059',
                                        Country: 'USA',
                                        Sector: '308',
                                    },
                                    {
                                        SecurityName: 'Alphabet Inc Class C',
                                        HoldingType: 'E',
                                        Weighting: 10.0,
                                        Ticker: 'GOOG',
                                        ISIN: 'US02079K1079',
                                        Country: 'USA',
                                        Sector: '308',
                                    },
                                    {
                                        SecurityName: 'E-Mini S&P 500 Future Dec 26',
                                        HoldingType: 'EX',
                                        Weighting: 4.0,
                                    },
                                    {
                                        SecurityName: 'Us Dollar',
                                        HoldingType: 'C',
                                        Weighting: 1.0,
                                    },
                                ],
                            },
                        ],
                    };
                    return jsonResponse([snapshot]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CUEI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC U.S. Equity Index ETF',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.strictEqual(res.providerId, 'cibc');
            assert.strictEqual(res.productId, '0P0001M12L');
            assert.strictEqual(res.asOfDate, '2026-11-15');
            // 97/(97+2) = 0.979798, 2/(97+2) = 0.020202
            assert.deepStrictEqual(res.countryAllocations, [
                { 'United States': 0.979798 },
                { Ireland: 0.020202 },
            ]);
            assert.ok(res.sectorAllocations);
            assert.strictEqual(res.sectorAllocations[0].Technology, 0.34);
            assert.ok(res.topHoldings);
            const names = res.topHoldings.map((h) => h.name);
            assert.ok(names.includes('Alphabet Inc Class A'));
            assert.ok(names.includes('Alphabet Inc Class C'));
            assert.ok(!names.includes('Us Dollar'));
            assert.ok(!names.some((n) => n.includes('Future')));
        });
    });

    describe('3. Covered-call ETF (CUDC-F.TO)', () => {
        test('maps -F.TO -> CUDC.F (0P0001XD10), handles undefined NotClassified & excludes option collateral/FX forwards', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    assert.ok(url.includes('0P0001XD10'));
                    return jsonResponse([
                        {
                            Id: '0P0001XD10',
                            Portfolios: [
                                {
                                    Date: '2026-11-10',
                                    AssetAllocations: [
                                        {
                                            Type: 'MorningstarUSA5',
                                            SalePosition: 'N',
                                            BreakdownValues: [
                                                { Type: '1', Value: 96.0 },
                                                { Type: '2', Value: 0 },
                                                { Type: '3', Value: 0 },
                                                { Type: '4', Value: 4.0 },
                                            ],
                                        },
                                    ],
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            // NotClassified is undefined on CUDC.F
                                            BreakdownValues: [
                                                { Type: 'USA', Value: 96.0 },
                                                { Type: 'CAN', Value: 4.0 },
                                            ],
                                        },
                                    ],
                                    GlobalStockSectorBreakdown: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            BreakdownValues: [
                                                { Type: '103', Value: 50.0 },
                                                { Type: '311', Value: 50.0 },
                                            ],
                                        },
                                    ],
                                    HoldingAggregates: [
                                        { SalePosition: 'N', NumberOfHoldings: 4 },
                                    ],
                                    Holdings: [
                                        {
                                            SecurityName: 'JPMorgan Chase & Co',
                                            HoldingType: 'E',
                                            Weighting: 48.0,
                                            Country: 'USA',
                                            Sector: '103',
                                        },
                                        {
                                            SecurityName: 'Broadcom Inc',
                                            HoldingType: 'E',
                                            Weighting: 48.0,
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                        {
                                            SecurityName: 'Option Cash Coll',
                                            HoldingType: 'BT',
                                            Weighting: 2.5,
                                        },
                                        {
                                            SecurityName: 'Unrealized Gain On Forward Contracts',
                                            HoldingType: 'QQ',
                                            Weighting: 1.5,
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CUDC-F.TO',
                quoteType: 'ETF',
                fundName: 'CIBC U.S. Equity Covered Call ETF (CAD-Hedged)',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.strictEqual(res.productId, '0P0001XD10');
            // No NaN when NotClassified is undefined; sleeveWeight falls back to equityPct = 96 -> 0.96 sum with 4% unallocated cash
            assert.deepStrictEqual(res.countryAllocations, [
                { 'United States': 0.9216 },
                { Canada: 0.0384 },
            ]);
            assert.deepStrictEqual(res.sectorAllocations, [
                { 'Financial Services': 0.48 },
                { Technology: 0.48 },
            ]);
            assert.strictEqual(res.topHoldings?.length, 2);
            assert.ok(!res.topHoldings?.some((h) => /option|forward/i.test(h.name)));
        });
    });

    describe('4. Balanced multi-sleeve ETF (CBLN.TO)', () => {
        test('combines Bond + Equity CountryExposure by (100 - NotClassified) and scales sectors to equity sleeve (~0.594)', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([
                        {
                            Id: '0P0001Y0Z8',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    AssetAllocations: [
                                        {
                                            Type: 'MorningstarUSA5',
                                            SalePosition: 'N',
                                            BreakdownValues: [
                                                { Type: '1', Value: 35.4 },
                                                { Type: '2', Value: 24.0 },
                                                { Type: '3', Value: 39.6 },
                                                { Type: '4', Value: 1.0 },
                                            ],
                                        },
                                    ],
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 40.6, // sleeveWeight = 59.4
                                            BreakdownValues: [
                                                { Type: 'USA', Value: 50 },
                                                { Type: 'CAN', Value: 30 },
                                                { Type: 'JPN', Value: 20 },
                                            ],
                                        },
                                        {
                                            Type: 'Bond',
                                            SalePosition: 'N',
                                            NotClassified: 60.4, // sleeveWeight = 39.6
                                            BreakdownValues: [
                                                { Type: 'CAN', Value: 80 },
                                                { Type: 'USA', Value: 20 },
                                            ],
                                        },
                                    ],
                                    GlobalStockSectorBreakdown: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 40.6, // equitySleeveWeight = 59.4
                                            BreakdownValues: [
                                                { Type: '311', Value: 50 },
                                                { Type: '103', Value: 50 },
                                            ],
                                        },
                                    ],
                                    HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 4 }],
                                    Holdings: [],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CBLN.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Balanced ETF',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            // Total sleeve weight = 59.4 + 39.6 = 99.0 >= 98, countryAllocatedSum = 99.0 -> normalized to 1.0
            // CAN = (59.4*0.3 + 39.6*0.8) / 99 = (17.82 + 31.68) / 99 = 49.5 / 99 = 0.5
            // USA = (59.4*0.5 + 39.6*0.2) / 99 = (29.7 + 7.92) / 99 = 37.62 / 99 = 0.38
            // JPN = (59.4*0.2) / 99 = 11.88 / 99 = 0.12
            assert.deepStrictEqual(res.countryAllocations, [
                { Canada: 0.5 },
                { 'United States': 0.38 },
                { Japan: 0.12 },
            ]);
            // Sector allocations scaled to equity sleeve (~59.4% total)
            assert.deepStrictEqual(res.sectorAllocations, [
                { Technology: 0.297 },
                { 'Financial Services': 0.297 },
            ]);
            const sectorSum = res.sectorAllocations!.reduce(
                (acc, e) => acc + Object.values(e)[0],
                0
            );
            assert.ok(Math.abs(sectorSum - 0.594) < 1e-6);
        });
    });

    describe('5. Recursive Fund-of-Funds look-through & cycle guard', () => {
        test('resolves CEQY.TO recursively across child ETFs and deduplicates overlapping equities', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    const idsParam = new URL(url).searchParams.get('ids') ?? '';
                    const ids = idsParam.split('|');

                    const payloads: Record<string, MorningstarSecuritySnapshot> = {
                        '0P0001XD0W': {
                            Id: '0P0001XD0W',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    AssetAllocations: [
                                        {
                                            Type: 'MorningstarUSA5',
                                            SalePosition: 'N',
                                            BreakdownValues: [
                                                { Type: '1', Value: 60 },
                                                { Type: '2', Value: 40 },
                                            ],
                                        },
                                    ],
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 0,
                                            BreakdownValues: [
                                                { Type: 'USA', Value: 60 },
                                                { Type: 'CAN', Value: 40 },
                                            ],
                                        },
                                    ],
                                    Holdings: [
                                        {
                                            SecurityName: 'CIBC U.S. Equity Index ETF',
                                            HoldingType: 'FE',
                                            Weighting: 60,
                                            PerformanceId: '0P0001M12L',
                                        },
                                        {
                                            SecurityName: 'CIBC Canadian Equity Index ETF',
                                            HoldingType: 'FE',
                                            Weighting: 40,
                                            PerformanceId: '0P0001M12K',
                                        },
                                    ],
                                },
                            ],
                        },
                        '0P0001M12L': {
                            Id: '0P0001M12L',
                            Portfolios: [
                                {
                                    HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 2 }],
                                    Holdings: [
                                        {
                                            SecurityName: 'Apple Inc',
                                            HoldingType: 'E',
                                            Weighting: 50,
                                            Ticker: 'AAPL',
                                            ISIN: 'US0378331005',
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                        {
                                            SecurityName: 'NVIDIA Corp',
                                            HoldingType: 'E',
                                            Weighting: 50,
                                            Ticker: 'NVDA',
                                            ISIN: 'US67066G1040',
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                        '0P0001M12K': {
                            Id: '0P0001M12K',
                            Portfolios: [
                                {
                                    HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 2 }],
                                    Holdings: [
                                        {
                                            SecurityName: 'Royal Bank of Canada',
                                            HoldingType: 'E',
                                            Weighting: 75,
                                            Ticker: 'RY.TO',
                                            ISIN: 'CA7800871021',
                                            Country: 'CAN',
                                            Sector: '103',
                                        },
                                        // Overlap with CUEI (0.6*0.5 + 0.4*0.25 = 0.40)
                                        {
                                            SecurityName: 'Apple Inc',
                                            HoldingType: 'E',
                                            Weighting: 25,
                                            Ticker: 'AAPL',
                                            ISIN: 'US0378331005',
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    };

                    return jsonResponse(ids.map((id) => payloads[id]).filter(Boolean));
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CEQY.TO',
                quoteType: 'ETF',
                fundName: 'CIBC All-Equity ETF Portfolio',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.deepStrictEqual(
                res.topHoldings?.map((h) => ({ name: h.name, weight: h.weight })),
                [
                    { name: 'Apple Inc', weight: 0.4 },
                    { name: 'NVIDIA Corp', weight: 0.3 },
                    { name: 'Royal Bank of Canada', weight: 0.3 },
                ]
            );
        });

        test('resolves CCON.TO child missing PerformanceId via ISIN and CGLO.TO F0... mutual fund positionally + enforces cycle guard', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    const idsParam = new URL(url).searchParams.get('ids') ?? '';
                    const ids = idsParam.split('|');

                    const out = ids.map((id): MorningstarSecuritySnapshot => {
                        if (id === '0P0001XZRK') {
                            // CCON.TO: missing PerformanceId on FE child, uses ISIN lookup for CQLU
                            return {
                                Id: '0P0001XZRK',
                                Portfolios: [
                                    {
                                        Date: '2026-11-15',
                                        AssetAllocations: [
                                            {
                                                Type: 'MorningstarUSA5',
                                                SalePosition: 'N',
                                                BreakdownValues: [
                                                    { Type: '1', Value: 60 },
                                                    { Type: '3', Value: 40 },
                                                ],
                                            },
                                        ],
                                        CountryExposure: [
                                            {
                                                Type: 'Equity',
                                                SalePosition: 'N',
                                                NotClassified: 40,
                                                BreakdownValues: [{ Type: 'USA', Value: 100 }],
                                            },
                                            {
                                                Type: 'Bond',
                                                SalePosition: 'N',
                                                NotClassified: 60,
                                                BreakdownValues: [{ Type: 'CAN', Value: 100 }],
                                            },
                                        ],
                                        Holdings: [
                                            {
                                                SecurityName: 'CIBC Qx U.S. Low Volatility Dividend ETF',
                                                HoldingType: 'FE',
                                                Weighting: 60,
                                                // PerformanceId intentionally omitted -> ISIN CA12547B1004 maps to 0P0001NPA4
                                                ISIN: 'CA12547B1004',
                                            },
                                            {
                                                // Self-cycle attempt must be ignored safely
                                                SecurityName: 'CIBC Conservative ETF Portfolio',
                                                HoldingType: 'FE',
                                                Weighting: 40,
                                                PerformanceId: '0P0001XZRK',
                                            },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (id === '0P0001NPA4') {
                            return {
                                Id: '0P0001NPA4',
                                Portfolios: [
                                    {
                                        HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 1 }],
                                        Holdings: [
                                            {
                                                SecurityName: 'Johnson & Johnson',
                                                HoldingType: 'E',
                                                Weighting: 100,
                                                Country: 'USA',
                                                Sector: '206',
                                            },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (id === '0P0001KESR') {
                            // CGLO.TO holds mutual fund Renaissance Global Growth Class O (0P00099XYZ)
                            return {
                                Id: '0P0001KESR',
                                Portfolios: [
                                    {
                                        Date: '2026-11-15',
                                        CountryExposure: [
                                            {
                                                Type: 'Equity',
                                                SalePosition: 'N',
                                                NotClassified: 0,
                                                BreakdownValues: [{ Type: 'USA', Value: 100 }],
                                            },
                                        ],
                                        Holdings: [
                                            {
                                                SecurityName: 'Renaissance Global Growth Class O',
                                                HoldingType: 'FO',
                                                Weighting: 100,
                                                PerformanceId: '0P00099XYZ',
                                            },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (id === '0P00099XYZ') {
                            // Morningstar returns F0... Id for 0P000... mutual fund query
                            return {
                                Id: 'F00000ABCD',
                                Portfolios: [
                                    {
                                        HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 1 }],
                                        Holdings: [
                                            {
                                                SecurityName: 'Visa Inc',
                                                HoldingType: 'E',
                                                Weighting: 100,
                                                Ticker: 'V',
                                                Country: 'USA',
                                                Sector: '103',
                                            },
                                        ],
                                    },
                                ],
                            };
                        }
                        return { Id: id, Portfolios: [] };
                    });

                    return jsonResponse(out);
                }
                return new Response('Not Found', { status: 404 });
            };

            const cconRes = await cibcAdapter.fetchAllocations({
                symbol: 'CCON.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Conservative ETF Portfolio',
                fetchFn: mockFetch,
            });
            assert.ok(cconRes);
            assert.deepStrictEqual(
                cconRes.topHoldings?.map((h) => ({ name: h.name, weight: h.weight })),
                [{ name: 'Johnson & Johnson', weight: 0.6 }]
            );

            const cgloRes = await cibcAdapter.fetchAllocations({
                symbol: 'CGLO.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Global Growth ETF',
                fetchFn: mockFetch,
            });
            assert.ok(cgloRes);
            assert.deepStrictEqual(
                cgloRes.topHoldings?.map((h) => ({ name: h.name, weight: h.weight })),
                [{ name: 'Visa Inc', weight: 1.0 }]
            );
        });
    });

    describe('6. Fixed-income ETF (CCBI.TO)', () => {
        test('omits sectorAllocations, emits BOND holdings, excludes XSN supranational & BT FX forward rows', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([
                        {
                            Id: '0P0001M12J',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    AssetAllocations: [
                                        {
                                            Type: 'MorningstarUSA5',
                                            SalePosition: 'N',
                                            BreakdownValues: [
                                                { Type: '1', Value: 0 },
                                                { Type: '2', Value: 0 },
                                                { Type: '3', Value: 98.5 },
                                                { Type: '4', Value: 1.5 },
                                            ],
                                        },
                                    ],
                                    CountryExposure: [
                                        {
                                            Type: 'Bond',
                                            SalePosition: 'N',
                                            NotClassified: 1.5,
                                            BreakdownValues: [
                                                { Type: 'CAN', Value: 96.0 },
                                                { Type: 'XSN', Value: 2.0 }, // Supranational excluded
                                                { Type: 'USA', Value: 2.0 },
                                            ],
                                        },
                                    ],
                                    GlobalStockSectorBreakdown: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            BreakdownValues: [{ Type: '103', Value: 100 }],
                                        },
                                    ],
                                    HoldingAggregates: [
                                        { SalePosition: 'N', HoldingsType: 'Bond', NumberOfHoldings: 2 },
                                    ],
                                    Holdings: [
                                        {
                                            SecurityName: 'Canada (Government of) 3.25%',
                                            HoldingType: 'BT',
                                            Weighting: 60.0,
                                            ISIN: 'CA135087Q491',
                                            Country: 'CAN',
                                        },
                                        {
                                            SecurityName: 'Province of Ontario 4.15%',
                                            HoldingType: 'B',
                                            Weighting: 38.5,
                                            ISIN: 'CA6832348M17',
                                            Country: 'CAN',
                                        },
                                        {
                                            SecurityName: 'Recv Ccy Rec Cad Pay Usd',
                                            HoldingType: 'BT',
                                            Weighting: 5.0,
                                        },
                                        {
                                            SecurityName: 'Cad Csh Swp',
                                            HoldingType: 'BT',
                                            Weighting: 1.5,
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CCBI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Canadian Bond Index ETF',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.strictEqual(res.sectorAllocations, undefined);
            assert.deepStrictEqual(res.countryAllocations, [
                { Canada: 0.979592 },
                { 'United States': 0.020408 },
            ]);
            assert.strictEqual(res.topHoldings?.length, 2);
            assert.strictEqual(res.topHoldings?.[0].assetClass, 'BOND');
            assert.strictEqual(res.topHoldings?.[1].assetClass, 'BOND');
            assert.ok(!res.topHoldings?.some((h) => /recv ccy|csh swp/i.test(h.name)));

            // Direct snapshot parsing without AssetAllocations falls back to SalePosition='L' & Bond-only detection
            assert.strictEqual(parseCibcMorningstarSnapshot({ Portfolios: [] }), null);
            const fallbackFixedIncome = parseCibcMorningstarSnapshot({
                Portfolios: [
                    {
                        CountryExposure: [
                            {
                                Type: 'Bond',
                                SalePosition: 'L',
                                BreakdownValues: [{ Type: 'CAN', Value: 100 }],
                            },
                        ],
                    },
                ],
            });
            assert.ok(fallbackFixedIncome);
            assert.strictEqual(fallbackFixedIncome.isPredominantlyFixedIncome, true);
            assert.deepStrictEqual(fallbackFixedIncome.countryAllocations, [{ Canada: 1 }]);
        });
    });

    describe('7. Daily XLSX truncation backstop (CEMI.TO)', () => {
        test('cleans custodian suffixes while preserving share classes', () => {
            assert.strictEqual(
                cleanCibcXlsxSecurityName('NVIDIA CORP COM USD0.001'),
                'NVIDIA CORP'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('MICROSOFT CORP COM USD0.00000625'),
                'MICROSOFT CORP'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('APPLE INC USD 0.00001'),
                'APPLE INC'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('ROYAL BANK OF CANADA CAD 0.01'),
                'ROYAL BANK OF CANADA'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('ASML HOLDING NV EUR 0.09'),
                'ASML HOLDING NV'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('TAIWAN SEMICONDUCTOR MANUFAC TWD 10.0'),
                'TAIWAN SEMICONDUCTOR MANUFAC'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('SAMSUNG ELECTRONICS CO LTD KRW 100.0'),
                'SAMSUNG ELECTRONICS CO LTD'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('RELIANCE INDUSTRIES LTD INR 1.0'),
                'RELIANCE INDUSTRIES LTD'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('PING AN INSURANCE CNY 1.0'),
                'PING AN INSURANCE'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('TENCENT HOLDINGS LTD HKD 0.00002'),
                'TENCENT HOLDINGS LTD'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('SONY GROUP CORP NPV'),
                'SONY GROUP CORP'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('INFOSYS LTD ADR'),
                'INFOSYS LTD'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('RELIANCE INDUSTRIES LTD GDR 144A'),
                'RELIANCE INDUSTRIES LTD'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('ATLAS COPCO AB SH B 0.0033'),
                'ATLAS COPCO AB CL B'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('ALPHABET INC CL A SHS'),
                'ALPHABET INC CL A'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('ALPHABET INC CLASS C'),
                'ALPHABET INC CLASS C'
            );
            assert.strictEqual(
                cleanCibcXlsxSecurityName('BANK OF AMERICA CORP PFD'),
                'BANK OF AMERICA CORP PFD'
            );
            assert.strictEqual(cleanCibcXlsxSecurityName('JD.COM INC ADR'), 'JD.COM INC');
        });

        test('replaces truncated Morningstar Top-10 on CEMI.TO with multi-sheet XLSX enriched by Top-10 metadata, and fails soft on HTTP 503', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const xlsxBuf = buildMultiSheetXlsxBuffer([
                {
                    name: 'CUEI',
                    rows: [
                        ['Security Name', 'Weight (%)'],
                        ['APPLE INC USD 0.00001', 100],
                    ],
                },
                {
                    name: 'CEMI',
                    rows: [
                        ['CIBC Emerging Markets Equity Index ETF'],
                        ['As of', '2026-11-15'],
                        ['Security Name', 'Weight (%)'],
                        ['TAIWAN SEMICONDUCTOR MANUFAC TWD 10.0', 22.0],
                        ['TENCENT HOLDINGS LTD HKD 0.00002', 18.0],
                        ['SAMSUNG ELECTRONICS CO LTD KRW 100.0', 15.0],
                        ['RELIANCE INDUSTRIES LTD INR 1.0', 12.0],
                        ['ALIBABA GROUP HOLDING LTD HKD 0.00002', 10.0],
                        ['ISHARES MSCI INDIA ETF', 15.0], // Wrapper ETF excluded
                        ['CAD CSH SWP', 5.0], // Cash sweep excluded
                        ['OTHER ASSETS, LESS LIABILITIES', 3.0], // Residual excluded
                    ],
                },
            ]);

            const parsedSheet = parseCibcDailyXlsxSheet([
                ['As of date:', '2026-12-04'],
                ['Security Name', 'Weight %'],
                ['TAIWAN SEMICONDUCTOR MANUFAC TWD 10.0', '22.0'],
                ['CAD CSH SWP', '5.0'],
            ]);
            assert.strictEqual(parsedSheet.asOfDate, '2026-12-04');
            assert.strictEqual(parsedSheet.holdings.length, 1);

            const cemiSnapshot: MorningstarSecuritySnapshot = {
                Id: '0P0001NB0O',
                Portfolios: [
                    {
                        Date: '2026-11-15',
                        AssetAllocations: [
                            {
                                Type: 'MorningstarUSA5',
                                SalePosition: 'N',
                                BreakdownValues: [{ Type: '2', Value: 100 }],
                            },
                        ],
                        CountryExposure: [
                            {
                                Type: 'Equity',
                                SalePosition: 'N',
                                NotClassified: 0,
                                BreakdownValues: [
                                    { Type: 'TWN', Value: 40 },
                                    { Type: 'CHN', Value: 30 },
                                    { Type: 'KOR', Value: 15 },
                                    { Type: 'IND', Value: 15 },
                                ],
                            },
                        ],
                        HoldingAggregates: [{ SalePosition: 'N', NumberOfHolding: 120 }],
                        // Truncated Top-2 list (< 85% weight and < reported 120 holdings) using real Morningstar field names
                        PortfolioHoldings: [
                            {
                                SecurityName: 'Taiwan Semiconductor Manufacturing Co Ltd',
                                DetailHoldingTypeId: 'E',
                                Weighting: 22.0,
                                ISIN: 'TW0002330008',
                                CountryId: 'TWN',
                                GlobalSectorId: '311',
                            },
                            {
                                SecurityName: 'Tencent Holdings Ltd',
                                DetailHoldingTypeId: 'E',
                                Weighting: 18.0,
                                ISIN: 'KYG875721634',
                                CountryId: 'CHN',
                                GlobalSectorId: '308',
                            },
                        ],
                    },
                ],
            };

            let xlsxStatus = 200;
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([cemiSnapshot]);
                }
                if (url === CIBC_DAILY_HOLDINGS_XLSX_URL) {
                    if (xlsxStatus !== 200) {
                        return new Response('Service Unavailable', { status: xlsxStatus });
                    }
                    return binaryResponse(xlsxBuf);
                }
                return new Response('Not Found', { status: 404 });
            };

            const enrichedRes = await cibcAdapter.fetchAllocations({
                symbol: 'CEMI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Emerging Markets Equity Index ETF',
                fetchFn: mockFetch,
            });

            assert.ok(enrichedRes);
            assert.strictEqual(enrichedRes.topHoldings?.length, 5);
            // TSMC matched via prefix identity -> enriched with Morningstar SecurityName, ISIN, country, sector
            const tsmc = enrichedRes.topHoldings?.find((h) => h.isin === 'TW0002330008');
            assert.ok(tsmc);
            assert.strictEqual(tsmc.name, 'Taiwan Semiconductor Manufacturing Co Ltd');
            assert.strictEqual(tsmc.country, 'Taiwan');
            assert.strictEqual(tsmc.sector, 'Technology');
            assert.strictEqual(tsmc.weight, 0.22);

            const tencent = enrichedRes.topHoldings?.find((h) => h.isin === 'KYG875721634');
            assert.ok(tencent);
            assert.strictEqual(tencent.name, 'Tencent Holdings Ltd');
            assert.strictEqual(tencent.sector, 'Communication Services');

            // Fallback on XLSX HTTP 503 keeps Morningstar Top-10 gracefully
            xlsxStatus = 503;
            const fallbackRes = await cibcAdapter.fetchAllocations({
                symbol: 'CEMI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Emerging Markets Equity Index ETF',
                fetchFn: mockFetch,
            });
            assert.ok(fallbackRes);
            assert.strictEqual(fallbackRes.topHoldings?.length, 2);
            assert.strictEqual(fallbackRes.holdingsCount, 120);
        });
    });

    describe('8. Dynamic screener discovery (ETCAN$$FFE_9753)', () => {
        test('discovers unmapped CIBC ticker via Morningstar screener', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            let seenUniverseId = '';
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_SCREENER_URL)) {
                    seenUniverseId = new URL(url).searchParams.get('universeIds') ?? '';
                    return jsonResponse({
                        rows: [
                            {
                                secId: '0P0009NEW1',
                                ticker: 'CNEW',
                                isin: 'CA1259991000',
                                customFundName: 'CIBC New Global ETF',
                            },
                        ],
                    });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([
                        {
                            Id: '0P0009NEW1',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 0,
                                            BreakdownValues: [{ Type: 'CAN', Value: 100 }],
                                        },
                                    ],
                                    Holdings: [
                                        {
                                            SecurityName: 'Shopify Inc',
                                            HoldingType: 'E',
                                            Weighting: 100,
                                            Country: 'CAN',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CNEW.TO',
                quoteType: 'ETF',
                fundName: 'CIBC New Global ETF',
                fetchFn: mockFetch,
            });

            assert.strictEqual(seenUniverseId, CIBC_ETF_UNIVERSE_ID);
            assert.ok(res);
            assert.strictEqual(res.productId, '0P0009NEW1');
            assert.deepStrictEqual(res.countryAllocations, [{ Canada: 1 }]);
        });
    });

    describe('9. Token caching, 401 refresh-and-retry, circuit breaker, fail-soft & token hygiene', () => {
        test('caches token across lookups without fetchFn and refreshes once on 401 without leaking token', async () => {
            const secretToken1 = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const secretToken2 = makeFakeJwt(Math.floor(Date.now() / 1000) + 1200);
            let tokenPostCount = 0;
            let force401Once = false;
            const seenAuthHeaders: string[] = [];
            const diagnostics: string[] = [];

            const origFetch = globalThis.fetch;
            globalThis.fetch = (async (input, init) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    tokenPostCount++;
                    return jsonResponse({
                        access_token: tokenPostCount === 1 ? secretToken1 : secretToken2,
                    });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    const hdrs = (init?.headers ?? {}) as Record<string, string>;
                    seenAuthHeaders.push(hdrs.Authorization ?? '');
                    if (force401Once) {
                        force401Once = false;
                        return new Response('Unauthorized', { status: 401 });
                    }
                    return jsonResponse([
                        {
                            Id: '0P0001M12L',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 0,
                                            BreakdownValues: [{ Type: 'USA', Value: 100 }],
                                        },
                                    ],
                                    Holdings: [
                                        {
                                            SecurityName: 'Apple Inc',
                                            HoldingType: 'E',
                                            Weighting: 100,
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            }) as typeof fetch;

            try {
                // First lookup fetches token1
                const res1 = await cibcAdapter.fetchAllocations({
                    symbol: 'CUEI.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC U.S. Equity Index ETF',
                    onDiagnostic: (msg) => diagnostics.push(msg),
                });
                assert.ok(res1);
                assert.strictEqual(tokenPostCount, 1);

                // Second lookup reuses cached token1
                const res2 = await cibcAdapter.fetchAllocations({
                    symbol: 'CUEI.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC U.S. Equity Index ETF',
                    onDiagnostic: (msg) => diagnostics.push(msg),
                });
                assert.ok(res2);
                assert.strictEqual(tokenPostCount, 1);

                // Third lookup triggers 401 -> refreshes token ONCE to token2 and retries ONCE
                force401Once = true;
                const res3 = await cibcAdapter.fetchAllocations({
                    symbol: 'CUEI.TO',
                    quoteType: 'ETF',
                    fundName: 'CIBC U.S. Equity Index ETF',
                    onDiagnostic: (msg) => diagnostics.push(msg),
                });
                assert.ok(res3);
                assert.strictEqual(tokenPostCount, 2);
                assert.deepStrictEqual(seenAuthHeaders, [
                    `Bearer ${secretToken1}`,
                    `Bearer ${secretToken1}`,
                    `Bearer ${secretToken1}`,
                    `Bearer ${secretToken2}`,
                ]);

                // Ensure secret tokens never appear in diagnostics
                for (const diag of diagnostics) {
                    assert.ok(!diag.includes(secretToken1));
                    assert.ok(!diag.includes(secretToken2));
                }
            } finally {
                globalThis.fetch = origFetch;
            }
        });

        test('fails soft on HTTP 500 / invalid JSON and opens host circuit breaker on timeout without leaking token', async () => {
            const secretToken = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const diagnostics: string[] = [];

            // HTTP 500 on token endpoint fails soft
            const res500Token = await cibcAdapter.fetchAllocations({
                symbol: 'CUEI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC U.S. Equity Index ETF',
                onDiagnostic: (msg) => diagnostics.push(msg),
                fetchFn: async () => new Response('Server Error', { status: 500 }),
            });
            assert.strictEqual(res500Token, null);

            // Invalid JSON on multi-securities fails soft
            const resBadJson = await cibcAdapter.fetchAllocations({
                symbol: 'CUEI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC U.S. Equity Index ETF',
                onDiagnostic: (msg) => diagnostics.push(msg),
                fetchFn: async (input) => {
                    if (String(input) === CIBC_MORNINGSTAR_TOKEN_URL) {
                        return jsonResponse({ access_token: secretToken });
                    }
                    return new Response('not-json{{{', { status: 200 });
                },
            });
            assert.strictEqual(resBadJson, null);

            for (const diag of diagnostics) {
                assert.ok(!diag.includes(secretToken));
            }

            // Timeout on Morningstar host fails soft after XLSX attempt and opens circuit breaker
            const timeoutDiags: string[] = [];
            const timeoutRes = await cibcAdapter.fetchAllocations({
                symbol: 'CUEI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC U.S. Equity Index ETF',
                onDiagnostic: (m) => timeoutDiags.push(m),
                fetchFn: async (input) => {
                    if (String(input) === CIBC_MORNINGSTAR_TOKEN_URL) {
                        return jsonResponse({ access_token: secretToken });
                    }
                    throw new TypeError('fetch failed', {
                        cause: Object.assign(new Error('Connect Timeout Error'), {
                            code: 'UND_ERR_CONNECT_TIMEOUT',
                        }),
                    });
                },
            });
            assert.strictEqual(timeoutRes, null);
            assert.ok(timeoutDiags.some((d) => /Morningstar API request failed/i.test(d)));
            assert.strictEqual(getHostCircuitStatus('www.us-api.morningstar.com').open, true);
        });
    });

    describe('10. Peer review regression coverage', () => {
        test('falls back from empty PortfolioHoldings: [] to Holdings and handles empty-string holding fields', () => {
            const parsed = parseCibcMorningstarSnapshot({
                Id: '0P0001TEST',
                Portfolios: [
                    {
                        Date: '2026-11-15',
                        CountryExposure: [
                            {
                                Type: 'Equity',
                                SalePosition: 'N',
                                NotClassified: '20',
                                BreakdownValues: [{ Type: 'USA', Value: 100 }],
                            },
                        ],
                        GlobalStockSectorBreakdown: [
                            {
                                Type: 'Equity',
                                SalePosition: 'N',
                                NotClassified: '20',
                                BreakdownValues: [{ Type: '311', Value: 100 }],
                            },
                        ],
                        PortfolioHoldings: [],
                        Holdings: [
                            {
                                SecurityName: 'Apple Inc',
                                DetailHoldingTypeId: '',
                                HoldingType: 'E',
                                Weighting: 80,
                                Ticker: 'AAPL',
                                CountryId: '',
                                Country: 'USA',
                                GlobalSectorId: '',
                                SectorCode: '311',
                            },
                        ],
                    },
                ],
            });

            assert.ok(parsed);
            // String NotClassified: '20' -> sleeveWeight = 80
            assert.deepStrictEqual(parsed.countryAllocations, [{ 'United States': 0.8 }]);
            assert.deepStrictEqual(parsed.sectorAllocations, [{ Technology: 0.8 }]);
            assert.strictEqual(parsed.rawDirectHoldings.length, 1);
            assert.strictEqual(parsed.rawDirectHoldings[0].assetClass, 'EQUITY');
            assert.strictEqual(parsed.rawDirectHoldings[0].country, 'United States');
            assert.strictEqual(parsed.rawDirectHoldings[0].sector, 'Technology');
        });

        test('aligns reordered multi-securities responses when mutual-fund F0... precedes matched 0P000... item', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    const ids = (new URL(url).searchParams.get('ids') ?? '').split('|');
                    if (ids.length === 1 && ids[0] === '0P0001KESR') {
                        return jsonResponse([
                            {
                                Id: '0P0001KESR',
                                Portfolios: [
                                    {
                                        Date: '2026-11-15',
                                        CountryExposure: [
                                            {
                                                Type: 'Equity',
                                                SalePosition: 'N',
                                                NotClassified: 0,
                                                BreakdownValues: [{ Type: 'USA', Value: 100 }],
                                            },
                                        ],
                                        Holdings: [
                                            // batch[0]: mutual fund returning F0...
                                            {
                                                SecurityName: 'Mutual Fund A',
                                                HoldingType: 'FO',
                                                Weighting: 60,
                                                PerformanceId: '0P00099MF1',
                                            },
                                            // batch[1]: ETF returning matching 0P000...
                                            {
                                                SecurityName: 'Known ETF B',
                                                HoldingType: 'FE',
                                                Weighting: 40,
                                                PerformanceId: '0P0001M12L',
                                            },
                                        ],
                                    },
                                ],
                            },
                        ]);
                    }
                    // Reordered response: batch[1] (0P0001M12L) at index 0, batch[0]'s F0... at index 1!
                    return jsonResponse([
                        {
                            Id: '0P0001M12L',
                            Portfolios: [
                                {
                                    Holdings: [
                                        {
                                            SecurityName: 'ETF B Holding',
                                            HoldingType: 'E',
                                            Weighting: 100,
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                        {
                            Id: 'F000099MF1',
                            Portfolios: [
                                {
                                    Holdings: [
                                        {
                                            SecurityName: 'Mutual Fund A Holding',
                                            HoldingType: 'E',
                                            Weighting: 100,
                                            Country: 'CAN',
                                            Sector: '103',
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CGLO.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Global Growth ETF',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.deepStrictEqual(
                res.topHoldings?.map((h) => ({ name: h.name, weight: h.weight })),
                [
                    { name: 'Mutual Fund A Holding', weight: 0.6 },
                    { name: 'ETF B Holding', weight: 0.4 },
                ]
            );
        });

        test('propagates 2-level FOF fallback country and sector allocations from depth 2 -> depth 1 -> depth 0', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    const ids = (new URL(url).searchParams.get('ids') ?? '').split('|');
                    const snapshots: Record<string, MorningstarSecuritySnapshot> = {
                        // Depth 0: root ETF has NO CountryExposure or GlobalStockSectorBreakdown
                        '0P0001XD0W': {
                            Id: '0P0001XD0W',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    Holdings: [
                                        {
                                            SecurityName: 'Mid-Tier Wrapper Fund',
                                            HoldingType: 'FE',
                                            Weighting: 100,
                                            PerformanceId: '0P0001M12K',
                                        },
                                    ],
                                },
                            ],
                        },
                        // Depth 1: mid-tier wrapper ALSO has NO CountryExposure or GlobalStockSectorBreakdown
                        '0P0001M12K': {
                            Id: '0P0001M12K',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    Holdings: [
                                        {
                                            SecurityName: 'Leaf Equity Fund',
                                            HoldingType: 'FE',
                                            Weighting: 100,
                                            PerformanceId: '0P0001M12L',
                                        },
                                    ],
                                },
                            ],
                        },
                        // Depth 2: leaf fund has CountryExposure & GlobalStockSectorBreakdown
                        '0P0001M12L': {
                            Id: '0P0001M12L',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 0,
                                            BreakdownValues: [
                                                { Type: 'USA', Value: 75 },
                                                { Type: 'CAN', Value: 25 },
                                            ],
                                        },
                                    ],
                                    GlobalStockSectorBreakdown: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 0,
                                            BreakdownValues: [
                                                { Type: '311', Value: 60 },
                                                { Type: '103', Value: 40 },
                                            ],
                                        },
                                    ],
                                    Holdings: [
                                        {
                                            SecurityName: 'Microsoft Corp',
                                            HoldingType: 'E',
                                            Weighting: 100,
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    };
                    return jsonResponse(ids.map((id) => snapshots[id]).filter(Boolean));
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CEQY.TO',
                quoteType: 'ETF',
                fundName: 'CIBC All-Equity ETF Portfolio',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.deepStrictEqual(res.countryAllocations, [
                { 'United States': 0.75 },
                { Canada: 0.25 },
            ]);
            assert.deepStrictEqual(res.sectorAllocations, [
                { Technology: 0.6 },
                { 'Financial Services': 0.4 },
            ]);
        });

        test('filters placeholder tickers and scales multi-row fractional XLSX weights even under Weight (%)', () => {
            const parsedSnapshot = parseCibcMorningstarSnapshot({
                Id: '0P0001M12L',
                Portfolios: [
                    {
                        Holdings: [
                            {
                                SecurityName: 'Company A',
                                HoldingType: 'E',
                                Weighting: 50,
                                Ticker: '-',
                            },
                            {
                                SecurityName: 'Company B',
                                HoldingType: 'E',
                                Weighting: 50,
                                Ticker: 'N/A',
                            },
                        ],
                    },
                ],
            });
            assert.ok(parsedSnapshot);
            assert.strictEqual(parsedSnapshot.rawDirectHoldings[0].ticker, undefined);
            assert.strictEqual(parsedSnapshot.rawDirectHoldings[1].ticker, undefined);

            const parsedSheet = parseCibcDailyXlsxSheet([
                ['Security Name', 'Ticker', 'Weight (%)'],
                ['APPLE INC', 'AAPL', '0.60'],
                ['MICROSOFT CORP', '-', '0.25'],
                ['NVIDIA CORP', 'N/A', '0.15'],
            ]);
            assert.strictEqual(parsedSheet.holdings.length, 3);
            assert.strictEqual(parsedSheet.holdings[0].ticker, 'AAPL');
            assert.strictEqual(parsedSheet.holdings[1].ticker, undefined);
            assert.strictEqual(parsedSheet.holdings[2].ticker, undefined);
            assert.ok(Math.abs(parsedSheet.holdings[0].weightPct - 60) < 1e-6);
            assert.ok(Math.abs(parsedSheet.holdings[1].weightPct - 25) < 1e-6);
            assert.ok(Math.abs(parsedSheet.holdings[2].weightPct - 15) < 1e-6);
        });

        test('retries transient 5xx responses up to 3rd attempt and rejects oversized XLSX payloads', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 600);
            let multiSecAttempts = 0;

            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    multiSecAttempts++;
                    if (multiSecAttempts < 3) {
                        return new Response('Bad Gateway', { status: 502 });
                    }
                    return jsonResponse([
                        {
                            Id: '0P0001NB0O',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            NotClassified: 0,
                                            BreakdownValues: [{ Type: 'TWN', Value: 100 }],
                                        },
                                    ],
                                    HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 50 }],
                                    Holdings: [
                                        {
                                            SecurityName: 'TSMC',
                                            HoldingType: 'E',
                                            Weighting: 20,
                                            Country: 'TWN',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                if (url === CIBC_DAILY_HOLDINGS_XLSX_URL) {
                    return new Response('Too Big', {
                        status: 200,
                        headers: { 'content-length': String(MAX_CIBC_XLSX_BYTES + 1) },
                    });
                }
                return new Response('Not Found', { status: 404 });
            };

            const diagnostics: string[] = [];
            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CEMI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC Emerging Markets Equity Index ETF',
                onDiagnostic: (msg) => diagnostics.push(msg),
                fetchFn: mockFetch,
            });

            assert.strictEqual(multiSecAttempts, 3);
            assert.ok(res);
            assert.deepStrictEqual(res.countryAllocations, [{ Taiwan: 1 }]);
            assert.strictEqual(res.topHoldings?.length, 1);
            assert.ok(diagnostics.some((d) => d.includes('exceeds') && d.includes(String(MAX_CIBC_XLSX_BYTES))));
        });

        test('derives countryAllocations from direct holdings or single-country fund mandate when CountryExposure is omitted', async () => {
            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 3600);

            // Case 1: CountryExposure omitted, full direct holdings have CountryId/ISIN (>=85% weight)
            const holdingsOnlyFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([
                        {
                            Id: '0P0001YKI4',
                            Name: 'Avantis CIBC U.S. All-Cap Equity ETF',
                            Portfolios: [
                                {
                                    Date: '2026-10-31T00:00:00',
                                    CountryExposure: [],
                                    GlobalStockSectorBreakdown: [
                                        { SalePosition: 'L', BreakdownValues: [{ Type: '311', Value: 100 }] },
                                    ],
                                    PortfolioHoldings: [
                                        {
                                            SecurityName: 'Apple Inc',
                                            DetailHoldingTypeId: 'E',
                                            Weighting: 60,
                                            ISIN: 'US0378331005',
                                            CountryId: 'USA',
                                            GlobalSectorId: '311',
                                        },
                                        {
                                            SecurityName: 'Microsoft Corp',
                                            DetailHoldingTypeId: 'E',
                                            Weighting: 35,
                                            ISIN: 'US5949181045',
                                            CountryId: 'USA',
                                            GlobalSectorId: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const holdingsRes = await cibcAdapter.fetchAllocations({
                symbol: 'CAUS.TO',
                quoteType: 'ETF',
                fundName: 'Avantis CIBC U.S. All-Cap Equity ETF',
                fetchFn: holdingsOnlyFetch,
            });
            assert.ok(holdingsRes);
            assert.deepStrictEqual(holdingsRes.countryAllocations, [{ 'United States': 0.95 }]);
            assert.strictEqual(holdingsRes.topHoldings?.length, 2);

            // Case 2: Both CountryExposure and holding countries missing -> infer single-country target from fund name
            const mandateOnlyFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([
                        {
                            Id: '0P0001YKI4',
                            Name: 'Avantis CIBC U.S. All-Cap Equity ETF',
                            Portfolios: [
                                {
                                    Date: '2026-10-31T00:00:00',
                                    CountryExposure: [],
                                    PortfolioHoldings: [
                                        { SecurityName: 'Apple Inc', DetailHoldingTypeId: 'E', Weighting: 10 },
                                    ],
                                },
                            ],
                        },
                    ]);
                }
                return new Response('Not Found', { status: 404 });
            };

            const mandateRes = await cibcAdapter.fetchAllocations({
                symbol: 'CAUS.TO',
                quoteType: 'ETF',
                fundName: 'Avantis CIBC U.S. All-Cap Equity ETF',
                fetchFn: mandateOnlyFetch,
            });
            assert.ok(mandateRes);
            assert.deepStrictEqual(mandateRes.countryAllocations, [{ 'United States': 1 }]);
        });

        test('falls back to CIBC daily XLSX with recursive FOF stock-level expansion when Morningstar token fails', async () => {
            const xlsxBuf = buildMultiSheetXlsxBuffer([
                {
                    name: 'CAGE',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['CIBC ASSET AVANTIS CIBC U S ALL CAP', 50],
                        ['CIBC ASSET AVANTIS CIBC CDN EQUITY', 30],
                        ['CIBC ASSET AVANTIS CIBC INTL EQTY E', 20],
                    ],
                },
                {
                    name: 'CAUS',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['APPLE INC USD 0.00001', 60],
                        ['ALPHABET INC CL A NPV', 40],
                    ],
                },
                {
                    name: 'CACE',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['ROYAL BK CDA MONTREAL QUE NPV', 100],
                    ],
                },
                {
                    name: 'CADE',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['ASML HOLDING NV EUR 0.09 ADR', 50],
                        ['NESTLE SA CHF 0.1', 50],
                    ],
                },
            ]);

            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return new Response('Forbidden', { status: 403 });
                }
                if (url === CIBC_DAILY_HOLDINGS_XLSX_URL) {
                    return binaryResponse(xlsxBuf);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CAGE.TO',
                quoteType: 'ETF',
                fundName: 'AVANTIS CIBC ALL EQTY ASSET ALL',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.strictEqual(res.providerId, 'cibc');
            assert.strictEqual(res.asOfDate, '2026-12-08');
            const countryMap = Object.assign({}, ...res.countryAllocations);
            assert.ok(Math.abs(countryMap['United States'] - 0.5) < 1e-4);
            assert.ok(Math.abs(countryMap['Canada'] - 0.3) < 1e-4);
            assert.ok(Math.abs(countryMap['European Union'] - 0.1) < 1e-4);
            assert.ok(Math.abs(countryMap['Switzerland'] - 0.1) < 1e-4);

            assert.ok(res.topHoldings && res.topHoldings.length === 5);
            const names = res.topHoldings.map((h) => h.name);
            assert.ok(names.includes('APPLE INC'));
            assert.ok(names.includes('ROYAL BK CDA MONTREAL QUE'));
            assert.ok(names.includes('ASML HOLDING NV'));
            assert.ok(names.includes('NESTLE SA'));
        });

        test('keeps Canadian equities containing "Canada" in name as EQUITY in XLSX fallback & falls back when Morningstar snapshot lacks Portfolios', async () => {
            const xlsxBuf = buildMultiSheetXlsxBuffer([
                {
                    name: 'CACE',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['ROYAL BANK OF CANADA 0.25', 40],
                        ['NATIONAL BANK OF CANADA NPV', 35],
                        ['AIR CANADA COM', 25],
                    ],
                },
            ]);

            const token = makeFakeJwt(Math.floor(Date.now() / 1000) + 3600);
            const mockFetch: typeof fetch = async (input) => {
                const url = String(input);
                if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                    return jsonResponse({ access_token: token });
                }
                if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                    return jsonResponse([{ Id: '0P0001YKI3', Portfolios: [] }]);
                }
                if (url === CIBC_DAILY_HOLDINGS_XLSX_URL) {
                    return binaryResponse(xlsxBuf);
                }
                return new Response('Not Found', { status: 404 });
            };

            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CACE.TO',
                quoteType: 'ETF',
                fundName: 'Avantis CIBC Canadian Equity ETF',
                fetchFn: mockFetch,
            });

            assert.ok(res);
            assert.deepStrictEqual(res.countryAllocations, [{ Canada: 1 }]);
            assert.ok(res.topHoldings && res.topHoldings.length === 3);
            assert.strictEqual(res.topHoldings[0].name, 'ROYAL BANK OF CANADA');
            assert.strictEqual(res.topHoldings[0].assetClass, 'EQUITY');
            assert.strictEqual(res.topHoldings[1].name, 'NATIONAL BANK OF CANADA');
            assert.strictEqual(res.topHoldings[1].assetClass, 'EQUITY');
            assert.strictEqual(res.topHoldings[2].name, 'AIR CANADA');
            assert.strictEqual(res.topHoldings[2].assetClass, 'EQUITY');
        });

        test('attempts CIBC daily XLSX fallback even when Morningstar token endpoint throws ETIMEDOUT', async () => {
            const xlsxBuf = buildMultiSheetXlsxBuffer([
                {
                    name: 'CAGE',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['CIBC ASSET AVANTIS CIBC U S ALL CAP', 60],
                        ['CIBC ASSET AVANTIS CIBC CDN EQUITY', 40],
                    ],
                },
                {
                    name: 'CAUS',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['APPLE INC USD 0.00001', 100],
                    ],
                },
                {
                    name: 'CACE',
                    rows: [
                        ['As of date:', '2026-12-08'],
                        ['Security Name', 'Weight %'],
                        ['ROYAL BANK OF CANADA NPV', 100],
                    ],
                },
            ]);

            const diags: string[] = [];
            const res = await cibcAdapter.fetchAllocations({
                symbol: 'CAGE.TO',
                quoteType: 'ETF',
                fundName: 'Avantis CIBC All-Equity Asset Allocation ETF',
                onDiagnostic: (m) => diags.push(m),
                fetchFn: async (input) => {
                    const url = String(input);
                    if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                        throw new TypeError('fetch failed', {
                            cause: Object.assign(new Error('Connect Timeout Error'), {
                                code: 'ETIMEDOUT',
                            }),
                        });
                    }
                    if (url === CIBC_DAILY_HOLDINGS_XLSX_URL) {
                        return binaryResponse(xlsxBuf);
                    }
                    return new Response('Not Found', { status: 404 });
                },
            });

            assert.ok(res, 'XLSX fallback should succeed despite token ETIMEDOUT');
            assert.strictEqual(getHostCircuitStatus('www.cibconline.cibc.com').open, true);
            assert.ok(diags.some((d) => /Morningstar token request failed/i.test(d)));
            const countryMap = Object.assign({}, ...res.countryAllocations);
            assert.ok(Math.abs(countryMap['United States'] - 0.6) < 1e-4);
            assert.ok(Math.abs(countryMap['Canada'] - 0.4) < 1e-4);
        });
    });
});
