export const ACTIVE_QUANTITY_EPSILON = 0.00001;

const DRIP_ALIASES = new Set([
    'DRIP',
    'REINVEST',
    'REINVESTMENT',
    'REINVESTED',
    'DIVIDEND REINVEST',
    'DIVIDEND REINVESTMENT',
    'DIVIDEND REINV',
    'DIV REINVEST',
    'DIV REINVESTMENT',
    'DIV REINV',
    'REINVEST DIVIDEND',
    'REINVESTED DIVIDEND',
    'DIVIDEND REINVESTING'
]);

const STANDARD_TYPE_ALIASES: Record<string, string> = {
    'DIV': 'DIVIDEND',
    'DIVIDENDS': 'DIVIDEND',
    'CASH DIVIDEND': 'DIVIDEND',
    'STOCK SPLIT': 'STOCK_SPLIT',
    'TRANSFER IN': 'TRANSFER_IN',
    'TRANSFER OUT': 'TRANSFER_OUT',
    'ROC': 'RETURN_OF_CAPITAL',
    'RETURN OF CAPITAL': 'RETURN_OF_CAPITAL',
    'PHANTOM DIST': 'PHANTOM_DIST',
    'PHANTOM DISTRIBUTION': 'PHANTOM_DIST',
    'REINVESTED CAPITAL GAIN': 'PHANTOM_DIST',
    'CAPITAL GAIN DISTRIBUTION REINVESTED': 'PHANTOM_DIST',
    'CASH INTEREST': 'INTEREST',
    'CREDIT INTEREST': 'INTEREST',
    'MANAGEMENT FEE': 'ACCOUNT_FEE',
    'CUSTODY FEE': 'ACCOUNT_FEE',
    'ACCOUNT FEE': 'ACCOUNT_FEE',
    'WITHHOLDING TAX': 'TAX_WITHHELD',
    'NON RESIDENT TAX': 'TAX_WITHHELD',
    'NRT': 'TAX_WITHHELD',
    'FOREX': 'FX_CONVERSION',
    'FX TRADE': 'FX_CONVERSION',
    'CURRENCY CONVERSION': 'FX_CONVERSION',
    'FX CONVERSION': 'FX_CONVERSION',
};

export const PURE_CASH_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
    'DEPOSIT',
    'WITHDRAWAL',
    'INTEREST',
    'ACCOUNT_FEE',
    'TAX_WITHHELD',
    'FX_CONVERSION',
]);

/**
 * Normalizes raw activity type labels (e.g. from brokerage CSV imports)
 * into Ascend's canonical activity type names.
 */
export function normalizeActivityType(rawType: unknown): string {
    const trimmed = String(rawType ?? '').trim();
    if (!trimmed) return '';

    const upper = trimmed.toUpperCase();
    // Collapse underscores, hyphens, and repeated whitespace so variants like
    // "Dividend_Reinvest" or "DIVIDEND-REINVESTMENT" normalize uniformly.
    const spaced = upper.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

    if (DRIP_ALIASES.has(spaced)) {
        return 'DRIP';
    }

    if (STANDARD_TYPE_ALIASES[spaced]) {
        return STANDARD_TYPE_ALIASES[spaced];
    }

    return upper;
}

/**
 * Returns true when a raw type string is a non-canonical alias that maps to DRIP.
 */
export function isDripAlias(rawType: unknown): boolean {
    const rawUpper = String(rawType ?? '').trim().toUpperCase();
    return rawUpper !== 'DRIP' && normalizeActivityType(rawType) === 'DRIP';
}

/**
 * Returns true when a raw type string normalizes to a stock split activity type.
 */
export function isSplitActivityType(rawType: unknown): boolean {
    const normalized = normalizeActivityType(rawType);
    return normalized === 'STOCK_SPLIT' || normalized === 'SPLIT';
}

/**
 * Returns true when an activity type can represent a pure cash ledger entry without an investmentId.
 */
