import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const LOC_SIGNATURE = 0x04034b50;

export const MAX_ZIP_ENTRIES = 512;
export const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

interface ZipEntryRecord {
    name: string;
    compressionMethod: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
}

interface WorkbookSheetRef {
    name: string;
    path: string | null;
}

/**
 * Lazy, on-demand reader for `.xlsx` workbooks that only inflates requested worksheets.
 */
export interface XlsxWorkbook {
    readonly sheetNames: string[];
    parseSheet(sheetName: string): string[][] | null;
}

function decodeXmlEntities(raw: string): string {
    if (!raw.includes('&')) return raw;
    return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, entity: string) => {
        switch (entity) {
            case 'amp':
                return '&';
            case 'lt':
                return '<';
            case 'gt':
                return '>';
            case 'quot':
                return '"';
            case 'apos':
                return "'";
            default: {
                const codePoint = entity.startsWith('#x')
                    ? Number.parseInt(entity.slice(2), 16)
                    : Number.parseInt(entity.slice(1), 10);
                if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
                    return String.fromCodePoint(codePoint);
                }
                return full;
            }
        }
    });
}

function cleanCell(value: string): string {
    return value.replace(/^\uFEFF/, '').replace(/\u00A0/g, ' ').trim();
}

function colRefToIndex(ref: string): number {
    const lettersMatch = ref.match(/^[A-Za-z]+/);
    if (!lettersMatch) return -1;
    const letters = lettersMatch[0].toUpperCase();
    // Excel sheets cap columns at XFD (3 letters, index 16383); guard against unbounded padding.
    if (letters.length > 3) return -1;
    let col = 0;
    for (let i = 0; i < letters.length; i++) {
        col = col * 26 + (letters.charCodeAt(i) - 64);
    }
    const idx = col - 1;
    return idx >= 0 && idx <= 16_383 ? idx : -1;
}

function findEocdOffset(buf: Buffer): number {
    const minOffset = Math.max(0, buf.length - 65_557);
    for (let offset = buf.length - 22; offset >= minOffset; offset--) {
        if (buf.readUInt32LE(offset) === EOCD_SIGNATURE) {
            const commentLength = buf.readUInt16LE(offset + 20);
            if (offset + 22 + commentLength === buf.length) {
                return offset;
            }
        }
    }
    return -1;
}

function toBuffer(input: Buffer | Uint8Array): Buffer {
    return Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

/**
 * Parses the PKZIP Central Directory without inflating entry payloads and enforces entry-count
 * and per-entry uncompressed-size bounds.
 */
function readZipDirectory(buf: Buffer): Map<string, ZipEntryRecord> {
    if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
        throw new Error('Invalid XLSX archive: missing PKZIP signature');
    }

    const eocdOffset = findEocdOffset(buf);
    if (eocdOffset < 0) {
        throw new Error('Invalid XLSX archive: End of Central Directory record not found');
    }

    const totalEntries = buf.readUInt16LE(eocdOffset + 10);
    if (totalEntries > MAX_ZIP_ENTRIES) {
        throw new Error(`Invalid XLSX archive: entry count ${totalEntries} exceeds limit of ${MAX_ZIP_ENTRIES}`);
    }

    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    if (cdOffset + totalEntries * 46 > buf.length) {
        throw new Error('Invalid XLSX archive: corrupt Central Directory bounds');
    }

    const records = new Map<string, ZipEntryRecord>();
    let cursor = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
        if (cursor + 46 > buf.length) {
            throw new Error('Invalid XLSX archive: corrupt Central Directory bounds');
        }
        if (buf.readUInt32LE(cursor) !== CEN_SIGNATURE) {
            throw new Error(`Invalid XLSX archive: unexpected Central Directory signature at ${cursor}`);
        }
        const compressionMethod = buf.readUInt16LE(cursor + 10);
        const compressedSize = buf.readUInt32LE(cursor + 20);
        const uncompressedSize = buf.readUInt32LE(cursor + 24);
        const fileNameLength = buf.readUInt16LE(cursor + 28);
        const extraLength = buf.readUInt16LE(cursor + 30);
        const commentLength = buf.readUInt16LE(cursor + 32);
        const localHeaderOffset = buf.readUInt32LE(cursor + 42);

        // # Reason: Reject declared oversized entries before allocating or inflating any entry data.
        if (uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
            throw new Error(
                `Invalid XLSX archive: entry uncompressed size ${uncompressedSize} exceeds limit of ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES}`
            );
        }

        const nameStart = cursor + 46;
        const nameEnd = nameStart + fileNameLength;
        const nextCursor = nameEnd + extraLength + commentLength;
        if (nextCursor > buf.length) {
            throw new Error('Invalid XLSX archive: corrupt Central Directory record bounds');
        }

        const name = buf.toString('utf8', nameStart, nameEnd).replace(/^\/+/, '');
        records.set(name, {
            name,
            compressionMethod,
            compressedSize,
            uncompressedSize,
            localHeaderOffset,
        });

        cursor = nextCursor;
    }

    return records;
}

