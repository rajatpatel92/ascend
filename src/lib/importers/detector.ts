import { parseXlsxFirstSheet } from '../issuers/xlsx.ts';
import { parseCanadianBankCsv } from './canadian-banks.ts';
import { parseCustomMappedCsv } from './custom-mapper.ts';
import { parseIbkrCsv, parseIbkrFlexXml } from './ibkr-flex.ts';
import { parseIndiaCasCsv } from './india-cas.ts';
import {
    parseGhostfolioCsv,
    parseGhostfolioJson,
    parsePortfolioPerformanceCsv,
} from './migrations.ts';
import { parseQuestradeCsv, parseQuestradeXlsx } from './questrade.ts';
import {
    IMPORT_FORMAT_LABELS,
    type DetectorOptions,
    type ImportFormatId,
    type ParsedImportBundle,
} from './types.ts';
import { parseUsBrokerCsv } from './us-brokers.ts';
import { cleanTextPayload, parseDelimitedTable } from './utils.ts';
import { parseWealthsimpleCsv } from './wealthsimple.ts';
import { parseZerodhaCsv, parseZerodhaXlsx } from './zerodha.ts';

function headerSetFromText(rawText: string): { headers: Set<string>; rawHeaders: string[]; firstLines: string } {
    const cleaned = cleanTextPayload(rawText);
    const lines = cleaned.split('\n').filter((l) => l.trim().length > 0).slice(0, 12);
    const firstLines = lines.join('\n').toLowerCase();
    const table = parseDelimitedTable(cleaned, { maxRows: 5 });
    const rawHeaders = table.headers;
    const headers = new Set(rawHeaders.map((h) => h.toLowerCase().trim()));
    return { headers, rawHeaders, firstLines };
}

function detectCsvFormat(rawText: string, fileName: string): ImportFormatId {
    const fn = fileName.toLowerCase();
    const { headers, firstLines } = headerSetFromText(rawText);

    // 1. Ascend standard CSV (preserve 100% compatibility with existing Ascend exports)
    if (headers.has('date') && headers.has('type') && headers.has('symbol') && headers.has('username') && headers.has('account type')) {
        return 'ASCEND_CSV';
    }

    // 2. Interactive Brokers multi-section or flat Flex CSV
    if (/^trades,header,/m.test(rawText) || (headers.has('currencyprimary') && headers.has('tradeprice')) || headers.has('ibcommission')) {
        return 'IBKR_CSV';
    }

    // 3. Zerodha Console Tradebook
    if ((headers.has('trade_date') && headers.has('trade_type') && headers.has('symbol')) || fn.includes('tradebook')) {
        return 'ZERODHA_CSV';
    }

    // 4. India CAMS / KFintech CAS
    if ((headers.has('isin') || headers.has('scheme isin')) && (headers.has('units') || headers.has('nav') || headers.has('folio') || headers.has('folio no'))) {
        return 'INDIA_CAS_CSV';
    }

    // 5. Ghostfolio CSV
    if (headers.has('unitprice') && (headers.has('datasource') || headers.has('symbol'))) {
        return 'GHOSTFOLIO_CSV';
    }

    // 6. Portfolio Performance CSV (`Ticker Symbol` + `Cash Account` / `Währung` / `;`)
    if (
        (headers.has('ticker symbol') && headers.has('security name')) ||
        (headers.has('wertpapiername') && headers.has('stück')) ||
        firstLines.includes('ticker symbol;')
    ) {
        return 'PORTFOLIO_PERFORMANCE_CSV';
    }

    // 7. Wealthsimple monthly activity CSV
    if (headers.has('transaction') && headers.has('description') && headers.has('amount') && headers.has('balance')) {
        return 'WEALTHSIMPLE_CSV';
    }

    // 8. Questrade Account Activity CSV
    if (headers.has('transaction date') && headers.has('settlement date') && headers.has('action') && headers.has('net amount')) {
        return 'QUESTRADE_CSV';
    }

    // 9. Canadian Big-4 banks
    if (fn.includes('td ') || fn.includes('td_') || firstLines.includes('td direct')) return 'TD_CSV';
    if (fn.includes('rbc') || firstLines.includes('rbc direct')) return 'RBC_CSV';
    if (fn.includes('bmo') || firstLines.includes('bmo investorline')) return 'BMO_CSV';
    if (fn.includes('cibc') || firstLines.includes('cibc investor')) return 'CIBC_CSV';
    if (headers.has('activity date') && headers.has('commission') && headers.has('currency')) return 'TD_CSV';
    if (headers.has('settlement date') && headers.has('activity') && headers.has('exchange')) return 'RBC_CSV';

    // 10. US Brokers (Schwab, Fidelity, Vanguard)
    if (headers.has('fees & comm') || fn.includes('schwab')) return 'SCHWAB_CSV';
    if (headers.has('run date') && headers.has('commission ($)') || fn.includes('fidelity')) return 'FIDELITY_CSV';
    if ((headers.has('trade date') && headers.has('investment name') && headers.has('share price')) || fn.includes('vanguard')) return 'VANGUARD_CSV';

    return 'UNKNOWN_CSV';
}