export function isCashLedgerActivityType(rawType: unknown): boolean {
    return PURE_CASH_ACTIVITY_TYPES.has(normalizeActivityType(rawType));
}

/**
 * Narrowing type guard ensuring an activity references an actual security Investment.
 */
export function isSecurityActivity<
    T extends {
        investmentId?: string | null;
        investment?: { symbol: string } | null;
    }
>(activity: T): activity is T & { investmentId: string; investment: NonNullable<T['investment']> } {
    return Boolean(
        activity &&
        typeof activity.investmentId === 'string' &&
        activity.investmentId.trim().length > 0 &&
        activity.investment &&
        typeof activity.investment.symbol === 'string' &&
        activity.investment.symbol.trim().length > 0
    );
}

/**
 * Resolves the effective behavior for an activity, handling legacy DEPOSIT/WITHDRAWAL rows
 * that carry an investmentId as ADD/REMOVE while pure-cash rows resolve to CASH_IN/CASH_OUT.
 */
export function resolveActivityBehavior(
    activity: { type: string; investmentId?: string | null; investment?: { symbol?: string } | null },
    behaviorMap: Map<string, string>
): string {
    const normalized = normalizeActivityType(activity.type);
    const hasInvestmentId = typeof activity.investmentId === 'string' && activity.investmentId.trim().length > 0;
    const hasInvestmentSymbol =
        typeof activity.investment?.symbol === 'string' && activity.investment.symbol.trim().length > 0;
    const hasInvestment = hasInvestmentId || hasInvestmentSymbol;

    if (normalized === 'DEPOSIT') {
        return hasInvestment ? (behaviorMap.get('DEPOSIT') || 'ADD') : 'CASH_IN';
    }
    if (normalized === 'WITHDRAWAL') {
        return hasInvestment ? (behaviorMap.get('WITHDRAWAL') || 'REMOVE') : 'CASH_OUT';
    }
    if (normalized === 'INTEREST') {
        return hasInvestment ? (behaviorMap.get('INTEREST') || 'NEUTRAL') : 'CASH_IN';
    }

    return behaviorMap.get(activity.type) || behaviorMap.get(normalized) || 'NEUTRAL';
}

/**
 * Builds a complete activity-type-to-behavior map with standard defaults.
 */
export function buildBehaviorMap(activityTypes: Array<{ name: string; behavior: string }> = []): Map<string, string> {
    const behaviorMap = new Map<string, string>();
    for (const t of activityTypes) {
        behaviorMap.set(t.name, t.behavior);
    }

    if (!behaviorMap.has('BUY')) behaviorMap.set('BUY', 'ADD');
    if (!behaviorMap.has('DRIP')) behaviorMap.set('DRIP', 'ADD');
    if (!behaviorMap.has('SELL')) behaviorMap.set('SELL', 'REMOVE');
    if (!behaviorMap.has('DIVIDEND')) behaviorMap.set('DIVIDEND', 'NEUTRAL');
    if (!behaviorMap.has('STOCK_SPLIT')) behaviorMap.set('STOCK_SPLIT', 'SPLIT');
    if (!behaviorMap.has('SPLIT')) behaviorMap.set('SPLIT', 'SPLIT');
    if (!behaviorMap.has('TRANSFER_IN')) behaviorMap.set('TRANSFER_IN', 'ADD');
    if (!behaviorMap.has('TRANSFER_OUT')) behaviorMap.set('TRANSFER_OUT', 'REMOVE');
    if (!behaviorMap.has('RETURN_OF_CAPITAL')) behaviorMap.set('RETURN_OF_CAPITAL', 'ROC');
    if (!behaviorMap.has('PHANTOM_DIST')) behaviorMap.set('PHANTOM_DIST', 'PHANTOM_DIST');
    if (!behaviorMap.has('ACCOUNT_FEE')) behaviorMap.set('ACCOUNT_FEE', 'CASH_OUT');
    if (!behaviorMap.has('TAX_WITHHELD')) behaviorMap.set('TAX_WITHHELD', 'CASH_OUT');
    if (!behaviorMap.has('FX_CONVERSION')) behaviorMap.set('FX_CONVERSION', 'FX_CONVERSION');

    return behaviorMap;
}

