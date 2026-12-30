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

function mapGhostfolioType(raw: string): { type: string; isCash: boolean } {
    const upper = String(raw || '').trim().toUpperCase();
    switch (upper) {
        case 'BUY': return { type: 'BUY', isCash: false };
        case 'SELL': return { type: 'SELL', isCash: false };
        case 'DIVIDEND': return { type: 'DIVIDEND', isCash: false };
        case 'INTEREST': return { type: 'INTEREST', isCash: true };
        case 'FEE': return { type: 'ACCOUNT_FEE', isCash: true };
        case 'LIABILITY': return { type: 'WITHDRAWAL', isCash: true };
        case 'DEPOSIT': return { type: 'DEPOSIT', isCash: true };
        case 'WITHDRAWAL': return { type: 'WITHDRAWAL', isCash: true };
        default: {
            const mapped = mapBrokerActionType(raw);
            return { type: mapped.type, isCash: mapped.isCashHint };
        }
    }
}

/**
 * Parses Ghostfolio JSON export (`{ activities: [...] }`).
 */
export function parseGhostfolioJson(rawText: string, maxRows?: number): ParsedImportBundle {
    const parsed = JSON.parse(rawText) as { activities?: unknown[] } | unknown[];
    const items = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray(parsed.activities)
          ? parsed.activities
          : [];

    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = [];
    const limit = maxRows ? Math.min(items.length, maxRows + 1) : items.length;

    for (let i = 0; i < limit; i++) {
        const entry = items[i] as Record<string, unknown> | null;
        if (!entry || typeof entry !== 'object') continue;
        const rowNumber = i + 1;

        const date = parseBrokerDate(entry.date as string, 'ISO');
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped Ghostfolio item with invalid date.' });
            continue;
        }
        const { type, isCash } = mapGhostfolioType(String(entry.type || ''));
        const currency = normalizeCurrency(String(entry.currency || ''), 'USD');
        const rawSym = typeof entry.symbol === 'string' ? entry.symbol : '';
        const symbol = normalizeBrokerSymbol(rawSym);
        const qty = Math.abs(Number(entry.quantity) || 0);
        const price = Math.abs(Number(entry.unitPrice) || 0);
        const fee = Math.abs(Number(entry.fee) || 0);

        const isPureCash = isCash && !symbol;
        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Skipped Ghostfolio ${type} without symbol.` });
            continue;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: String(entry.type || ''),
            symbol: isPureCash ? null : symbol,
            quantity: isPureCash ? qty * (price || 1) : qty,
            price: isPureCash ? 1 : price,
            fee,
            currency,
            platformHint: 'Ghostfolio',
            accountNumberHint: typeof entry.accountId === 'string' ? entry.accountId : null,
            notes: typeof entry.comment === 'string' ? entry.comment : null,
            isCashEntry: isPureCash,
        });
    }

    return {
        format: 'GHOSTFOLIO_JSON',
        label: IMPORT_FORMAT_LABELS.GHOSTFOLIO_JSON,
        drafts,
        warnings,
        defaultPlatformSlug: 'ghostfolio',
    };
}

/**
 * Parses Ghostfolio CSV export (`date, symbol, type, quantity, unitPrice, fee, currency, dataSource`).
 */
export function parseGhostfolioCsv(rawText: string, maxRows?: number): ParsedImportBundle {
    const table = parseDelimitedTable(rawText, { maxRows });
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(pickCell(row, ['date']), 'AUTO');
        if (!date) return;

        const rawType = pickCell(row, ['type', 'activity']);
        const { type, isCash } = mapGhostfolioType(rawType);
        const symbol = normalizeBrokerSymbol(pickCell(row, ['symbol', 'ticker']));
        const qty = Math.abs(parseLocalizedNumber(pickCell(row, ['quantity', 'qty'])));
        const price = Math.abs(parseLocalizedNumber(pickCell(row, ['unitprice', 'unit price', 'price'])));
        const fee = Math.abs(parseLocalizedNumber(pickCell(row, ['fee', 'fees']))) || 0;
        const currency = normalizeCurrency(pickCell(row, ['currency', 'curr']), 'USD');
        const isPureCash = isCash && !symbol;

        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Skipped Ghostfolio row missing symbol.` });
            return;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawType || undefined,
            symbol: isPureCash ? null : symbol,
            quantity: isPureCash ? (Number.isFinite(qty) ? qty : 1) * (Number.isFinite(price) && price > 0 ? price : 1) : (Number.isFinite(qty) ? qty : 0),
            price: isPureCash ? 1 : (Number.isFinite(price) ? price : 0),
            fee,
            currency,
            platformHint: 'Ghostfolio',
            notes: pickCell(row, ['comment', 'note', 'notes']) || null,
            isCashEntry: isPureCash,
        });
    });

    return {
        format: 'GHOSTFOLIO_CSV',
        label: IMPORT_FORMAT_LABELS.GHOSTFOLIO_CSV,
        drafts,
        warnings,
        defaultPlatformSlug: 'ghostfolio',
    };
}

