import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import { calculateLookThrough } from '../look-through.ts';
import { prepareCountryMapData } from '../world-map.ts';
import { ABSL_ACCORDION_API_URL, ABSL_BASE_URL, resetAbslCacheForTests } from './absl.ts';
import {
    CIBC_MORNINGSTAR_TOKEN_URL,
    MORNINGSTAR_MULTI_SECURITIES_URL,
    resetCibcCachesForTests,
} from './cibc.ts';
import { resetHostCircuitBreakersForTests } from './http.ts';
import { REGISTERED_ISSUER_ADAPTERS, resolveIssuerAllocations } from './index.ts';
import { UTI_CONSOLIDATED_PORTFOLIO_API_URL, resetUtiCacheForTests } from './uti.ts';

function escapeXml(val: string): string {
    return val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function buildMinimalZip(files: Array<{ name: string; content: Buffer }>): Buffer {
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

function buildMultiSheetXlsx(
    sheets: Array<{ name: string; rows: Array<Array<string | number | null | undefined>> }>
): Buffer {
    const entries = sheets.map((s, idx) => ({
        name: s.name,
        rId: `rId${idx + 1}`,
        sheetId: idx + 1,
        path: `worksheets/sheet${idx + 1}.xml`,
        rows: s.rows,
    }));

    const files = [
        {
            name: 'xl/workbook.xml',
            content: Buffer.from(
                `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${entries
                    .map(
                        (s) =>
                            `<sheet name="${escapeXml(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`
                    )
                    .join('')}</sheets></workbook>`,
                'utf8'
            ),
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            content: Buffer.from(
                `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
                    .map((s) => `<Relationship Id="${s.rId}" Target="${s.path}"/>`)
                    .join('')}</Relationships>`,
                'utf8'
            ),
        },
        ...entries.map((s) => {
            const rowXml = s.rows
                .map((cells, rIdx) => {
                    const cellXml = cells
                        .map((cell, cIdx) => {
                            if (cell === null || cell === undefined) return '';
                            const col = String.fromCharCode(65 + cIdx);
                            const ref = `${col}${rIdx + 1}`;
                            return typeof cell === 'number'
                                ? `<c r="${ref}"><v>${cell}</v></c>`
                                : `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(cell))}</t></is></c>`;
                        })
                        .join('');
                    return `<row r="${rIdx + 1}">${cellXml}</row>`;
                })
                .join('');
            return {
                name: `xl/${s.path}`,
                content: Buffer.from(
                    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`,
                    'utf8'
                ),
            };
        }),
    ];

    return buildMinimalZip(files);
}

function buildMinimalXlsx(rows: Array<Array<string | number>>): Buffer {
    return buildMultiSheetXlsx([{ name: 'Holdings', rows }]);
}

