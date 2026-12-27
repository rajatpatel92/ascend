import { parseXlsxFirstSheet } from '../issuers/xlsx.ts';
import {
    IMPORT_FORMAT_LABELS,
    type ParsedActivityDraft,
    type ParsedImportBundle,
    type ParseWarning,
} from './types.ts';
import {
    mapBrokerActionType,
    matrixToRecords,
    normalizeBrokerSymbol,
    normalizeCurrency,
    parseBrokerDate,
    parseDelimitedTable,
    parseLocalizedNumber,
    pickCell,
} from './utils.ts';

function normalizeQuestradeSymbol(rawSym: string, description: string, currency: string): string {
    const clean = rawSym.trim().toUpperCase();
    if (!clean || clean.startsWith('CUSIP')) return '';
    // Questrade uses `.TO` / `.VN` / `.CN` / `.NE` or plain US tickers
    let sym = normalizeBrokerSymbol(clean);
    if (sym.endsWith('.VN')) sym = `${sym.slice(0, -3)}.V`;
    // Keep existing exchange suffix; if CAD TSX ETF/stock has no suffix and description mentions TSX, append .TO
    if (!sym.includes('.') && currency === 'CAD' && /\bTSX\b|\bTORONTO\b|\bISHARES\b|\bVANGUARD\b|\bBMO\b/i.test(description)) {
        sym = `${sym}.TO`;
    }
    return sym;
}

function parseQuestradeRows(
    rows: Record<string, string>[],
    format: 'QUESTRADE_CSV' | 'QUESTRADE_XLSX',
    initialWarnings: ParseWarning[]
): ParsedImportBundle {
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = [...initialWarnings];

    rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(
            pickCell(row, ['transaction date', 'settlement date', 'date']),
            'AUTO'
        );
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped row with missing or invalid Transaction Date.' });
            return;
        }

        const rawAction = pickCell(row, ['action', 'activity type', 'type']);
        const description = pickCell(row, ['description', 'details']);
        const rawSymbol = pickCell(row, ['symbol', 'ticker']);
        const currency = normalizeCurrency(pickCell(row, ['currency', 'curr']), 'CAD');
        const accountNum = pickCell(row, ['account #', 'account number', 'account']);
        const accountTypeHint = pickCell(row, ['account type']);

        const rawQty = parseLocalizedNumber(pickCell(row, ['quantity', 'qty']));
        const rawPrice = parseLocalizedNumber(pickCell(row, ['price']));
        const rawComm = parseLocalizedNumber(pickCell(row, ['commission', 'fee']));
        const rawNet = parseLocalizedNumber(pickCell(row, ['net amount', 'amount']));

        let actionLabel = rawAction;
        if (rawAction.toUpperCase() === 'DIV' && /RETURN OF CAPITAL|\bROC\b/i.test(description)) {
            actionLabel = 'RETURN_OF_CAPITAL';
        } else if (rawAction.toUpperCase() === 'CON') {
            actionLabel = 'DEPOSIT';
        } else if (rawAction.toUpperCase() === 'WDR') {
            actionLabel = 'WITHDRAWAL';
        } else if (rawAction.toUpperCase() === 'FXT') {
            actionLabel = 'FX_CONVERSION';
        } else if (rawAction.toUpperCase() === 'FCH') {
            actionLabel = 'ACCOUNT_FEE';
        }

        const mapped = mapBrokerActionType(actionLabel || description);
        const type = mapped.type;
        const symbol = rawSymbol ? normalizeQuestradeSymbol(rawSymbol, description, currency) : '';
        const isPureCash =
            ['DEPOSIT', 'WITHDRAWAL', 'FX_CONVERSION'].includes(type) ||
            (['INTEREST', 'ACCOUNT_FEE', 'TAX_WITHHELD'].includes(type) && !symbol);

        const netAbs = Number.isFinite(rawNet) ? Math.abs(rawNet) : 0;
        const fee = Number.isFinite(rawComm) ? Math.abs(rawComm) : 0;

        let quantity = Number.isFinite(rawQty) ? Math.abs(rawQty) : 0;
        let price = Number.isFinite(rawPrice) ? Math.abs(rawPrice) : 0;

        if (isPureCash) {
            quantity = netAbs > 0 ? netAbs : quantity;
            price = 1;
        } else if (type === 'DIVIDEND' || type === 'RETURN_OF_CAPITAL' || type === 'INTEREST' || type === 'TAX_WITHHELD' || type === 'ACCOUNT_FEE') {
            if (quantity === 0 || price === 0) {
                quantity = 1;
                price = netAbs > 0 ? netAbs : Math.max(price, 0);
            }
        } else if (type === 'BUY' || type === 'SELL' || type === 'DRIP') {
            if (quantity === 0 && price > 0 && netAbs > 0) {
                quantity = netAbs / price;
            } else if (price === 0 && quantity > 0 && netAbs > 0) {
                price = Math.max(0, netAbs - fee) / quantity;
            }
        }

        if (!isPureCash && !symbol) {
            if (type === 'DEPOSIT' || type === 'WITHDRAWAL' || type === 'INTEREST' || type === 'ACCOUNT_FEE') {
                // Allowed pure cash row
            } else {
                warnings.push({ row: rowNumber, message: `Missing symbol for '${rawAction || description}'.` });
                return;
            }
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawAction || undefined,
            symbol: isPureCash || !symbol ? null : symbol,
            quantity,
            price,
            fee,
            currency,
            platformHint: 'Questrade',
            accountNumberHint: accountNum || null,
            accountTypeHint: accountTypeHint || null,
            notes: description || null,
            isCashEntry: isPureCash || !symbol,
            dripAliasMapped: mapped.dripAliasMapped,
        });
    });

    return {
        format,
        label: IMPORT_FORMAT_LABELS[format],
        drafts,
        warnings,
        defaultPlatformSlug: 'questrade',
    };
}

/**
 * Parses Questrade Account Activity CSV exports.
 */
export function parseQuestradeCsv(rawText: string, maxRows?: number): ParsedImportBundle {
    const table = parseDelimitedTable(rawText, { maxRows });
    return parseQuestradeRows(
        table.rows,
        'QUESTRADE_CSV',
        table.errors.map((e) => ({ row: e.row, message: e.message }))
    );
}

/**
 * Parses Questrade Account Activity `.xlsx` exports using the hardened PKZIP reader (`src/lib/issuers/xlsx.ts`).
 */
export function parseQuestradeXlsx(buffer: Buffer | Uint8Array, maxRows?: number): ParsedImportBundle {
    const matrix = parseXlsxFirstSheet(buffer);
    const table = matrixToRecords(matrix, ['transaction date', 'action', 'symbol'], maxRows);
    return parseQuestradeRows(table.rows, 'QUESTRADE_XLSX', []);
}