/**
 * Parses Portfolio Performance CSV exports (supports `;` delimiters and European `1.234,56` decimals).
 */
export function parsePortfolioPerformanceCsv(rawText: string, maxRows?: number): ParsedImportBundle {
    const table = parseDelimitedTable(rawText, { maxRows });
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));

    // Infer European decimal locale when delimiter is semicolon
    const isLikelyEu = rawText.includes(';') && /\d+,\d{2}/.test(rawText);
    const locale: 'AUTO' | 'EU' = isLikelyEu ? 'EU' : 'AUTO';

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(pickCell(row, ['date', 'datum']), 'AUTO');
        if (!date) return;

        const rawType = pickCell(row, ['type', 'typ']);
        const mapped = mapBrokerActionType(rawType);
        const type = mapped.type;
        const symbol = normalizeBrokerSymbol(pickCell(row, ['ticker symbol', 'ticker', 'symbol']));
        const name = pickCell(row, ['security name', 'wertpapiername', 'name']);
        const currency = normalizeCurrency(
            pickCell(row, ['transaction currency', 'currency', 'währung']),
            'EUR'
        );

        const rawShares = parseLocalizedNumber(pickCell(row, ['shares', 'stück', 'quantity']), locale);
        const rawValue = parseLocalizedNumber(pickCell(row, ['value', 'wert', 'amount']), locale);
        const rawFees = parseLocalizedNumber(pickCell(row, ['fees', 'gebühren', 'fee']), locale);
        const rawTaxes = parseLocalizedNumber(pickCell(row, ['taxes', 'steuern', 'tax']), locale);
        const rawFx = parseLocalizedNumber(pickCell(row, ['exchange rate', 'wechselkurs']), locale);

        const sharesAbs = Number.isFinite(rawShares) ? Math.abs(rawShares) : 0;
        const valueAbs = Number.isFinite(rawValue) ? Math.abs(rawValue) : 0;
        const feeTotal =
            (Number.isFinite(rawFees) ? Math.abs(rawFees) : 0) +
            (Number.isFinite(rawTaxes) ? Math.abs(rawTaxes) : 0);

        const isPureCash =
            ['DEPOSIT', 'WITHDRAWAL', 'FX_CONVERSION'].includes(type) ||
            (['INTEREST', 'ACCOUNT_FEE', 'TAX_WITHHELD'].includes(type) && !symbol);

        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: `Skipped Portfolio Performance row missing ticker symbol (${name || rawType}).` });
            return;
        }

        let quantity = isPureCash ? valueAbs : sharesAbs;
        let price = isPureCash ? 1 : 0;
        if (!isPureCash) {
            if (type === 'DIVIDEND' || type === 'RETURN_OF_CAPITAL') {
                quantity = 1;
                price = valueAbs > 0 ? valueAbs : 0;
            } else if (sharesAbs > 0 && valueAbs > 0) {
                price = type === 'BUY' ? Math.max(0, valueAbs - feeTotal) / sharesAbs : (valueAbs + feeTotal) / sharesAbs;
            }
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawType || undefined,
            symbol: isPureCash ? null : symbol,
            name: name || null,
            quantity,
            price,
            fee: feeTotal,
            currency,
            fxRateToAccount: Number.isFinite(rawFx) && rawFx > 0 ? rawFx : null,
            fxRateSource: Number.isFinite(rawFx) && rawFx > 0 ? 'BROKER' : 'AUTO',
            accountNameHint: pickCell(row, ['cash account', 'securities account', 'depot', 'konto']) || null,
            platformHint: 'Portfolio Performance',
            notes: pickCell(row, ['note', 'notiz']) || null,
            isCashEntry: isPureCash,
            dripAliasMapped: mapped.dripAliasMapped,
        });
    });

    return {
        format: 'PORTFOLIO_PERFORMANCE_CSV',
        label: IMPORT_FORMAT_LABELS.PORTFOLIO_PERFORMANCE_CSV,
        drafts,
        warnings,
        defaultPlatformSlug: 'portfolio-performance',
    };
}
