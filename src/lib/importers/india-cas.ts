import {
    IMPORT_FORMAT_LABELS,
    type AmfiLookupEntry,
    type ParsedActivityDraft,
    type ParsedImportBundle,
    type ParseWarning,
} from './types.ts';
import {
    parseBrokerDate,
    parseDelimitedTable,
    parseLocalizedNumber,
    pickCell,
} from './utils.ts';

const ISIN_MF_RE = /\b(INF[A-Z0-9]{9})\b/i;

function resolveCasType(desc: string): { type: string; dripAliasMapped: boolean; isFee: boolean } {
    const upper = desc.toUpperCase();
    if (/STAMP DUTY/.test(upper)) {
        return { type: 'ACCOUNT_FEE', dripAliasMapped: false, isFee: true };
    }
    if (/STT\b|SECURITIES TRANSACTION TAX/.test(upper)) {
        return { type: 'TAX_WITHHELD', dripAliasMapped: false, isFee: true };
    }
    if (/SWITCH[\s_-]*IN|STP[\s_-]*IN/.test(upper)) {
        return { type: 'BUY', dripAliasMapped: false, isFee: false };
    }
    if (/SWITCH[\s_-]*OUT|STP[\s_-]*OUT|SWP|REDEMPTION|REDEEM/.test(upper)) {
        return { type: 'SELL', dripAliasMapped: false, isFee: false };
    }
    if (/REINVEST|IDCW\s+REINV|DIVIDEND\s+REINV/.test(upper)) {
        return { type: 'DRIP', dripAliasMapped: true, isFee: false };
    }
    if (/IDCW|DIVIDEND/.test(upper)) {
        return { type: 'DIVIDEND', dripAliasMapped: false, isFee: false };
    }
    if (/PURCHASE|SIP|SUBSCRIPTION|ALLOTMENT|NFO/.test(upper)) {
        return { type: 'BUY', dripAliasMapped: false, isFee: false };
    }
    return { type: 'BUY', dripAliasMapped: false, isFee: false };
}

/**
 * Parses India CAMS / KFintech Consolidated Account Statement (CAS) CSV exports.
 * Resolves `INF*` ISIN codes directly to canonical `XXXXXX.AMFI` symbols via `amfiByIsin` (`getAmfiCatalog().byIsin`).
 * Handles `Purchase`, `SIP`, `Switch-In/Out`, `Redemption`, `IDCW`, and `Stamp Duty` fees.
 */
export function parseIndiaCasCsv(
    rawText: string,
    amfiByIsin?: ReadonlyMap<string, AmfiLookupEntry>,
    maxRows?: number
): ParsedImportBundle {
    const table = parseDelimitedTable(rawText, { maxRows });
    const drafts: ParsedActivityDraft[] = [];
    const warnings: ParseWarning[] = table.errors.map((e) => ({ row: e.row, message: e.message }));

    table.rows.forEach((row, idx) => {
        const rowNumber = idx + 1;
        const date = parseBrokerDate(
            pickCell(row, ['date', 'transaction date', 'trade date', 'nav date']),
            'DMY'
        );
        if (!date) {
            warnings.push({ row: rowNumber, message: 'Skipped CAS row with invalid date.' });
            return;
        }

        const rawIsinField = pickCell(row, ['isin', 'scheme isin', 'isin no', 'isin code']);
        const schemeName = pickCell(row, ['scheme', 'scheme name', 'fund name', 'security']);
        const desc = pickCell(row, ['transaction type', 'description', 'type', 'trxn type', 'particulars']);
        const folio = pickCell(row, ['folio', 'folio no', 'folio number']);
        const rawRef = pickCell(row, ['trxn no', 'transaction id', 'ref no', 'reference']);

        const isinMatch = (rawIsinField || schemeName).match(ISIN_MF_RE);
        const isin = isinMatch ? isinMatch[1].toUpperCase() : '';
        const amfiEntry = isin && amfiByIsin ? amfiByIsin.get(isin) : undefined;
        const symbol = amfiEntry?.symbol || (isin ? isin : '');

        if (!isin) {
            warnings.push({ row: rowNumber, message: `Missing INF* ISIN for scheme "${schemeName || desc}".` });
            return;
        }
        if (!amfiEntry) {
            warnings.push({
                row: rowNumber,
                message: `ISIN ${isin} was not found in the local AMFI catalog; imported with ISIN for manual review.`,
            });
        }

        const { type, dripAliasMapped, isFee } = resolveCasType(desc);
        const rawUnits = parseLocalizedNumber(pickCell(row, ['units', 'quantity', 'qty']));
        const rawNav = parseLocalizedNumber(pickCell(row, ['nav', 'price', 'rate']));
        const rawAmount = parseLocalizedNumber(pickCell(row, ['amount', 'value', 'gross amount', 'net amount']));
        const rawStampDuty = parseLocalizedNumber(pickCell(row, ['stamp duty', 'stt', 'charges', 'fee']));

        const unitsAbs = Number.isFinite(rawUnits) ? Math.abs(rawUnits) : 0;
        const navAbs = Number.isFinite(rawNav) ? Math.abs(rawNav) : 0;
        const amtAbs = Number.isFinite(rawAmount) ? Math.abs(rawAmount) : 0;
        const stampDuty = Number.isFinite(rawStampDuty) ? Math.abs(rawStampDuty) : 0;

        if (isFee) {
            drafts.push({
                rowNumber,
                date,
                type,
                originalType: desc || undefined,
                symbol,
                name: amfiEntry?.displayName || amfiEntry?.schemeName || schemeName || null,
                investmentType: 'MUTUALFUND',
                quantity: 1,
                price: amtAbs > 0 ? amtAbs : stampDuty,
                fee: 0,
                currency: 'INR',
                externalRef: rawRef || null,
                accountNumberHint: folio || null,
                platformHint: 'CAMS / KFintech CAS',
                notes: desc || null,
                isCashEntry: false,
            });
            return;
        }

        let quantity = unitsAbs;
        let price = navAbs;
        if (type === 'DIVIDEND') {
            if (quantity === 0 || price === 0) {
                quantity = 1;
                price = amtAbs > 0 ? amtAbs : price;
            }
        } else {
            if (quantity === 0 && price > 0 && amtAbs > 0) quantity = amtAbs / price;
            if (price === 0 && quantity > 0 && amtAbs > 0) price = amtAbs / quantity;
        }

        drafts.push({
            rowNumber,
            date,
            type,
            originalType: desc || undefined,
            symbol,
            name: amfiEntry?.displayName || amfiEntry?.schemeName || schemeName || null,
            investmentType: 'MUTUALFUND',
            quantity,
            price,
            fee: stampDuty,
            currency: 'INR',
            externalRef: rawRef || null,
            accountNumberHint: folio || null,
            platformHint: 'CAMS / KFintech CAS',
            notes: folio ? `Folio ${folio}${desc ? ` · ${desc}` : ''}` : desc || null,
            isCashEntry: false,
            dripAliasMapped,
        });
    });

    return {
        format: 'INDIA_CAS_CSV',
        label: IMPORT_FORMAT_LABELS.INDIA_CAS_CSV,
        drafts,
        warnings,
        defaultPlatformSlug: 'cams-kfintech',
    };
}
