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

function extractWealthsimpleDescription(
    description: string,
    amountAbs: number
): { symbol: string | null; quantity: number; price: number } {
    const clean = description.trim();

    // e.g. "XEQT - Bought 10.5 shares at $32.10" or "VFV.TO - Sold 2 shares"
    const tradeMatch = clean.match(
        /^([A-Z0-9._-]+)\s*[-–:]\s*(?:Bought|Sold|Reinvested|Purchased)\s+([\d.,]+)\s*(?:shares?|units?)?(?:\s*(?:at|@)\s*\$?([\d.,]+))?/i
    );
    if (tradeMatch) {
        const symbol = normalizeBrokerSymbol(tradeMatch[1]);
        const qty = Math.abs(parseLocalizedNumber(tradeMatch[2]));
        const rawPrice = tradeMatch[3] ? Math.abs(parseLocalizedNumber(tradeMatch[3])) : Number.NaN;
        const price = Number.isFinite(rawPrice) && rawPrice > 0
            ? rawPrice
            : qty > 0 && amountAbs > 0
              ? amountAbs / qty
              : 0;
        return { symbol: symbol || null, quantity: Number.isFinite(qty) ? qty : 0, price };
    }

    // e.g. "Dividend received for XEQT.TO" or "XEQT - Cash dividend distribution"
    const divPrefix = clean.match(/^([A-Z0-9._-]+)\s*[-–:]\s*(?:Cash dividend|Dividend|Distribution|Return of capital)/i);
    if (divPrefix) {
        return { symbol: normalizeBrokerSymbol(divPrefix[1]) || null, quantity: 1, price: amountAbs };
    }
    const divSuffix = clean.match(/(?:dividend|distribution|withholding tax|return of capital).*?\bfor\s+([A-Z0-9._-]{1,15})\b/i);
    if (divSuffix) {
        return { symbol: normalizeBrokerSymbol(divSuffix[1]) || null, quantity: 1, price: amountAbs };
    }

    // e.g. "Stock split for NVDA"
    const splitMatch = clean.match(/(?:split|consolidation).*?\b([A-Z0-9._-]{1,12})\b.*?(\d+(?:\.\d+)?)\s*(?::|for|to)\s*(\d+(?:\.\d+)?)/i);
    if (splitMatch) {
        const num = Number(splitMatch[2]);
        const den = Number(splitMatch[3]);
        return {
            symbol: normalizeBrokerSymbol(splitMatch[1]) || null,
            quantity: den > 0 ? num / den : num,
            price: 0,
        };
    }

    return { symbol: null, quantity: 1, price: amountAbs };
}

/**
 * Parses Wealthsimple monthly activity CSV exports (`date, transaction, description, amount, balance, currency`).
 */
export function parseWealthsimpleCsv(rawText: string, maxRows?: number): ParsedImportBundle {
    const table = parseDelimitedTable(rawText, { maxRows });
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(pickCell(row, ['date', 'transaction date', 'trade date']), 'AUTO');
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped row with missing or invalid date.' });
            return;
        }

        const rawAction = pickCell(row, ['transaction', 'activity type', 'type', 'action']);
        const description = pickCell(row, ['description', 'details', 'memo']);
        const currency = normalizeCurrency(pickCell(row, ['currency', 'curr']), 'CAD');
        const rawAmount = parseLocalizedNumber(pickCell(row, ['amount', 'net amount', 'value']));
        const amountAbs = Number.isFinite(rawAmount) ? Math.abs(rawAmount) : 0;

        if (!rawAction && !description) return;
        const combinedAction = `${rawAction} ${description}`.trim();

        let type = 'NEUTRAL';
        let dripAliasMapped = false;
        let isCashEntry = false;

        const txUpper = rawAction.toUpperCase();
        if (txUpper === 'DIV' || txUpper === 'DIVIDEND') {
            type = /RETURN OF CAPITAL|\bROC\b/i.test(description) ? 'RETURN_OF_CAPITAL' : 'DIVIDEND';
        } else if (txUpper === 'CONT' || txUpper === 'DEP' || txUpper === 'EFT' || txUpper === 'DEPOSIT') {
            type = 'DEPOSIT';
            isCashEntry = true;
        } else if (txUpper === 'WD' || txUpper === 'WITHDRAWAL') {
            type = 'WITHDRAWAL';
            isCashEntry = true;
        } else if (txUpper === 'NRT' || /WITHHOLD|NON[-\s]?RESIDENT TAX/i.test(combinedAction)) {
            type = 'TAX_WITHHELD';
            isCashEntry = true;
        } else if (txUpper === 'FX' || /FX|CONVERSION|EXCHANGE/i.test(rawAction)) {
            type = 'FX_CONVERSION';
            isCashEntry = true;
        } else if (txUpper === 'INT' || txUpper === 'INTEREST') {
            type = 'INTEREST';
            isCashEntry = true;
        } else if (txUpper === 'FEE') {
            type = 'ACCOUNT_FEE';
            isCashEntry = true;
        } else {
            const mapped = mapBrokerActionType(rawAction || description);
            type = mapped.type;
            dripAliasMapped = mapped.dripAliasMapped;
            isCashEntry = mapped.isCashHint;
            if (type === 'BUY' && /REINVEST|DRIP/i.test(description)) {
                type = 'DRIP';
                dripAliasMapped = true;
            }
        }

        const explicitSymbol = pickCell(row, ['symbol', 'ticker']);
        const explicitQty = parseLocalizedNumber(pickCell(row, ['quantity', 'qty', 'shares']));
        const explicitPrice = parseLocalizedNumber(pickCell(row, ['price', 'unit price']));
        const explicitFee = parseLocalizedNumber(pickCell(row, ['fee', 'commission']));

        const parsedDesc = extractWealthsimpleDescription(description, amountAbs);
        const symbol = explicitSymbol
            ? normalizeBrokerSymbol(explicitSymbol)
            : isCashEntry
              ? parsedDesc.symbol
              : parsedDesc.symbol;

        const isPureCash =
            ['DEPOSIT', 'WITHDRAWAL', 'FX_CONVERSION'].includes(type) ||
            (['INTEREST', 'ACCOUNT_FEE', 'TAX_WITHHELD'].includes(type) && !symbol);

        const quantity = isPureCash
            ? amountAbs
            : Number.isFinite(explicitQty) && explicitQty !== 0
              ? Math.abs(explicitQty)
              : parsedDesc.quantity;

        const price = isPureCash
            ? 1
            : Number.isFinite(explicitPrice) && explicitPrice >= 0
              ? Math.abs(explicitPrice)
              : parsedDesc.price;

        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Could not extract ticker symbol from "${description || rawAction}".` });
            return;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawAction || undefined,
            symbol: isPureCash ? null : symbol,
            quantity,
            price,
            fee: Number.isFinite(explicitFee) ? Math.abs(explicitFee) : 0,
            currency,
            platformHint: 'Wealthsimple',
            notes: description || null,
            isCashEntry: isPureCash,
            dripAliasMapped,
        });
    });

    return {
        format: 'WEALTHSIMPLE_CSV',
        label: IMPORT_FORMAT_LABELS.WEALTHSIMPLE_CSV,
        drafts,
        warnings,
        defaultPlatformSlug: 'wealthsimple',
    };
}
