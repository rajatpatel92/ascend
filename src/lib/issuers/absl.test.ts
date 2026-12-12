import assert from 'node:assert';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
    ABSL_ACCORDION_API_URL,
    ABSL_ACCORDION_ID,
    ABSL_BASE_URL,
    ABSL_CTYPE,
    ABSL_RETIRED_CDN_ORIGIN,
    MAX_ABSL_ZIP_BYTES,
    abslAdapter,
    isAllowedAbslDownloadUrl,
    parseAbslSchemeSheet,
    parseAbslWorkbook,
    resetAbslCacheForTests,
    rewriteAbslDownloadUrl,
} from './absl.ts';
import { resetHostCircuitBreakersForTests } from './http.ts';
import { matchIndianScheme } from './indian-mf.ts';

function escapeXml(raw: string): string {
    return raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function colIndexToLetters(colIdx: number): string {
    let n = colIdx + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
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

function buildMultiSheetXlsx(
    sheets: Array<{ name: string; rows: Array<Array<string | number | null | undefined>> }>
): Buffer {
    const sheetEntries = sheets.map((sheet, idx) => ({
        name: sheet.name,
        rId: `rId${idx + 1}`,
        path: `worksheets/sheet${idx + 1}.xml`,
        sheetId: idx + 1,
        rows: sheet.rows,
    }));

    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheetEntries
        .map(
            (s) =>
                `<sheet name="${escapeXml(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`
        )
        .join('\n    ')}
  </sheets>
</workbook>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheetEntries
      .map(
          (s) =>
              `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.path}"/>`
      )
      .join('\n  ')}
</Relationships>`;

    const zipFiles: Array<{ name: string; content: Buffer }> = [
        { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
        { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
    ];

    for (const s of sheetEntries) {
        const rowsXml = s.rows
            .map((row, rIdx) => {
                const cellsXml = row
                    .map((cell, cIdx) => {
                        if (cell === null || cell === undefined) return '';
                        const ref = `${colIndexToLetters(cIdx)}${rIdx + 1}`;
                        if (typeof cell === 'number') {
                            return `<c r="${ref}"><v>${cell}</v></c>`;
                        }
                        return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(cell))}</t></is></c>`;
                    })
                    .filter(Boolean)
                    .join('');
                return `<row r="${rIdx + 1}">${cellsXml}</row>`;
            })
            .join('\n    ');

        const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    ${rowsXml}
  </sheetData>
