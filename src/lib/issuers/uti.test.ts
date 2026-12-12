import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import { resetHostCircuitBreakersForTests } from './http.ts';
import {
    MAX_UTI_ZIP_BYTES,
    UTI_CONSOLIDATED_PORTFOLIO_API_URL,
    UTI_ZIP_CACHE_TTL_MS,
    isAllowedUtiDownloadUrl,
    parseUtiExposureRows,
    resetUtiCacheForTests,
    utiAdapter,
} from './uti.ts';

function xmlEscape(val: string): string {
    return val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function columnIndexToRef(colIdx: number): string {
    let n = colIdx + 1;
    let letters = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        letters = String.fromCharCode(65 + rem) + letters;
        n = Math.floor((n - 1) / 26);
    }
    return letters;
}

function buildMinimalZip(files: Array<{ name: string; content: Buffer; store?: boolean }>): Buffer {
    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const method = file.store ? 0 : 8;
        const compressed = file.store ? file.content : deflateRawSync(file.content);

        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(file.content.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        nameBuf.copy(local, 30);
        localChunks.push(local, compressed);

        const central = Buffer.alloc(46 + nameBuf.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(file.content.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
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
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralDir, eocd]);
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
                            const ref = `${columnIndexToRef(cIdx)}${rIdx + 1}`;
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

    return buildMinimalZip(files);
}

function buildSampleUtiExposureRows(): Array<Array<string | number>> {
    return [
        ['SCHEME CODE128STARTS'],
        ['UTI MUTUAL FUND'],
        ['SCHEME: UTI Nifty 50 Index Fund'],
        ['PROVISIONAL AND UNAUDITED PORTFOLIO DISCLOSURE AS OF 30/11/2026 (Market value in Lacs)'],
        ['NAME OF THE INSTRUMENT', 'RATING/INDUSTRY', 'QUANTITY', 'MARKET-VALUE', '% TO NAV', '', '', 'ISIN', 'Yield to call'],
        ['EQUITY AND EQUITY RELATED'],
        ['(a)  Listed/awaiting listing on Stock Exchanges'],
        ['EQ - HDFC BANK LIMITED', 'Banks', '41786328', '365337.87', 11.09, '', '', 'INE040A01034'],
        ['EQ - INFOSYS LTD.', 'IT - Software', '15000000', '293520.00', '8.91', '', '', 'INE009A01021'],
        ['TOTAL:', '', '', '658857.87', '20.00'],
        ['TREPS', '', '', '10000.00', '0.30'],
        ['NET CURRENT ASSETS', '', '', '5000.00', '0.15'],
        ['GRAND TOTAL', '', '', '673857.87', '100.00'],
        ['SCHEME CODE129STARTS'],
        ['UTI MUTUAL FUND'],
        ['SCHEME: UTI Nifty Next 50 Index Fund'],
        ['PROVISIONAL AND UNAUDITED PORTFOLIO DISCLOSURE AS OF 30/11/2026 (Market value in Lacs)'],
        ['NAME OF THE INSTRUMENT', 'RATING/INDUSTRY', 'QUANTITY', 'MARKET-VALUE', '% TO NAV', '', '', 'ISIN'],
        ['EQUITY AND EQUITY RELATED'],
        ['(a)  Listed/awaiting listing on Stock Exchanges'],
        ['EQ - TRENT LTD.', 'Retailing', '1200000', '90000.00', '4.50', '', '', 'INE849A01020'],
        ['DEBT INSTRUMENTS'],
        ['(a) Listed/awaiting listing on Stock Exchanges'],
        ['8.10% NABARD NCD', 'CRISIL AAA', '500', '310000.00', '15.50', '', '', 'INE261F08DS1'],
        ['SUB TOTAL', '', '', '400000.00', '20.00'],
    ];
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
    });
}

function binaryResponse(buf: Buffer, contentType = 'application/zip'): Response {
    return new Response(new Uint8Array(buf), {
        status: 200,
        headers: { 'content-type': contentType },
    });
}

