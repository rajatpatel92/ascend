import {
    IMPORT_FORMAT_LABELS,
    type ParsedActivityDraft,
    type ParsedImportBundle,
    type ParseWarning,
} from './types.ts';
import {
    mapBrokerActionType,
    normalizeBrokerSymbol,
    normalizeCurrency,
    parseBrokerDate,
    parseDelimitedTable,
    parseLocalizedNumber,
    pickCell,
} from './utils.ts';

type UsBrokerFormat = 'SCHWAB_CSV' | 'FIDELITY_CSV' | 'VANGUARD_CSV';

const US_BROKER_META: Record<UsBrokerFormat, { platform: string; slug: string }> = {
    SCHWAB_CSV: { platform: 'Charles Schwab', slug: 'charles-schwab' },
    FIDELITY_CSV: { platform: 'Fidelity', slug: 'fidelity' },
    VANGUARD_CSV: { platform: 'Vanguard', slug: 'vanguard' },
};

function cleanUsSymbol(raw: string): string {
    const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');
    if (!cleaned || /^--+$/.test(cleaned) || cleaned === 'CASH') return '';
    // Ignore bare 9-char CUSIPs without mapping
    return normalizeBrokerSymbol(cleaned);
}

/**
 * Native CSV adapter for Charles Schwab, Fidelity, and Vanguard US brokerage exports.
 * Handles `$1,234.56` currency stripping, parenthesized negatives, reinvestment pairs, and pure cash rows.
 */
export function parseUsBrokerCsv(
    rawText: string,
    format: UsBrokerFormat,
    maxRows?: number
): ParsedImportBundle {
    const meta = US_BROKER_META[format];
    const table = parseDelimitedTable(rawText, {
        maxRows,
        skipHeaderPredicate: (line) => {
            const lower = line.toLowerCase();
            const commaCount = (line.match(/[,;\t]/g) || []).length;
            if (commaCount < 3) return true;
            if (lower.startsWith('transactions for account') || lower.startsWith('account number,')) return true;
            return false;
        },
    });

    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const rawDate = pickCell(row, ['run date', 'trade date', 'date', 'settlement date']).split(/\s+as of\s+/i)[0];
        const date = parseBrokerDate(rawDate, 'MDY');
        if (!date) {
            // Skip footer disclaimer rows silently
            return;
        }

        const rawAction = pickCell(row, ['action', 'transaction type', 'type']);
        const description = pickCell(row, ['description', 'investment name', 'security description']);
        const rawSymbol = pickCell(row, ['symbol', 'ticker']);
        const currency = normalizeCurrency(pickCell(row, ['currency', 'curr']), 'USD');
        const accountHint = pickCell(row, ['account number', 'account', 'account name']);

        const rawQty = parseLocalizedNumber(pickCell(row, ['quantity', 'shares', 'qty']));
        const rawPrice = parseLocalizedNumber(pickCell(row, ['price', 'share price']));
        const rawFee = parseLocalizedNumber(pickCell(row, ['fees & comm', 'commission', 'fees', 'commissions & fees', 'transaction fee']));
        const rawAmount = parseLocalizedNumber(pickCell(row, ['amount', 'net amount', 'principal amount']));

        if (!rawAction && !description) return;
        const mapped = mapBrokerActionType(
            /REINVEST/i.test(`${rawAction} ${description}`) ? 'DRIP' : rawAction || description
        );
        const type = mapped.type;
        const symbol = cleanUsSymbol(rawSymbol);
        const amountAbs = Number.isFinite(rawAmount) ? Math.abs(rawAmount) : 0;
        const fee = Number.isFinite(rawFee) ? Math.abs(rawFee) : 0;

        const isPureCash =
            ['DEPOSIT', 'WITHDRAWAL', 'FX_CONVERSION'].includes(type) ||
            (['INTEREST', 'ACCOUNT_FEE', 'TAX_WITHHELD'].includes(type) && !symbol);

        let quantity = Number.isFinite(rawQty) ? Math.abs(rawQty) : 0;
        let price = Number.isFinite(rawPrice) ? Math.abs(rawPrice) : 0;

        if (isPureCash) {
            quantity = amountAbs > 0 ? amountAbs : quantity;
            price = 1;
        } else if (type === 'DIVIDEND' || type === 'RETURN_OF_CAPITAL' || type === 'TAX_WITHHELD' || type === 'ACCOUNT_FEE' || type === 'INTEREST') {
            if (quantity === 0 || price === 0) {
                quantity = 1;
                price = amountAbs > 0 ? amountAbs : Math.max(price, 0);
            }
        } else if ((type === 'BUY' || type === 'SELL' || type === 'DRIP') && price === 0 && quantity > 0 && amountAbs > 0) {
            price = Math.max(0, amountAbs - fee) / quantity;
        }

        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Skipped row without ticker symbol: '${rawAction || description}'.` });
            return;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawAction || undefined,
            symbol: isPureCash ? null : symbol,
            name: description || null,
            quantity,
            price,
            fee,
            currency,
            platformHint: meta.platform,
            accountNumberHint: accountHint || null,
            notes: description || null,
            isCashEntry: isPureCash,
            dripAliasMapped: mapped.dripAliasMapped,
        });
    });

    return {
        format,
        label: IMPORT_FORMAT_LABELS[format],
        drafts,
        warnings,
        defaultPlatformSlug: meta.slug,
    };
}