describe('REGISTERED_ISSUER_ADAPTERS multi-issuer integration', () => {
    beforeEach(() => {
        resetHostCircuitBreakersForTests();
        resetCibcCachesForTests();
        resetUtiCacheForTests();
        resetAbslCacheForTests();
    });

    afterEach(() => {
        resetHostCircuitBreakersForTests();
        resetCibcCachesForTests();
        resetUtiCacheForTests();
        resetAbslCacheForTests();
    });

    test('exports all fifteen issuer adapters and dispatches Vanguard, BMO, TD, CIBC, UTI, and ABSL into look-through and world map', async () => {
        assert.deepStrictEqual(
            REGISTERED_ISSUER_ADAPTERS.map((a) => a.id),
            [
                'ishares',
                'vanguard',
                'bmo',
                'td',
                'cibc',
                'uti',
                'absl',
                'spdr',
                'invesco',
                'schwab',
                'hdfc',
                'icici',
                'sbi',
                'nippon',
                'ppfas',
            ]
        );

        const mockZea = buildMinimalXlsx([
            ['Name', 'ISIN', 'Asset Class', 'Sector', 'Weight (%)'],
            ['NOVO NORDISK', 'DK0062498333', 'Equities', 'Health Care', 50],
            ['TOYOTA MOTOR', 'JP3633400001', 'Equities', 'Consumer Discretionary', 50],
        ]);
        const mockUtiZip = buildMinimalZip([
            {
                name: 'Sebi Exposure as on 30 Nov 2026.xlsx',
                content: buildMultiSheetXlsx([
                    {
                        name: 'EXPOSURE',
                        rows: [
                            ['SCHEME CODE128STARTS'],
                            ['SCHEME: UTI Nifty 50 Index Fund'],
                            ['PORTFOLIO AS OF 30/11/2026'],
                            ['NAME OF THE INSTRUMENT', 'RATING/INDUSTRY', 'QUANTITY', 'MARKET-VALUE', '% TO NAV', 'ISIN'],
                            ['EQUITY AND EQUITY RELATED'],
                            ['EQ - HDFC BANK LIMITED', 'Banks', '100', '500', '11.09', 'INE040A01034'],
                            ['EQ - INFOSYS LTD.', 'IT - Software', '100', '400', '8.91', 'INE009A01021'],
                            ['GRAND TOTAL', '', '', '4500', '100.00'],
                        ],
                    },
                ]),
            },
        ]);
        const mockAbslZip = buildMinimalZip([
            {
                name: '30112026_ABSLMF_MonthlyDisclosure.xlsx',
                content: buildMultiSheetXlsx([
                    {
                        name: 'Index',
                        rows: [
                            ['Scheme Code', 'Scheme Short code', 'Scheme Name'],
                            ['AB008', 'BSLEQTY', 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                        ],
                    },
                    {
                        name: 'BSLEQTY',
                        rows: [
                            ['BSLEQTY', null, 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                            ['Portfolio Statement as on November 30, 2026'],
                            ['Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                            ['ICICI Bank Ltd.', 'INE090A01021', 'Banks', 0.095],
                            ['GRAND TOTAL (AUM)', null, null, 1],
                        ],
                    },
                ]),
            },
        ]);
        const utiZipUrl = 'https://www.utimf.com/docs/sebi-nov-2026.zip';
        const abslZipUrl = `${ABSL_BASE_URL}/-/media/bsl/30112026_ABSLMF_MonthlyDisclosure.zip`;

        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url === 'https://www.vanguard.ca/gpx/graphql') {
                return new Response(
                    JSON.stringify({
                        data: {
                            funds: [
                                {
                                    profile: { assetClassificationLevel1: 'Equity' },
                                    marketAllocation: [{ countryCode: 'US', fundMktPercent: 100 }],
                                    sectorDiversification: [{ sectorName: 'Technology', fundPercent: 100 }],
                                },
                            ],
                        },
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('Holdings_Extract_en_US_ZEA_')) {
                return new Response(new Uint8Array(mockZea), { status: 200 });
            }
            if (url.includes('fundcard?fundId=7113')) {
                return new Response(
                    '<h3>Fund Geography</h3><div>United States 90%</div><div>Japan 10%</div>',
                    { status: 200 }
                );
            }
            if (url === CIBC_MORNINGSTAR_TOKEN_URL) {
                const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
                const payload = Buffer.from(
                    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })
                ).toString('base64url');
                return new Response(
                    JSON.stringify({ access_token: `${header}.${payload}.fakesig` }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url.startsWith(MORNINGSTAR_MULTI_SECURITIES_URL)) {
                return new Response(
                    JSON.stringify([
                        {
                            Id: '0P0001M12L',
                            Portfolios: [
                                {
                                    Date: '2026-11-15',
                                    AssetAllocations: [
                                        {
                                            Type: 'MorningstarUSA5',
                                            SalePosition: 'N',
                                            BreakdownValues: [
                                                { Type: '1', Value: 100 },
                                                { Type: '3', Value: 0 },
                                                { Type: '4', Value: 0 },
                                            ],
                                        },
                                    ],
                                    CountryExposure: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            BreakdownValues: [{ Type: 'USA', Value: 100 }],
                                        },
                                    ],
                                    GlobalStockSectorBreakdown: [
                                        {
                                            Type: 'Equity',
                                            SalePosition: 'N',
                                            BreakdownValues: [{ Type: '311', Value: 100 }],
                                        },
                                    ],
                                    HoldingAggregates: [{ SalePosition: 'N', NumberOfHoldings: 1 }],
                                    Holdings: [
                                        {
                                            SecurityName: 'Apple Inc',
                                            HoldingType: 'E',
                                            Weighting: 100,
                                            Ticker: 'AAPL',
                                            ISIN: 'US0378331005',
                                            Country: 'USA',
                                            Sector: '311',
                                        },
                                    ],
                                },
                            ],
                        },
                    ]),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                return new Response(
                    JSON.stringify({ rows: [{ url: utiZipUrl }] }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url === utiZipUrl) {
                return new Response(new Uint8Array(mockUtiZip), { status: 200 });
            }
            if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                return new Response(
                    JSON.stringify({
                        AccordionList: [
                            {
                                ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                pdfUrl: '/-/media/bsl/30112026_ABSLMF_MonthlyDisclosure.zip',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url === abslZipUrl) {
                return new Response(new Uint8Array(mockAbslZip), { status: 200 });
            }
            return new Response('Not Found', { status: 404 });
        };

        const [vfv, zea, tec, cuei, utiRes, abslRes, quu] = await Promise.all([
            resolveIssuerAllocations({
                symbol: 'VFV.TO',
                quoteType: 'ETF',
                fundName: 'Vanguard S&P 500 Index ETF',
                fetchFn: mockFetch,
            }),
            resolveIssuerAllocations({
                symbol: 'ZEA.TO',
                quoteType: 'ETF',
                fundName: 'BMO MSCI EAFE Index ETF',
                fetchFn: mockFetch,
            }),
            resolveIssuerAllocations({
                symbol: 'TEC.TO',
                quoteType: 'ETF',
                fundName: 'TD Global Technology Leaders Index ETF',
                fetchFn: mockFetch,
            }),
            resolveIssuerAllocations({
                symbol: 'CUEI.TO',
                quoteType: 'ETF',
                fundName: 'CIBC U.S. Equity Index ETF',
                fetchFn: mockFetch,
            }),
            resolveIssuerAllocations({
                symbol: '120716.AMFI',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
                fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
                fetchFn: mockFetch,
            }),
            resolveIssuerAllocations({
                symbol: '120564.AMFI',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
                fundName: 'Aditya Birla Sun Life Flexi Cap Fund - Direct Plan - GROWTH',
                fetchFn: mockFetch,
            }),
            resolveIssuerAllocations({
                symbol: 'QUU.TO',
                quoteType: 'ETF',
                fundName: 'Mackenzie US Large Cap Equity Index ETF',
                fetchFn: mockFetch,
            }),
        ]);

        assert.strictEqual(vfv?.providerId, 'vanguard');
        assert.strictEqual(zea?.providerId, 'bmo');
        assert.strictEqual(tec?.providerId, 'td');
        assert.strictEqual(cuei?.providerId, 'cibc');
        assert.strictEqual(utiRes?.providerId, 'uti');
        assert.strictEqual(abslRes?.providerId, 'absl');
        assert.strictEqual(quu, null);

        const lookThrough = calculateLookThrough([
            {
                symbol: 'VFV.TO',
                type: 'ETF',
                value: 1000,
                countryAllocations: vfv?.countryAllocations,
                sectorAllocations: vfv?.sectorAllocations,
            },
            {
                symbol: 'ZEA.TO',
                type: 'ETF',
                value: 1000,
                countryAllocations: zea?.countryAllocations,
                sectorAllocations: zea?.sectorAllocations,
            },
            {
                symbol: 'TEC.TO',
                type: 'ETF',
                value: 1000,
                countryAllocations: tec?.countryAllocations,
                sectorAllocations: tec?.sectorAllocations,
            },
            {
                symbol: 'CUEI.TO',
                type: 'ETF',
                value: 1000,
                countryAllocations: cuei?.countryAllocations,
                sectorAllocations: cuei?.sectorAllocations,
            },
            {
                symbol: '120716.AMFI',
                type: 'MUTUALFUND',
                value: 1000,
                countryAllocations: utiRes?.countryAllocations,
                sectorAllocations: utiRes?.sectorAllocations,
            },
            {
                symbol: '120564.AMFI',
                type: 'MUTUALFUND',
                value: 1000,
                countryAllocations: abslRes?.countryAllocations,
                sectorAllocations: abslRes?.sectorAllocations,
            },
        ]);

        const countryMap = Object.fromEntries(lookThrough.byCountry.map((c) => [c.name, c.value]));
        assert.strictEqual(countryMap['United States'], 2900);
        assert.strictEqual(countryMap['India'], 2000);
        assert.strictEqual(countryMap['Japan'], 600);
        assert.strictEqual(countryMap['Denmark'], 500);

        const mapData = prepareCountryMapData(lookThrough.countryDetails);
        assert.strictEqual(mapData.items.length, 4);
        assert.strictEqual(mapData.byCanonicalName.size, 4);
        assert.strictEqual(mapData.totalValue, 6000);
    });
});
