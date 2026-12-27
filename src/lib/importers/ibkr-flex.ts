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

function decodeXmlAttrEntities(raw: string): string {
    return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, ent: string) => {
        switch (ent) {
            case 'amp': return '&';
            case 'lt': return '<';
            case 'gt': return '>';
            case 'quot': return '"';
            case 'apos': return "'";
            default: {
                const cp = ent.startsWith('#x') ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
                return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
            }
        }
    });
}

function parseXmlAttributes(attrString: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    const re = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(attrString)) !== null) {
        attrs[m[1]] = decodeXmlAttrEntities(m[2] ?? m[3] ?? '');
    }
    return attrs;
}

function mapIbkrSymbol(rawSym: string, listingExchange: string, currency: string): string {
    const clean = rawSym.trim().toUpperCase().replace(/\s+/g, '.');
    if (!clean) return '';
    const ex = listingExchange.trim().toUpperCase();
    if ((ex === 'TSE' || ex === 'TSX') && !clean.includes('.')) return `${clean}.TO`;
    if (ex === 'VENTURE' && !clean.includes('.')) return `${clean}.V`;
    if (ex === 'NSE' && !clean.includes('.')) return `${clean}.NS`;
    if (ex === 'BSE' && !clean.includes('.')) return `${clean}.BO`;
    if (ex === 'LSE' && !clean.includes('.')) return `${clean}.L`;
    if (currency === 'CAD' && (ex === 'SMART' || !ex) && !clean.includes('.') && /^[A-Z]{2,5}$/.test(clean)) {
        // Keep bare when exchange is SMART/unknown to avoid false .TO suffix on USD tickers
        return clean;
    }
    return normalizeBrokerSymbol(clean);
}

/**
 * Strictly parses Interactive Brokers Flex Query XML (`<FlexQueryResponse>` / `<FlexStatements>`).
 * Security: REJECTS any XML containing `<!DOCTYPE` or `<!ENTITY` declarations to prevent XXE / Billion Laughs attacks.
 */