/**
 * Automatically detects the uploaded file format (CSV, TSV, XLSX, IBKR Flex XML, Ghostfolio JSON)
 * and parses it into normalized `ParsedActivityDraft` rows.
 * Unrecognized CSVs return `{ format: 'UNKNOWN_CSV', headers, sampleRows }` for the visual column mapper.
 */
export function detectAndParseImport(options: DetectorOptions): ParsedImportBundle {
    const fileName = (options.fileName || '').trim();
    const fnLower = fileName.toLowerCase();
    const maxRows = options.maxRows;

    // 1. Binary XLSX payloads (Questrade or Zerodha)
    if (options.base64Xlsx) {
        const buffer = Buffer.from(options.base64Xlsx, 'base64');
        if (options.formatHint === 'ZERODHA_XLSX' || fnLower.includes('tradebook') || fnLower.includes('zerodha')) {
            return parseZerodhaXlsx(buffer, maxRows);
        }
        if (options.formatHint === 'QUESTRADE_XLSX' || fnLower.includes('questrade')) {
            return parseQuestradeXlsx(buffer, maxRows);
        }
        // Inspect first sheet header row to decide between Zerodha and Questrade
        const previewMatrix = parseXlsxFirstSheet(buffer).slice(0, 15);
        const flatPreview = previewMatrix.map((r) => r.join(' ').toLowerCase()).join('\n');
        if (flatPreview.includes('trade_date') || flatPreview.includes('trade_type') || flatPreview.includes('zerodha')) {
            return parseZerodhaXlsx(buffer, maxRows);
        }
        return parseQuestradeXlsx(buffer, maxRows);
    }

    const rawText = options.content || '';
    if (!rawText.trim()) {
        throw new Error('Import file content is empty.');
    }

    // 2. Explicit custom template mapping
    if (options.templateMapping && options.templateMapping.dateCol) {
        return parseCustomMappedCsv(rawText, options.templateMapping, maxRows);
    }

    // 3. XML payload (IBKR Flex Query XML)
    const trimmedStart = cleanTextPayload(rawText).trimStart();
    if (options.formatHint === 'IBKR_FLEX_XML' || fnLower.endsWith('.xml') || trimmedStart.startsWith('<')) {
        return parseIbkrFlexXml(rawText);
    }

    // 4. JSON payload (Ghostfolio JSON export)
    if (options.formatHint === 'GHOSTFOLIO_JSON' || fnLower.endsWith('.json') || trimmedStart.startsWith('{') || trimmedStart.startsWith('[')) {
        return parseGhostfolioJson(rawText, maxRows);
    }

    // 5. Delimited CSV/TSV payload
    const detectedFormat =
        options.formatHint && options.formatHint !== 'UNKNOWN_CSV'
            ? options.formatHint
            : detectCsvFormat(rawText, fileName);

    switch (detectedFormat) {
        case 'ASCEND_CSV': {
            const table = parseDelimitedTable(rawText, { maxRows });
            return {
                format: 'ASCEND_CSV',
                label: IMPORT_FORMAT_LABELS.ASCEND_CSV,
                drafts: [],
                warnings: [],
                headers: table.headers,
                sampleRows: table.rows.slice(0, 5),
            };
        }
        case 'WEALTHSIMPLE_CSV': return parseWealthsimpleCsv(rawText, maxRows);
        case 'QUESTRADE_CSV': return parseQuestradeCsv(rawText, maxRows);
        case 'TD_CSV':
        case 'RBC_CSV':
        case 'BMO_CSV':
        case 'CIBC_CSV':
            return parseCanadianBankCsv(rawText, detectedFormat, maxRows);
        case 'IBKR_CSV': return parseIbkrCsv(rawText, maxRows);
        case 'SCHWAB_CSV':
        case 'FIDELITY_CSV':
        case 'VANGUARD_CSV':
            return parseUsBrokerCsv(rawText, detectedFormat, maxRows);
        case 'ZERODHA_CSV': return parseZerodhaCsv(rawText, maxRows);
        case 'INDIA_CAS_CSV': return parseIndiaCasCsv(rawText, options.amfiByIsin, maxRows);
        case 'GHOSTFOLIO_CSV': return parseGhostfolioCsv(rawText, maxRows);
        case 'PORTFOLIO_PERFORMANCE_CSV': return parsePortfolioPerformanceCsv(rawText, maxRows);
        case 'UNKNOWN_CSV':
        default: {
            const table = parseDelimitedTable(rawText, { maxRows: 10 });
            return {
                format: 'UNKNOWN_CSV',
                label: IMPORT_FORMAT_LABELS.UNKNOWN_CSV,
                drafts: [],
                warnings: [],
                headers: table.headers,
                sampleRows: table.rows.slice(0, 5),
            };
        }
    }
}