</worksheet>`;
        zipFiles.push({
            name: `xl/${s.path}`,
            content: Buffer.from(sheetXml, 'utf8'),
        });
    }

    return buildMinimalZip(zipFiles);
}

function biffRecord(type: number, payload: Buffer): Buffer {
    const header = Buffer.alloc(4);
    header.writeUInt16LE(type, 0);
    header.writeUInt16LE(payload.length, 2);
    return Buffer.concat([header, payload]);
}

function biffBof(substreamType: number): Buffer {
    const payload = Buffer.alloc(16);
    payload.writeUInt16LE(0x0600, 0); // BIFF8
    payload.writeUInt16LE(substreamType, 2);
    return biffRecord(0x0809, payload);
}

function biffEof(): Buffer {
    return biffRecord(0x000a, Buffer.alloc(0));
}

function biffShortUnicodeBytes(text: string): Buffer {
    const ascii = Buffer.from(text, 'latin1');
    const buf = Buffer.alloc(2 + ascii.length);
    buf.writeUInt8(ascii.length, 0);
    buf.writeUInt8(0, 1); // 8-bit compressed
    ascii.copy(buf, 2);
    return buf;
}

function biffLabel(row: number, col: number, text: string): Buffer {
    const strBuf = Buffer.from(text, 'latin1');
    const payload = Buffer.alloc(9 + strBuf.length);
    payload.writeUInt16LE(row, 0);
    payload.writeUInt16LE(col, 2);
    payload.writeUInt16LE(0, 4); // xf
    payload.writeUInt16LE(strBuf.length, 6);
    payload.writeUInt8(0, 8); // 8-bit compressed
    strBuf.copy(payload, 9);
    return biffRecord(0x0204, payload);
}

function biffNumber(row: number, col: number, value: number): Buffer {
    const payload = Buffer.alloc(14);
    payload.writeUInt16LE(row, 0);
    payload.writeUInt16LE(col, 2);
    payload.writeUInt16LE(0, 4); // xf
    payload.writeDoubleLE(value, 6);
    return biffRecord(0x0203, payload);
}

/**
 * Builds a minimal valid BIFF8 OLE2 `.xls` compound file readable by `xls-reader`.
 */
function buildMinimalBiff8Xls(
    sheets: Array<{ name: string; rows: Array<Array<string | number | null | undefined>> }>
): Buffer {
    const sheetPayloads = sheets.map((sheet) => {
        const recs: Buffer[] = [biffBof(0x0010)];
        sheet.rows.forEach((row, rIdx) => {
            row.forEach((cell, cIdx) => {
                if (cell === null || cell === undefined) return;
                if (typeof cell === 'number') {
                    recs.push(biffNumber(rIdx, cIdx, cell));
                } else {
                    recs.push(biffLabel(rIdx, cIdx, String(cell)));
                }
            });
        });
        recs.push(biffEof());
        return Buffer.concat(recs);
    });

    const globalsBof = biffBof(0x0005);
    const boundSheetHeaders = sheets.map((sheet) => {
        const namePart = biffShortUnicodeBytes(sheet.name);
        const payload = Buffer.alloc(6 + namePart.length);
        payload.writeUInt32LE(0, 0); // placeholder offset
        payload.writeUInt16LE(0, 4); // visible worksheet
        namePart.copy(payload, 6);
        return biffRecord(0x0085, payload);
    });
    const globalsEof = biffEof();

    let offset =
        globalsBof.length +
        boundSheetHeaders.reduce((s, b) => s + b.length, 0) +
        globalsEof.length;
    for (let i = 0; i < boundSheetHeaders.length; i++) {
        boundSheetHeaders[i].writeUInt32LE(offset, 4); // 4-byte record header + offset u32 at 0
        offset += sheetPayloads[i].length;
    }

    const rawWorkbook = Buffer.concat([globalsBof, ...boundSheetHeaders, globalsEof, ...sheetPayloads]);
    // Pad >= 4096 bytes so Workbook is stored in regular sectors (avoids mini-stream complexity).
    const sectorSize = 512;
    const wbSize = Math.max(4096, rawWorkbook.length);
    const wbSectors = Math.ceil(wbSize / sectorSize);
    const wbBuf = Buffer.alloc(wbSectors * sectorSize);
    rawWorkbook.copy(wbBuf, 0);

    // Sector layout: 0 = FAT, 1 = Directory, 2..(2+wbSectors-1) = Workbook
    const totalSectors = 2 + wbSectors;
    const fatBuf = Buffer.alloc(sectorSize, 0xff);
    fatBuf.writeUInt32LE(0xfffffffe, 0); // FAT sector end-of-chain
    fatBuf.writeUInt32LE(0xfffffffe, 4); // Directory sector end-of-chain
    for (let i = 0; i < wbSectors; i++) {
        const sectorId = 2 + i;
        const next = i + 1 < wbSectors ? sectorId + 1 : 0xfffffffe;
        fatBuf.writeUInt32LE(next, sectorId * 4);
    }

    const dirBuf = Buffer.alloc(sectorSize);
    const writeDirEntry = (
        slot: number,
        name: string,
        objectType: number,
        startSector: number,
        size: number
    ) => {
        const base = slot * 128;
        const nameUtf16 = Buffer.from(`${name}\0`, 'utf16le');
        nameUtf16.copy(dirBuf, base);
        dirBuf.writeUInt16LE(nameUtf16.length, base + 64);
        dirBuf.writeUInt8(objectType, base + 66);
        dirBuf.writeUInt8(1, base + 67); // black node
        dirBuf.writeUInt32LE(0xffffffff, base + 68);
        dirBuf.writeUInt32LE(0xffffffff, base + 72);
        dirBuf.writeUInt32LE(slot === 0 ? 1 : 0xffffffff, base + 76);
        dirBuf.writeUInt32LE(startSector, base + 116);
        dirBuf.writeUInt32LE(size, base + 120);
    };
    writeDirEntry(0, 'Root Entry', 5, 0xfffffffe, 0);
    writeDirEntry(1, 'Workbook', 2, 2, wbBuf.length);

    const header = Buffer.alloc(sectorSize);
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
    header.writeUInt16LE(0x003e, 24);
    header.writeUInt16LE(0x0003, 26);
    header.writeUInt16LE(0xfffe, 28);
    header.writeUInt16LE(9, 30); // sector shift = 512
    header.writeUInt16LE(6, 32); // mini sector shift = 64
    header.writeUInt32LE(1, 44); // 1 FAT sector
    header.writeUInt32LE(1, 48); // first directory sector = 1
    header.writeUInt32LE(4096, 56); // mini stream cutoff
    header.writeUInt32LE(0xfffffffe, 60);
    header.writeUInt32LE(0xfffffffe, 68);
    header.writeUInt32LE(0, 72);
    header.writeUInt32LE(0, 76); // initialDifat[0] = FAT sector 0
    for (let i = 1; i < 109; i++) {
        header.writeUInt32LE(0xffffffff, 76 + i * 4);
    }

    assert.strictEqual(totalSectors * sectorSize, (2 + wbSectors) * sectorSize);
    return Buffer.concat([header, fatBuf, dirBuf, wbBuf]);
}

describe('ABSL Mutual Fund direct-issuer adapter', () => {
    beforeEach(() => {
        resetHostCircuitBreakersForTests();
        resetAbslCacheForTests();
    });

    afterEach(() => {
        resetAbslCacheForTests();
        resetHostCircuitBreakersForTests();
    });

    test('canHandle accepts ABSL AMFI/INR funds and rejects non-ABSL or equity stocks', () => {
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: '120564.AMFI',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
                fundName: 'Aditya Birla Sun Life Flexi Cap Fund - Direct Plan - GROWTH',
            }),
            true
        );
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: '120564.amfi',
                fundName: 'ABSL Aggressive Hybrid Fund',
            }),
            true
        );
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: 'INF209K01XX1',
                currency: 'inr',
                fundName: 'Birla Sun Life Frontline Equity Fund',
            }),
            true
        );

        // Listed ABSL AMC equity stock must be rejected
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: 'ABSLAMC.NS',
                quoteType: 'EQUITY',
                currency: 'INR',
                fundName: 'Aditya Birla Sun Life AMC Limited',
            }),
            false
        );

        // Non-ABSL AMFI fund or non-INR/AMFI symbol or missing fundName
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: '120716.AMFI',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
                fundName: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
            }),
            false
        );
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: 'AAPL',
                currency: 'USD',
                fundName: 'Aditya Birla Global Fund',
            }),
            false
        );
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: '120564.AMFI',
                currency: 'INR',
            }),
            false
        );

        // ULIP SFIN symbols and known ULIP Yahoo tickers must never be misrouted to ABSL Mutual Fund
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: 'ULIF029071011BSLIVALUEM109.ULIP',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
                fundName: 'Aditya Birla Sun Life Individual Value Momentum Fund',
            }),
            false
        );
        assert.strictEqual(
            abslAdapter.canHandle({
                symbol: '0P0000WDT0.BO',
                quoteType: 'MUTUALFUND',
                currency: 'INR',
                fundName: 'Aditya BSL-Indiv Value Momentum',
            }),
            false
        );
    });

    test('rewriteAbslDownloadUrl and isAllowedAbslDownloadUrl enforce CDN rewrite and SSRF host rules', () => {
        assert.strictEqual(
            rewriteAbslDownloadUrl(
                `${ABSL_RETIRED_CDN_ORIGIN}/-/media/bsl/30112026_ABSLMF_MonthlyDisclosure.zip?v=1`
            ),
            `${ABSL_BASE_URL}/-/media/bsl/30112026_ABSLMF_MonthlyDisclosure.zip?v=1`
        );
        assert.strictEqual(
            rewriteAbslDownloadUrl(
                'HTTPS://ABCSCPROD.AZUREEDGE.NET/-/media/bsl/files/Portfolio.zip'
            ),
            `${ABSL_BASE_URL}/-/media/bsl/files/Portfolio.zip`
        );
        assert.strictEqual(
            rewriteAbslDownloadUrl('/-/media/bsl/files/Portfolio.zip'),
            `${ABSL_BASE_URL}/-/media/bsl/files/Portfolio.zip`
        );

        assert.strictEqual(
            isAllowedAbslDownloadUrl(`${ABSL_BASE_URL}/-/media/bsl/file.zip`),
            true
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('https://adityabirlacapital.com/files/portfolio.zip'),
            true
        );

        // SSRF / protocol / credential / lookalike rejections
        assert.strictEqual(
            isAllowedAbslDownloadUrl(`${ABSL_RETIRED_CDN_ORIGIN}/-/media/bsl/file.zip`),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('http://mutualfund.adityabirlacapital.com/file.zip'),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('https://user:pass@mutualfund.adityabirlacapital.com/file.zip'),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('https://mutualfund.adityabirlacapital.com:8443/file.zip'),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('https://evil.com/payload.zip'),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('https://mutualfund.adityabirlacapital.com.evil.com/payload.zip'),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl('https://169.254.169.254/latest/meta-data/'),
            false
        );
        assert.strictEqual(
            isAllowedAbslDownloadUrl(rewriteAbslDownloadUrl('//evil.com/payload.zip')),
            false
        );
        assert.strictEqual(isAllowedAbslDownloadUrl(''), false);
    });

    test('parseAbslSchemeSheet handles decimal weights, "$0.00%" filtering, sections, and GRAND TOTAL hard stop', () => {
        const bsl95fRows: Array<Array<string | number | null | undefined>> = [
            ['BSL95F', null, 'ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND'],
            [null, null, null],
            [null, null, 'Portfolio Statement as on November 30, 2026'],
            [
                null,
                null,
                'Name of the Instrument / Issuer',
                'ISIN',
                'Industry^ / Rating',
                'Quantity',
                'Market value (Rs. in Lakhs)',
                '% to AUM',
                'YTM %',
            ],
            [null, null, null],
            [null, null, 'Equity & Equity Related'],
            [null, null, 'a) Listed / awaiting listing on Stock Exchanges'],
            [null, '100012', 'ICICI Bank Ltd.', 'INE090A01021', 'Banks', 2513746, 42359.13, 0.0574258493125867, null],
            [null, '100013', 'Infosys Ltd.', 'INE009A01021', 'IT - Software', 150000, 28000.0, 0.0425741506874133, null],
            [null, '100014', 'Dust Equity Co.', 'INE000A01001', 'Banks', 10, 0.01, '$0.00%', null],
            [null, '100015', 'Sub-Penny Corp.', 'INE000A01002', 'Banks', 1, 0.001, '$', null],
            [null, null, 'Sub Total', null, null, null, 70359.14, 0.10, null],
            [null, null, 'b) Unlisted'],
            [null, null, 'Total', null, null, null, 70359.14, 0.10, null],
            [null, null, 'Infrastructure Investment Trust'],
            [null, '100016', 'IndiGrid Trust ^', 'INE219X23014', 'Power', 50000, 7376.31, 0.01, null],
            [null, null, 'Debt Instruments'],
            [null, null, 'a) Listed / awaiting listing on Stock Exchanges'],
            [null, '200001', '7.18% Government of India 2033', 'IN0020230085', 'SOV', 500000, 147526.36, 0.20, 7.05],
            [null, null, 'Money Market Instruments'],
            [null, '200002', 'HDFC Bank Ltd. CD', 'INE040A16001', 'CRISIL A1+', 100000, 36881.59, 0.05, 7.25],
            [null, null, 'TREPS / Reverse Repo', null, null, null, 18440.79, 0.025, null],
            [null, null, 'Clearing Corporation of India Ltd.', null, null, null, 18440.79, 0.025, null],
            [null, null, 'Other Current Assets'],
            [null, null, 'Net Receivables / (Payables)', null, null, null, 7376.31, 0.01, null],
            [null, null, 'Derivatives'],
            [null, null, 'Nifty 50 Index Futures Dec 2026', null, null, null, 3688.15, 0.005, null],
            [null, null, 'GRAND TOTAL (AUM)', null, null, null, 737631.82, 1, null],
            // Trailing rows below GRAND TOTAL that must NEVER be parsed
            [null, null, '** Thinly Traded / Non Traded Securities', null, null, null, null, 0.5, null],
            [null, null, 'Plan / Option NAV', null, null, null, null, null, null],
            [null, null, 'Direct Plan - Growth', 'INE999Z01999', 'Banks', null, null, 125.45, null],
        ];

        const parsed = parseAbslSchemeSheet(bsl95fRows, 'BSL95F');
        assert.strictEqual(parsed.sheetName, 'BSL95F');
        assert.strictEqual(parsed.asOfDate, '2026-11-30');
        assert.strictEqual(parsed.declaredTotalWeight, 1);
        assert.strictEqual(parsed.holdings.length, 5);

        assert.deepStrictEqual(
            parsed.holdings.map((h) => ({
                name: h.name,
                isin: h.isin,
                assetClass: h.assetClass,
                rawWeight: h.rawWeight,
            })),
            [
                {
                    name: 'ICICI Bank Ltd.',
                    isin: 'INE090A01021',
                    assetClass: 'EQUITY',
                    rawWeight: 0.0574258493125867,
                },
                {
                    name: 'Infosys Ltd.',
                    isin: 'INE009A01021',
                    assetClass: 'EQUITY',
                    rawWeight: 0.0425741506874133,
                },
                {
                    name: 'IndiGrid Trust ^',
                    isin: 'INE219X23014',
                    assetClass: 'EQUITY',
                    rawWeight: 0.01,
                },
                {
                    name: '7.18% Government of India 2033',
                    isin: 'IN0020230085',
                    assetClass: 'BOND',
                    rawWeight: 0.2,
                },
                {
                    name: 'HDFC Bank Ltd. CD',
                    isin: 'INE040A16001',
                    assetClass: 'BOND',
                    rawWeight: 0.05,
                },
            ]
        );
    });

    test('parseAbslWorkbook uses Index sheet, fallback rows 0..3, and matches (FORMERLY KNOWN AS ...) aliases', () => {
        const sheets: Array<{ name: string; rows: Array<Array<string | number | null | undefined>> }> = [
            {
                name: 'Index',
                rows: [
                    ['Aditya Birla Sun Life Mutual Fund'],
                    [],
                    ['Scheme Code', 'Scheme Short code', 'Scheme Name'],
                    [
                        'AB001',
                        'BSL95F',
                        "ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND (FORMERLY KNOWN AS ADITYA BIRLA SUN LIFE EQUITY HYBRID '95 FUND)",
                    ],
                    ['AB008', 'BSLEQTY', 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                ],
            },
            {
                name: 'BSL95F',
                rows: [
                    ['BSL95F', null, 'ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND'],
                    [null, null, 'Portfolio Statement as on Janaury 31, 2026'],
                    [null, null, 'Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                    [null, null, 'ICICI Bank Ltd.', 'INE090A01021', 'Banks', 0.0574],
                    [null, null, 'GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
            {
                name: 'EXTRA1',
                rows: [
                    ['ADITYA BIRLA SUN LIFE MUTUAL FUND'],
                    ['ADITYA BIRLA SUN LIFE LARGE CAP FUND'],
                    ['Portfolio Statement as on November 30, 2026'],
                    ['Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                    ['HDFC Bank Ltd.', 'INE040A01034', 'Banks', 0.08],
                    ['GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
        ];

        const schemes = parseAbslWorkbook(sheets);
        assert.strictEqual(schemes.length, 2);
        assert.strictEqual(schemes[0].sheetName, 'BSL95F');
        assert.strictEqual(schemes[0].asOfDate, '2026-01-31');
        assert.strictEqual(schemes[1].sheetName, 'EXTRA1');
        assert.strictEqual(schemes[1].schemeName, 'ADITYA BIRLA SUN LIFE LARGE CAP FUND');

        const candidates = schemes.map((s) => ({ name: s.schemeName, value: s }));
        const matchedByFormerName = matchIndianScheme(
            "Birla Sun Life Equity Hybrid '95 Fund - Direct Plan - Growth",
            candidates
        );
        assert.strictEqual(matchedByFormerName?.sheetName, 'BSL95F');

        const matchedFallback = matchIndianScheme(
            'ABSL Large Cap Fund - Direct Plan - Growth',
            candidates
        );
        assert.strictEqual(matchedFallback?.sheetName, 'EXTRA1');
    });

    test('abslAdapter.fetchAllocations end-to-end with ZIP+XLSX fixture, retired CDN rewrite, GET-only download, and caching', async () => {
        const xlsxBuf = buildMultiSheetXlsx([
            {
                name: 'Index',
                rows: [
                    ['Aditya Birla Sun Life Mutual Fund'],
                    [],
                    ['Scheme Code', 'Scheme Short code', 'Scheme Name'],
                    [
                        'AB001',
                        'BSL95F',
                        "ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND (FORMERLY KNOWN AS ADITYA BIRLA SUN LIFE EQUITY HYBRID '95 FUND)",
                    ],
                    ['AB008', 'BSLEQTY', 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                ],
            },
            {
                name: 'BSL95F',
                rows: [
                    ['BSL95F', null, 'ADITYA BIRLA SUN LIFE AGGRESSIVE HYBRID FUND'],
                    [],
                    [null, null, 'Portfolio Statement as on November 30, 2026'],
                    [
                        null,
                        null,
                        'Name of the Instrument / Issuer',
                        'ISIN',
                        'Industry^ / Rating',
                        'Quantity',
                        'Market value (Rs. in Lakhs)',
                        '% to AUM',
                    ],
                    [null, null, 'Equity & Equity Related'],
                    [null, '100012', 'ICICI Bank Ltd.', 'INE090A01021', 'Banks', 2513746, 42359.13, 0.057425],
                    [null, '100013', 'TCS Ltd.', 'INE467B01029', 'IT - Software', 500000, 20000, 0.042575],
                    [null, '100014', 'Dust Zero Ltd.', 'INE000A01003', 'Banks', 1, 0.01, '$0.00%'],
                    [null, null, 'Debt Instruments'],
                    [null, '200001', '7.18% GOI 2033', 'IN0020230085', 'SOV', 1000000, 73763.18, 0.1],
                    [null, null, 'TREPS / Reverse Repo'],
                    [null, null, 'Clearing Corporation of India Ltd.', null, null, null, 18440.79, 0.025],
                    [null, null, 'GRAND TOTAL (AUM)', null, null, null, 737631.82, 1],
                    [null, null, 'Direct Plan - Growth', 'INE999Z01999', 'Banks', null, null, 150.25],
                ],
            },
            {
                name: 'BSLEQTY',
                rows: [
                    ['BSLEQTY', null, 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                    [null, null, 'Portfolio Statement as on November 30, 2026'],
                    [
                        null,
                        null,
                        'Name of the Instrument / Issuer',
                        'ISIN',
                        'Industry^ / Rating',
                        '% to AUM',
                    ],
                    [null, null, 'HDFC Bank Ltd.', 'INE040A01034', 'Banks', 0.095],
                    [null, null, 'GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
        ]);

        const zipBuf = buildMinimalZip([
            { name: '__MACOSX/._30112026_ABSLMF_MonthlyDisclosure.xlsx', content: Buffer.from('appledouble') },
            { name: '30112026_ABSLMF_MonthlyDisclosure.xlsx', content: xlsxBuf },
        ]);

        const requests: Array<{ url: string; method: string; headers: Headers }> = [];
        const expectedAccordionUrl =
            `${ABSL_ACCORDION_API_URL}?id=${ABSL_ACCORDION_ID}` +
            `&ctype=${encodeURIComponent(ABSL_CTYPE)}&month=%20&year=0`;
        const expectedDownloadUrl =
            `${ABSL_BASE_URL}/-/media/bsl/files/30112026_ABSLMF_MonthlyDisclosure.zip?v=2`;

        const mockFetch: typeof fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            const method = (init?.method ?? 'GET').toUpperCase();
            const headers = new Headers(init?.headers);
            requests.push({ url, method, headers });

            assert.notStrictEqual(method, 'HEAD', 'ABSL adapter must never issue HEAD requests');

            if (url === expectedAccordionUrl) {
                assert.strictEqual(headers.get('x-requested-with'), 'XMLHttpRequest');
                return new Response(
                    JSON.stringify({
                        AccordionList: [
                            {
                                ResourceLink: 'Factsheet - November 2026',
                                pdfUrl: `${ABSL_RETIRED_CDN_ORIGIN}/-/media/bsl/factsheet-nov.pdf`,
                            },
                            {
                                ResourceLink: 'Monthly Portfolios as on October 31, 2026',
                                pdfUrl: `${ABSL_RETIRED_CDN_ORIGIN}/-/media/bsl/31102026_old.zip`,
                            },
                            {
                                ResourceLink: 'Monthly Portfolio as on Janaury 31, 2026',
                                pdfUrl: '/-/media/bsl/31012026_old.zip',
                            },
                            {
                                ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                pdfUrl: `${ABSL_RETIRED_CDN_ORIGIN}/-/media/bsl/files/30112026_ABSLMF_MonthlyDisclosure.zip?v=2`,
                            },
                        ],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }

            if (url === expectedDownloadUrl) {
                return new Response(new Uint8Array(zipBuf), {
                    status: 200,
                    headers: {
                        'content-type': 'application/zip',
                        'content-length': String(zipBuf.byteLength),
                    },
                });
            }

            return new Response('Not Found', { status: 404 });
        };

        // Match via former scheme name alias
        const res1 = await abslAdapter.fetchAllocations({
            symbol: '120560.AMFI',
            quoteType: 'MUTUALFUND',
            currency: 'INR',
            fundName: "Aditya Birla Sun Life Equity Hybrid '95 Fund - Direct Plan - Growth",
            fetchFn: mockFetch,
        });

        assert.ok(res1);
        assert.strictEqual(res1.providerId, 'absl');
        assert.strictEqual(res1.productId, 'BSL95F');
        assert.strictEqual(res1.asOfDate, '2026-11-30');
        assert.strictEqual(res1.holdingsCount, 3);
        assert.deepStrictEqual(res1.countryAllocations, [{ India: 1 }]);
        assert.deepStrictEqual(res1.sectorAllocations, [
            { 'Financial Services': 0.57425 },
            { Technology: 0.42575 },
        ]);

        const goi = res1.topHoldings?.find((h) => h.isin === 'IN0020230085');
        assert.ok(goi);
        assert.strictEqual(goi.assetClass, 'BOND');
        assert.strictEqual(goi.sector, undefined);
        assert.strictEqual(goi.weight, 0.1);

        const icici = res1.topHoldings?.find((h) => h.isin === 'INE090A01021');
        assert.ok(icici);
        assert.strictEqual(icici.assetClass, 'EQUITY');
        assert.strictEqual(icici.sector, 'Financial Services');
        assert.strictEqual(icici.weight, 0.057425);

        assert.strictEqual(
            res1.topHoldings?.some((h) => /Clearing Corporation|Dust Zero|Direct Plan/i.test(h.name)),
            false
        );

        assert.strictEqual(requests.length, 2);
        assert.deepStrictEqual(
            requests.map((r) => [r.method, r.url]),
            [
                ['GET', expectedAccordionUrl],
                ['GET', expectedDownloadUrl],
            ]
        );

        // Second lookup using same fetchFn reuses cached workbook without new network requests
        const res2 = await abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            quoteType: 'MUTUALFUND',
            currency: 'INR',
            fundName: 'ABSL Flexi Cap Fund - Direct Plan - GROWTH',
            fetchFn: mockFetch,
        });

        assert.ok(res2);
        assert.strictEqual(res2.productId, 'BSLEQTY');
        assert.strictEqual(res2.topHoldings?.[0].name, 'HDFC Bank Ltd.');
        assert.strictEqual(res2.topHoldings?.[0].weight, 0.095);
        assert.strictEqual(requests.length, 2);
    });

    test('abslAdapter.fetchAllocations supports BIFF8 OLE2 .xls workbooks via xls-reader', async () => {
        const xlsBuf = buildMinimalBiff8Xls([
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
                    [null, null, 'Portfolio Statement as on November 30, 2026'],
                    [null, null, 'Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                    [null, null, 'ICICI Bank Ltd.', 'INE090A01021', 'Banks', 0.075],
                    [null, null, 'Infosys Ltd.', 'INE009A01021', 'IT - Software', 0.025],
                    [null, null, 'GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
        ]);
        const zipBuf = buildMinimalZip([
            { name: '30112026_ABSLMF_MonthlyDisclosure.xls', content: xlsBuf },
        ]);

        const mockFetch: typeof fetch = async (input) => {
            const url = String(input);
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
                    { status: 200 }
                );
            }
            if (url === `${ABSL_BASE_URL}/-/media/bsl/30112026_ABSLMF_MonthlyDisclosure.zip`) {
                return new Response(new Uint8Array(zipBuf), { status: 200 });
            }
            return new Response('Not Found', { status: 404 });
        };

        const res = await abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            fundName: 'Aditya Birla Sun Life Flexi Cap Fund - Direct Plan - GROWTH',
            fetchFn: mockFetch,
        });

        assert.ok(res);
        assert.strictEqual(res.providerId, 'absl');
        assert.strictEqual(res.productId, 'BSLEQTY');
        assert.strictEqual(res.asOfDate, '2026-11-30');
        assert.strictEqual(res.holdingsCount, 2);
        assert.strictEqual(res.topHoldings?.[0].weight, 0.075);
        assert.strictEqual(res.topHoldings?.[1].weight, 0.025);
        assert.deepStrictEqual(res.sectorAllocations, [
            { 'Financial Services': 0.75 },
            { Technology: 0.25 },
        ]);
    });

    test('rejects disallowed SSRF hosts, oversized payloads, and unsupported workbook formats', async () => {
        // 1. Disallowed SSRF host in AccordionList pdfUrl
        let ssrfFetchAttempted = false;
        await assert.rejects(
            () =>
                abslAdapter.fetchAllocations({
                    symbol: '120564.AMFI',
                    fundName: 'ABSL Flexi Cap Fund',
                    fetchFn: async (input) => {
                        const url = String(input);
                        if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                            return new Response(
                                JSON.stringify({
                                    AccordionList: [
                                        {
                                            ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                            pdfUrl: 'https://169.254.169.254/internal.zip',
                                        },
                                    ],
                                }),
                                { status: 200 }
                            );
                        }
                        ssrfFetchAttempted = true;
                        return new Response('should not reach', { status: 200 });
                    },
                }),
            /Disallowed ABSL download URL/i
        );
        assert.strictEqual(ssrfFetchAttempted, false);

        // 2. Content-Length exceeding MAX_ABSL_ZIP_BYTES
        await assert.rejects(
            () =>
                abslAdapter.fetchAllocations({
                    symbol: '120564.AMFI',
                    fundName: 'ABSL Flexi Cap Fund',
                    fetchFn: async (input) => {
                        const url = String(input);
                        if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                            return new Response(
                                JSON.stringify({
                                    AccordionList: [
                                        {
                                            ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                            pdfUrl: '/-/media/bsl/huge.zip',
                                        },
                                    ],
                                }),
                                { status: 200 }
                            );
                        }
                        return new Response('tiny', {
                            status: 200,
                            headers: { 'content-length': String(MAX_ABSL_ZIP_BYTES + 1) },
                        });
                    },
                }),
            /Content-Length/i
        );

        // 3. Streaming body exceeding MAX_ABSL_ZIP_BYTES without Content-Length
        const oversizedStream = new ReadableStream<Uint8Array>({
            start(controller) {
                const chunk = new Uint8Array(3 * 1024 * 1024);
                for (let i = 0; i < 7; i++) {
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        });
        await assert.rejects(
            () =>
                abslAdapter.fetchAllocations({
                    symbol: '120564.AMFI',
                    fundName: 'ABSL Flexi Cap Fund',
                    fetchFn: async (input) => {
                        const url = String(input);
                        if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                            return new Response(
                                JSON.stringify({
                                    AccordionList: [
                                        {
                                            ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                            pdfUrl: '/-/media/bsl/stream-huge.zip',
                                        },
                                    ],
                                }),
                                { status: 200 }
                            );
                        }
                        return new Response(oversizedStream, { status: 200 });
                    },
                }),
            /exceeds limit/i
        );

        // 4. Unsupported workbook magic bytes
        const badZip = buildMinimalZip([
            { name: '30112026_ABSLMF_MonthlyDisclosure.xls', content: Buffer.from('NOT-OLE2-OR-PKZIP') },
        ]);
        await assert.rejects(
            () =>
                abslAdapter.fetchAllocations({
                    symbol: '120564.AMFI',
                    fundName: 'ABSL Flexi Cap Fund',
                    fetchFn: async (input) => {
                        const url = String(input);
                        if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                            return new Response(
                                JSON.stringify({
                                    AccordionList: [
                                        {
                                            ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                            pdfUrl: '/-/media/bsl/bad.zip',
                                        },
                                    ],
                                }),
                                { status: 200 }
                            );
                        }
                        return new Response(new Uint8Array(badZip), { status: 200 });
                    },
                }),
            /Unsupported ABSL workbook format/i
        );

        // 5. Direct .xlsx URL (not wrapped in .zip) + unmatched scheme diagnostic
        const directXlsx = buildMultiSheetXlsx([
            {
                name: 'BSLEQTY',
                rows: [
                    ['ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                    ['Portfolio Statement as on November 30, 2026'],
                    ['Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                    ['ICICI Bank Ltd.', 'INE090A01021', 'Banks', 0.12],
                    ['GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
        ]);
        const diagnostics: string[] = [];
        const directFetch: typeof fetch = async (input) => {
            const url = String(input);
            if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                return new Response(
                    JSON.stringify({
                        AccordionList: [
                            {
                                ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                pdfUrl: `${ABSL_BASE_URL}/-/media/bsl/direct.xlsx?v=1`,
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === `${ABSL_BASE_URL}/-/media/bsl/direct.xlsx?v=1`) {
                return new Response(new Uint8Array(directXlsx), { status: 200 });
            }
            return new Response('Not Found', { status: 404 });
        };

        const directRes = await abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            fundName: 'ABSL Flexi Cap Fund',
            fetchFn: directFetch,
        });
        assert.ok(directRes);
        assert.strictEqual(directRes.productId, 'BSLEQTY');
        assert.strictEqual(directRes.topHoldings?.[0].weight, 0.12);

        const missingSchemeRes = await abslAdapter.fetchAllocations({
            symbol: '120999.AMFI',
            fundName: 'Aditya Birla Sun Life Nonexistent Quantum Fund',
            fetchFn: directFetch,
            onDiagnostic: (msg) => diagnostics.push(msg),
        });
        assert.strictEqual(missingSchemeRes, null);
        assert.ok(diagnostics.some((d) => d.includes('No matching ABSL scheme found')));

        // 6. Empty AccordionList emits diagnostic and returns null
        const emptyDiags: string[] = [];
        const emptyRes = await abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            fundName: 'ABSL Flexi Cap Fund',
            fetchFn: async () => new Response(JSON.stringify({ AccordionList: [] }), { status: 200 }),
            onDiagnostic: (msg) => emptyDiags.push(msg),
        });
        assert.strictEqual(emptyRes, null);
        assert.ok(emptyDiags.some((d) => d.includes('No Monthly Portfolio archive found')));
    });

    test('parseAbslSchemeSheet handles adjacent-cell Excel serial dates, subtotaled Treasury Bills/InvIT sections, and CDMDF/Equity Derivatives exclusion', () => {
        const rows: Array<Array<string | number | null | undefined>> = [
            ['BSLDYN', null, 'ADITYA BIRLA SUN LIFE DYNAMIC BOND FUND'],
            [null, 'Portfolio Statement as on', 46356],
            [null, null, 'Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
            // Subtotaled Treasury Bills header must switch section to BOND and NOT emit as holding
            [null, null, 'Treasury Bills', null, null, 0.05],
            [null, null, '91 Days Treasury Bill', 'IN0020260011', 'SOV', 0.05],
            // Subtotaled InvIT header must switch section to EQUITY and NOT emit as holding
            [null, null, 'InvIT', null, null, 0.02],
            [null, null, 'IndiGrid Trust', 'INE219X23014', 'InvITs', 0.02],
            // Subtotaled CDMDF / Equity Derivatives / Fixed Deposits / Margin must switch to IGNORE
            [null, null, 'Corporate Debt Market Development Fund', null, null, 0.0025],
            [null, null, 'CDMDF Class A2', 'INF0RN22E012', null, 0.0025],
            [null, null, 'Equity Derivatives', null, null, 0.01],
            [null, null, 'Nifty 50 Futures', null, null, 0.01],
            [null, null, 'Fixed Deposits', null, null, 0.03],
            [null, null, 'HDFC Bank FD', null, null, 0.03],
            [null, null, 'Margin', null, null, 0.005],
            [null, null, 'Clearing Margin', null, null, 0.005],
            [null, null, 'GRAND TOTAL (AUM)', null, null, 1],
        ];

        const parsed = parseAbslSchemeSheet(rows, 'BSLDYN');
        assert.strictEqual(parsed.asOfDate, '2026-11-30');
        assert.strictEqual(parsed.declaredTotalWeight, 1);
        assert.deepStrictEqual(
            parsed.holdings.map((h) => ({
                name: h.name,
                isin: h.isin,
                assetClass: h.assetClass,
                rawWeight: h.rawWeight,
            })),
            [
                {
                    name: '91 Days Treasury Bill',
                    isin: 'IN0020260011',
                    assetClass: 'BOND',
                    rawWeight: 0.05,
                },
                {
                    name: 'IndiGrid Trust',
                    isin: 'INE219X23014',
                    assetClass: 'EQUITY',
                    rawWeight: 0.02,
                },
            ]
        );
    });

    test('abslAdapter coalesces !ctx.fetchFn globalThis cache, enforces resetAbslCacheForTests epoch safety, and filters risk-o-meter/fut accordion entries', async (t) => {
        const xlsxBuf = buildMultiSheetXlsx([
            {
                name: 'Index',
                rows: [
                    ['Scheme Code', 'Scheme Short code', 'Scheme Name'],
                    ['AB008', 'BSLEQTY', 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                    ['AB009', 'BSLTEST', 'ADITYA BIRLA SUN LIFE LARGE CAP FUND'],
                ],
            },
            {
                name: 'BSLEQTY',
                rows: [
                    ['BSLEQTY', null, 'ADITYA BIRLA SUN LIFE FLEXI CAP FUND'],
                    [null, 'Portfolio Statement as on', 46356],
                    [null, null, 'Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                    [null, null, 'HDFC Bank Ltd.', 'INE040A01034', 'Banks', 0.1],
                    [null, null, 'GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
            {
                name: 'BSLTEST',
                rows: [
                    ['BSLTEST', null, 'ADITYA BIRLA SUN LIFE LARGE CAP FUND'],
                    [null, 'Portfolio Statement as on', 46356],
                    [null, null, 'Name of the Instrument / Issuer', 'ISIN', 'Industry^ / Rating', '% to AUM'],
                    [null, null, 'ICICI Bank Ltd.', 'INE090A01021', 'Banks', 0.08],
                    [null, null, 'GRAND TOTAL (AUM)', null, null, 1],
                ],
            },
        ]);

        const expectedDownloadUrl = `${ABSL_BASE_URL}/-/media/bsl/30112026_portfolio.xlsx`;
        let accordionHits = 0;
        let fileHits = 0;

        t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.startsWith(ABSL_ACCORDION_API_URL)) {
                accordionHits++;
                await new Promise((r) => setTimeout(r, 20));
                return new Response(
                    JSON.stringify({
                        AccordionList: [
                            {
                                ResourceLink: 'Monthly Portfolio Risk-o-meter as on December 31, 2026',
                                pdfUrl: '/-/media/bsl/risk-o-meter-dec2026.xlsx',
                            },
                            {
                                ResourceLink: 'Monthly Portfolio Futures as on December 31, 2026',
                                pdfUrl: '/-/media/bsl/31122026_fut.xlsx',
                            },
                            {
                                ResourceLink: 'Monthly Portfolios as on November 30, 2026',
                                pdfUrl: '/-/media/bsl/30112026_portfolio.xlsx',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } }
                );
            }
            if (url === expectedDownloadUrl) {
                fileHits++;
                await new Promise((r) => setTimeout(r, 20));
                return new Response(new Uint8Array(xlsxBuf), { status: 200 });
            }
            return new Response('Not Found', { status: 404 });
        });

        // Concurrent !ctx.fetchFn requests coalesce via globalThis singleflight
        const [r1, r2] = await Promise.all([
            abslAdapter.fetchAllocations({
                symbol: '120564.AMFI',
                fundName: 'ABSL Flexi Cap Fund - Direct Plan - GROWTH',
            }),
            abslAdapter.fetchAllocations({
                symbol: '120565.AMFI',
                fundName: 'ABSL Large Cap Fund - Direct Plan - GROWTH',
            }),
        ]);
        assert.strictEqual(accordionHits, 1);
        assert.strictEqual(fileHits, 1);
        assert.strictEqual(r1?.productId, 'BSLEQTY');
        assert.strictEqual(r1?.asOfDate, '2026-11-30');
        assert.strictEqual(r2?.productId, 'BSLTEST');

        // Cached hit on third request
        const r3 = await abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            fundName: 'ABSL Flexi Cap Fund - Direct Plan - GROWTH',
        });
        assert.strictEqual(accordionHits, 1);
        assert.strictEqual(fileHits, 1);
        assert.strictEqual(r3?.productId, 'BSLEQTY');

        // Mid-flight resetAbslCacheForTests() increments epoch so stale load cannot poison cache
        resetAbslCacheForTests();
        const inFlight = abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            fundName: 'ABSL Flexi Cap Fund - Direct Plan - GROWTH',
        });
        await new Promise((r) => setTimeout(r, 5));
        resetAbslCacheForTests();
        const r4 = await inFlight;
        assert.strictEqual(r4?.productId, 'BSLEQTY');
        assert.strictEqual(accordionHits, 2);

        const r5 = await abslAdapter.fetchAllocations({
            symbol: '120564.AMFI',
            fundName: 'ABSL Flexi Cap Fund - Direct Plan - GROWTH',
        });
        assert.strictEqual(r5?.productId, 'BSLEQTY');
        assert.strictEqual(accordionHits, 3);
        assert.strictEqual(fileHits, 3);
    });
});