describe('UTI Mutual Fund direct-issuer adapter', () => {
    beforeEach(() => {
        resetHostCircuitBreakersForTests();
        resetUtiCacheForTests();
    });

    afterEach(() => {
        resetHostCircuitBreakersForTests();
        resetUtiCacheForTests();
    });

    test('exports required constants and validates canHandle accurately', () => {
        assert.strictEqual(
            UTI_CONSOLIDATED_PORTFOLIO_API_URL,
            'https://www.utimf.com/api/get-consolidate-portfolio-disclosure'
        );
        assert.strictEqual(UTI_ZIP_CACHE_TTL_MS, 6 * 60 * 60 * 1000);
        assert.strictEqual(MAX_UTI_ZIP_BYTES, 20 * 1024 * 1024);
        assert.strictEqual(utiAdapter.id, 'uti');

        assert.strictEqual(
            utiAdapter.canHandle({
                symbol: '120716.AMFI',
                fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
            }),
            true
        );
        assert.strictEqual(
            utiAdapter.canHandle({
                symbol: 'UTI-NIFTY50',
                fundName: 'UTI Nifty 50 Index Fund',
                currency: 'inr',
            }),
            true
        );
        // Rejects non-UTI word matches ("Utility") and non-INR/non-AMFI symbols
        assert.strictEqual(
            utiAdapter.canHandle({
                symbol: '120716.AMFI',
                fundName: 'ICICI Prudential Utility Fund',
                currency: 'INR',
            }),
            false
        );
        assert.strictEqual(
            utiAdapter.canHandle({
                symbol: 'UTIW',
                fundName: 'UTI Global ETF',
                currency: 'USD',
            }),
            false
        );
        assert.strictEqual(
            utiAdapter.canHandle({
                symbol: '120716.AMFI',
                currency: 'INR',
            }),
            false
        );
        // Listed UTI AMC equity stock must be rejected
        assert.strictEqual(
            utiAdapter.canHandle({
                symbol: 'UTIAMC.NS',
                quoteType: 'EQUITY',
                currency: 'INR',
                fundName: 'UTI Asset Management Company Limited',
            }),
            false
        );
    });

    test('isAllowedUtiDownloadUrl enforces HTTPS, no credentials, and exact UTI/CloudFront allowlist', () => {
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://www.utimf.com/docs/sebi-nov-2026.zip'),
            true
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://doc.utimf.com/v1/Sebi%20Exposure.zip?VersionId=abc'),
            true
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://utimf.com/portfolio.xlsx'),
            true
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://d123abc456.cloudfront.net/uti/portfolio.zip'),
            true
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://D99-EDGE.CLOUDFRONT.NET/uti/portfolio.xlsx'),
            true
        );

        // Disallowed protocols, credentials, bare cloudfront.net, and untrusted hosts
        assert.strictEqual(
            isAllowedUtiDownloadUrl('http://www.utimf.com/docs/portfolio.zip'),
            false
        );
        assert.strictEqual(isAllowedUtiDownloadUrl('file:///etc/passwd'), false);
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://user:pass@www.utimf.com/docs/portfolio.zip'),
            false
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://user@doc.utimf.com/docs/portfolio.zip'),
            false
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://cloudfront.net/portfolio.zip'),
            false
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://a.b.cloudfront.net/portfolio.zip'),
            false
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://evil.com/portfolio.zip'),
            false
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://www.utimf.com.evil.com/portfolio.zip'),
            false
        );
        assert.strictEqual(
            isAllowedUtiDownloadUrl('https://169.254.169.254/latest/meta-data/portfolio.zip'),
            false
        );
        assert.strictEqual(isAllowedUtiDownloadUrl('not-a-url'), false);
        assert.strictEqual(isAllowedUtiDownloadUrl(''), false);
    });

    test('parseUtiExposureRows handles multi-scheme blocks, equity/REIT/debt/ignore transitions, ISIN cleaning, and summary filtering', () => {
        const rows: string[][] = [
            ['SCHEME CODE128STARTS'],
            ['UTI MUTUAL FUND'],
            ['SCHEME: UTI Multi Asset Sample Fund'],
            ['PROVISIONAL AND UNAUDITED PORTFOLIO DISCLOSURE AS OF 30/11/2026 (Market value in Lacs)'],
            ['NAME OF THE INSTRUMENT', 'RATING/INDUSTRY', 'QUANTITY', 'MARKET-VALUE', '% TO NAV', '', '', 'ISIN'],
            ['EQUITY AND EQUITY RELATED'],
            ['(a)  Listed/awaiting listing on Stock Exchanges'],
            ['EQ - HDFC BANK LIMITED', 'Banks', '100', '200', '11.09%', '', '', 'ine040a01034'],
            ['(b) Unlisted'],
            ['EQ - ZERO WEIGHT CO', 'Banks', '0', '0', '0.00', '', '', 'INE000A01000'],
            ['SUB TOTAL', '', '', '200', '11.09'],
            ['REITs/InvITs'],
            ['REIT - Embassy Office Parks REIT', 'Realty', '10', '50', '4.50', '', '', 'INE041025011'],
            ['DEBT INSTRUMENTS'],
            ['7.18% GOI 2033', 'SOV', '50', '100', '12.50', '', '', 'IN0020230085'],
            ['UNLISTED DEBT', 'CRISIL AAA', '10', '20', '2.00', '', '', 'BADISIN'],
            ['CORPORATE DEBT MARKET DEVELOPMENT FUND'],
            ['CDMDF Class A2', '', '1', '5', '0.25', '', '', 'INF0RN22E012'],
            ['TREPS / REVERSE REPO'],
            ['TREPS', '', '', '10', '1.50'],
            ['NET CURRENT ASSETS'],
            ['Net Current Assets', '', '', '5', '0.50'],
            ['SCHEME CODE129STARTS'],
            ['SCHEME: UTI Empty Scheme'],
            ['SCHEME CODE129ENDS'],
        ];

        const parsed = parseUtiExposureRows(rows);
        assert.strictEqual(parsed.length, 1);
        assert.strictEqual(parsed[0].schemeCode, '128');
        assert.strictEqual(parsed[0].name, 'UTI Multi Asset Sample Fund');
        assert.strictEqual(parsed[0].asOfDate, '2026-11-30');
        assert.deepStrictEqual(parsed[0].holdings, [
            {
                name: 'EQ - HDFC BANK LIMITED',
                isin: 'INE040A01034',
                industryOrRating: 'Banks',
                rawWeight: 11.09,
                assetClass: 'EQUITY',
            },
            {
                name: 'REIT - Embassy Office Parks REIT',
                isin: 'INE041025011',
                industryOrRating: 'Realty',
                rawWeight: 4.5,
                assetClass: 'EQUITY',
            },
            {
                name: '7.18% GOI 2033',
                isin: 'IN0020230085',
                industryOrRating: 'SOV',
                rawWeight: 12.5,
                assetClass: 'BOND',
            },
            {
                name: 'UNLISTED DEBT',
                industryOrRating: 'CRISIL AAA',
                rawWeight: 2,
                assetClass: 'BOND',
            },
        ]);
    });

    test('handles split SCHEME: cells, AS ON DD Mon YYYY dates, ISIN Code header, nameRaw sections, and derivative/deposit filtering', () => {
        const rows: string[][] = [
            ['SCHEME CODE901STARTS'],
            ['SCHEME:', 'UTI Liquid Cash Plan'],
            ['PORTFOLIO STATEMENT AS ON 30 Nov 2026'],
            ['', 'NAME OF THE INSTRUMENT', 'RATING/INDUSTRY', 'QUANTITY', 'MARKET-VALUE', '% TO NAV', 'ISIN Code'],
            ['1', 'REITs & InvITs', '', '', '', '2.00'],
            ['', 'IndiGrid Trust', 'InvITs', '100', '200', '2.00%*', 'INE219X23014'],
            ['2', 'TREASURY BILLS', '', '', '', '1.00'],
            ['', '91 Days Treasury Bill', 'SOV', '100', '100', '1.00', 'IN0020260011'],
            ['', 'InvITs', '', '', '', '0.50'],
            ['', 'IRB InvIT Fund', 'InvITs', '50', '50', '0.50', 'INE183W23014'],
            ['3', 'EQUITY DERIVATIVES'],
            ['', 'Nifty 50 Index Futures', '', '10', '50', '0.50'],
            ['4', 'FUTURES'],
            ['', 'Bank Nifty Futures', '', '5', '20', '0.20'],
            ['5', 'FIXED DEPOSITS'],
            ['', 'HDFC Bank FD 7.5%', '', '', '50', '0.50'],
            ['6', 'TERM DEPOSITS'],
            ['', 'SBI Term Deposit', '', '', '50', '0.50'],
            ['7', 'MARGIN'],
            ['', 'Clearing Margin', '', '', '10', '0.10'],
            ['8', 'CASH AND CASH EQUIVALENTS'],
            ['', 'Bank Balance', '', '', '10', '0.10'],
            ['9', 'NET RECEIVABLE'],
            ['', 'Dividend Receivable', '', '', '10', '0.10'],
            ['10', 'OTHER CURRENT ASSETS'],
            ['', 'Accrued Interest', '', '', '10', '0.10'],
            ['', 'TREPS', '', '', '9490', '94.90'],
            ['', 'GRAND TOTAL', '', '', '10000', '100.00'],
        ];

        const parsed = parseUtiExposureRows(rows);
        assert.strictEqual(parsed.length, 1);
        assert.strictEqual(parsed[0].schemeCode, '901');
        assert.strictEqual(parsed[0].name, 'UTI Liquid Cash Plan');
        assert.strictEqual(parsed[0].asOfDate, '2026-11-30');
        assert.strictEqual(parsed[0].declaredTotalWeight, 100);
        assert.deepStrictEqual(parsed[0].holdings, [
            {
                name: 'IndiGrid Trust',
                isin: 'INE219X23014',
                industryOrRating: 'InvITs',
                rawWeight: 2,
                assetClass: 'EQUITY',
            },
            {
                name: '91 Days Treasury Bill',
                isin: 'IN0020260011',
                industryOrRating: 'SOV',
                rawWeight: 1,
                assetClass: 'BOND',
            },
            {
                name: 'IRB InvIT Fund',
                isin: 'INE183W23014',
                industryOrRating: 'InvITs',
                rawWeight: 0.5,
                assetClass: 'EQUITY',
            },
        ]);
    });

    test('steps back across calendar months, extracts PKZIP EXPOSURE sheet, isolates Nifty 50 vs Nifty Next 50, strips EQ -, and normalizes sectors', async (t) => {
        // Freeze clock at Jan 15, 2026 UTC to also verify Dec 2025 -> Nov 2025 year-boundary step-back
        t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 15, 12, 0, 0) });

        const exposureXlsx = buildMultiSheetXlsxBuffer([
            {
                name: 'Summary',
                rows: [['Ignore this sheet']],
            },
            {
                name: 'EXPOSURE',
                rows: buildSampleUtiExposureRows(),
            },
        ]);
        const riskOMeterXlsx = buildMultiSheetXlsxBuffer([
            { name: 'Risk', rows: [['Risk-o-meter only']] },
        ]);
        const outerZip = buildMinimalZip([
            { name: 'Risk-o-meter as on 30 Nov 2026.xlsx', content: riskOMeterXlsx },
            { name: 'Sebi Exposure as on 30 Nov 2026_FINAL.xlsx', content: exposureXlsx },
        ]);

        const apiCalls: string[] = [];
        const zipDownloadUrl = 'https://d123abc.cloudfront.net/uti/Consolidated_Nov_2026.zip?VersionId=v9';

        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                apiCalls.push(url);
                const u = new URL(url);
                const year = u.searchParams.get('year');
                const month = u.searchParams.get('month');
                // Month -1 (December 2025) has no disclosure yet
                if (year === '2025' && month === 'December') {
                    return jsonResponse({ rows: [] });
                }
                // Month -2 (November 2025) lists excluded files before valid doc archive
                if (year === '2025' && month === 'November') {
                    return jsonResponse({
                        rows: [
                            { url: 'https://doc.utimf.com/futexposure_nov2025.zip?v=1' },
                            { url: 'https://doc.utimf.com/div_rate_nov2025.xlsx' },
                            { url: 'https://doc.utimf.com/factsheet_nov2025.pdf' },
                            { doc: zipDownloadUrl },
                        ],
                    });
                }
                return jsonResponse({ rows: [] });
            }
            if (url === zipDownloadUrl) {
                return binaryResponse(outerZip);
            }
            return new Response('Not Found', { status: 404 });
        };

        // 1. UTI Nifty 50 Index Fund
        const nifty50 = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            quoteType: 'MUTUALFUND',
            currency: 'INR',
            fetchFn: mockFetch,
        });

        assert.deepStrictEqual(apiCalls, [
            `${UTI_CONSOLIDATED_PORTFOLIO_API_URL}?year=2025&month=December`,
            `${UTI_CONSOLIDATED_PORTFOLIO_API_URL}?year=2025&month=November`,
        ]);
        assert.ok(nifty50);
        assert.strictEqual(nifty50.providerId, 'uti');
        assert.strictEqual(nifty50.productId, '128');
        assert.strictEqual(nifty50.asOfDate, '2026-11-30');
        assert.strictEqual(nifty50.holdingsCount, 2);
        assert.deepStrictEqual(nifty50.countryAllocations, [{ India: 1 }]);
        assert.deepStrictEqual(nifty50.sectorAllocations, [
            { 'Financial Services': 0.5545 },
            { Technology: 0.4455 },
        ]);
        assert.deepStrictEqual(
            nifty50.topHoldings?.map((h) => ({
                name: h.name,
                isin: h.isin,
                sector: h.sector,
                country: h.country,
                assetClass: h.assetClass,
                weight: h.weight,
            })),
            [
                {
                    name: 'HDFC BANK LIMITED',
                    isin: 'INE040A01034',
                    sector: 'Financial Services',
                    country: 'India',
                    assetClass: 'EQUITY',
                    weight: 0.1109,
                },
                {
                    name: 'INFOSYS LTD.',
                    isin: 'INE009A01021',
                    sector: 'Technology',
                    country: 'India',
                    assetClass: 'EQUITY',
                    weight: 0.0891,
                },
            ]
        );
        assert.ok(!nifty50.topHoldings?.some((h) => /TRENT|NABARD/i.test(h.name)));

        // 2. UTI Nifty Next 50 Index Fund isolation + bond credit rating non-leakage
        const next50 = await utiAdapter.fetchAllocations({
            symbol: '120718.AMFI',
            fundName: 'UTI Nifty Next 50 Index Fund - Direct Plan - Growth',
            quoteType: 'MUTUALFUND',
            currency: 'INR',
            fetchFn: mockFetch,
        });

        assert.ok(next50);
        assert.strictEqual(next50.productId, '129');
        assert.strictEqual(next50.holdingsCount, 2);
        assert.deepStrictEqual(next50.countryAllocations, [{ India: 1 }]);
        assert.deepStrictEqual(next50.sectorAllocations, [{ 'Consumer Cyclical': 1 }]);
        assert.deepStrictEqual(
            next50.topHoldings?.map((h) => ({
                name: h.name,
                assetClass: h.assetClass,
                sector: h.sector,
                weight: h.weight,
            })),
            [
                {
                    name: '8.10% NABARD NCD',
                    assetClass: 'BOND',
                    sector: undefined,
                    weight: 0.155,
                },
                {
                    name: 'TRENT LTD.',
                    assetClass: 'EQUITY',
                    sector: 'Consumer Cyclical',
                    weight: 0.045,
                },
            ]
        );
        assert.ok(!next50.topHoldings?.some((h) => /HDFC|INFOSYS/i.test(h.name)));
    });

    test('supports direct .xlsx download URL, fallback ZIP entry selection, and 4-month step-back exhaustion', async (t) => {
        const directXlsx = buildMultiSheetXlsxBuffer([
            {
                name: 'Portfolio',
                rows: buildSampleUtiExposureRows(),
            },
        ]);

        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                return jsonResponse({
                    rows: [{ url: 'https://doc.utimf.com/consolidated/Portfolio_Nov_2026.XLSX?v=1' }],
                });
            }
            if (url === 'https://doc.utimf.com/consolidated/Portfolio_Nov_2026.XLSX?v=1') {
                return binaryResponse(
                    directXlsx,
                    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                );
            }
            return new Response('Not Found', { status: 404 });
        };

        const res = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            fetchFn: mockFetch,
        });

        assert.ok(res);
        assert.strictEqual(res.productId, '128');
        assert.strictEqual(res.topHoldings?.[0].name, 'HDFC BANK LIMITED');

        // ZIP fallback skips risk-o-meter/fut/div .xlsx entries when sebi*exposure*.xlsx is absent,
        // and succeeds on the 4th lookback month after 404/empty months
        t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 3, 10, 12, 0, 0) }); // April 10, 2026
        const fallbackZip = buildMinimalZip([
            { name: 'UTI-Risk-o-meter.xlsx', content: buildMultiSheetXlsxBuffer([{ name: 'R', rows: [['skip']] }]) },
            { name: 'UTI-Fut-Data.xlsx', content: buildMultiSheetXlsxBuffer([{ name: 'F', rows: [['skip']] }]) },
            { name: 'UTI-Div-Data.xlsx', content: buildMultiSheetXlsxBuffer([{ name: 'D', rows: [['skip']] }]) },
            { name: 'Monthly_Portfolio_Dec_2025.xlsx', content: directXlsx },
        ]);
        const queriedMonths: string[] = [];
        const fallbackZipUrl = 'https://www.utimf.com/docs/Monthly_Portfolio_Dec_2025.zip';

        const month4Res = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            timeoutMs: 12_000,
            fetchFn: async (input) => {
                const url = String(input);
                if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                    const u = new URL(url);
                    const tag = `${u.searchParams.get('year')}-${u.searchParams.get('month')}`;
                    queriedMonths.push(tag);
                    if (tag === '2026-March') return new Response('Not Found', { status: 404 });
                    if (tag === '2026-February') return jsonResponse({ rows: [] });
                    if (tag === '2026-January') {
                        return jsonResponse({ rows: [{ url: 'https://www.utimf.com/only.pdf' }] });
                    }
                    if (tag === '2025-December') {
                        return jsonResponse({ rows: [{ url: fallbackZipUrl }] });
                    }
                }
                if (url === fallbackZipUrl) {
                    return binaryResponse(fallbackZip);
                }
                return new Response('Not Found', { status: 404 });
            },
        });

        assert.deepStrictEqual(queriedMonths, [
            '2026-March',
            '2026-February',
            '2026-January',
            '2025-December',
        ]);
        assert.ok(month4Res);
        assert.strictEqual(month4Res.productId, '128');

        // All 4 months empty -> returns null with diagnostic
        const missDiagnostics: string[] = [];
        const missRes = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            onDiagnostic: (msg) => missDiagnostics.push(msg),
            fetchFn: async () => jsonResponse({ rows: [] }),
        });
        assert.strictEqual(missRes, null);
        assert.ok(missDiagnostics.some((d) => /no consolidated portfolio disclosure found/i.test(d)));
    });

    test('rejects untrusted SSRF download URLs without fetching them and rejects >20 MB payloads', async () => {
        const evilUrl = 'https://169.254.169.254/latest/meta-data/portfolio.zip';
        let fetchedEvilUrl = false;
        const ssrfDiagnostics: string[] = [];

        const ssrfRes = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            onDiagnostic: (msg) => ssrfDiagnostics.push(msg),
            fetchFn: async (input) => {
                const url = String(input);
                if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                    return jsonResponse({ rows: [{ url: evilUrl }] });
                }
                if (url === evilUrl) {
                    fetchedEvilUrl = true;
                }
                return new Response('Should never be fetched', { status: 500 });
            },
        });

        assert.strictEqual(ssrfRes, null);
        assert.strictEqual(fetchedEvilUrl, false);
        assert.ok(ssrfDiagnostics.some((d) => /rejected untrusted uti download url/i.test(d)));

        // Case A: Content-Length > MAX_UTI_ZIP_BYTES
        const clDiagnostics: string[] = [];
        const oversizedHeaderRes = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            onDiagnostic: (msg) => clDiagnostics.push(msg),
            fetchFn: async (input) => {
                const url = String(input);
                if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                    return jsonResponse({
                        rows: [{ url: 'https://www.utimf.com/docs/sebi.zip' }],
                    });
                }
                return new Response('tiny', {
                    status: 200,
                    headers: { 'content-length': String(MAX_UTI_ZIP_BYTES + 1) },
                });
            },
        });

        assert.strictEqual(oversizedHeaderRes, null);
        assert.ok(
            clDiagnostics.some(
                (d) => d.includes('exceeds') && d.includes(String(MAX_UTI_ZIP_BYTES))
            )
        );

        // Case B: Streaming body exceeding MAX_UTI_ZIP_BYTES without Content-Length
        const streamDiagnostics: string[] = [];
        const oversizedStream = new ReadableStream<Uint8Array>({
            start(controller) {
                const chunk = new Uint8Array(5 * 1024 * 1024);
                for (let i = 0; i < 5; i++) {
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        });
        const oversizedStreamRes = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            onDiagnostic: (msg) => streamDiagnostics.push(msg),
            fetchFn: async (input) => {
                const url = String(input);
                if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                    return jsonResponse({
                        rows: [{ url: 'https://www.utimf.com/docs/sebi.zip' }],
                    });
                }
                return new Response(oversizedStream, { status: 200 });
            },
        });

        assert.strictEqual(oversizedStreamRes, null);
        assert.ok(
            streamDiagnostics.some(
                (d) => d.includes('exceeded') && d.includes(String(MAX_UTI_ZIP_BYTES))
            )
        );
    });

    test('coalesces concurrent lookups, caches parsed schemes for 6h, resets via resetUtiCacheForTests, and isolates fetchFn', async (t) => {
        const exposureXlsx = buildMultiSheetXlsxBuffer([
            { name: 'EXPOSURE', rows: buildSampleUtiExposureRows() },
        ]);
        const outerZip = buildMinimalZip([
            { name: 'Sebi Exposure as on 30 Nov 2026_FINAL.xlsx', content: exposureXlsx },
        ]);

        let apiHits = 0;
        let zipHits = 0;
        const zipUrl = 'https://www.utimf.com/docs/sebi-nov-2026.zip';

        t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                apiHits++;
                await new Promise((r) => setTimeout(r, 15));
                return jsonResponse({ rows: [{ url: zipUrl }] });
            }
            if (url === zipUrl) {
                zipHits++;
                await new Promise((r) => setTimeout(r, 15));
                return binaryResponse(outerZip);
            }
            return new Response('Not Found', { status: 404 });
        });

        // Concurrent requests coalesce via singleflight
        const [r1, r2] = await Promise.all([
            utiAdapter.fetchAllocations({
                symbol: '120716.AMFI',
                fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            }),
            utiAdapter.fetchAllocations({
                symbol: '120718.AMFI',
                fundName: 'UTI Nifty Next 50 Index Fund - Direct Plan - Growth',
            }),
        ]);

        assert.strictEqual(apiHits, 1);
        assert.strictEqual(zipHits, 1);
        assert.strictEqual(r1?.productId, '128');
        assert.strictEqual(r2?.productId, '129');

        // Subsequent lookup within 6h hits module cache with zero extra network calls
        const r3 = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
        });
        assert.strictEqual(apiHits, 1);
        assert.strictEqual(zipHits, 1);
        assert.strictEqual(r3?.productId, '128');

        // Passing explicit fetchFn bypasses shared cache (prevents cross-test pollution)
        let customFetchHits = 0;
        const rCustom = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            fetchFn: async (input) => {
                customFetchHits++;
                const url = String(input);
                if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                    return jsonResponse({ rows: [{ url: zipUrl }] });
                }
                return binaryResponse(outerZip);
            },
        });
        assert.strictEqual(customFetchHits, 2);
        assert.strictEqual(rCustom?.productId, '128');

        // Reset clears module cache
        resetUtiCacheForTests();
        const r4 = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
        });
        assert.strictEqual(apiHits, 2);
        assert.strictEqual(zipHits, 2);
        assert.strictEqual(r4?.productId, '128');
    });

    test('prevents 100x weight inflation on 1% T-Bill + 99% TREPS fund, skips ._Sebi Exposure.xlsx AppleDouble, and steps back past archive HTTP 404', async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 3, 10, 12, 0, 0) });

        const trepsHeavyXlsx = buildMultiSheetXlsxBuffer([
            {
                name: 'EXPOSURE',
                rows: [
                    ['SCHEME CODE301STARTS'],
                    ['SCHEME:', 'UTI Overnight Fund'],
                    ['PORTFOLIO AS ON 28 Feb 2026'],
                    ['NAME OF THE INSTRUMENT', 'RATING/INDUSTRY', 'QUANTITY', 'MARKET-VALUE', '% TO NAV', 'ISIN Code'],
                    ['TREASURY BILLS'],
                    ['91 Days Treasury Bill', 'SOV', '10', '100', '1.00', 'IN0020260011'],
                    ['TREPS'],
                    ['TREPS', '', '', '9900', '99.00'],
                    ['GRAND TOTAL', '', '', '10000', '100.00'],
                ],
            },
        ]);

        const zipWithAppleDouble = buildMinimalZip([
            { name: '._Sebi Exposure.xlsx', content: Buffer.from('corrupt-appledouble-payload') },
            { name: 'nested\\._Sebi Exposure.xlsx', content: Buffer.from('corrupt-nested-appledouble') },
            { name: 'nested\\Sebi Exposure as on 28 Feb 2026.xlsx', content: trepsHeavyXlsx },
        ]);

        const month1Archive404 = 'https://www.utimf.com/docs/missing-mar-2026.zip';
        const month2OtherZip = 'https://www.utimf.com/docs/supplemental.zip';
        const month2PreferredZip = 'https://www.utimf.com/docs/Consolidate_Exposure_Feb_2026.zip';
        const archiveRequests: string[] = [];
        const diagnostics: string[] = [];

        const res = await utiAdapter.fetchAllocations({
            symbol: '120710.AMFI',
            fundName: 'UTI Overnight Fund - Direct Plan - Growth',
            quoteType: 'MUTUALFUND',
            currency: 'INR',
            onDiagnostic: (msg) => diagnostics.push(msg),
            fetchFn: async (input) => {
                const url = String(input);
                if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                    const u = new URL(url);
                    const month = u.searchParams.get('month');
                    if (month === 'March') {
                        return jsonResponse({
                            rows: [{ title: 'Consolidated Exposure', url: month1Archive404 }],
                        });
                    }
                    if (month === 'February') {
                        return jsonResponse({
                            rows: [
                                { title: 'Monthly Risk-o-meter', url: 'https://www.utimf.com/docs/risk-o-meter-feb.zip' },
                                { title: 'Other Annexures', url: month2OtherZip },
                                { title: 'Consolidated Exposure Portfolio', url: month2PreferredZip },
                            ],
                        });
                    }
                    return jsonResponse({ rows: [] });
                }

                archiveRequests.push(url);
                if (url === month1Archive404) {
                    return new Response('Not Found', { status: 404 });
                }
                if (url === month2PreferredZip) {
                    return binaryResponse(zipWithAppleDouble);
                }
                return new Response('Not Found', { status: 404 });
            },
        });

        assert.ok(res);
        assert.strictEqual(res.productId, '301');
        assert.strictEqual(res.asOfDate, '2026-02-28');
        assert.strictEqual(res.holdingsCount, 1);
        assert.strictEqual(res.topHoldings?.[0].name, '91 Days Treasury Bill');
        assert.strictEqual(res.topHoldings?.[0].weight, 0.01);
        assert.deepStrictEqual(archiveRequests, [month1Archive404, month2PreferredZip]);
        assert.ok(diagnostics.some((d) => /returned HTTP 404/i.test(d)));
    });

    test('rejected or failed shared fetch does not poison globalThis cache and resetUtiCacheForTests invalidates in-flight writes', async (t) => {
        const exposureXlsx = buildMultiSheetXlsxBuffer([
            { name: 'EXPOSURE', rows: buildSampleUtiExposureRows() },
        ]);
        const outerZip = buildMinimalZip([
            { name: 'Sebi Exposure as on 30 Nov 2026_FINAL.xlsx', content: exposureXlsx },
        ]);
        const zipUrl = 'https://www.utimf.com/docs/sebi-nov-2026.zip';

        let shouldFail = true;
        let fetchCount = 0;

        t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
            fetchCount++;
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (shouldFail) {
                throw new Error('Transient network failure');
            }
            if (url.startsWith(UTI_CONSOLIDATED_PORTFOLIO_API_URL)) {
                await new Promise((r) => setTimeout(r, 25));
                return jsonResponse({ rows: [{ url: zipUrl }] });
            }
            if (url === zipUrl) {
                return binaryResponse(outerZip);
            }
            return new Response('Not Found', { status: 404 });
        });

        const failedRes = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            onDiagnostic: () => {},
        });
        assert.strictEqual(failedRes, null);
        assert.strictEqual(fetchCount, 1);

        // Next call recovers (failure did not poison cache)
        shouldFail = false;
        const inFlightPromise = utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
        });
        // Reset while in-flight -> stale response must NOT populate shared cache
        await new Promise((r) => setTimeout(r, 5));
        resetUtiCacheForTests();
        const r1 = await inFlightPromise;
        assert.strictEqual(r1?.productId, '128');

        const hitsBeforeSecond = fetchCount;
        const r2 = await utiAdapter.fetchAllocations({
            symbol: '120716.AMFI',
            fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
        });
        assert.strictEqual(r2?.productId, '128');
        assert.ok(fetchCount > hitsBeforeSecond, 'Expected fresh fetch after mid-flight epoch reset');
    });
});