export function parseIbkrFlexXml(rawXml: string): ParsedImportBundle {
    if (/<!DOCTYPE\b|<!ENTITY\b/i.test(rawXml)) {
        throw new Error('Rejected XML payload: DOCTYPE and ENTITY declarations are forbidden for security.');
    }
    if (!/<FlexQueryResponse\b|<FlexStatements\b/i.test(rawXml)) {
        throw new Error('Invalid IBKR Flex XML: missing <FlexQueryResponse> or <FlexStatements> root element.');
    }

    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = [];
    let rowNumber = 0;

    // 1. Parse <Trade ... /> elements
    const tradeRe = /<Trade\b([^>]*)\/?>/gi;
    let match: RegExpExecArray | null;
    while ((match = tradeRe.exec(rawXml)) !== null) {
        const attrs = parseXmlAttributes(match[1]);
        rowNumber += 1;

        const assetCategory = (attrs.assetCategory || 'STK').toUpperCase();
        if (assetCategory === 'CASH') {
            // FX spot trade inside IBKR Trades
            const date = parseBrokerDate(attrs.tradeDate || attrs.dateTime, 'AUTO');
            const pair = (attrs.symbol || '').toUpperCase();
            const pairMatch = pair.match(/^([A-Z]{3})\.([A-Z]{3})$/);
            if (date && pairMatch) {
                const qty = Number(attrs.quantity || 0);
                const price = Number(attrs.tradePrice || 0);
                const comm = Math.abs(Number(attrs.ibCommission || 0));
                if (qty !== 0 && price > 0) {
                    const baseCur = pairMatch[1];
                    const quoteCur = pairMatch[2];
                    const isSellBase = qty < 0;
                    const baseAbs = Math.abs(qty);
                    const quoteAbs = baseAbs * price;
                    drafts.push({
                        rowNumber,
                        date,
                        type: 'FX_CONVERSION',
                        symbol: null,
                        quantity: isSellBase ? baseAbs : quoteAbs,
                        price: 1,
                        fee: comm,
                        currency: isSellBase ? baseCur : quoteCur,
                        externalRef: attrs.tradeID || attrs.ibExecID || null,
                        platformHint: 'Interactive Brokers',
                        accountNumberHint: attrs.accountId || null,
                        meta: {
                            toCurrency: isSellBase ? quoteCur : baseCur,
                            toAmount: isSellBase ? quoteAbs : baseAbs,
                            fxPair: pair,
                            fxPrice: price,
                        },
                        isCashEntry: true,
                    });
                }
            }
            continue;
        }

        const date = parseBrokerDate(attrs.tradeDate || attrs.dateTime, 'AUTO');
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped IBKR <Trade> with invalid tradeDate.' });
            continue;
        }

        const currency = normalizeCurrency(attrs.currency, 'USD');
        const symbol = mapIbkrSymbol(attrs.symbol || '', attrs.listingExchange || '', currency);
        if (!symbol) {
            warnings.push({ row: rowNumber, message: 'Skipped IBKR <Trade> with empty symbol.' });
            continue;
        }

        const rawQty = parseLocalizedNumber(attrs.quantity);
        const rawPrice = parseLocalizedNumber(attrs.tradePrice || attrs.price);
        const rawComm = parseLocalizedNumber(attrs.ibCommission || attrs.commission);
        const buySell = (attrs.buySell || '').toUpperCase();
        const type = buySell === 'SELL' || rawQty < 0 ? 'SELL' : 'BUY';

        const fxRateRaw = parseLocalizedNumber(attrs.fxRateToBase);
        const fxRateToBase = Number.isFinite(fxRateRaw) && fxRateRaw > 0 ? fxRateRaw : null;

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: buySell || undefined,
            symbol,
            name: attrs.description || null,
            quantity: Number.isFinite(rawQty) ? Math.abs(rawQty) : 0,
            price: Number.isFinite(rawPrice) ? Math.abs(rawPrice) : 0,
            fee: Number.isFinite(rawComm) ? Math.abs(rawComm) : 0,
            currency,
            fxRateToAccount: fxRateToBase,
            fxRateToUsd: currency === 'USD' ? 1 : null,
            fxRateSource: fxRateToBase ? 'BROKER' : 'AUTO',
            externalRef: attrs.tradeID || attrs.ibExecID || null,
            platformHint: 'Interactive Brokers',
            accountNumberHint: attrs.accountId || null,
            notes: attrs.description || null,
            isCashEntry: false,
        });
    }

    // 2. Parse <CashTransaction ... /> elements
    const cashRe = /<CashTransaction\b([^>]*)\/?>/gi;
    while ((match = cashRe.exec(rawXml)) !== null) {
        const attrs = parseXmlAttributes(match[1]);
        rowNumber += 1;

        const date = parseBrokerDate(attrs.dateTime || attrs.settleDate || attrs.reportDate, 'AUTO');
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped IBKR <CashTransaction> with invalid date.' });
            continue;
        }

        const rawType = (attrs.type || '').trim();
        const rawTypeLower = rawType.toLowerCase();
        const description = attrs.description || '';
        const currency = normalizeCurrency(attrs.currency, 'USD');
        const symbol = attrs.symbol ? mapIbkrSymbol(attrs.symbol, attrs.listingExchange || '', currency) : '';
        const rawAmount = parseLocalizedNumber(attrs.amount);
        const amountAbs = Number.isFinite(rawAmount) ? Math.abs(rawAmount) : 0;
        const fxRateRaw = parseLocalizedNumber(attrs.fxRateToBase);
        const fxRateToBase = Number.isFinite(fxRateRaw) && fxRateRaw > 0 ? fxRateRaw : null;

        let type = 'NEUTRAL';
        let isPureCash = false;

        if (rawTypeLower.includes('withholding tax')) {
            type = 'TAX_WITHHELD';
            isPureCash = !symbol;
        } else if (rawTypeLower.includes('dividend') || rawTypeLower.includes('payment in lieu')) {
            type = /return of capital|\broc\b/i.test(description) ? 'RETURN_OF_CAPITAL' : 'DIVIDEND';
        } else if (rawTypeLower.includes('deposit') || rawTypeLower.includes('withdrawal')) {
            type = rawAmount < 0 ? 'WITHDRAWAL' : 'DEPOSIT';
            isPureCash = true;
        } else if (rawTypeLower.includes('interest')) {
            type = 'INTEREST';
            isPureCash = !symbol;
        } else if (rawTypeLower.includes('fee') || rawTypeLower.includes('commission')) {
            type = 'ACCOUNT_FEE';
            isPureCash = !symbol;
        } else {
            const mapped = mapBrokerActionType(`${rawType} ${description}`);
            type = mapped.type;
            isPureCash = mapped.isCashHint && !symbol;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: rawType || undefined,
            symbol: isPureCash || !symbol ? null : symbol,
            quantity: isPureCash ? amountAbs : 1,
            price: isPureCash ? 1 : amountAbs,
            fee: 0,
            currency,
            fxRateToAccount: fxRateToBase,
            fxRateToUsd: currency === 'USD' ? 1 : null,
            fxRateSource: fxRateToBase ? 'BROKER' : 'AUTO',
            externalRef: attrs.transactionID || attrs.actionID || null,
            platformHint: 'Interactive Brokers',
            accountNumberHint: attrs.accountId || null,
            notes: description || null,
            isCashEntry: isPureCash || !symbol,
        });
    }

    // 3. Parse <CorporateAction ... /> elements (FS = Forward/Reverse Split)
    const corpRe = /<CorporateAction\b([^>]*)\/?>/gi;
    while ((match = corpRe.exec(rawXml)) !== null) {
        const attrs = parseXmlAttributes(match[1]);
        const actionType = (attrs.type || '').toUpperCase();
        const desc = attrs.description || '';
        if (actionType !== 'FS' && actionType !== 'RS' && !/SPLIT/i.test(desc)) continue;

        rowNumber += 1;
        const date = parseBrokerDate(attrs.dateTime || attrs.reportDate, 'AUTO');
        if (!date) continue;

        const currency = normalizeCurrency(attrs.currency, 'USD');
        const symbol = mapIbkrSymbol(attrs.symbol || '', attrs.listingExchange || '', currency);
        if (!symbol) continue;

        let ratio = Number.NaN;
        const ratioMatch = desc.match(/SPLIT\s+(\d+(?:\.\d+)?)\s*(?:FOR|:|TO)\s*(\d+(?:\.\d+)?)/i);
        if (ratioMatch) {
            const num = Number(ratioMatch[1]);
            const den = Number(ratioMatch[2]);
            if (den > 0) ratio = num / den;
        }
        if (!Number.isFinite(ratio) || ratio <= 0) {
            warnings.push({ row: rowNumber, message: `Could not parse split ratio from "${desc}".` });
            continue;
        }

        drafts.push({
            rowNumber,
            date,
            type: 'STOCK_SPLIT',
            originalType: actionType || 'SPLIT',
            symbol,
            quantity: ratio,
            price: 0,
            fee: 0,
            currency,
            externalRef: attrs.actionID || attrs.transactionID || null,
            platformHint: 'Interactive Brokers',
            accountNumberHint: attrs.accountId || null,
            notes: desc || null,
            isCashEntry: false,
        });
    }

    return {
        format: 'IBKR_FLEX_XML',
        label: IMPORT_FORMAT_LABELS.IBKR_FLEX_XML,
        drafts,
        warnings,
        defaultPlatformSlug: 'interactive-brokers',
    };
}