/**
 * Inflates a single PKZIP entry referenced by a Central Directory record with strict output bounds.
 */
function inflateZipEntry(buf: Buffer, record: ZipEntryRecord): Buffer {
    if (record.uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
        throw new Error(
            `Invalid XLSX archive: entry ${record.name} uncompressed size ${record.uncompressedSize} exceeds limit of ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES}`
        );
    }
    if (record.localHeaderOffset + 30 > buf.length) {
        throw new Error(`Invalid XLSX archive: corrupt local header offset for ${record.name}`);
    }
    if (buf.readUInt32LE(record.localHeaderOffset) !== LOC_SIGNATURE) {
        throw new Error(`Invalid XLSX archive: missing local header for ${record.name}`);
    }
    const localNameLen = buf.readUInt16LE(record.localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(record.localHeaderOffset + 28);
    const dataStart = record.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + record.compressedSize;
    if (dataEnd > buf.length) {
        throw new Error(`Invalid XLSX archive: entry ${record.name} exceeds buffer size`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    if (record.compressionMethod === 0) {
        if (Buffer.byteLength(compressedSlice) > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
            throw new Error(
                `Invalid XLSX archive: stored entry ${record.name} exceeds limit of ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES}`
            );
        }
        return Buffer.from(compressedSlice);
    }
    if (record.compressionMethod === 8) {
        try {
            return inflateRawSync(compressedSlice, {
                maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES,
            });
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
                throw new Error(
                    `Invalid XLSX archive: entry ${record.name} exceeds uncompressed size limit of ${MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES}`
                );
            }
            throw err;
        }
    }
    throw new Error(`Unsupported XLSX compression method ${record.compressionMethod} for ${record.name}`);
}

/**
 * Extracts entries from a PKZIP buffer using Central Directory offsets (supports both stored and
 * deflated entries as well as streaming data-descriptor local headers emitted by Excel/OpenXML).
 */
export function extractZipEntries(input: Buffer | Uint8Array): Map<string, Buffer> {
    const buf = toBuffer(input);
    const directory = readZipDirectory(buf);

    let totalUncompressedBytes = 0;
    const entries = new Map<string, Buffer>();
    for (const rec of directory.values()) {
        const entry = inflateZipEntry(buf, rec);
        totalUncompressedBytes += entry.byteLength;
        if (totalUncompressedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
            throw new Error(
                `Invalid XLSX archive: total uncompressed size exceeds limit of ${MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES}`
            );
        }
        entries.set(rec.name, entry);
    }

    return entries;
}

function getXmlAttribute(attrs: string, attrName: string): string | undefined {
    const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = attrs.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
    if (!match) return undefined;
    return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

function extractConcatenatedTextRuns(fragment: string): string {
    const withoutPhonetic = fragment.replace(/<(?:[a-zA-Z0-9_]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?rPh>/g, '');
    const tPattern = /<(?:[a-zA-Z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>/g;
    let combined = '';
    let match: RegExpExecArray | null;
    while ((match = tPattern.exec(withoutPhonetic)) !== null) {
        combined += decodeXmlEntities(match[1]);
    }
    return combined;
}

function parseSharedStrings(xml: string | undefined): string[] {
    if (!xml) return [];
    const strings: string[] = [];
    const siPattern = /<(?:[a-zA-Z0-9_]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?si>/g;
    let match: RegExpExecArray | null;
    while ((match = siPattern.exec(xml)) !== null) {
        strings.push(extractConcatenatedTextRuns(match[1]));
    }
    return strings;
}

function normalizeRelationshipTarget(
    target: string,
    directory: Map<string, ZipEntryRecord>
): string | null {
    const trimmed = target.trim().replace(/\\/g, '/');
    if (!trimmed) return null;
    const isAbsolute = trimmed.startsWith('/');
    const cleanSegments: string[] = [];
    for (const seg of trimmed.split('/')) {
        if (!seg || seg === '.') continue;
        // # Reason: Reject parent-directory traversal so malicious relationship targets cannot escape xl/.
        if (seg === '..') return null;
        cleanSegments.push(seg);
    }
    if (cleanSegments.length === 0) return null;
    const joined = cleanSegments.join('/');
    const normalized = isAbsolute || joined.startsWith('xl/') ? joined : `xl/${joined}`;
    if (!normalized.startsWith('xl/')) return null;
    return directory.has(normalized) ? normalized : null;
}

function parseWorkbookSheets(
    workbookXml: string | undefined,
    relsXml: string | undefined,
    directory: Map<string, ZipEntryRecord>
): WorkbookSheetRef[] {
    if (!workbookXml) return [];

    const relTargets = new Map<string, string>();
    if (relsXml) {
        const relPattern = /<(?:[a-zA-Z0-9_]+:)?Relationship\b([^>]*?)\/?>/g;
        let relMatch: RegExpExecArray | null;
        while ((relMatch = relPattern.exec(relsXml)) !== null) {
            const attrs = relMatch[1];
            const id = getXmlAttribute(attrs, 'Id');
            const target = getXmlAttribute(attrs, 'Target');
            if (!id || !target) continue;
            const normalized = normalizeRelationshipTarget(target, directory);
            if (normalized) {
                relTargets.set(id, normalized);
            }
        }
    }

    const sheets: WorkbookSheetRef[] = [];
    const sheetPattern = /<(?:[a-zA-Z0-9_]+:)?sheet\b([^>]*?)\/?>/g;
    let sheetMatch: RegExpExecArray | null;
    while ((sheetMatch = sheetPattern.exec(workbookXml)) !== null) {
        const attrs = sheetMatch[1];
        const name = getXmlAttribute(attrs, 'name')?.trim();
        if (!name) continue;
        const rid = getXmlAttribute(attrs, 'r:id') ?? getXmlAttribute(attrs, 'id');
        sheets.push({
            name,
            path: rid ? (relTargets.get(rid) ?? null) : null,
        });
    }
    return sheets;
}

function resolveFallbackWorksheetPath(directory: Map<string, ZipEntryRecord>): string | undefined {
    if (directory.has('xl/worksheets/sheet1.xml')) {
        return 'xl/worksheets/sheet1.xml';
    }
    for (const key of directory.keys()) {
        if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
            return key;
        }
    }
    return undefined;
}

function parseWorksheetRows(sheetXml: string, sharedStrings: string[]): string[][] {
    const rows: string[][] = [];
    const rowPattern = /<(?:[a-zA-Z0-9_]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?row>/g;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowPattern.exec(sheetXml)) !== null) {
        const rowBody = rowMatch[1];
        const rowCells: string[] = [];
        let fallbackCol = 0;

        let searchPos = 0;
        while (searchPos < rowBody.length) {
            const openIdx = rowBody.indexOf('<', searchPos);
            if (openIdx === -1) break;

            const tagEnd = rowBody.indexOf('>', openIdx + 1);
            if (tagEnd === -1) break;

            const tagInner = rowBody.slice(openIdx + 1, tagEnd);
            const cHeaderMatch = tagInner.match(/^(?:[a-zA-Z0-9_]+:)?c(?:\s([\s\S]*))?$/);
            if (!cHeaderMatch) {
                searchPos = tagEnd + 1;
                continue;
            }

            const rawAttrs = cHeaderMatch[1] ?? '';
            const selfClosing = rawAttrs.endsWith('/');
            const attrs = selfClosing ? rawAttrs.slice(0, -1) : rawAttrs;

            let cellBody = '';
            if (selfClosing) {
                searchPos = tagEnd + 1;
            } else {
                const closeMatch = rowBody.slice(tagEnd + 1).match(/<\/(?:[a-zA-Z0-9_]+:)?c>/);
                if (!closeMatch || closeMatch.index === undefined) {
                    searchPos = tagEnd + 1;
                    continue;
                }
                cellBody = rowBody.slice(tagEnd + 1, tagEnd + 1 + closeMatch.index);
                searchPos = tagEnd + 1 + closeMatch.index + closeMatch[0].length;
            }

            const refAttr = getXmlAttribute(attrs, 'r');
            const parsedCol = refAttr ? colRefToIndex(refAttr) : -1;
            const colIdx = parsedCol >= 0 ? parsedCol : fallbackCol;
            fallbackCol = colIdx + 1;

            let cellValue = '';
            const cellType = getXmlAttribute(attrs, 't')?.toLowerCase();
            if (cellType === 'inlinestr') {
                const isMatch = cellBody.match(/<(?:[a-zA-Z0-9_]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?is>/);
                cellValue = extractConcatenatedTextRuns(isMatch ? isMatch[1] : cellBody);
            } else {
                const vMatch = cellBody.match(/<(?:[a-zA-Z0-9_]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?v>/);
                if (vMatch) {
                    const rawVal = decodeXmlEntities(vMatch[1]);
                    if (cellType === 's') {
                        const ssIdx = Number.parseInt(rawVal.trim(), 10);
                        cellValue = Number.isFinite(ssIdx) ? (sharedStrings[ssIdx] ?? '') : '';
                    } else {
                        cellValue = rawVal;
                    }
                }
            }

            while (rowCells.length <= colIdx) {
                rowCells.push('');
            }
            rowCells[colIdx] = cleanCell(cellValue);
        }

        if (rowCells.length > 0) {
            rows.push(rowCells);
        }
    }

    return rows;
}

function createWorkbookContext(buffer: Buffer | Uint8Array) {
    const buf = toBuffer(buffer);
    const directory = readZipDirectory(buf);

    let totalExtractedBytes = 0;
    const countedEntries = new Set<string>();
    const readEntryUtf8 = (entryPath: string): string | undefined => {
        const record = directory.get(entryPath);
        if (!record) return undefined;
        const entryBuf = inflateZipEntry(buf, record);
        if (!countedEntries.has(entryPath)) {
            countedEntries.add(entryPath);
            totalExtractedBytes += entryBuf.byteLength;
            if (totalExtractedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
                throw new Error(
                    `Invalid XLSX archive: total uncompressed size exceeds limit of ${MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES}`
                );
            }
        }
        return entryBuf.toString('utf8');
    };

    const workbookXml = readEntryUtf8('xl/workbook.xml');
    const relsXml = readEntryUtf8('xl/_rels/workbook.xml.rels');
    const sheets = parseWorkbookSheets(workbookXml, relsXml, directory);

    let cachedSharedStrings: string[] | null = null;
    const getSharedStrings = (): string[] => {
        if (cachedSharedStrings === null) {
            cachedSharedStrings = parseSharedStrings(readEntryUtf8('xl/sharedStrings.xml'));
        }
        return cachedSharedStrings;
    };

    return { directory, sheets, readEntryUtf8, getSharedStrings };
}

/**
 * Opens an `.xlsx` workbook buffer for lazy, per-sheet parsing without inflating unrelated sheets.
 */
export function openXlsxWorkbook(buffer: Buffer | Uint8Array): XlsxWorkbook {
    const { sheets, readEntryUtf8, getSharedStrings } = createWorkbookContext(buffer);
    const sheetNames = sheets.map(sheet => sheet.name);
    const parsedSheetCache = new Map<string, string[][]>();

    return {
        sheetNames,
        parseSheet(sheetName: string): string[][] | null {
            const trimmed = sheetName.trim();
            if (!trimmed) return null;
            const upper = trimmed.toUpperCase();
            const targetSheet =
                sheets.find(sheet => sheet.name === trimmed) ??
                sheets.find(sheet => sheet.name.toUpperCase() === upper);
            if (!targetSheet || !targetSheet.path) return null;

            const cached = parsedSheetCache.get(targetSheet.path);
            if (cached) {
                return cached;
            }

            const sheetXml = readEntryUtf8(targetSheet.path);
            if (!sheetXml) return null;
            const rows = parseWorksheetRows(sheetXml, getSharedStrings());
            parsedSheetCache.set(targetSheet.path, rows);
            return rows;
        },
    };
}

/**
 * Parses a named worksheet from an `.xlsx` workbook buffer, returning `null` if not found.
 */
export function parseXlsxSheetByName(buffer: Buffer | Uint8Array, sheetName: string): string[][] | null {
    return openXlsxWorkbook(buffer).parseSheet(sheetName);
}

/**
 * Parses the first worksheet of an `.xlsx` workbook buffer into trimmed string rows.
 */
export function parseXlsxFirstSheet(buffer: Buffer | Uint8Array): string[][] {
    const { directory, sheets, readEntryUtf8, getSharedStrings } = createWorkbookContext(buffer);
    const sheetPath = sheets.find(sheet => sheet.path !== null)?.path ?? resolveFallbackWorksheetPath(directory);
    if (!sheetPath) {
        throw new Error('Invalid XLSX archive: no worksheet XML entry found');
    }
    const sheetXml = readEntryUtf8(sheetPath);
    if (!sheetXml) {
        throw new Error(`Invalid XLSX archive: empty worksheet entry ${sheetPath}`);
    }
    return parseWorksheetRows(sheetXml, getSharedStrings());
}
