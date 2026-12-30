import { createHash } from 'node:crypto';
import { normalizeActivityType } from '../activity-helpers.ts';
import type { ParsedActivityDraft } from './types.ts';

export interface FingerprintInput {
    accountId?: string | null;
    platformSlug?: string | null;
    date: string | Date;
    type: string;
    symbol?: string | null;
    quantity: number;
    price: number;
    fee?: number | null;
    currency: string;
    externalRef?: string | null;
    intraDayOccurrenceIndex?: number;
}

function toUtcDay(date: string | Date): string {
    if (date instanceof Date) {
        return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
    }
    const trimmed = String(date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? trimmed.slice(0, 10) : parsed.toISOString().slice(0, 10);
}

/**
 * Computes a deterministic SHA-256 idempotency fingerprint for an imported activity.
 * Two identical partial fills in the same file receive distinct `intraDayOccurrenceIndex`
 * values (0, 1, ...) when `externalRef` is absent, so both import on first upload and
 * both skip identically on re-upload.
 */
export function computeActivityImportHash(input: FingerprintInput): string {
    const scopeId = (input.accountId || input.platformSlug || 'global').trim().toLowerCase();
    const utcIsoDay = toUtcDay(input.date);
    const canonicalType = normalizeActivityType(input.type);
    const canonicalSymbolOrCash = (input.symbol && input.symbol.trim() ? input.symbol.trim().toUpperCase() : 'CASH');
    const qty = (Number.isFinite(Number(input.quantity)) ? Number(input.quantity) : 0).toFixed(8);
    const price = (Number.isFinite(Number(input.price)) ? Number(input.price) : 0).toFixed(6);
    const fee = (Number.isFinite(Number(input.fee)) ? Number(input.fee) : 0).toFixed(4);
    const currency = (input.currency || 'USD').trim().toUpperCase();
    const disambiguator = input.externalRef && input.externalRef.trim()
        ? `ref:${input.externalRef.trim()}`
        : `idx:${Math.max(0, Math.floor(input.intraDayOccurrenceIndex ?? 0))}`;

    const canonical = [
        'v1',
        scopeId,
        utcIsoDay,
        canonicalType,
        canonicalSymbolOrCash,
        qty,
        price,
        fee,
        currency,
        disambiguator,
    ].join('|');

    return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Assigns deterministic `importHash` values across a batch of parsed activity drafts,
 * automatically incrementing `intraDayOccurrenceIndex` for identical tuples without `externalRef`.
 */
export function assignImportHashes<T extends ParsedActivityDraft>(
    drafts: T[],
    options?: {
        targetAccountId?: string | null;
        accountIdForDraft?: (draft: T) => string | null;
        platformSlug?: string | null;
    }
): Array<T & { importHash: string }> {
    const occurrenceCounts = new Map<string, number>();
    return drafts.map((draft) => {
        const accountId =
            (options?.accountIdForDraft ? options.accountIdForDraft(draft) : null) ||
            options?.targetAccountId ||
            null;
        const platformSlug = options?.platformSlug || draft.platformHint || null;

        let occIdx = 0;
        if (!draft.externalRef || !draft.externalRef.trim()) {
            const baseTupleKey = [
                (accountId || platformSlug || 'global').trim().toLowerCase(),
                toUtcDay(draft.date),
                normalizeActivityType(draft.type),
                draft.symbol ? draft.symbol.trim().toUpperCase() : 'CASH',
                (Number(draft.quantity) || 0).toFixed(8),
                (Number(draft.price) || 0).toFixed(6),
                (Number(draft.fee) || 0).toFixed(4),
                (draft.currency || 'USD').trim().toUpperCase(),
            ].join('|');
            occIdx = occurrenceCounts.get(baseTupleKey) || 0;
            occurrenceCounts.set(baseTupleKey, occIdx + 1);
        }

        return {
            ...draft,
            importHash: computeActivityImportHash({
                accountId,
                platformSlug,
                date: draft.date,
                type: draft.type,
                symbol: draft.symbol,
                quantity: draft.quantity,
                price: draft.price,
                fee: draft.fee,
                currency: draft.currency,
                externalRef: draft.externalRef,
                intraDayOccurrenceIndex: occIdx,
            }),
        };
    });
}