/**
 * Parses Interactive Brokers Activity CSV exports (Trades section or flat Flex CSV exports).
 */
export function parseIbkrCsv(rawText: string, maxRows?: number): ParsedImportBundle {
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = [];

    // Detect multi-section IBKR Activity Statement (`Trades,Header,...`)
    if (/^Trades,Header,/m.test(rawText)) {
        const lines = rawText.replace(/^\uFEFF/, '').split(/\r?\n/);
        let tradeHeaders: string[] = [];
        let rowNumber = 0;

        for (const line of lines) {
            if (!line.trim()) continue;
            // Simple RFC4180 CSV line splitter for section rows
            const cols: string[] = [];
            let cur = '';
            let inQuotes = false;
            for (let i = 0; i < line.length; i++) {
                const ch = line[i];
                if (ch === '"') {
                    if (inQuotes && line[i + 1] === '"') {
                        cur += '"';
                        i += 1;
                    } else {
                        inQuotes = !inQuotes;
                    }
                } else if (ch === ',' && !inQuotes) {
                    cols.push(cur.trim());
                    cur = '';
                } else {
                    cur += ch;
                }
            }
            cols.push(cur.trim());

            const section = cols[0];
            const kind = cols[1];
            if (section === 'Trades' && kind === 'Header') {
                tradeHeaders = cols;
                continue;
            }
            if (section === 'Trades' && kind === 'Data' && cols[2] === 'Order' && tradeHeaders.length > 0) {
                rowNumber += 1;
                if (maxRows && rowNumber > maxRows) break;
                const row: Record<string, string> = {};
                tradeHeaders.forEach((h, idx) => {
                    row[h] = cols[idx] || '';
                });
                const assetCat = pickCell(row, ['Asset Category']).toUpperCase();
                if (assetCat === 'FOREX') continue;
                const date = parseBrokerDate(pickCell(row, ['Date/Time', 'TradeDate', 'Date']), 'AUTO');
                const symbol = normalizeBrokerSymbol(pickCell(row, ['Symbol']));
                const rawQty = parseLocalizedNumber(pickCell(row, ['Quantity']));
                const rawPrice = parseLocalizedNumber(pickCell(row, ['T. Price', 'TradePrice', 'Price']));
                const rawComm = parseLocalizedNumber(pickCell(row, ['Comm/Fee', 'IBCommission', 'Commission']));
                const currency = normalizeCurrency(pickCell(row, ['Currency']), 'USD');
                if (!date || !symbol || !Number.isFinite(rawQty)) continue;

                drafts.push({
                    rowNumber,
                    date,
                    type: rawQty < 0 ? 'SELL' : 'BUY',
                    symbol,
                    quantity: Math.abs(rawQty),
                    price: Number.isFinite(rawPrice) ? Math.abs(rawPrice) : 0,
                    fee: Number.isFinite(rawComm) ? Math.abs(rawComm) : 0,
                    currency,
                    platformHint: 'Interactive Brokers',
                    isCashEntry: false,
                });
            }
        }

        return {
            format: 'IBKR_CSV',
            label: IMPORT_FORMAT_LABELS.IBKR_CSV,
            drafts,
            warnings,
            defaultPlatformSlug: 'interactive-brokers',
        };
    }

    // Flat IBKR Flex CSV table
    const table = parseDelimitedTable(rawText, { maxRows });
    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(
            pickCell(row, ['TradeDate', 'Date/Time', 'DateTime', 'SettleDate', 'Date']),
            'AUTO'
        );
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped row with invalid date.' });
            return;
        }
        const rawAction = pickCell(row, ['Buy/Sell', 'BuySell', 'Type', 'Action']);
        const currency = normalizeCurrency(pickCell(row, ['CurrencyPrimary', 'Currency']), 'USD');
        const symbol = mapIbkrSymbol(
            pickCell(row, ['Symbol']),
            pickCell(row, ['ListingExchange', 'Exchange']),
            currency
        );
        const rawQty = parseLocalizedNumber(pickCell(row, ['Quantity', 'Qty']));
        const rawPrice = parseLocalizedNumber(pickCell(row, ['TradePrice', 'T. Price', 'Price', 'Amount']));
        const rawComm = parseLocalizedNumber(pickCell(row, ['IBCommission', 'Comm/Fee', 'Commission']));
        const fxRaw = parseLocalizedNumber(pickCell(row, ['FXRateToBase']));

        const mapped = mapBrokerActionType(rawAction || (rawQty < 0 ? 'SELL' : 'BUY'));
        const isPureCash = !symbol && mapped.isCashHint;
        if (!isPureCash && !symbol) {
            warnings.push({ row: rowNumber, message: 'Skipped row with missing symbol.' });
            return;
        }

        drafts.push({
            rowNumber,
            date,
            type: mapped.type,
            originalType: rawAction || undefined,
            symbol: isPureCash ? null : symbol,
            quantity: isPureCash ? Math.abs(rawPrice || rawQty || 0) : Math.abs(rawQty || 1),
            price: isPureCash ? 1 : Math.abs(rawPrice || 0),
            fee: Number.isFinite(rawComm) ? Math.abs(rawComm) : 0,
            currency,
            fxRateToAccount: Number.isFinite(fxRaw) && fxRaw > 0 ? fxRaw : null,
            fxRateToUsd: currency === 'USD' ? 1 : null,
            fxRateSource: Number.isFinite(fxRaw) && fxRaw > 0 ? 'BROKER' : 'AUTO',
            externalRef: pickCell(row, ['TradeID', 'IBExecID', 'TransactionID']) || null,
            platformHint: 'Interactive Brokers',
            accountNumberHint: pickCell(row, ['ClientAccountID', 'AccountId', 'Account']) || null,
            isCashEntry: isPureCash,
            dripAliasMapped: mapped.dripAliasMapped,
        });
    });

    return {
        format: 'IBKR_CSV',
        label: IMPORT_FORMAT_LABELS.IBKR_CSV,
        drafts,
        warnings,
        defaultPlatformSlug: 'interactive-brokers',
    };
}