export const VALID_FX_RATE_SOURCES: ReadonlySet<string> = new Set(['AUTO', 'MANUAL', 'BROKER']);
const MAX_FX_RATE = 1_000_000;
const FORBIDDEN_META_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface ValidatedActivityMetadata {
    fxRateToUsd?: number | null;
    fxRateToAccount?: number | null;
    fxRateSource?: 'AUTO' | 'MANUAL' | 'BROKER' | null;
    lotSelection?: Array<{ lotId: string; quantity: number }> | null;
    notes?: string | null;
    externalRef?: string | null;
    meta?: Record<string, unknown> | null;
}

function sanitizeJsonObject(value: unknown, depth: number = 0): { ok: true; value: unknown } | { ok: false; error: string } {
    if (depth > 6) {
        return { ok: false, error: 'meta nesting depth exceeds maximum of 6.' };
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
        return { ok: true, value };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return { ok: false, error: 'meta contains non-finite numbers.' };
        return { ok: true, value };
    }
    if (Array.isArray(value)) {
        const clean: unknown[] = [];
        for (const item of value) {
            const res = sanitizeJsonObject(item, depth + 1);
            if (!res.ok) return res;
            clean.push(res.value);
        }
        return { ok: true, value: clean };
    }
    if (typeof value === 'object') {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (FORBIDDEN_META_KEYS.has(k)) {
                return { ok: false, error: `Forbidden key '${k}' in meta payload.` };
            }
            const res = sanitizeJsonObject(v, depth + 1);
            if (!res.ok) return res;
            clean[k] = res.value;
        }
        return { ok: true, value: clean };
    }
    return { ok: false, error: 'meta contains unsupported value types.' };
}

function parseStrictPositiveNumber(raw: unknown): number | null {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) && raw > 0 ? raw : null;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed || !/^[+]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
            return null;
        }
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
    return null;
}

/**
 * Validates optional Wave 1 activity fields (historical FX override, SPEC_ID lot selection,
 * notes, external reference, and structured metadata such as FX_CONVERSION destination).
 */
