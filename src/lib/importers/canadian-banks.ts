import {
    IMPORT_FORMAT_LABELS,
    type ImportFormatId,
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

type CanadianBankFormat = 'TD_CSV' | 'RBC_CSV' | 'BMO_CSV' | 'CIBC_CSV';

const BANK_META: Record<CanadianBankFormat, { platform: string; slug: string }> = {
    TD_CSV: { platform: 'TD Direct Investing', slug: 'td-direct-investing' },
    RBC_CSV: { platform: 'RBC Direct Investing', slug: 'rbc-direct-investing' },
    BMO_CSV: { platform: 'BMO InvestorLine', slug: 'bmo-investorline' },
    CIBC_CSV: { platform: 'CIBC Investor’s Edge', slug: 'cibc-investors-edge' },
};

/**
 * Shared adapter for Canadian Big-4 bank CSV exports:
 * TD Direct Investing, RBC Direct Investing, BMO InvestorLine, and CIBC Investor's Edge.
 * Explicitly supports `ROC` / `Return of Capital` distributions and TSX `.TO` normalization.
 */
export function parseCanadianBankCsv(
    rawText: string,
    format: CanadianBankFormat,
    maxRows?: number
): ParsedImportBundle {
    const meta = BANK_META[format];
    // Big-4 CSVs often include 2-6 metadata preamble lines before the header row
    const table = parseDelimitedTable(rawText, {
        maxRows,
        skipHeaderPredicate: (line) => {
            const lower = line.toLowerCase();
            const commaCount = (line.match(/[,;\t]/g) || []).length;
            if (commaCount < 3) return true;
            if (/^account\s*#|^as of\s|^date range|^exported|^disclaimer/i.test(lower.trim())) return true;
            return false;
        },
    });

    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(
            pickCell(row, [
                'trade date',
                'transaction date',
                'date',
                'activity date',
                'settlement date',
            ]),
            'AUTO'
        );
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped row with missing or invalid date.' });
            return;
        }

        const rawAction = pickCell(row, [
            'action',
            'activity',
            'transaction',
            'transaction type',
            'type',
        ]);
        const description = pickCell(row, ['description', 'security description', 'details', 'name']);
        const rawSymbol = pickCell(row, ['symbol', 'ticker', 'security symbol', 'cusip/symbol']);
        const currency = normalizeCurrency(
            pickCell(row, ['currency', 'curr', 'ccy', 'settle currency']),
            'CAD'
        );
        const market = pickCell(row, ['market', 'exchange', 'mkt']).toUpperCase();

        const rawQty = parseLocalizedNumber(pickCell(row, ['quantity', 'qty', 'units', 'shares']));
        const rawPrice = parseLocalizedNumber(pickCell(row, ['price', 'unit price', 'avg price']));
        const rawComm = parseLocalizedNumber(pickCell(row, ['commission', 'comm', 'fee', 'fees', 'commissions']));
        const rawNet = parseLocalizedNumber(pickCell(row, ['net amount', 'amount', 'value', 'total amount', 'total']));

        const actionCandidate = /RETURN OF CAPITAL|\bROC\b|NON[-\s]?TAXABLE/i.test(`${rawAction} ${description}`)
            ? 'RETURN_OF_CAPITAL'
            : rawAction || description;

        const mapped = mapBrokerActionType(actionCandidate);
        const type = mapped.type;
        const symbol = rawSymbol
            ? normalizeBrokerSymbol(rawSymbol, {
                  exchange: market.includes('TSX') || market === 'CA' || market === 'CDN' ? 'TSX' : market,
                  defaultSuffix: currency === 'CAD' && market !== 'US' && market !== 'NYSE' && market !== 'NASDAQ' ? '.TO' : null,
              })
            : '';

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
        } else if (
            type === 'DIVIDEND' ||
            type === 'RETURN_OF_CAPITAL' ||
            type === 'PHANTOM_DIST' ||
            type === 'INTEREST' ||
            type === 'TAX_WITHHELD' ||
            type === 'ACCOUNT_FEE'
        ) {
            if (quantity === 0 || price === 0) {
                quantity = 1;
                price = netAbs > 0 ? netAbs : Math.max(price, 0);
            }
        } else if (type === 'BUY' || type === 'SELL' || type === 'DRIP') {
            if (price === 0 && quantity > 0 && netAbs > 0) {
                price = Math.max(0, netAbs - fee) / quantity;
            }
        }

        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Missing symbol for '${rawAction || description}'.` });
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
            accountNumberHint: pickCell(row, ['account', 'account #', 'account number']) || null,
            notes: description || null,
            isCashEntry: isPureCash,
            dripAliasMapped: mapped.dripAliasMapped,
        });
    });

    return {
        format: format as ImportFormatId,
        label: IMPORT_FORMAT_LABELS[format],
        drafts,
        warnings,
        defaultPlatformSlug: meta.slug,
    };
}
