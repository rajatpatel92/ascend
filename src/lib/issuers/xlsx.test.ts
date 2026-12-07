import { describe, test } from 'node:test';
import assert from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import {
    MAX_ZIP_ENTRIES,
    MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES,
    extractZipEntries,
    openXlsxWorkbook,
    parseXlsxFirstSheet,
    parseXlsxSheetByName,
} from './xlsx.ts';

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

describe('parseXlsxFirstSheet', () => {
    test('parses deflated and stored XLSX entries with sharedStrings rich text, inlineStr, sparse columns, and entities', () => {
        const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Holdings" sheetId="1" r:id="rId2"/>
  </sheets>
</workbook>`;

        const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/holdings.xml"/>
</Relationships>`;

        const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
  <si><t>Name</t></si>
  <si><t>ISIN</t></si>
  <si><r><t>Weight </t></r><r><t>(%)</t></r></si>
  <si><t>AT&amp;T Inc &lt;US&gt;</t></si>
</sst>`;

        const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="D1" t="s"><v>2</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>3</v></c>
      <c r="B2" t="inlineStr"><is><t>US00206R1023</t></is></c>
      <c r="C2"/>
      <c r="D2"><v>4.25</v></c>
    </row>
  </sheetData>
</worksheet>`;

        const zipBuffer = buildMinimalZip([
            { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8'), store: true },
            { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
            { name: 'xl/sharedStrings.xml', content: Buffer.from(sharedStringsXml, 'utf8') },
            { name: 'xl/worksheets/holdings.xml', content: Buffer.from(sheetXml, 'utf8') },
        ]);

        const entries = extractZipEntries(zipBuffer);
        assert.strictEqual(entries.size, 4);

        const rows = parseXlsxFirstSheet(zipBuffer);
        assert.deepStrictEqual(rows, [
            ['Name', 'ISIN', '', 'Weight (%)'],
            ['AT&T Inc <US>', 'US00206R1023', '', '4.25'],
        ]);
    });

    test('throws a clear error on non-ZIP or missing-worksheet payloads', () => {
        assert.throws(
            () => parseXlsxFirstSheet(Buffer.from('<html>Not Found</html>', 'utf8')),
            /missing PKZIP signature/i
        );

        const emptyZip = buildMinimalZip([
            { name: 'xl/workbook.xml', content: Buffer.from('<workbook/>', 'utf8') },
        ]);
        assert.throws(
            () => parseXlsxFirstSheet(emptyZip),
            /no worksheet XML entry found/i
        );
    });
});

describe('openXlsxWorkbook & parseXlsxSheetByName', () => {
    function buildMultiSheetWorkbookZip(): Buffer {
        const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="ACWI Holdings" sheetId="2" r:id="rId2"/>
    <sheet name="Traversal" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`;

        const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="./worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../secret.xml"/>
</Relationships>`;

        const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="3" uniqueCount="3">
  <si><t>Fund</t></si>
  <si><t>Ticker</t></si>
  <si><t>AAPL</t></si>
</sst>`;

        const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>iShares</t></is></c></row>
  </sheetData>
</worksheet>`;

        const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1" t="s"><v>2</v></c></row>
  </sheetData>
</worksheet>`;

        return buildMinimalZip([
            { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
            { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
            { name: 'xl/sharedStrings.xml', content: Buffer.from(sharedStringsXml, 'utf8') },
            { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(sheet1Xml, 'utf8') },
            { name: 'xl/worksheets/sheet2.xml', content: Buffer.from(sheet2Xml, 'utf8') },
            { name: 'secret.xml', content: Buffer.from('<worksheet/>', 'utf8') },
        ]);
    }

    test('resolves sheets lazily by exact and case-insensitive name, reuses sharedStrings, and rejects traversal', () => {
        const zip = buildMultiSheetWorkbookZip();
        const workbook = openXlsxWorkbook(zip);

        assert.deepStrictEqual(workbook.sheetNames, ['Summary', 'ACWI Holdings', 'Traversal']);
        assert.deepStrictEqual(workbook.parseSheet('ACWI Holdings'), [['Ticker', 'AAPL']]);
        assert.deepStrictEqual(workbook.parseSheet('  acwi holdings  '), [['Ticker', 'AAPL']]);
        assert.deepStrictEqual(workbook.parseSheet('Summary'), [['Fund', 'iShares']]);
        assert.strictEqual(workbook.parseSheet('Missing'), null);
        assert.strictEqual(workbook.parseSheet('   '), null);
        assert.strictEqual(workbook.parseSheet('Traversal'), null);

        assert.deepStrictEqual(parseXlsxSheetByName(zip, 'acwi holdings'), [['Ticker', 'AAPL']]);
        assert.strictEqual(parseXlsxSheetByName(zip, 'DoesNotExist'), null);
    });

    test('does not inflate unrequested sheets during openXlsxWorkbook or parseSheet', () => {
        const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Good" sheetId="1" r:id="rId1"/>
    <sheet name="UnsupportedCompression" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;
        const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
</Relationships>`;
        const sheet1Xml = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>OK</t></is></c></row></sheetData></worksheet>`;
        const baseZip = buildMinimalZip([
            { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
            { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
            { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(sheet1Xml, 'utf8') },
            { name: 'xl/worksheets/sheet2.xml', content: Buffer.from('<worksheet/>', 'utf8'), store: true },
        ]);

        // Patch sheet2's Central Directory compression method to unsupported 99; lazy parsing must ignore it
        // unless sheet2 is explicitly requested.
        const cdMarker = Buffer.from('xl/worksheets/sheet2.xml', 'utf8');
        const nameIdx = baseZip.lastIndexOf(cdMarker);
        assert.ok(nameIdx > 46);
        baseZip.writeUInt16LE(99, nameIdx - 46 + 10);

        const workbook = openXlsxWorkbook(baseZip);
        assert.deepStrictEqual(workbook.parseSheet('Good'), [['OK']]);
        assert.throws(
            () => workbook.parseSheet('UnsupportedCompression'),
            /Unsupported XLSX compression method 99/i
        );
    });

    test('enforces MAX_ZIP_ENTRIES, MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES, and MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES', () => {
        const tooManyFiles = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({
            name: `entry_${i}.txt`,
            content: Buffer.from('x', 'utf8'),
            store: true,
        }));
        const overEntryLimitZip = buildMinimalZip(tooManyFiles);
        assert.throws(() => extractZipEntries(overEntryLimitZip), /exceeds limit/i);
        assert.throws(() => openXlsxWorkbook(overEntryLimitZip), /exceeds limit/i);

        // Central Directory declared size > 25 MiB
        const declaredBombZip = buildMinimalZip([
            { name: 'xl/worksheets/sheet1.xml', content: Buffer.from('<worksheet/>', 'utf8'), store: true },
        ]);
        const cdNameIdx = declaredBombZip.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml', 'utf8'));
        declaredBombZip.writeUInt32LE(MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES + 1, cdNameIdx - 46 + 24);
        assert.throws(() => extractZipEntries(declaredBombZip), /exceeds limit/i);
        assert.throws(() => openXlsxWorkbook(declaredBombZip), /exceeds limit/i);

        // Deflated payload exceeding 25 MiB even when Central Directory lies about uncompressed size
        const actualOver25MiB = Buffer.alloc(MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES + 1024, 65);
        const lyingBombZip = buildMinimalZip([
            { name: 'xl/worksheets/sheet1.xml', content: actualOver25MiB },
        ]);
        const lyingCdIdx = lyingBombZip.lastIndexOf(Buffer.from('xl/worksheets/sheet1.xml', 'utf8'));
        lyingBombZip.writeUInt32LE(128, lyingCdIdx - 46 + 24);
        assert.throws(() => extractZipEntries(lyingBombZip), /exceeds uncompressed size limit/i);

        // Cumulative extracted size > 64 MiB across three < 25 MiB entries
        const chunk22MiB = Buffer.alloc(22 * 1024 * 1024, 66);
        const cumulativeBombZip = buildMinimalZip([
            { name: 'a.bin', content: chunk22MiB },
            { name: 'b.bin', content: chunk22MiB },
            { name: 'c.bin', content: chunk22MiB },
        ]);
        assert.throws(() => extractZipEntries(cumulativeBombZip), /total uncompressed size exceeds limit/i);
    });

    test('rejects absolute relationship targets outside xl/ and throws on truncated Central Directory', () => {
        const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="AbsEscape" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;
        const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/secret.xml"/>
</Relationships>`;
        const absEscapeZip = buildMinimalZip([
            { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
            { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
            { name: 'secret.xml', content: Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>LEAK</t></is></c></row></sheetData></worksheet>', 'utf8') },
        ]);

        const workbook = openXlsxWorkbook(absEscapeZip);
        assert.strictEqual(workbook.parseSheet('AbsEscape'), null);

        // Truncated Central Directory: 2 entries declared, but buffer ends before the 2nd 46-byte CD record
        const twoEntryZip = buildMinimalZip([
            { name: 'a_very_long_entry_name_to_advance_cd_cursor_past_92_bytes.txt', content: Buffer.from('a', 'utf8'), store: true },
            { name: 'b.txt', content: Buffer.from('b', 'utf8'), store: true },
        ]);
        const eocdOffset = twoEntryZip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        assert.ok(eocdOffset > 0);
        const cdOffset = twoEntryZip.readUInt32LE(eocdOffset + 16);
        const secondCdStart = twoEntryZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), cdOffset + 46);
        assert.ok(secondCdStart > cdOffset);
        // Truncate right in the middle of the 2nd CD header (< 46 bytes left before EOCD), keeping EOCD intact at the end
        const truncatedCd = twoEntryZip.subarray(0, secondCdStart + 20);
        const eocdBuf = Buffer.from(twoEntryZip.subarray(eocdOffset));
        eocdBuf.writeUInt32LE(truncatedCd.length - cdOffset, 12);
        const corruptZip = Buffer.concat([truncatedCd, eocdBuf]);

        assert.throws(() => extractZipEntries(corruptZip), /corrupt Central Directory bounds/i);
    });
});
