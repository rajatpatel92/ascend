import { parseXlsxFirstSheet } from '../issuers/xlsx.ts';
import {
    IMPORT_FORMAT_LABELS,
    type ParsedActivityDraft,
    type ParsedImportBundle,
    type ParseWarning,
} from './types.ts';
import {
    matrixToRecords,
    normalizeBrokerSymbol,
    parseBrokerDate,
    parseDelimitedTable,
    parseLocalizedNumber,
    pickCell,
} from './utils.ts';

function parseZerodhaRows(
    rows: Record<string, string>[],
    format: 'ZERODHA_CSV' | 'ZERODHA_XLSX',
    initialWarnings: ParseWarning[]
): ParsedImportBundle {
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = [...initialWarnings];

    rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(
            pickCell(row, ['trade_date', 'trade date', 'order_execution_time', 'execution time', 'date']),
            'AUTO'
        );
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped row with invalid trade_date.' });
            return;
        }

        const rawSym = pickCell(row, ['symbol', 'tradingsymbol', 'scrip']);
        const exchange = pickCell(row, ['exchange', 'segment']).toUpperCase();
        const normalizedExchange = exchange.includes('BSE') ? 'BSE' : exchange.includes('NSE') ? 'NSE' : 'NSE';
        const symbol = normalizeBrokerSymbol(rawSym, { exchange: normalizedExchange });
        if (!symbol) {
            warnings.push({ row: rowNumber, message: 'Skipped row with missing symbol.' });
            return;
        }

        const tradeTypeRaw = pickCell(row, ['trade_type', 'trade type', 'type', 'buy/sell']).toUpperCase();
        const type = tradeTypeRaw === 'SELL' || tradeTypeRaw === 'S' ? 'SELL' : 'BUY';

        const qty = Math.abs(parseLocalizedNumber(pickCell(row, ['quantity', 'qty'])));
        const price = Math.abs(parseLocalizedNumber(pickCell(row, ['price', 'trade_price', 'avg_price'])));
        const fee = Math.abs(parseLocalizedNumber(pickCell(row, ['brokerage', 'charges', 'fee']))) || 0;

        if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
            warnings.push({ row: rowNumber, message: `Invalid qty/price for ${symbol}.` });
            return;
        }

        const tradeId = pickCell(row, ['trade_id', 'trade id', 'order_id', 'order id']);

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: tradeTypeRaw || undefined,
            symbol,
            quantity: qty,
            price,
            fee,
            currency: 'INR',
            externalRef: tradeId || null,
            platformHint: 'Zerodha',
            isCashEntry: false,
        });
    });

    return {
        format,
        label: IMPORT_FORMAT_LABELS[format],
        drafts,
        warnings,
        defaultPlatformSlug: 'zerodha',
    };
}

/**
 * Parses Zerodha Console Tradebook CSV exports.
 */
export function parseZerodhaCsv(rawText: string, maxRows?: number): ParsedImportBundle {
    const table = parseDelimitedTable(rawText, { maxRows });
    return parseZerodhaRows(
        table.rows,
        'ZERODHA_CSV',
        table.errors.map((e) => ({ row: e.row, message: e.message }))
    );
}

/**
 * Parses Zerodha Console Tradebook `.xlsx` exports using the hardened PKZIP reader (`src/lib/issuers/xlsx.ts`).
 */
export function parseZerodhaXlsx(buffer: Buffer | Uint8Array, maxRows?: number): ParsedImportBundle {
    const matrix = parseXlsxFirstSheet(buffer);
    const table = matrixToRecords(matrix, ['symbol', 'trade_date', 'trade_type'], maxRows);
    return parseZerodhaRows(table.rows, 'ZERODHA_XLSX', []);
}
