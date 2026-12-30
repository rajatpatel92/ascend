import {
    IMPORT_FORMAT_LABELS,
    type CustomColumnMapping,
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
} from './utils.ts';

/**
 * Applies a user-defined `ImportTemplate` / `CustomColumnMapping` to any CSV/TSV file.
 */
export function parseCustomMappedCsv(
    rawText: string,
    mapping: CustomColumnMapping,
    maxRows?: number
): ParsedImportBundle {
    if (!mapping?.dateCol) {
        throw new Error('Custom column mapping requires a dateCol.');
    }

    const table = parseDelimitedTable(rawText, {
        delimiter: mapping.delimiter || 'AUTO',
        maxRows,
    });

    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));
    const dateFmt = mapping.dateFormat || 'AUTO';
    const numLoc = mapping.numberLocale || 'AUTO';

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(row[mapping.dateCol], dateFmt);
        if (!date) {
            warnings.push({ row: rowNumber, message: `Invalid or missing date in column "${mapping.dateCol}".` });
            return;
        }

        const rawType = (mapping.typeCol ? row[mapping.typeCol] : '') || mapping.defaultType || 'BUY';
        const mapped = mapBrokerActionType(rawType);
        const type = mapped.type;
        const symbol = mapping.symbolCol ? normalizeBrokerSymbol(row[mapping.symbolCol]) : '';
        const currency = normalizeCurrency(
            mapping.currencyCol ? row[mapping.currencyCol] : '',
            normalizeCurrency(mapping.defaultCurrency, 'USD')
        );

        const rawQty = mapping.qtyCol ? parseLocalizedNumber(row[mapping.qtyCol], numLoc) : Number.NaN;
        const rawPrice = mapping.priceCol ? parseLocalizedNumber(row[mapping.priceCol], numLoc) : Number.NaN;
        const rawTotal = mapping.totalAmountCol ? parseLocalizedNumber(row[mapping.totalAmountCol], numLoc) : Number.NaN;
        const rawFee = mapping.feeCol ? parseLocalizedNumber(row[mapping.feeCol], numLoc) : 0;
        const rawFx = mapping.fxRateCol ? parseLocalizedNumber(row[mapping.fxRateCol], numLoc) : Number.NaN;

        const isPureCash =
            ['DEPOSIT', 'WITHDRAWAL', 'FX_CONVERSION'].includes(type) ||
            (['INTEREST', 'ACCOUNT_FEE', 'TAX_WITHHELD'].includes(type) && !symbol);

        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Missing symbol for "${rawType}".` });
            return;
        }

        let quantity = Number.isFinite(rawQty) ? Math.abs(rawQty) : 0;
        let price = Number.isFinite(rawPrice) ? Math.abs(rawPrice) : 0;
        const totalAbs = Number.isFinite(rawTotal) ? Math.abs(rawTotal) : 0;
        const fee = Number.isFinite(rawFee) ? Math.abs(rawFee) : 0;

        if (isPureCash) {
            quantity = totalAbs > 0 ? totalAbs : quantity > 0 ? quantity * (price || 1) : 0;
            price = 1;
        } else if (quantity === 0 && price > 0 && totalAbs > 0) {
            quantity = totalAbs / price;
        } else if (price === 0 && quantity > 0 && totalAbs > 0) {
            price = Math.max(0, totalAbs - fee) / quantity;
        } else if (quantity === 0 && price === 0 && totalAbs > 0) {
            quantity = 1;
            price = totalAbs;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawType || undefined,
            symbol: isPureCash ? null : symbol,
            name: mapping.nameCol ? row[mapping.nameCol] || null : null,
            quantity,
            price,
            fee,
            currency,
            fxRateToAccount: Number.isFinite(rawFx) && rawFx > 0 ? rawFx : null,
            fxRateSource: Number.isFinite(rawFx) && rawFx > 0 ? 'BROKER' : 'AUTO',
            externalRef: mapping.externalRefCol ? row[mapping.externalRefCol] || null : null,
            notes: mapping.notesCol ? row[mapping.notesCol] || null : null,
            isCashEntry: isPureCash,
            dripAliasMapped: mapped.dripAliasMapped,
        });
    });

    return {
        format: 'CUSTOM_MAPPED',
        label: IMPORT_FORMAT_LABELS.CUSTOM_MAPPED,
        drafts,
        warnings,
        headers: table.headers,
    };
}
