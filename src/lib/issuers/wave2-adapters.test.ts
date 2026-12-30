import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { resetHostCircuitBreakersForTests } from './http.ts';
import { spdrAdapter } from './spdr.ts';
import { invescoAdapter } from './invesco.ts';
import { schwabAdapter } from './schwab.ts';
import { hdfcAdapter, isAllowedHdfcUrl, resetHdfcCacheForTests } from './hdfc.ts';
import { iciciAdapter, isAllowedIciciUrl, resetIciciCacheForTests } from './icici.ts';
import { sbiAdapter, isAllowedSbiUrl, resetSbiCacheForTests } from './sbi.ts';
import { nipponAdapter, isAllowedNipponUrl, resetNipponCacheForTests } from './nippon.ts';
import { ppfasAdapter, isAllowedPpfasUrl, resetPpfasCacheForTests } from './ppfas.ts';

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

function buildSingleSheetXlsx(rows: Array<Array<string | number | null>>, sheetName = 'Sheet1'): Buffer {
    const rowXml = rows
        .map((cells, rIdx) => {
            const cellXml = cells
                .map((cell, cIdx) => {
                    if (cell === null) return '';
                    const col = String.fromCharCode(65 + cIdx);
                    const ref = `${col}${rIdx + 1}`;
                    return typeof cell === 'number'
                        ? `<c r="${ref}"><v>${cell}</v></c>`
                        : `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
                })
                .join('');
            return `<row r="${rIdx + 1}">${cellXml}</row>`;
        })
        .join('');

    return buildMinimalZip([
        {
            name: 'xl/workbook.xml',
            content: Buffer.from(
                `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
                'utf8'
            ),
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            content: Buffer.from(
                `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
                'utf8'
            ),
        },
        {
            name: 'xl/worksheets/sheet1.xml',
            content: Buffer.from(
                `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`,
                'utf8'
            ),
        },
    ]);
}

describe('Wave 2 direct-issuer adapters (offline)', () => {
    afterEach(() => {
        resetHostCircuitBreakersForTests();
        resetHdfcCacheForTests();
        resetIciciCacheForTests();
        resetSbiCacheForTests();
        resetNipponCacheForTests();
        resetPpfasCacheForTests();
    });

    test('SPDR parses XLSX holdings and fails soft on HTTP errors', async () => {
        assert.equal(spdrAdapter.canHandle({ symbol: 'SPY' }), true);
        assert.equal(spdrAdapter.canHandle({ symbol: 'AAPL' }), false);

        const xlsx = buildSingleSheetXlsx([
            ['Fund Name:', 'SPDR S&P 500 ETF Trust'],
            ['Name', 'Ticker', 'Identifier', 'Weight', 'Sector'],
            ['Apple Inc.', 'AAPL', 'US0378331005', 7.1, 'Information Technology'],
            ['Microsoft Corp.', 'MSFT', 'US5949181045', 6.5, 'Information Technology'],
            ['JPMorgan Chase', 'JPM', 'US46625H1005', 1.4, 'Financials'],
            ['Total', '', '', 100, ''],
        ]);

        const res = await spdrAdapter.fetchAllocations({
            symbol: 'SPY',
            fundName: 'SPDR S&P 500 ETF Trust',
            fetchFn: async () => new Response(new Uint8Array(xlsx), { status: 200 }),
        });
        assert.ok(res);
        assert.equal(res.providerId, 'spdr');
        assert.equal(res.holdingsCount, 3);
        assert.ok(res.sectorAllocations?.some((e) => 'Technology' in e));

        const errRes = await spdrAdapter.fetchAllocations({
            symbol: 'SPY',
            fetchFn: async () => new Response('Forbidden', { status: 403 }),
        });
        assert.equal(errRes, null);
    });

    test('Invesco parses CSV and JSON payloads safely', async () => {
        assert.equal(invescoAdapter.canHandle({ symbol: 'QQQ' }), true);
        assert.equal(invescoAdapter.canHandle({ symbol: 'SPY' }), false);

        const csv = 'Name,Ticker,ISIN,Sector,Weight\n"Apple, Inc.",AAPL,US0378331005,Information Technology,8.5%\n"NVIDIA Corp",NVDA,US67066G1040,Information Technology,7.9%\nTotal,,,100%';
        const res = await invescoAdapter.fetchAllocations({
            symbol: 'QQQ',
            fetchFn: async () => new Response(csv, { status: 200 }),
        });
        assert.ok(res);
        assert.equal(res.providerId, 'invesco');
        assert.equal(res.holdingsCount, 2);

        const jsonRes = await invescoAdapter.fetchAllocations({
            symbol: 'QQQM',
            fetchFn: async () =>
                new Response(
                    JSON.stringify({
                        holdings: [{ name: 'Microsoft', ticker: 'MSFT', sector: 'Technology', weight: 8.2 }],
                    }),
                    { status: 200 }
                ),
        });
        assert.ok(jsonRes);
        assert.equal(jsonRes.holdingsCount, 1);
    });

    test('Schwab parses CSV holdings and skips summary rows', async () => {
        assert.equal(schwabAdapter.canHandle({ symbol: 'SCHD' }), true);
        assert.equal(schwabAdapter.canHandle({ symbol: 'VFV.TO' }), false);

        const csv = 'Symbol,Description,Sector,Percent of Assets\nAVGO,Broadcom Inc.,Information Technology,4.5%\nHD,Home Depot Inc.,Consumer Discretionary,4.1%\nCASH,US Dollar,Cash,0.2%';
        const res = await schwabAdapter.fetchAllocations({
            symbol: 'SCHD',
            fetchFn: async () => new Response(csv, { status: 200 }),
        });
        assert.ok(res);
        assert.equal(res.providerId, 'schwab');
        assert.equal(res.holdingsCount, 2);
        assert.ok(res.sectorAllocations?.some((e) => 'Technology' in e));
    });

    test('Indian AMC adapters enforce HTTPS allowlists, match schemes, and resolve PPFAS overseas ISINs', async () => {
        assert.equal(isAllowedHdfcUrl('https://files.hdfcfund.com/report.xlsx'), true);
        assert.equal(isAllowedHdfcUrl('https://evil.example.com/report.xlsx'), false);
        assert.equal(isAllowedIciciUrl('https://cdn.icicipruamc.com/report.zip'), true);
        assert.equal(isAllowedSbiUrl('https://www.sbimf.com/portfolios'), true);
        assert.equal(isAllowedNipponUrl('https://mf.nipponindiaim.com/report.xlsx'), true);
        assert.equal(isAllowedPpfasUrl('http://amc.ppfas.com/insecure.xlsx'), false);

        const ppfasWorkbook = buildSingleSheetXlsx([
            ['Parag Parikh Flexi Cap Fund'],
            ['Portfolio Statement as on November 30, 2026'],
            ['Name of the Instrument', 'ISIN', 'Industry / Rating', '% to Net Assets'],
            ['EQUITY AND EQUITY RELATED', null, null, null],
            ['HDFC Bank Ltd.', 'INE040A01034', 'Banks', 8.0],
            ['FOREIGN SECURITIES', null, null, null],
            ['Alphabet Inc. Class A', 'US02079K3059', 'Software', 6.0],
            ['TREPS', null, null, 2.0],
            ['Grand Total', null, null, 100.0],
        ], 'PPFCF');

        assert.equal(ppfasAdapter.canHandle({ symbol: '122639.AMFI', fundName: 'Parag Parikh Flexi Cap Fund Direct Growth' }), true);
        const ppfasRes = await ppfasAdapter.fetchAllocations({
            symbol: '122639.AMFI',
            fundName: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
            fetchFn: async () => new Response(new Uint8Array(ppfasWorkbook), { status: 200 }),
        });
        assert.ok(ppfasRes);
        assert.equal(ppfasRes.providerId, 'ppfas');
        const countries = ppfasRes.countryAllocations.map((c) => Object.keys(c)[0]);
        assert.ok(countries.includes('India'));
        assert.ok(countries.includes('United States'));

        // Verify ZIP bundle handling on HDFC
        const hdfcZip = buildMinimalZip([
            {
                name: 'Monthly HDFC Mid-Cap Opportunities Fund.xlsx',
                content: buildSingleSheetXlsx([
                    ['HDFC Mid-Cap Opportunities Fund'],
                    ['Name of the Instrument', 'ISIN', 'Industry', '% to NAV'],
                    ['Infosys Ltd.', 'INE009A01021', 'IT - Software', 5.5],
                ], 'HDFCMC'),
            },
        ]);
        assert.equal(hdfcAdapter.canHandle({ symbol: '118989.AMFI', fundName: 'HDFC Mid-Cap Opportunities Fund' }), true);
        const hdfcRes = await hdfcAdapter.fetchAllocations({
            symbol: '118989.AMFI',
            fundName: 'HDFC Mid-Cap Opportunities Fund',
            fetchFn: async () => new Response(new Uint8Array(hdfcZip), { status: 200 }),
        });
        assert.ok(hdfcRes);
        assert.equal(hdfcRes.providerId, 'hdfc');

        // Confirm canHandle matching for ICICI, SBI, Nippon
        assert.equal(iciciAdapter.canHandle({ symbol: '120586.AMFI', fundName: 'ICICI Prudential Bluechip Fund' }), true);
        assert.equal(sbiAdapter.canHandle({ symbol: '119835.AMFI', fundName: 'SBI Small Cap Fund' }), true);
        assert.equal(nipponAdapter.canHandle({ symbol: '118778.AMFI', fundName: 'Nippon India Small Cap Fund' }), true);

        // Non-ZIP HTML response fails soft to null without throwing PKZIP errors
        const htmlRes = await hdfcAdapter.fetchAllocations({
            symbol: '118989.AMFI',
            fundName: 'HDFC Mid-Cap Opportunities Fund',
            fetchFn: async () => new Response('<html>blocked</html>', { status: 200 }),
        });
        assert.equal(htmlRes, null);
    });

    test('blocks HTTP 302 redirects to untrusted external hosts', async () => {
        await assert.rejects(
            () =>
                spdrAdapter.fetchAllocations({
                    symbol: 'SPY',
                    fetchFn: async () =>
                        new Response(null, {
                            status: 302,
                            headers: { location: 'https://evil.example.com/payload.xlsx' },
                        }),
                }),
            /Disallowed redirect target/i
        );
        await assert.rejects(
            () =>
                invescoAdapter.fetchAllocations({
                    symbol: 'QQQ',
                    fetchFn: async () =>
                        new Response(null, {
                            status: 302,
                            headers: { location: 'https://evil.example.com/payload.csv' },
                        }),
                }),
            /Disallowed redirect target/i
        );
    });
});