export function validateActivityMetadataInput(
    body: Record<string, unknown>,
    normalizedType: string
): { ok: true; data: ValidatedActivityMetadata } | { ok: false; error: string } {
    const data: ValidatedActivityMetadata = {};

    const parseOptionalPositiveFx = (raw: unknown, field: string): { ok: true; provided: boolean; value: number | null } | { ok: false; error: string } => {
        if (raw === undefined) return { ok: true, provided: false, value: null };
        if (raw === null || raw === '') return { ok: true, provided: true, value: null };
        const num = parseStrictPositiveNumber(raw);
        if (num === null || num > MAX_FX_RATE) {
            return { ok: false, error: `${field} must be a positive finite number <= ${MAX_FX_RATE}.` };
        }
        return { ok: true, provided: true, value: num };
    };

    const fxUsd = parseOptionalPositiveFx(body.fxRateToUsd, 'fxRateToUsd');
    if (!fxUsd.ok) return fxUsd;
    if (fxUsd.provided) data.fxRateToUsd = fxUsd.value;

    const fxAcc = parseOptionalPositiveFx(body.fxRateToAccount, 'fxRateToAccount');
    if (!fxAcc.ok) return fxAcc;
    if (fxAcc.provided) data.fxRateToAccount = fxAcc.value;

    if (body.fxRateSource !== undefined) {
        if (body.fxRateSource === null || body.fxRateSource === '') {
            data.fxRateSource = null;
        } else if (typeof body.fxRateSource === 'string') {
            const upper = body.fxRateSource.trim().toUpperCase();
            if (!VALID_FX_RATE_SOURCES.has(upper)) {
                return { ok: false, error: 'fxRateSource must be AUTO, MANUAL, or BROKER.' };
            }
            data.fxRateSource = upper as 'AUTO' | 'MANUAL' | 'BROKER';
        } else {
            return { ok: false, error: 'Invalid fxRateSource.' };
        }
    } else if (fxUsd.provided) {
        data.fxRateSource = fxUsd.value === null ? null : 'MANUAL';
    }

    if (body.lotSelection !== undefined) {
        if (body.lotSelection === null) {
            data.lotSelection = null;
        } else if (!Array.isArray(body.lotSelection)) {
            return { ok: false, error: 'lotSelection must be an array of { lotId, quantity } entries.' };
        } else {
            if (body.lotSelection.length > 200) {
                return { ok: false, error: 'lotSelection supports at most 200 lots per activity.' };
            }
            const parsedLots: Array<{ lotId: string; quantity: number }> = [];
            for (const item of body.lotSelection) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) {
                    return { ok: false, error: 'Each lotSelection entry must be an object with lotId and quantity.' };
                }
                const lotId = typeof (item as { lotId?: unknown }).lotId === 'string'
                    ? (item as { lotId: string }).lotId.trim()
                    : '';
                const qty = parseStrictPositiveNumber((item as { quantity?: unknown }).quantity);
                if (!lotId || lotId.length > 160 || qty === null) {
                    return { ok: false, error: 'Each lotSelection entry requires a valid lotId and positive quantity.' };
                }
                parsedLots.push({ lotId, quantity: qty });
            }
            data.lotSelection = parsedLots.length > 0 ? parsedLots : null;
        }
    }

    if (body.notes !== undefined) {
        if (body.notes === null) {
            data.notes = null;
        } else if (typeof body.notes !== 'string') {
            return { ok: false, error: 'notes must be a string.' };
        } else {
            const trimmed = body.notes.trim();
            if (trimmed.length > 1000) {
                return { ok: false, error: 'notes must be at most 1000 characters.' };
            }
            data.notes = trimmed || null;
        }
    }

    if (body.externalRef !== undefined) {
        if (body.externalRef === null) {
            data.externalRef = null;
        } else if (typeof body.externalRef !== 'string') {
            return { ok: false, error: 'externalRef must be a string.' };
        } else {
            const trimmed = body.externalRef.trim();
            if (trimmed.length > 200) {
                return { ok: false, error: 'externalRef must be at most 200 characters.' };
            }
            data.externalRef = trimmed || null;
        }
    }

    if (body.meta !== undefined) {
        if (body.meta === null) {
            data.meta = null;
        } else if (typeof body.meta !== 'object' || Array.isArray(body.meta)) {
            return { ok: false, error: 'meta must be a JSON object.' };
        } else {
            const sanitized = sanitizeJsonObject(body.meta, 0);
            if (!sanitized.ok) return sanitized;
            const obj = sanitized.value as Record<string, unknown>;
            let serialized = '';
            try {
                serialized = JSON.stringify(obj);
            } catch {
                return { ok: false, error: 'meta payload must be serializable JSON.' };
            }
            if (new TextEncoder().encode(serialized).length > 4096) {
                return { ok: false, error: 'meta payload exceeds 4096 bytes.' };
            }
            if (normalizedType === 'FX_CONVERSION' && (obj.toCurrency !== undefined || obj.toAmount !== undefined)) {
                const toCur = typeof obj.toCurrency === 'string' ? obj.toCurrency.trim().toUpperCase() : '';
                const toAmt = parseStrictPositiveNumber(obj.toAmount);
                if (!toCur || !/^[A-Z]{3,16}$/.test(toCur) || toAmt === null) {
                    return { ok: false, error: 'FX_CONVERSION meta requires valid toCurrency and positive toAmount.' };
                }
                data.meta = { ...obj, toCurrency: toCur, toAmount: toAmt };
            } else {
                data.meta = obj;
            }
        }
    }

    return { ok: true, data };
}
